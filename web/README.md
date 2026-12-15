# dp-vislab web demo

The [live demo](https://ppvgh.github.io/dp-vislab/) opens a saved first-flip
map. Its trajectories use the C++ simulator compiled to WebAssembly.

Choose a grid size and time step, then select **Generate with WebGPU** to
compute a new map in the browser. The whole grid advances on the same simulated clock. Cells
are white while they are waiting for a flip. Each cell takes its time color
when either arm crosses the upward vertical. Cells still waiting at
the end turn gray. Map generation stops integrating each cell at its first
flip. Click a colored cell during generation or any cell on a finished map
to animate that pendulum through the full simulated interval. The pendulum
changes from blue to orange when it first flips. Select **Saved map** to
switch back. **Stop generation** keeps the recorded flips visible and marks
the remaining cells as pending. Start a new run to discard that map.

WebGPU uses the same fixed-step RK4 model and flip definition as the saved
map. The shader and live trajectories use float32. [WGSL floating-point
types](https://www.w3.org/TR/WGSL/#floating-point-types) do not include
float64. Saved maps can be generated in float32 or float64 and use that
precision for WebAssembly playback. Rounding can move a crossing time
across backends even when the precision and integration step match.

WebGPU requires a compatible browser and GPU in a secure context such as
GitHub Pages or a local loopback address. Saved maps and their WebAssembly
trajectories are available without WebGPU.

The purple-to-yellow legend shows first-flip time. The color scale gives
more space to early flips, where many of the crossings occur. Gray means
no flip by the selected horizon.

## Compare pendulums

Click a map cell to play one pendulum, or drag a rectangle in **Select**
mode. Choose up to nine pendulums using the **Pendulums** menu before
dragging. The demo samples distinct displayed cells across the region.
The animations share one clock, with **Pause** and **Restart** controls.
Each card shows its initial angles and the time of its first flip.

Use **Zoom in**, **Zoom out**, and **Reset zoom** to change the view.
When zoomed in, switch to **Pan** and drag the map or focus it and use the
arrow keys. On saved maps, panning loads the tiles needed at the current
level.

## Choose a GPU on Windows

The live demo shows the WebGPU adapter as reported by the browser. The
browser may show a vendor and architecture in place of the GPU model. The
demo requests high performance and the browser chooses the adapter.

To use the dedicated GPU when Windows selects the integrated one, open
**Settings → System → Display → Graphics**. Under **Custom options for
apps**, select the browser you use for the live demo or add it as a
**Desktop app**. Choose **Options → High performance**, check that Windows
lists the dedicated GPU, and save. Fully restart that browser, reopen the
demo, and check its WebGPU adapter label.
[Windows graphics preferences](https://support.microsoft.com/en-us/windows/hardware/display-graphics/optimizations-for-windowed-games-in-windows-11)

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
advances the grid progressively, detects known upward crossings, and
reproduces each flip in the selected trajectory while continuing to the
end of the simulation. The test also exercises all three time steps and
both saved tile sample widths, region sampling, and pan bounds. It only needs npm
dependencies and WebGPU. It can run before building WebAssembly.

## Generate and explore the saved high-resolution map

The duration slider selects 10–70 seconds. For a live WebGPU map it sets the
integration horizon. The time-step menu offers 0.1 s (fast), 0.01 s
(default), and 0.001 s (fine). Its selection applies to the next live run.
The map label shows the step and precision of the displayed data. For a
saved map, the duration slider filters the stored flip times up to the
horizon used when that map was generated.

The grid menu offers 96 × 96 for a quick test and 512, 1,024, 2,048, and
4,096 cells per side for live generation. Live availability depends on the
graphics adapter's buffer limits. The preview of a grid above 512 cells per
side displays representative cells while computing. The GPU advances in
bounded dispatches and sends back only the samples needed for each preview.
The completed map includes every cell, so zooming reveals additional data.
Select a cell and use **Zoom in** to center on it. Use **Zoom out** or
**Reset zoom** to return to a wider view. The same controls work on the
saved JSON snapshot and on the tile pyramid.

The saved **8,192 × 8,192** map opens at native grid spacing on a region
near a first-flip boundary. Beside it, the 4K sampling level of the same
saved map shows the same angle range with half as many samples per axis.
Both views use the same time filter and colors. Use **Pan** or **Zoom in**
on the 8K view to explore the region in both panels. Select **Full map** for
the 1,024 × 1,024 overview of the domain. From there, **Native detail** returns
to the original grid spacing around the selected point or the center.

From a Python environment with dp-vislab built with CUDA, generate a
70-second dataset from the repository root.

```console
dp-vislab map --backend cuda --precision float32 --dt 0.01 --size 8192 --seconds 70 --tiles web/public/flip-tiles-upright
```

The exporter reports progress and estimated remaining time for either CPU
or CUDA. Use a new destination directory. The manifest stores the step,
precision, and bytes per sample. A 70-second run at 0.001 s uses 32-bit
sample indices to preserve flips after step 65,535. The viewer also reads
existing version-2 tiles as float64 maps with 16-bit indices. The index
width stores the flip sample. The precision setting controls the RK4
arithmetic. The viewer loads the tiles that cover the visible area. Click
a cell and use **Zoom in** to center the view on it. Use **Zoom out** to
return to a wider area.

In preview, compare the opening 8K and 4K views, pan to another area, and
check **Full map**. Then adjust the slider and generate a smaller live grid. When deploying the
high-resolution dataset, include the generated `web/public/flip-tiles-upright`
directory in the commit. The website can use the small saved JSON snapshot
if the tiled dataset is absent. Regenerate any dataset built using the
full-revolution criterion before publishing it as an upright-crossing map.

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
