# Grain photo workflows

Grain stores originals in the signed-in user's browser. Imports, masks, retouching, merges and exports run on the device. Sharing renders a separate edited file and opens the device's share chooser where supported. The fallback saves the file for attachment. A standalone gallery can also be saved and shared as an HTML file.

## Library

Open **Import** to add a photo or choose **Try the sample** in an empty library. The tool rail switches between Edit, Crop, Masks, Retouch, Looks and Organize. The filmstrip and Focus view let you change how much space the photo has. Under **Library**, Browse holds search and filters, Projects contains multi-photo output, and Device holds backups and offline settings.

Use **Organize** on a photo to set its rating, pick or reject flag, colour label, albums and keywords. Use **Library** to combine those fields into a filter, save a search, sort the results or open the thumbnail grid. Search accepts plain words and fields such as `camera:nikon`, `lens:50`, `type:raw` and `tag:coast`. The grid loads visible rows. The filmstrip pages large libraries.

Use **Looks** to save a named version of a photo. Restoring a version is undoable. Library backups include versions, photo metadata and masks. Named searches, device presets and offline permission belong to the local account and browser.

**Photo map** lets you enter a place and coordinates or place a pin manually on an offline world map. Coordinates are included in the photo's library backup.

When a browser offers the folder picker, **Watch a camera folder** imports new files from a directory chosen by the user. Existing files are skipped when watching starts. The folder can receive files from separate camera software. Watching ends on sign-out, tab closure or **Stop watching folder**.

## Develop

- Light, white balance, a composite curve and separate red, green and blue point curves.
- Eight-band HSL, three-way tonal colour grading and 18 Grain-authored starting looks. Each look changes its named adjustments in a single undo step.
- Open **Masks** and paint directly on the photo with a mouse, pen or touch. Select **Erase** to subtract from a brush mask. Adjust the radius, feather and strength of the next stroke or select a saved stroke to edit it. Drag a linear gradient or a radial ellipse on the photo. The overlay shows the selected area while editing. Local exposure and saturation follow the source pixels through crop, rotation and export.
- Drag across tones or colors on the photo to sample a **Luminance range** or **Hue range**. Start a **Connected color** drag inside the area to select and drag across the shades to include. Drag a box for **Sky**, **People** or **Background around people**. A people box selects detected people that overlap it. Touching silhouettes can form a single selection.
- For any existing mask, choose **Paint into mask** or **Erase from mask** to refine its coverage directly on the photo. Choose **Pan and zoom** to move the photo. Reopening a photo with Brush selected resumes its latest brush mask or starts a new one on the first stroke.
- Each brush mask stores up to 96 editable strokes. Grain samples brush coverage at a maximum long edge of 2,048 pixels. A full-size export retains the original photo detail, with brush edges interpolated from that coverage.
- The person model runs on the device and downloads its runtime and weights on first use. Fine boundaries depend on the mask resolution. Sky selection uses color and connectedness. **Selection options** retains the whole-sky estimate and the connected-color tolerance control.
- Painted exposure and saturation, source-based clone and heal strokes, and a nearby-texture patch repair that saves a derived copy.
- RAW input uses LibRaw's camera color conversion to linear sRGB. Embedded DNG matrices and LibRaw camera calibrations influence this conversion. **Optics → Lens calibration** matches camera, lens and focal length to measurements from Lensfun. A match corrects distortion and, when measured, lateral chromatic aberration. New RAW imports request a match automatically. For an existing edit or an already-rendered file, select **Match photo metadata** or **Choose calibration**. An ambiguous or unsupported combination receives no automatic lens correction. [Lensfun data, attribution and licence](vendor/lensfun/NOTICE.txt)
- Manual lens distortion, red/blue channel alignment, horizontal and vertical perspective, luminance and colour noise reduction.
- Fit, zoom, pan, crop, rotate, flip and straighten. Before view, undo, versions, restore and export use the same photo edit record.

## Comparison and output

Use **Library** for two-photo comparison, bracket merge, filtered slideshows, print contact sheets, photo books, a self-contained web gallery, and batch ZIP export. Bracket merge combines two to five same-size original exposures of a static scene. After previewing the relative exposures, choose **Save original-size HDR** for a scene-linear Radiance RGBE file. Optional translation alignment refines the shift against the originals and crops to their common overlap. The tone-mapped library PNG and preview-size HDR use the selected preview size. Moving subjects, changes in focus and camera rotation can affect the result.

Single-file export and sharing support JPEG, PNG and browser-supported WebP. Choose original or working pixels, a maximum long edge, compression quality and optional watermark text. Batch and sharing use the same rendered pixels and output settings. Printing and book output use the device's print and PDF facilities.

**Stitch panorama** aligns two to six edited frames on-device. Choose planar or cylindrical projection, check the overlap and adjust offsets in output pixels. **Original resolution** uses preview images for alignment and renders the final PNG from the edited originals in horizontal bands. Download the PNG or add it to the library. Smaller per-frame sizes are also available. Each individual frame must fit the device's decoder and editing resources. Original-size merges use temporary local storage, released when the job finishes or is cancelled.

## Reference scope and remaining work

The feature references are Lightroom desktop, Lightroom Classic and ArtCraft LightCraft. Public descriptions inform the intended workflows. Grain's implementation, interface, looks and copy are authored for Grain. The existing LibRaw decoder and distributed on-device inference dependencies retain their attribution and licences. [Adobe Lightroom desktop guide](https://helpx.adobe.com/lightroom-cc/user-guide.html) · [Adobe Lightroom Classic guide](https://helpx.adobe.com/lightroom-classic/user-guide.html) · [ArtCraft LightCraft](https://getartcraft.com/apps/lightcraft) · [Third-party notices](THIRD-PARTY.md)

Open work includes calibrated wide-gamut/HDR display and print proofing, advanced AI reconstruction and upscaling, video editing, native catalog interchange, and physical camera, printer and display compatibility testing. Direct USB capture is deferred. Sharing uses files rendered on the device.

## Verification

Run the JavaScript suites with Node on the files matching `tests/*.js`. Set `GRAIN_CANVAS_MODULE` to a local installation of `@napi-rs/canvas` for native pixel comparisons. For the end-to-end test, run `node tests/browser_workflows.cjs` with Playwright, Chromium and `@napi-rs/canvas` available. The test opens a disposable browser library on loopback. Optional environment variables are `GRAIN_TEST_BROWSER` for a Chromium executable, `GRAIN_TEST_WASM` for the matching LibRaw binary, and `GRAIN_TEST_PORTRAIT` for a local portrait fixture that exercises inference and multi-photo output. The DNG fixture is generated from a sensor ramp.

Run the browser suite a second time with `GRAIN_TEST_LARGE_EXPORTS=1` to exercise full-size HDR and a 17-megapixel panorama. The test checks single-pixel detail in the downloaded PNG.

Run with `GRAIN_TEST_MASK_DRAGS=1` to check a desktop brush drag on a reopened photo, explicit panning, each mask selection gesture, and exported refinements. Supply `GRAIN_TEST_PORTRAIT` to exercise separate people and background selection boxes with the real model.
