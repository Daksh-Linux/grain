// Minimal LibRaw -> WebAssembly wrapper for grain.
//
// Exposes exactly the decode grain's server already does:
//     dcraw_emu -4 -o 1 -w [-h]
// i.e. 16-bit LINEAR data in sRGB primaries, camera white balance applied,
// auto-brighten off, optionally half-size. Nothing else - no resizing, no
// thumbnails, no metadata. The point is to measure the demosaic honestly.

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include "libraw/libraw.h"

#include <emscripten/emscripten.h>

namespace {
LibRaw *g_raw = nullptr;
libraw_processed_image_t *g_img = nullptr;
int g_err = 0;
}  // namespace

extern "C" {

// Emscripten owns the heap; the caller mallocs, copies the file in, calls this.
EMSCRIPTEN_KEEPALIVE
int grain_decode(uint8_t *buf, int len, int half) {
  if (g_img) { LibRaw::dcraw_clear_mem(g_img); g_img = nullptr; }
  if (g_raw) { delete g_raw; g_raw = nullptr; }

  g_raw = new LibRaw();

  // These four lines are the whole contract with the server-side behaviour.
  g_raw->imgdata.params.output_bps    = 16;   // -6
  g_raw->imgdata.params.no_auto_bright = 1;   // -W   (auto-bright would make the
                                              //       same scene render differently
                                              //       depending on its own histogram)
  g_raw->imgdata.params.gamm[0]       = 1.0;  // -g 1 1
  g_raw->imgdata.params.gamm[1]       = 1.0;  //   -> together with the above, "-4"
  g_raw->imgdata.params.output_color  = 1;    // -o 1, sRGB primaries
  g_raw->imgdata.params.use_camera_wb = 1;    // -w
  g_raw->imgdata.params.half_size     = half ? 1 : 0;   // -h

  g_err = g_raw->open_buffer(buf, (size_t)len);
  if (g_err != LIBRAW_SUCCESS) return g_err;

  g_err = g_raw->unpack();
  if (g_err != LIBRAW_SUCCESS) return g_err;

  g_err = g_raw->dcraw_process();
  if (g_err != LIBRAW_SUCCESS) return g_err;

  g_img = g_raw->dcraw_make_mem_image(&g_err);
  if (!g_img) return g_err ? g_err : -1;
  return 0;
}

EMSCRIPTEN_KEEPALIVE int grain_width()  { return g_img ? g_img->width  : 0; }
EMSCRIPTEN_KEEPALIVE int grain_height() { return g_img ? g_img->height : 0; }
EMSCRIPTEN_KEEPALIVE int grain_colors() { return g_img ? g_img->colors : 0; }
EMSCRIPTEN_KEEPALIVE int grain_bits()   { return g_img ? g_img->bits   : 0; }
EMSCRIPTEN_KEEPALIVE int grain_bytes()  { return g_img ? (int)g_img->data_size : 0; }

// Pointer into the wasm heap. The JS side reads it as a Uint16Array without
// copying, exactly as the browser reads the .lin.gz today.
EMSCRIPTEN_KEEPALIVE
uint8_t *grain_data() { return g_img ? g_img->data : nullptr; }

EMSCRIPTEN_KEEPALIVE
const char *grain_error() { return libraw_strerror(g_err); }

// Camera name, so the page can prove it really parsed the file rather than
// producing plausible-looking noise.
EMSCRIPTEN_KEEPALIVE
const char *grain_camera() {
  static char out[128];
  out[0] = 0;
  if (g_raw) {
    snprintf(out, sizeof(out), "%s %s",
             g_raw->imgdata.idata.make, g_raw->imgdata.idata.model);
  }
  return out;
}

namespace {
// Camera and lens names are maker strings, not trusted input; strip anything
// that would break out of the JSON rather than trusting them to behave.
void json_safe(char *dst, size_t n, const char *src) {
  size_t j = 0;
  for (size_t i = 0; src && src[i] && j + 1 < n; i++) {
    unsigned char c = (unsigned char)src[i];
    if (c >= 0x20 && c != '"' && c != '\\' && c < 0x7f) dst[j++] = (char)c;
  }
  dst[j] = 0;
}
}  // namespace

// A deliberately narrow set, matching what the server used to read: camera,
// lens, aperture, shutter, ISO, focal length, date. GPS is NOT included and
// must not be added - the site promises it is never read.
EMSCRIPTEN_KEEPALIVE
const char *grain_meta() {
  static char out[768];
  out[0] = 0;
  if (!g_raw) return out;
  char cam[160], lens[160], model[128], make[128];
  json_safe(make, sizeof(make), g_raw->imgdata.idata.make);
  json_safe(model, sizeof(model), g_raw->imgdata.idata.model);
  snprintf(cam, sizeof(cam), "%s %s", make, model);
  json_safe(lens, sizeof(lens), g_raw->imgdata.lens.Lens);

  const libraw_imgother_t &o = g_raw->imgdata.other;
  snprintf(out, sizeof(out),
           "{\"camera\":\"%s\",\"lens\":\"%s\",\"iso\":%.0f,\"shutter\":%.9g,"
           "\"aperture\":%.3g,\"focal\":%.4g,\"timestamp\":%lld}",
           cam, lens, (double)o.iso_speed, (double)o.shutter,
           (double)o.aperture, (double)o.focal_len,
           (long long)o.timestamp);
  return out;
}

EMSCRIPTEN_KEEPALIVE
void grain_release() {
  if (g_img) { LibRaw::dcraw_clear_mem(g_img); g_img = nullptr; }
  if (g_raw) { delete g_raw; g_raw = nullptr; }
}

}  // extern "C"
