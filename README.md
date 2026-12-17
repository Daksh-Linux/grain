<p align="center"><img src="icons/192.png" width="76" alt="Grain app icon"></p>
<h1 align="center">Grain</h1>
<p align="center"><strong>A darkroom in your browser. Your originals stay on your device.</strong></p>
<p align="center"><a href="#try-it">Try it</a> &nbsp;·&nbsp; <a href="#run-locally">Run locally</a> &nbsp;·&nbsp; <a href="#your-data">Your data</a> &nbsp;·&nbsp; <a href="LICENSE">MIT</a></p>

![The Grain editor with the valley photograph, histogram, light controls and masking tools](docs/editor.png)

*Oconaluftee Valley at sunrise, photographed by Thom McManus for Great Smoky Mountains National Park. The sample is included.*

Open a RAW file, paint light back into a hillside and export a finished JPEG. Grain keeps the original and the adjustments separate, so you can come back tomorrow and change the edit.

## Try it

1. Choose **Try the sample** to open the valley photograph.
2. Raise **Shadows** to bring out the trees. Pull **Highlights** down to keep the sky soft.
3. Open **Masks** and brush across the foreground to limit the next change to the hillside.
4. Press **Hold for original**, let go to compare, then choose **Export**.

| If you want to | Start here |
|---|---|
| Fix color without shifting every hue | Color mixer and tone curve |
| Isolate a person or a patch of sky | People selection, brush and range masks |
| Compare several versions | Filmstrip and library |
| Correct a lens or straighten a horizon | Optics and crop |

## Run locally

Use Python 3.12 or newer. From a terminal on macOS or Linux, run

```sh
git clone https://github.com/Daksh-Linux/grain.git
cd grain
GRAIN_OPEN_SIGNUP=1 python3 server.py
```

Open [127.0.0.1 on port 8772](http://127.0.0.1:8772/). Create an account in a modern browser with WebGL 2. For subsequent runs, use `python3 server.py` without the signup flag to close registration.

## Your data

The server handles local accounts and sessions. Browser storage holds photos and edits. Export work you want to keep before clearing site data. RAW decoding uses the included WebAssembly build. The optional People mask loads its model from this installation. Camera and browser support varies.

## Checks

```sh
python3 -m unittest test_server
node --test tests/*.js
```

For the optional pixel checks, install `@napi-rs/canvas` locally. Set `GRAIN_TEST_PORTRAIT` to a test portrait you have permission to use. See [editor features](FEATURES.md), [decoder sources](third-party/README.txt) and [third-party notices](THIRD-PARTY.md).

## License

[MIT](LICENSE) covers the original application code. Third-party libraries, data, model weights and sample media retain their own [terms and attribution](THIRD-PARTY.md).
