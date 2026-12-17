# Third-party software in Grain

Grain uses a self-hosted LibRaw decoder in the browser. Python and Caddy serve
the application; Emscripten builds the decoder. Photo files are decoded and
edited locally. The frontend does not use a CDN, hosted font, analytics service
or third-party API.

## Sample photograph

`sample-landscape.jpg` is a resized copy of *Oconaluftee Valley Overlook
sunrise*, April 2018, by Thom McManus for Great Smoky Mountains National
Park. The park published the photograph with the Public Domain Mark.
Grain resized the 6,000 × 4,000 original to 1,728 × 1,152 and encoded it as
a JPEG. [Great Smoky Mountains National Park photograph](https://www.flickr.com/photos/greatsmokymountainsnationalpark/40469146905/),
[public-domain record and original file](https://commons.wikimedia.org/wiki/File:Oconaluftee_Valley_Overlook_sunrise,_April_2018--Thom_McManus_(40469146905).jpg).

## People selection

The optional People mask also uses a self-hosted PP-HumanSeg model from OpenCV
Zoo (Apache 2.0) and ONNX Runtime Web 1.23.2 (MIT with upstream third-party
notices). The model and runtime run locally in a worker. Exact releases,
integrity hashes, and notice paths are recorded in [the selection model
notice](vendor/people/NOTICE.txt).

## Lens calibration measurements

Lens corrections use measurements from Lensfun v0.3.4 under CC BY-SA 3.0.
Grain distributes the adapted data on those terms. The original XML data,
licence, pinned source revision and modifications are linked in the
[calibration notice](vendor/lensfun/NOTICE.txt).

## LibRaw decoder

Grain requests a camera matrix and linear sRGB from the decoder. LibRaw can
use an embedded DNG matrix or look up coefficients for the identified camera.
The decoder's output already includes this conversion. The editor displays
the DNG matrix count when available. The decoder API does not report the
specific illuminant or matrix it selected for an individual image.
[LibRaw camera identification](https://github.com/LibRaw/LibRaw/blob/0.21.5/src/metadata/identify.cpp),
[LibRaw camera coefficients](https://github.com/LibRaw/LibRaw/blob/0.21.5/src/tables/colordata.cpp).

The documented decoder build uses **LibRaw 0.21.5**, available under a choice
of **LGPL 2.1 or CDDL 1.0**. The exact upstream tag carries the LibRaw LLC
copyright notice for 2008–2021 and additional contributor attributions. Preserve
the complete upstream notice, licence texts and applicable embedded source
notices. [Upstream COPYRIGHT](https://raw.githubusercontent.com/LibRaw/LibRaw/0.21.5/COPYRIGHT),
[LGPL text](https://raw.githubusercontent.com/LibRaw/LibRaw/0.21.5/LICENSE.LGPL),
[CDDL text](https://raw.githubusercontent.com/LibRaw/LibRaw/0.21.5/LICENSE.CDDL).

Grain delivers `libraw.js` and `libraw.wasm` to users' browsers. This document
does not claim that website delivery is exempt from licence conditions. The
LGPL text describes object-code downloads with corresponding source access,
and materials for modifying/relinking a library in a combined executable.
The CDDL text describes source availability and notices for executable
distribution or making available. Record the selected licence and supply the
applicable recipient-facing notices and source/build materials for that choice.

The [source and build archive](third-party/grain-libraw-0.21.5-source.tar.gz)
contains the matching LibRaw 0.21.5 sources, wrapper, build instructions, a
portable build script and upstream notices. Use Emscripten 6.0.9 to build or
relink the decoder. See the [download guide](third-party/README.txt),
[checksums](third-party/SHA256SUMS.txt) and
[build manifest](third-party/BUILD-MANIFEST.json). The packaged JavaScript
and WebAssembly have been checked against that manifest. A fresh rebuild
may produce different bytes.

LibRaw runs in WebAssembly on the device. The decoder loads lazily when a RAW
file is opened; the optional “Prepare RAW for offline” action downloads it in
advance. This build omits libjpeg, lcms and jasper; lossy-JPEG DNG support is
therefore unavailable. RAW compatibility and memory use still vary by camera
and browser.

## Other software

| Software | Licence | Role |
|---|---|---|
| Python | PSF | Standard-library web server |
| Caddy | Apache 2.0 | HTTPS and reverse proxy |
| Emscripten | MIT / NCSA | Decoder compilation toolchain; generated runtime glue |
| Ubuntu | Various package licences | Server operating system |

Confirm installed versions and notices when preparing a release; the versions
of server packages and the build toolchain can change independently of Grain.
The browser also supplies WebGL2, IndexedDB, Canvas2D and `createImageBitmap`.
JPEG/PNG decoding uses those platform APIs. Grain's shaders and UI are served
as separate, unbundled first-party files in this repository.
