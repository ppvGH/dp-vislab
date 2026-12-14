# dp-vislab web demo

The [live demo](https://ppvgh.github.io/dp-vislab/) displays a precomputed
first-flip map. When you select a cell, the browser computes its trajectory
using the C++ simulator compiled to WebAssembly. GitHub Pages serves the
demo as a static site.

## Build and preview locally

Use Node.js 24 and Emscripten SDK 7.0.5. Activate the SDK in the terminal you
will use for the build and run `em++ --version` to check that the compiler
is available. On Windows, make sure `python --version` works in the terminal
before installing the SDK.

From the repository root, run these commands.

```console
npm --prefix web ci
npm --prefix web run build
npm --prefix web run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

Open the [local preview](http://127.0.0.1:4173/dp-vislab/). The build output
is in `web/dist`.

## Regenerate the map

The site reads `web/public/first-turn-map.json`. With the current version of
`dp-vislab` installed and your Python environment activated, run the following
command from the repository root.

```console
dp-vislab map --output web/public/first-turn-map.json
```

Commit the updated JSON when publishing a new map.

## Deploy to GitHub Pages

In the repository's **Actions** tab, open **Deploy web demo**, select **Run
workflow**, and choose `main`. The workflow builds the WebAssembly module and
the site, then publishes `web/dist` to GitHub Pages.