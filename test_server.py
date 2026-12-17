"""Backend regressions; disposable stores and in-memory sockets only.

Run: python3 -m unittest -v test_server.py
Each test starts with an isolated local account store.
"""
import concurrent.futures
import contextlib
import http.client
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch


HERE = Path(__file__).resolve().parent
PASSWORD = "example-password"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class MemorySocket:
    def __init__(self, data, reader=io.BytesIO):
        self.input = reader(data)
        self.output = bytearray()
        self.timeouts = []

    def makefile(self, mode, *args):
        return self.input

    def sendall(self, data):
        self.output.extend(data)

    def settimeout(self, value):
        self.timeouts.append(value)


class TimeoutBody(io.BytesIO):
    def read1(self, size=-1):
        raise TimeoutError


class TrickleBody(io.BytesIO):
    def read1(self, size=-1):
        return super().read1(1)


def request(path, body=None, method="POST", origin="https://grain.test",
            host="grain.test", proto="https", headers=()):
    if isinstance(body, dict):
        body = json.dumps(body).encode()
    elif isinstance(body, str):
        body = body.encode()
    body = body or b""
    values = [("Host", host)]
    if proto is not None:
        values.append(("X-Forwarded-Proto", proto))
    if origin is not None:
        values.append(("Origin", origin))
    overridden = {name.lower() for name, _ in headers}
    if "content-length" not in overridden:
        values.append(("Content-Length", str(len(body))))
    if body and "content-type" not in overridden:
        values.append(("Content-Type", "application/json"))
    values.extend(headers)
    head = "%s %s HTTP/1.1\r\n" % (method, path)
    head += "".join("%s: %s\r\n" % value for value in values)
    return head.encode() + b"\r\n" + body


def responses(raw, head=False):
    stream = io.BytesIO(raw)
    replies = []
    while stream.tell() < len(raw):
        line = stream.readline().decode().strip()
        if not line.startswith("HTTP/1.1 "):
            raise AssertionError("unexpected response framing: " + line)
        status = int(line.split()[1])
        headers = http.client.parse_headers(stream)
        length = int(headers.get("Content-Length", "0"))
        body = b"" if head else stream.read(length)
        replies.append((status, headers, body))
    return replies


class BackendTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="grain-backend-test-")
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        with patch.dict(os.environ, {"GRAIN_DATA_DIR": str(root),
                                     "GRAIN_OPEN_SIGNUP": "1", "GRAIN_ALLOWED_HOSTS": "grain.test"}):
            self.grain = load_module("grain_test_server", HERE / "server.py")
        self.assertTrue(self.grain.create_user("reviewuser", PASSWORD))
        self.handler = type("QuietHandler", (self.grain.Handler,),
                            {"log_message": lambda *args: None})

    def exchange(self, raw, reader=io.BytesIO, address="127.0.0.1", head=False):
        sock = MemorySocket(raw, reader)
        self.handler(sock, (address, 12345), SimpleNamespace())
        return responses(bytes(sock.output), head), sock

    def call(self, path, body=None, **kwargs):
        replies, _ = self.exchange(request(path, body, **kwargs))
        self.assertEqual(len(replies), 1)
        return replies[0]

    def login(self):
        status, headers, body = self.call("/api/auth/login", {"username": "reviewuser", "password": PASSWORD})
        self.assertEqual(status, 200, body)
        cookies = headers.get_all("Set-Cookie")
        self.assertEqual(len(cookies), 1)
        self.assertTrue(cookies[0].startswith("grain_session="))
        return cookies[0].split(";", 1)[0]

    def test_local_login_persists_session_and_sets_secure_cookie(self):
        cookie = self.login()
        self.assertEqual(self.grain.session_user(cookie.split("=", 1)[1]), "reviewuser")
        self.assertTrue(Path(self.grain.SESSIONS_PATH).exists())
        status, headers, _ = self.call("/api/auth/login", {"username": "reviewuser", "password": PASSWORD})
        self.assertEqual(status, 200)
        for attribute in ("Secure", "HttpOnly", "SameSite=Lax"):
            self.assertIn(attribute, headers["Set-Cookie"])

    def test_cross_origin_login_and_logout_are_rejected(self):
        cookie = self.login()
        for path, body in (("/api/auth/login", {"username": "reviewuser", "password": PASSWORD}),
                           ("/api/auth/signup", {"username": "attacker", "password": PASSWORD}),
                           ("/api/auth/logout", {})):
            with self.subTest(path=path):
                status, _, _ = self.call(path, body, origin="https://evil.test", headers=(("Cookie", cookie),))
                self.assertEqual(status, 403)
        self.assertEqual(self.grain.session_user(cookie.split("=", 1)[1]), "reviewuser")

    def test_same_site_sibling_origin_is_rejected(self):
        status, _, _ = self.call("/api/auth/login", {}, origin="https://other.grain.test",
                                 headers=(("Sec-Fetch-Site", "same-site"),))
        self.assertEqual(status, 403)

    def test_missing_origin_requires_same_origin_fetch_metadata(self):
        data = {"username": "reviewuser", "password": PASSWORD}
        self.assertEqual(self.call("/api/auth/login", data, origin=None)[0], 403)
        self.assertEqual(self.call("/api/auth/login", data, origin=None,
                                  headers=(("Sec-Fetch-Site", "cross-site"),))[0], 403)
        self.assertEqual(self.call("/api/auth/login", data, origin=None,
                                  headers=(("Sec-Fetch-Site", "same-origin"),))[0], 200)

    def test_untrusted_host_and_protocol_are_rejected(self):
        self.assertEqual(self.call("/api/auth/login", {}, host="evil.test", origin="https://evil.test")[0], 403)
        self.assertEqual(self.call("/api/auth/login", {}, proto="https,http")[0], 400)
        self.assertEqual(self.call("/api/auth/login", {},
                                  headers=(("X-Forwarded-Proto", "https"),))[0], 400)

    def test_non_loopback_cannot_spoof_forwarded_https(self):
        raw = request("/api/auth/login", {"username": "reviewuser", "password": PASSWORD})
        replies, _ = self.exchange(raw, address="192.0.2.1")
        self.assertEqual(replies[0][0], 403)

    def test_text_plain_form_login_is_rejected(self):
        form = '{"username":"reviewuser","password":"example-password","ignored":"="}\r\n'
        status, headers, _ = self.call("/api/auth/login", form,
                                       headers=(("Content-Type", "text/plain"),))
        self.assertEqual(status, 415)
        self.assertEqual(headers["Connection"], "close")
        self.assertIsNone(headers.get("Set-Cookie"))

    def test_json_body_and_credentials_are_validated(self):
        for body in (b"[]", b"1", b"null", b'"text"', b"{", b"\xff",
                     b'{"username":12,"password":"example-password"}',
                     b'{"username":"reviewuser","password":null}',
                     b'{"username":"reviewuser","password":"\\ud800"}'):
            with self.subTest(body=body):
                self.assertEqual(self.call("/api/auth/login", body)[0], 400)
        self.assertEqual(self.call("/api/auth/login")[0], 400)
        self.assertEqual(self.call("/api/auth/login", {"password": "x" * 1025})[0], 400)

    def test_invalid_content_lengths_and_transfer_encoding_close(self):
        cases = (("Content-Length", "-1"), ("Content-Length", "nope"),
                 ("Content-Length", "1, 1"), ("Transfer-Encoding", "chunked"))
        for header in cases:
            with self.subTest(header=header):
                status, values, _ = self.call("/api/auth/login", b"{}", headers=(header,))
                self.assertEqual(status, 400)
                self.assertEqual(values["Connection"], "close")
        status, values, _ = self.call("/api/auth/login", b"{}",
                                     headers=(("Content-Length", "2"), ("Content-Length", "2")))
        self.assertEqual(status, 400)
        self.assertEqual(values["Connection"], "close")
        for length in ("65537", "9" * 5000):
            status, values, _ = self.call("/api/auth/login", b"{}", headers=(("Content-Length", length),))
            self.assertEqual(status, 413)
            self.assertEqual(values["Connection"], "close")
        self.assertEqual(self.call("/api/auth/login", headers=(("Content-Length", "0" * 5000),))[0], 400)

    def test_truncated_and_stalled_bodies_close_cleanly(self):
        status, headers, _ = self.call("/api/auth/login", b"{", headers=(("Content-Length", "2"),))
        self.assertEqual(status, 400)
        self.assertEqual(headers["Connection"], "close")
        replies, sock = self.exchange(request("/api/auth/login", b"{}"), reader=TimeoutBody)
        self.assertEqual(replies[0][0], 408)
        self.assertEqual(replies[0][1]["Connection"], "close")
        self.assertEqual(sock.timeouts[0], self.grain.REQUEST_TIMEOUT)
        self.assertEqual(sock.timeouts[-1], self.grain.REQUEST_TIMEOUT)

    def test_body_deadline_also_stops_slow_trickle(self):
        with patch.object(self.grain.time, "monotonic", side_effect=(0, 1, 12)):
            replies, _ = self.exchange(request("/api/auth/login", b"{}"), reader=TrickleBody)
        self.assertEqual(replies[0][0], 408)
        self.assertEqual(replies[0][1]["Connection"], "close")

    def test_logout_consumes_json_before_next_keepalive_request(self):
        cookie = self.login()
        raw = request("/api/auth/logout", {}, headers=(("Cookie", cookie),))
        raw += request("/api/session", method="GET", origin=None)
        replies, _ = self.exchange(raw)
        self.assertEqual([reply[0] for reply in replies], [200, 200])
        self.assertFalse(json.loads(replies[1][2])["authed"])
        self.assertIsNone(self.grain.session_user(cookie.split("=", 1)[1]))
        self.assertTrue(Path(self.grain.SESSIONS_PATH).exists())

    def test_bodyless_browser_logout_with_fetch_metadata_works(self):
        cookie = self.login()
        status, _, _ = self.call("/api/auth/logout", origin=None,
                                 headers=(("Sec-Fetch-Site", "same-origin"), ("Cookie", cookie)))
        self.assertEqual(status, 200)
        self.assertIsNone(self.grain.session_user(cookie.split("=", 1)[1]))

    def test_get_bodies_are_rejected_and_connection_closed(self):
        raw = request("/healthz", b"{}", method="GET", origin=None)
        raw += request("/api/session", method="GET", origin=None)
        replies, _ = self.exchange(raw)
        self.assertEqual(len(replies), 1)
        self.assertEqual(replies[0][0], 400)
        self.assertEqual(replies[0][1]["Connection"], "close")

    def test_authenticated_identity_is_reset_on_keepalive(self):
        cookie = self.login()
        raw = request("/api/session", method="GET", origin=None, headers=(("Cookie", cookie),))
        raw += request("/api/session", method="GET", origin=None)
        replies, _ = self.exchange(raw)
        self.assertEqual([json.loads(reply[2])["authed"] for reply in replies], [True, False])

    def test_wrong_cookie_name_cannot_authorize_session(self):
        token = self.grain.new_session("reviewuser")
        status, _, body = self.call("/api/session", method="GET", origin=None,
                                    headers=(("Cookie", "other_session=" + token),))
        self.assertEqual(status, 200)
        self.assertFalse(json.loads(body)["authed"])

    def test_duplicate_and_invalid_signups_consume_attempt_budget(self):
        duplicate = {"username": "reviewuser", "password": PASSWORD}
        self.assertEqual([self.call("/api/auth/signup", duplicate)[0] for _ in range(8)],
                         [409] * 5 + [429] * 3)
        self.assertEqual(len(self.grain._signups["127.0.0.1"]), 5)
        self.grain._signups.clear()
        self.assertEqual([self.call("/api/auth/signup", b"[]")[0] for _ in range(6)], [400] * 5 + [429])

    def test_concurrent_signup_requests_enforce_cap(self):
        gate = threading.Barrier(12)
        def signup(index):
            gate.wait()
            return self.call("/api/auth/signup", {"username": "parallel%02d" % index,
                                                   "password": PASSWORD})[0]
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            statuses = list(pool.map(signup, range(12)))
        self.assertEqual(statuses.count(200), 5)
        self.assertEqual(statuses.count(429), 7)
        self.assertEqual(len(self.grain._signups["127.0.0.1"]), 5)
        self.assertTrue(Path(self.grain.SESSIONS_PATH).exists())

    def test_signup_budget_expires_and_table_is_bounded(self):
        with patch.object(self.grain.time, "monotonic", return_value=100):
            for _ in range(5):
                self.assertTrue(self.grain.reserve_signup_attempt("one"))
            self.assertFalse(self.grain.reserve_signup_attempt("one"))
        with patch.object(self.grain.time, "monotonic", return_value=3701):
            self.assertTrue(self.grain.reserve_signup_attempt("one"))
        self.grain._signups.clear()
        with patch.object(self.grain, "SIGNUP_IP_LIMIT", 2):
            self.assertTrue(self.grain.reserve_signup_attempt("one"))
            self.assertTrue(self.grain.reserve_signup_attempt("two"))
            self.assertFalse(self.grain.reserve_signup_attempt("three"))
            self.grain._signups["one"] = [0]
            with patch.object(self.grain.time, "monotonic", return_value=3701):
                self.assertTrue(self.grain.reserve_signup_attempt("three"))

    def test_closed_signup_does_not_create_users(self):
        self.grain.OPEN_SIGNUP = False
        before = self.grain.load_users()
        status, _, _ = self.call("/api/auth/signup", {"username": "visitor", "password": PASSWORD})
        self.assertEqual(status, 403)
        self.assertEqual(before, self.grain.load_users())

    def test_session_issuance_and_revocation_are_synchronized(self):
        self.grain.create_user("legacyuser", PASSWORD)
        with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
            tokens = list(pool.map(self.grain.new_session, ["legacyuser"] * 16))
        self.assertEqual(len(self.grain.sessions()), 16)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(self.grain.drop_session, tokens[:8]))
        self.assertEqual(len(self.grain.sessions()), 8)
        self.assertTrue(all(self.grain.session_user(token) == "legacyuser" for token in tokens[8:]))
        self.assertTrue(all(self.grain.session_user(token) is None for token in tokens[:8]))
        self.grain.write_atomic(self.grain.SESSIONS_PATH, b"{}", 0o600)
        self.assertIsNone(self.grain.session_user(tokens[8]))

    def test_head_has_get_headers_and_no_body(self):
        for path in ("/healthz", "/api/session", "/editor.js"):
            with self.subTest(path=path):
                get = self.call(path, method="GET", origin=None)
                replies, _ = self.exchange(request(path, method="HEAD", origin=None), head=True)
                self.assertEqual(replies[0][0], get[0])
                self.assertEqual(replies[0][1]["Content-Length"], get[1]["Content-Length"])
                self.assertEqual(replies[0][2], b"")

    def test_storage_failures_return_503(self):
        with patch.object(self.grain, "check_user_password", side_effect=sqlite3.OperationalError("unavailable")):
            status, headers, _ = self.call("/api/auth/login", {"username": "reviewuser", "password": PASSWORD})
        self.assertEqual(status, 503)
        self.assertEqual(headers["Connection"], "close")
        with patch.object(self.grain, "session_user", side_effect=OSError("unavailable")):
            self.assertEqual(self.call("/api/session", method="GET", origin=None)[0], 503)


if __name__ == "__main__":
    unittest.main()
