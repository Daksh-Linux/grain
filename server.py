#!/usr/bin/env python3
"""grain - a photo editor that runs entirely on your device.

This process does three things and nothing else: it serves the app, it holds
accounts, and it gets out of the way.

**No photo ever reaches this server.** Decoding, editing and export all happen
in the browser - JPEG and PNG through the platform's own decoder, RAW through
LibRaw compiled to WebAssembly - and the files live in that browser's storage.
There is no upload route to call, no photo directory to fill, and nothing here
that can leak one account's pictures to another, because there is nothing here.

That is also why this file is **stdlib only, with no exceptions at all**. The
Pillow and LibRaw dependencies existed to decode and resize photos server-side;
with that work moved to the device, they are simply gone.
"""

import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ---------------------------------------------------------------- config ----

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("GRAIN_DATA_DIR", HERE)

# The only per-account state on this box: {username: {salt, hash}}.
USERS_FILE = os.path.join(DATA_DIR, "users.json")
SESSIONS_PATH = os.path.join(DATA_DIR, "sessions.json")

HOST = os.environ.get("GRAIN_HOST", "127.0.0.1")
PORT = int(os.environ.get("GRAIN_PORT", "8772"))

# Local username validation and password hashing parameters.
USERNAME_RE = re.compile(r"^[a-z0-9_-]{3,20}$")
RESERVED_USERNAMES = {"admin", "root", "api", "login", "logout", "signup",
                      "icons", "work", "users", "static", "healthz"}
PBKDF2_ITERATIONS = 200_000
MIN_PASSWORD = 8
MAX_PASSWORD = 1024          # a multi-GB "password" fed into PBKDF2 is a DoS
MAX_BODY = 64 * 1024         # nothing posted here is larger than a login form
REQUEST_TIMEOUT = 10         # bound stalled headers and request bodies
ALLOWED_HOSTS = frozenset(host.strip().lower() for host in os.environ.get(
    "GRAIN_ALLOWED_HOSTS",
    "127.0.0.1:%d,localhost:%d" % (PORT, PORT)
).split(",") if host.strip())

SESSION_DAYS = 30

# Failed logins per IP before it is locked out.
LOCKOUT_THRESHOLD = 8
LOCKOUT_SECONDS = 300

# Signup attempts per IP per hour, reserved before reading or hashing a body.
# Rejected attempts consume the same budget as successful account creation.
SIGNUP_MAX_PER_HOUR = 5
SIGNUP_IP_LIMIT = 4096

OPEN_SIGNUP = os.environ.get("GRAIN_OPEN_SIGNUP", "") == "1"

# Sentinel: "this request's user has not been looked up yet", which None cannot
# mean because None is a real answer (nobody is logged in).
_UNRESOLVED = object()

# ------------------------------------------------------------------ util ----


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_atomic(path, data, mode=0o644):
    """fsync then rename - a reader must never catch a half-written file."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp-" + secrets.token_hex(4)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    except Exception:
        os.unlink(tmp)
        raise
    os.replace(tmp, path)


def read_json(path, default):
    try:
        with open(path, "rb") as f:
            return json.loads(f.read().decode("utf-8"))
    except (OSError, ValueError):
        return default


# ------------------------------------------------------------------ auth ----
# PBKDF2-HMAC-SHA256 over the local {salt, hash}
# record shape, so accounts move across without anyone resetting a password.
#
# Sessions are kept on disk rather than in memory:
# a restart here would otherwise sign every device out mid-edit. sessions.json
# is re-read whenever its mtime changes, so a separate process that rewrites it
# really does drop the tokens the running server would otherwise still honour.

users_lock = threading.Lock()
_sessions_lock = threading.RLock()
_sessions_cache = {"mtime": -1.0, "data": {}}
_failed = {}                  # ip -> [count, first_failure_ts]
_failed_lock = threading.Lock()
_signups = {}                 # ip -> [timestamps within the last hour]
_signup_lock = threading.Lock()


def sessions():
    with _sessions_lock:
        try:
            stat = os.stat(SESSIONS_PATH)
            mtime = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
        except OSError:
            mtime = -1.0
        if mtime != _sessions_cache["mtime"]:
            data = read_json(SESSIONS_PATH, {})
            _sessions_cache["data"] = data if isinstance(data, dict) else {}
            _sessions_cache["mtime"] = mtime
        return dict(_sessions_cache["data"])


def save_sessions(data):
    with _sessions_lock:
        write_atomic(SESSIONS_PATH, json.dumps(data).encode("utf-8"), 0o600)
        _sessions_cache["mtime"] = -1.0


def load_users():
    return read_json(USERS_FILE, {})


def save_users(users):
    write_atomic(USERS_FILE, json.dumps(users).encode("utf-8"), 0o600)


def valid_username(name):
    return bool(USERNAME_RE.fullmatch(name or "")) and name not in RESERVED_USERNAMES


def _hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt,
                                 PBKDF2_ITERATIONS)
    return salt, digest


def check_user_password(username, password):
    entry = load_users().get(username)
    if not entry:
        # Hash anyway, so a missing username can't be told from a wrong
        # password by how long the answer takes.
        _hash_password(password, b"\x00" * 16)
        return False
    try:
        _, digest = _hash_password(password, bytes.fromhex(entry["salt"]))
        return hmac.compare_digest(digest.hex(), entry["hash"])
    except (KeyError, ValueError, TypeError):
        return False


def create_user(username, password):
    """False if the name is taken. No directory is made: the account owns
    nothing on this box - its photos live in its own browser."""
    salt, digest = _hash_password(password)
    with users_lock:
        users = load_users()
        if username in users:
            return False
        users[username] = {"salt": salt.hex(), "hash": digest.hex()}
        save_users(users)
    return True


def locked_out(ip):
    with _failed_lock:
        rec = _failed.get(ip)
        if not rec:
            return False
        if time.time() - rec[1] > LOCKOUT_SECONDS:
            del _failed[ip]
            return False
        return rec[0] >= LOCKOUT_THRESHOLD


def note_failure(ip):
    with _failed_lock:
        rec = _failed.get(ip)
        if not rec or time.time() - rec[1] > LOCKOUT_SECONDS:
            _failed[ip] = [1, time.time()]
        else:
            rec[0] += 1


def clear_failures(ip):
    with _failed_lock:
        _failed.pop(ip, None)


def reserve_signup_attempt(ip):
    """Check and consume the budget together, before expensive password work."""
    with _signup_lock:
        now = time.monotonic()
        hits = [t for t in _signups.get(ip, []) if now - t < 3600]
        if len(hits) >= SIGNUP_MAX_PER_HOUR:
            return False
        if ip not in _signups and len(_signups) >= SIGNUP_IP_LIMIT:
            for key in [key for key, times in _signups.items()
                        if not times or now - times[-1] >= 3600]:
                del _signups[key]
            if len(_signups) >= SIGNUP_IP_LIMIT:
                return False
        hits.append(now)
        _signups[ip] = hits
        return True


def new_session(username):
    token = secrets.token_urlsafe(32)
    with _sessions_lock:
        cutoff = time.time() - SESSION_DAYS * 86400
        data = {k: v for k, v in sessions().items()
                if isinstance(v, dict) and v.get("created", 0) > cutoff}
        data[token] = {"user": username, "created": time.time()}
        save_sessions(data)
    return token


def session_user(token):
    """Username for a live token, or None."""
    if not token:
        return None
    entry = sessions().get(token)
    if not isinstance(entry, dict):
        return None
    if entry.get("created", 0) <= time.time() - SESSION_DAYS * 86400:
        return None
    user = entry.get("user")
    return user if user in load_users() else None


def drop_session(token):
    with _sessions_lock:
        data = sessions()
        if token in data:
            data.pop(token, None)
            save_sessions(data)


# ---------------------------------------------------------------- server ----

# Files the app is allowed to ask for. An explicit list beats guessing: the
# only things served are the app itself.
STATIC = {
    # Generic code only. The offline shell embeds no account identity; boot
    # still resolves a verified session or explicit local offline permission.
    "/offline.html": ("index.html", "text/html"),
    "/editor.css":   ("editor.css", "text/css"),
    "/workspace.css": ("workspace.css", "text/css"),
    "/library-ui.css": ("library-ui.css", "text/css"),
    "/masks-ui.css": ("masks-ui.css", "text/css"),
    "/workspace.js": ("workspace.js", "application/javascript"),
    "/sample-landscape.jpg": ("sample-landscape.jpg", "image/jpeg"),
    "/editor.js":    ("editor.js", "text/javascript"),
    "/retouch.js":   ("retouch.js", "text/javascript"),
    "/optics.js":    ("optics.js", "text/javascript"),
    "/lens-profiles.js": ("lens-profiles.js", "text/javascript"),
    "/vendor/lensfun/profiles.js": ("vendor/lensfun/profiles.js", "text/javascript"),
    "/vendor/lensfun/NOTICE.txt": ("vendor/lensfun/NOTICE.txt", "text/plain; charset=utf-8"),
    "/vendor/lensfun/CC-BY-SA-3.0.txt": ("vendor/lensfun/CC-BY-SA-3.0.txt", "text/plain; charset=utf-8"),
    "/vendor/lensfun/source-data.tar.gz": ("vendor/lensfun/source-data.tar.gz", "application/gzip"),
    "/recovery.js":  ("recovery.js", "text/javascript"),
    "/sliders.js":   ("sliders.js", "text/javascript"),
    "/viewport.js":  ("viewport.js", "text/javascript"),
    "/export.js":    ("export.js", "text/javascript"),
    "/presentation.js": ("presentation.js", "text/javascript"),
    "/compare-merge.js": ("compare-merge.js", "text/javascript"),
    "/photo-scratch.js": ("photo-scratch.js", "text/javascript"),
    "/panorama-export.js": ("panorama-export.js", "text/javascript"),
    "/panorama.js": ("panorama.js", "text/javascript"),
    "/panorama-worker.js": ("panorama-worker.js", "text/javascript"),
    "/photo-map.js":  ("photo-map.js", "text/javascript"),
    "/map-land.json": ("map-land.json", "application/json"),
    "/presentation.css": ("presentation.css", "text/css"),
    "/tools.js":     ("tools.js", "text/javascript"),
    "/catalog.js":   ("catalog.js", "text/javascript"),
    "/masks.js":     ("masks.js", "text/javascript"),
    "/mask-drawing.js": ("mask-drawing.js", "text/javascript"),
    "/mask-refinement.js": ("mask-refinement.js", "text/javascript"),
    "/mask-range.js": ("mask-range.js", "text/javascript"),
    "/mask-raster.js": ("mask-raster.js", "text/javascript"),
    "/selection.js": ("selection.js", "text/javascript"),
    "/region-selection.js": ("region-selection.js", "text/javascript"),
    "/patch-repair.js": ("patch-repair.js", "text/javascript"),
    "/selection-worker.mjs": ("selection-worker.mjs", "text/javascript"),
    "/offline.js":   ("offline.js", "text/javascript"),
    "/boot.js":      ("boot.js", "text/javascript"),
    "/manifest.json": ("manifest.json", "application/manifest+json"),
    "/sw.js":         ("sw.js", "text/javascript"),
    # LibRaw compiled to WebAssembly - this is what decodes a CR3, in the
    # browser. It is a build artefact, not a dependency of this process.
    "/libraw.js":     ("libraw.js", "text/javascript"),
    "/libraw.wasm":   ("libraw.wasm", "application/wasm"),
    "/third-party/grain-libraw-0.21.5-source.tar.gz": ("third-party/grain-libraw-0.21.5-source.tar.gz", "application/gzip"),
    "/third-party/README.txt": ("third-party/README.txt", "text/plain"),
    "/third-party/SHA256SUMS.txt": ("third-party/SHA256SUMS.txt", "text/plain"),
    "/third-party/BUILD-MANIFEST.json": ("third-party/BUILD-MANIFEST.json", "application/json"),
    "/third-party/LibRaw-COPYRIGHT.txt": ("third-party/LibRaw-COPYRIGHT.txt", "text/plain"),
    "/third-party/LibRaw-LICENSE-LGPL.txt": ("third-party/LibRaw-LICENSE-LGPL.txt", "text/plain"),
    "/third-party/LibRaw-LICENSE-CDDL.txt": ("third-party/LibRaw-LICENSE-CDDL.txt", "text/plain"),
    "/third-party/Emscripten-LICENSE.txt": ("third-party/Emscripten-LICENSE.txt", "text/plain"),
    "/third-party/Emscripten-AUTHORS.txt": ("third-party/Emscripten-AUTHORS.txt", "text/plain"),
}

for filename, content_type in (
    ("people.onnx", "application/octet-stream"),
    ("ort.wasm.min.mjs", "text/javascript"),
    ("ort-wasm-simd-threaded.mjs", "text/javascript"),
    ("ort-wasm-simd-threaded.wasm", "application/wasm"),
    ("ONNX-LICENSE.txt", "text/plain; charset=utf-8"),
    ("ONNX-ThirdPartyNotices.txt", "text/plain; charset=utf-8"),
    ("PP-HumanSeg-LICENSE.txt", "text/plain; charset=utf-8"),
    ("NOTICE.txt", "text/plain; charset=utf-8"),
):
    asset_path = "vendor/people/" + filename
    STATIC["/" + asset_path] = (asset_path, content_type)


class RequestError(Exception):
    def __init__(self, code, message, close=False):
        self.code, self.message, self.close = code, message, close


class Handler(BaseHTTPRequestHandler):
    server_version = "grain"
    protocol_version = "HTTP/1.1"
    timeout = REQUEST_TIMEOUT

    # -- helpers --

    def handle_one_request(self):
        """Reset every scrap of per-request state before dispatching.

        ONE handler instance serves every request on a keep-alive connection,
        and Caddy pools those connections across different visitors. So
        anything cached on `self` outlives the request that computed it and is
        handed to whoever arrives on that connection next.

        This is not theoretical: caching the resolved user here served the app
        shell, and a logged-in session, to an anonymous request that carried no
        cookie at all. Do not cache request state on self without clearing it
        here.
        """
        self._user = _UNRESOLVED
        self._body_read = False
        BaseHTTPRequestHandler.handle_one_request(self)

    def log_message(self, fmt, *args):
        print("%s %s" % (self.client_ip(), fmt % args), flush=True)

    def client_ip(self):
        # Caddy is in front; client_address is always the proxy. This is only
        # trustworthy because the service binds 127.0.0.1 and nothing else can
        # reach it - bind 0.0.0.0 and the header becomes client-controlled and
        # the lockout becomes decorative.
        fwd = (getattr(self, "headers", {}).get("X-Forwarded-For", "")
               if self.client_address[0] in ("127.0.0.1", "::1") else "")
        return fwd.split(",")[0].strip() or self.client_address[0]

    def send_bytes(self, code, body, ctype, extra=None, cache=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache or "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or []):
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, code=200, extra=None):
        self.send_bytes(code, json.dumps(obj).encode("utf-8"),
                        "application/json", extra)

    def fail(self, code, msg):
        # A rejected POST often returns before its body has been read. Those
        # bytes are still in the socket, and on a keep-alive connection they
        # get parsed as the NEXT request line. Caddy pools its upstream
        # connections, so that corrupts an unrelated visitor's request - it
        # showed up as a GET answered 501 with a previous body in it.
        unread = self.command in ("POST", "PUT") and not self._body_read
        if unread or self.close_connection:
            self.close_connection = True
            return self.send_json({"error": msg}, code,
                                  extra=[("Connection", "close")])
        self.send_json({"error": msg}, code)

    def cookie_token(self):
        for part in self.headers.get("Cookie", "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "grain_session":
                return v
        return ""

    def user(self):
        """The username behind THIS request, or None."""
        if self._user is _UNRESOLVED:
            self._user = session_user(self.cookie_token())
        return self._user

    def external_origin(self):
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or hosts[0].lower() not in ALLOWED_HOSTS:
            raise RequestError(403, "untrusted request host")
        proto = "http"
        if self.client_address[0] in ("127.0.0.1", "::1"):
            values = self.headers.get_all("X-Forwarded-Proto", [])
            if values:
                if len(values) != 1 or values[0] not in ("http", "https"):
                    raise RequestError(400, "invalid forwarded protocol")
                proto = values[0]
        return proto + "://" + hosts[0].lower()

    def require_same_origin(self):
        expected = self.external_origin()
        origins = self.headers.get_all("Origin", [])
        fetch_site = self.headers.get("Sec-Fetch-Site", "")
        if fetch_site and fetch_site != "same-origin":
            raise RequestError(403, "same-origin request required")
        if origins:
            if len(origins) != 1 or origins[0].lower() != expected:
                raise RequestError(403, "same-origin request required")
        elif fetch_site != "same-origin":
            raise RequestError(403, "same-origin request required")

    def content_length(self):
        if self.headers.get_all("Transfer-Encoding", []):
            raise RequestError(400, "transfer encoding is unsupported", close=True)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) > 1 or (lengths and not re.fullmatch(r"[0-9]+", lengths[0])):
            raise RequestError(400, "invalid content length", close=True)
        # Avoid int()'s digit limit and reject oversized values cheaply.
        length_text = (lengths[0].lstrip("0") or "0") if lengths else "0"
        if len(length_text) > len(str(MAX_BODY)):
            raise RequestError(413, "request body too large", close=True)
        length = int(length_text)
        if length > MAX_BODY:
            raise RequestError(413, "request body too large", close=True)
        return length

    def body_json(self, allow_empty=False):
        length = self.content_length()
        if not length:
            self._body_read = True
            if allow_empty:
                return {}
            raise RequestError(400, "JSON object required")
        types = self.headers.get_all("Content-Type", [])
        if len(types) != 1 or types[0].split(";", 1)[0].strip().lower() != "application/json":
            raise RequestError(415, "application/json required", close=True)
        deadline = time.monotonic() + REQUEST_TIMEOUT
        chunks = []
        remaining = length
        try:
            while remaining:
                seconds = deadline - time.monotonic()
                if seconds <= 0:
                    raise TimeoutError
                self.connection.settimeout(seconds)
                chunk = self.rfile.read1(remaining)
                if not chunk:
                    raise RequestError(400, "incomplete request body", close=True)
                chunks.append(chunk)
                remaining -= len(chunk)
        except TimeoutError:
            raise RequestError(408, "request body timed out", close=True) from None
        except OSError:
            raise RequestError(400, "could not read request body", close=True) from None
        finally:
            self.connection.settimeout(REQUEST_TIMEOUT)
        raw = b"".join(chunks)
        self._body_read = True
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            raise RequestError(400, "invalid JSON") from None
        if not isinstance(data, dict):
            raise RequestError(400, "JSON object required")
        return data

    def credentials(self, data):
        username, password = data.get("username", ""), data.get("password", "")
        if not isinstance(username, str) or not isinstance(password, str):
            raise RequestError(400, "username and password must be strings")
        try:
            username.encode("utf-8")
            password.encode("utf-8")
        except UnicodeError:
            raise RequestError(400, "invalid username or password encoding") from None
        if len(password) > MAX_PASSWORD:
            raise RequestError(400, "password too long")
        return username.strip().lower(), password

    def session_cookie(self, username):
        secure = "; Secure" if self.external_origin().startswith("https:") else ""
        return ("grain_session=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d%s"
                % (new_session(username), SESSION_DAYS * 86400, secure))

    def serve_file(self, path, ctype=None, cache="no-store"):
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            return self.fail(404, "not found")
        ctype = ctype or mimetypes.guess_type(path)[0] or "application/octet-stream"
        self.send_bytes(200, data, ctype, cache=cache)

    # -- GET --

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            if self.content_length():
                raise RequestError(400, "request body unsupported", close=True)
            return self.get_request()
        except RequestError as exc:
            if exc.close:
                self.close_connection = True
            return self.fail(exc.code, exc.message)
        except (OSError, sqlite3.Error, json.JSONDecodeError) as exc:
            self.log_error("authentication storage unavailable: %s", type(exc).__name__)
            self.close_connection = True
            return self.fail(503, "authentication storage unavailable")

    def get_request(self):
        path = self.path.split("?")[0]

        if path == "/healthz":
            return self.send_json({"ok": True})

        if path in ("/", "/index.html"):
            page = "index.html" if self.user() else "login.html"
            return self.serve_file(os.path.join(HERE, page), "text/html")

        if path in ("/login", "/signup"):
            return self.serve_file(os.path.join(HERE, "login.html"), "text/html")

        if path in STATIC:
            name, ctype = STATIC[path]
            # The wasm is immutable for a given build and 700KB; let it cache.
            cache = ("public, max-age=604800" if path.startswith("/libraw")
                     else "no-store")
            return self.serve_file(os.path.join(HERE, name), ctype, cache=cache)

        if path.startswith("/icons/"):
            name = os.path.basename(path)         # basename blocks traversal
            if not re.match(r"^[\w.-]+$", name):
                return self.fail(400, "bad name")
            return self.serve_file(os.path.join(HERE, "icons", name),
                                   cache="public, max-age=604800")

        # Before the auth gate: a browser asks for this unprompted, and a 401
        # for it is noise in the log rather than a real refusal.
        if path == "/favicon.ico":
            return self.serve_file(os.path.join(HERE, "icons", "192.png"),
                                   "image/png", cache="public, max-age=604800")

        if path == "/api/session":
            user = self.user()
            return self.send_json({"authed": bool(user), "user": user,
                                   "signup": OPEN_SIGNUP})

        return self.fail(404, "not found")

    # -- POST --

    def do_POST(self):
        path = self.path.split("?")[0]
        try:
            return self.post_request(path)
        except RequestError as exc:
            if exc.close:
                self.close_connection = True
            return self.fail(exc.code, exc.message)
        except (OSError, sqlite3.Error, json.JSONDecodeError) as exc:
            self.log_error("authentication storage unavailable: %s", type(exc).__name__)
            self.close_connection = True
            return self.fail(503, "authentication storage unavailable")

    def post_request(self, path):
        if path in ("/api/auth/login", "/api/login", "/api/auth/signup",
                    "/api/logout", "/api/auth/logout"):
            self.require_same_origin()

        # Login and signup sit in front of the session gate on purpose.
        if path in ("/api/auth/login", "/api/login"):
            ip = self.client_ip()
            if locked_out(ip):
                return self.fail(429, "too many attempts - wait a few minutes")
            username, password = self.credentials(self.body_json())
            if not check_user_password(username, password):
                note_failure(ip)
                # One message for both cases, so this never confirms which
                # usernames exist.
                return self.fail(403, "wrong username or password")
            clear_failures(ip)
            return self.send_json({"ok": True, "user": username},
                                  extra=[("Set-Cookie", self.session_cookie(username))])

        if path == "/api/auth/signup":
            if not OPEN_SIGNUP:
                return self.fail(403, "signup is closed on this server")
            ip = self.client_ip()
            if not reserve_signup_attempt(ip):
                return self.fail(429, "too many signup attempts from here - "
                                      "try again in an hour")
            username, password = self.credentials(self.body_json())
            if not valid_username(username):
                return self.fail(400, "username must be 3-20 characters: "
                                      "lowercase letters, numbers, - or _")
            if not (MIN_PASSWORD <= len(password) <= MAX_PASSWORD):
                return self.fail(400, "password must be at least %d characters"
                                      % MIN_PASSWORD)
            if not create_user(username, password):
                return self.fail(409, "that username is taken")
            return self.send_json({"ok": True, "user": username},
                                  extra=[("Set-Cookie", self.session_cookie(username))])

        if path in ("/api/logout", "/api/auth/logout"):
            self.body_json(allow_empty=True)

        if not self.user():
            return self.fail(401, "unauthorised")

        if path in ("/api/logout", "/api/auth/logout"):
            extra = [("Set-Cookie", "grain_session=; Path=/; HttpOnly; Max-Age=0")]
            drop_session(self.cookie_token())
            return self.send_json({"ok": True}, extra=extra)

        return self.fail(404, "not found")


# --------------------------------------------------------------- startup ----


def import_users(src, overwrite=False):
    """Merge another app's users.json into this one.

    Only works because the hashing matches glyph's exactly. The records are
    copied verbatim - no password is ever seen here, and none can be recovered
    from what is copied.
    """
    incoming = read_json(src, None)
    if not isinstance(incoming, dict) or not incoming:
        raise SystemExit("nothing importable at %s" % src)
    added, skipped, bad = [], [], []
    with users_lock:
        users = load_users()
        for name, rec in incoming.items():
            if not (isinstance(rec, dict) and "salt" in rec and "hash" in rec):
                bad.append(name)
                continue
            if not valid_username(name):
                bad.append(name)
                continue
            if name in users and not overwrite:
                skipped.append(name)
                continue
            users[name] = {"salt": rec["salt"], "hash": rec["hash"]}
            added.append(name)
        save_users(users)
    print("imported %d, already present %d, rejected %d"
          % (len(added), len(skipped), len(bad)))
    if bad:
        print("  rejected (bad name or record):", ", ".join(sorted(bad)))
    return added


def main():
    import sys
    argv = sys.argv[1:]

    if "--import-users" in argv:
        src = argv[argv.index("--import-users") + 1]
        import_users(src, overwrite="--overwrite" in argv)
        return

    if "--add-user" in argv:
        name = argv[argv.index("--add-user") + 1].strip().lower()
        if not valid_username(name):
            raise SystemExit("username must match %s and not be reserved"
                             % USERNAME_RE.pattern)
        pw = sys.stdin.readline().strip()
        if not MIN_PASSWORD <= len(pw) <= MAX_PASSWORD:
            raise SystemExit("password must be %d-%d characters"
                             % (MIN_PASSWORD, MAX_PASSWORD))
        if not create_user(name, pw):
            raise SystemExit("that username is taken")
        print("created %s" % name)
        return

    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    srv.daemon_threads = True
    print("grain on http://%s:%d (%d accounts, signup %s, photos on device)"
          % (HOST, PORT, len(load_users()),
             "open" if OPEN_SIGNUP else "closed"), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
