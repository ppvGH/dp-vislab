# dp-vislab web demo

The [live demo](https://ppvgh.github.io/dp-vislab/) opens a saved first-flip
map. Its trajectories use the C++ simulator compiled to WebAssembly.

Choose a grid size and select **Generate with WebGPU** to compute a new map
in the browser. The whole grid advances on the same simulated clock. Cells
are white while they are waiting for a flip. Each cell takes its time color
when an arm rotates through 360° without reversing. Cells still waiting at
the end turn gray. Click a colored cell to animate it during generation, or
select **Saved map** to switch back.

WebGPU uses the same fixed-step RK4 model and flip definition as the saved
map. The WGSL shader uses 32-bit floating-point arithmetic, so times can
differ from the double-precision CPU map. For a live WebGPU map, the selected
trajectory is computed by the same shader. WebGPU requires a compatible
browser and graphics adapter and a secure context such as GitHub Pages or a
local loopback address. The saved map and its WebAssembly trajectories are
available without WebGPU.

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

## Test WebGPU

Run the development server from the repository root.

```console
npm --prefix web run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Open the [WebGPU integration test](http://127.0.0.1:5173/dp-vislab/tests/webgpu.html)
in a WebGPU-capable browser. The page reports `PASS` when the browser
advances the grid progressively, detects both known flip regressions, and
reproduces each flip in the selected trajectory. The test only needs npm
dependencies and WebGPU. It can run before building WebAssembly.

## Regenerate the saved map

The site reads `web/public/first-turn-map.json`. With the current version of
`dp-vislab` installed and your Python environment activated, run the following
command from the repository root.

```console
dp-vislab map --output web/public/first-turn-map.json
```

Commit the updated JSON when publishing a new saved map.

## Deploy to GitHub Pages

In the repository's **Actions** tab, open **Deploy web demo**, select **Run
workflow**, and choose `main`. The workflow builds the WebAssembly module and
the site, then publishes `web/dist` to GitHub Pages.
