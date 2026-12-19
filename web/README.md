# dp-vislab web demo

The demo opens a saved first-flip map. Saved-map selections and exact starting
angles, including those in the Single demo, use the C++ simulator compiled to
WebAssembly. Selections from a generated map use WebGPU.
[Live demo](https://ppvgh.github.io/dp-vislab/)

Open **Generate new map**, choose **Grid size**, **Time step (s)**,
**Simulation time**, and **Model**, then select **Estimate time**. Review the
estimate and select **Start generation** when ready. The window shows progress and the estimated
time remaining, with **Pause**, **Resume**, and **Stop** controls. It closes
when the run completes. **Select map → Generated maps** lists the three most
recent completed maps in the current page session, with their models.
You can switch tabs or minimize the browser while generation runs. Keep the
demo tab open to retain the run and its result.

During the animated preview, cells are white while waiting for a flip. Each
cell takes its time color when either arm crosses the upward vertical. Cells
still waiting at the end turn gray. Map generation stops integrating each cell
at its first flip. Open an animation page to replay trajectories through the
full simulated interval. Choose the 8K map under **Select map → Saved maps**
to switch back. **Stop** leaves the current preview visible. If the run stops
during native refinement, the completed preview remains available and native
cell selection requires a completed map.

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

## Animate pendulums

On **Time to first flip**, open **Animations** and choose a mode.

- **Single pendulum animation** accepts a map cell or two initial angles
  in degrees or radians. Switching units converts any values already entered.
  The confirmation and axes show degrees. Confirm to zoom into the grid. After the map
  darkens, press Enter or select **Play**.
  A white trail follows the tip of the second arm, and the pendulum has an
  outline to keep its first-flip color visible against the map.
- **Multiple pendulums animation** zooms into a 212 × 212 native view around
  a chosen point. Position the 108 × 108 square and click to prepare
  its 26 × 26 sample. The second zoom centers the square within a view up
  to 140 × 140 cells. The pivots align with cells four positions
  apart in both directions and the outline leaves a two-cell margin
  around the sampling area. On smaller maps or at closer zoom, the selection
  shrinks to keep a regular grid. The arrow keys move the square and Enter
  selects it. The pendulums hold their initial positions during the fade.
  When the sidebar prompts you to start, press Enter or select **Play**.

Both modes have a **Demo** card below **How to play**. Select **Watch demo**
to zoom, dim the map, and start playback automatically.

- **Single** starts at θ₁ = 120° and θ₂ = 50°. The four-second white trail
  shows both loops traced by the tip of the second arm in the opening seconds.
- **Multiple** centers the selection on the stability island near
  θ₁ = 101.05° and θ₂ = 115.11°.

In both modes, the map dims over two seconds and remains visible beneath
the animation. A pendulum starts white and takes its
heatmap color at its first flip. For manually entered angles, the color
comes from the same time scale. **Pause** holds the current frame.
**Stop** returns to the start, **Restart** plays from the start, and the
playback slider seeks directly to a frame. The right sidebar has **Simulation time**
in all three views. It changes the map's time filter and prepares the same
selection again if playback is open.

The map axes show initial angles in degrees and follow zoom and pan.
Scroll over the map to zoom around the pointer, or use **Zoom in**,
**Zoom out**, and **Reset zoom**. When zoomed in, hold the right mouse button
and drag, switch to **Pan** for left-button dragging, or focus the map and
use the arrow keys. On saved maps, panning reuses the loaded native grid.

## Choose a GPU on Windows

**Generate new map → GPU detected** shows the WebGPU adapter reported by the browser.
Select **?** for the Windows setup guide. The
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

## Test the web demo

Start the development server from the repository root after installing the
web dependencies.

```console
npm --prefix web run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

### Test WebGPU

Build the WebAssembly module before running the browser suites. With the
Emscripten SDK active, run `npm --prefix web run build:wasm` from the repository root.

Use a WebGPU-capable browser to check progressive map generation, known first
flips, agreement between single and batched trajectories, and the final frame
at each time-step preset. The suite compares repeated time estimates to an
actual run and checks that 8K preview samples match the native cells from
striped generation. It also checks saved tiles and compares the flip time and
short trajectories for parameterized models across WebGPU and WebAssembly.
[Open the WebGPU integration test](http://127.0.0.1:5173/dp-vislab/tests/webgpu.html)

### Test WebAssembly and playback

The animation test runs in a browser with WebAssembly and Web Workers. It
compares worker playback with single trajectories in float32 and float64,
including the final frame when integration ends between regular playback frames.
It also checks cancellation, the two-second fade, the Enter gate, pausing,
seeking, restart, the first-flip color change, radian entry, and demo autoplay.
With WebGPU available, it also checks model validation, selection among the
three most recent generated maps, and manual playback with the active model.
It checks that a run completes when the demo becomes hidden and stops
receiving paint callbacks.
Both browser pages report `PASS` or `FAIL`.
[Open the animation integration test](http://127.0.0.1:5173/dp-vislab/tests/animation.html)

### Check the full animation flows

1. Open the map and check that **Simulation time** starts at 70 s.
2. Open **Single pendulum animation** and use a map cell or enter two angles.
   Confirm the selection and check the white trail and the outlined first-flip color.
3. Open **Multiple pendulums animation**. The first click opens the
   212 × 212 native view. The second selects the 108 × 108 square. Check the
   140 × 140 playback view, the 676 evenly spaced pendulums, and the margin
   around them. Wait for the sidebar prompt, then press Enter.
4. Change **Simulation time** in either animation and check that playback uses the
   new interval for the same selection. Use the playback slider to inspect
   an instant within that interval.
5. In both modes, select **Watch demo**. Check that the view zooms to the
   preset and playback starts after the fade. Use **Choose another pendulum**
   or **Choose another region** to return to manual selection.

### Check models and 8K generation

1. In **Generate new map**, choose **Uniform rods**, a 96 × 96 grid,
   10 s of simulation, and a 0.01 s time step.
2. Select **Customize**. Set rod 1 to a length of 1.5 m, a point mass of
   1.2 kg, and a position of 50% from its pivot. Set rod 2 to a length
   of 0.75 m. Keep both uniform rod masses at 1 kg.
3. Use **Estimate time** and **Start generation**. After completion, open
   **Info → Model** and check for **Custom** and the 50% point mass position.
   Switch to the saved **Point masses** map and reopen the custom map under
   **Select map → Generated maps**. The physical parameters should follow
   the active map.
4. In **Single pendulum animation**, select **Radians** and enter
   `1.5707963267948966` and `-0.7853981633974483`. **Use angles** should show
   90.00° and −45.00° in the confirmation. Playback uses the active model.
5. To check the large-grid path, repeat generation at 8,192 × 8,192 with
   the same model, step, and duration. Wait for **Computing native detail…**
   to finish, then check **Info → Current map** for the grid size and use
   **Native detail** to zoom to the computed cells.

## Generate and explore the saved high-resolution map

The **Simulation time** slider in **Generate new map** sets the integration horizon
for a new WebGPU map. The sidebar slider filters the displayed map up to its
available horizon. Both sliders run from 10 to 70 seconds. The time-step menu
offers 0.01 s (faster, default) and 0.001 s (more accurate) for the next live
run. **Info → Current map** shows the stored simulation time, step, and precision.

In **Generate new map → Model**, choose **Point masses** or **Uniform rods**. Use
**Customize** to set each rod's length, uniform mass, point mass, and
position from its own pivot (0% at the pivot, 100% at the tip).
**Info → Model** shows the active map's parameters, including the position of
each point mass present. Both animation pages use the active model, including
Single with manually entered angles.

The grid menu offers 96 × 96 for a quick test and 512, 1,024, 2,048, 4,096,
and 8,192 cells per side for live generation. If the grid exceeds the
GPU buffer budget, the browser first animates a preview sampled at native cell
coordinates. It then computes every native cell in horizontal stripes. The
progress bar includes this refinement, and native selection is available when
it finishes.

The browser can time small runs directly. For larger runs, it samples the
chosen model through the requested horizon on a coarse grid and uses repeated
GPU timings for different stages. This accounts for cells that stop after
their first flip. For grids computed in stripes, it extrapolates from a
smaller grid that fits in GPU memory. GPU load and browser scheduling can
affect the result.

A single native 8K sample buffer uses 128 MiB of browser memory when flip
indices fit in 16 bits. A 70 s run at 0.01 s still uses 128 MiB. A 70 s
run at 0.001 s uses 256 MiB for 32-bit indices. Up to three completed
maps remain in memory during the page session. WebGPU also uses temporary
buffers for the preview and the stripe currently being computed.

Select a cell and use **Zoom in** to center on it. Use **Zoom out** or
**Reset zoom** to return to a wider view. The same controls work on small
grids, the saved JSON snapshot, and the native tiled map. **Native detail**
magnifies the region further if the current view already shows each cell.

The 8K **Point masses** entry under **Select map → Saved maps** opens the
whole native grid with a 0.01 s step. A
web worker loads the native tiles and paints each completed strip. Every
cell contributes to the display through an area-weighted average of the
colors under each screen pixel. The published compressed tile files occupy
about 29 MB. Zooming and panning reuse the same
data. **Native detail** zooms to one cell per display pixel around the
selected point or the center. **Simulation time** recolors the same data.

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
arithmetic. Click a cell and use **Zoom in** to center the view on it.
Use **Zoom out** to return to a wider area.

When deploying the high-resolution dataset, include the generated `web/public/flip-tiles-upright`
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
workflow**, and choose `main` after pushing the revision you want to publish.
From an authenticated GitHub CLI in the repository, you can start and monitor
the same workflow.

```console
gh workflow run pages.yml --ref main
gh run list --workflow pages.yml --branch main --event workflow_dispatch --limit 1
gh run watch RUN_ID --exit-status
```

Replace `RUN_ID` with the ID from the workflow run. The workflow builds the
WebAssembly module and publishes `web/dist`. The saved tile dataset and JSON
snapshot are part of that directory. Maps generated through the demo stay
in the browser's memory. After the run succeeds, open the live demo and check
the **Generate new map** menu and the 8K option.
