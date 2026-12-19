# dp-vislab user manual

dp-vislab simulates a double pendulum and maps the time until either arm
first crosses the upward vertical. You can explore the map in the browser,
animate selected pendulums, or run the simulator locally in Python.

## Explore the web demo

Open the [live demo](https://ppvgh.github.io/dp-vislab/). The initial map
uses two uniform rods, an 8,192 × 8,192 grid, a 0.01 s time step, and 70 s
of simulated time. Each map cell represents a pair of initial angles with
both rods released from rest. The color shows the first-flip time. Gray
marks cells without a recorded flip by the displayed time.

- Scroll over the map to zoom. When zoomed in, right-drag to pan or use
  the controls on the right. **Native detail** shows individual grid cells.
- Open **Select map** to switch between the saved uniform-rod and point-mass
  maps or return to a map you generated during the current page session.
- Use **Info** to see the active grid, simulation settings, and model.
  The sidebar's **Simulation time** slider changes the time shown on the map.

## Generate a map

1. Select **Generate new map**. For a first run, choose **96 × 96**, a
   **0.01 s** time step, and **10 s** of simulation.
2. Select **Point masses**, **Uniform rods**, or **Customize** to set the
   rod lengths, rod masses, point masses, and their positions along the rods.
3. Select **Estimate time**, then **Start generation**. The dialog closes
   and the progress bar and **Pause**, **Resume**, and **Stop** controls
   appear above the map. For an 8K run, the preview appears first. Wait for **Computing
   native detail…** to finish before selecting individual cells.

Browser generation uses WebGPU. Keep the demo tab open during a run. Under
**Select map → Generated maps**, the browser keeps the three most recent
results for the current page session. **Stop** saves the current partial map
there so you can reopen it later in the session.

New maps default to 70 s and can run for up to 120 s. The sidebar's
**Simulation time** slider runs up to the horizon of the active map.

## Open a map from your computer

### Export a tiled map

Run the following command from the repository root in an environment with
the [CUDA-enabled Python package](quickstart.md#build-with-cuda). It simulates
two uniform rods on a 32,768 × 32,768 grid in `float32`, with 6,000 steps of
0.01 s for a total of 60 s. Allow 2 GiB of temporary disk space for the raw
samples, plus space for the compressed tiles.

```console
dp-vislab map --backend cuda --model uniform-rods --precision float32 --size 32768 --seconds 60 --dt 0.01 --tiles build/flip-tiles-32k-60s
```

Choose a new output directory for each export. After calculation reaches
100%, wait for the command to finish writing the tiles and print the folder
path. For a smaller trial, the standard CPU package can export a 256 × 256
grid in the same format.

```console
dp-vislab map --backend cpu --model uniform-rods --size 256 --seconds 10 --dt 0.01 --tiles build/flip-tiles-test
```

### Open the folder and animate pendulums

1. In the [live demo](https://ppvgh.github.io/dp-vislab/), choose **Select map → Open local map**.
2. Select `build/flip-tiles-32k-60s` or your chosen export directory. Select
   the folder that contains `manifest.json` and the numbered tile folders.
3. Use the overview to find a region, then zoom, pan, or select **Native detail**.
   Open **Info** to check the model, resolution, step, and precision. The
   **Simulation time** slider reaches 60 s for this export.
4. Open **Animations → Single pendulum animation**, click a cell, and confirm
   with **Play animation**. In **Multiple pendulums animation**, click a point,
   position the square, and click again to confirm the region. Once the view
   dims, press Enter or select **Play**.

The viewer reads the first-flip times from the native tiles and computes the
trajectories in WebAssembly using the export's parameters. For manually
entered angles in Single, it computes both the trajectory and the flip time
from those exact angles.

The map files stay on your computer. The browser starts with a low-resolution
overview and decodes tiles for the current view as you navigate. The opened
folder is available from **Select map** during the page session. To reopen it
after a reload, choose the directory again. Local maps and their playback use
the exported samples and WebAssembly, so WebGPU is only needed to generate a
new map in the browser.

## Animate pendulums

- **Single pendulum animation** lets you select a map cell or enter two
  angles in degrees or radians. Select **Use angles** when entering values
  manually, then confirm with **Play animation**. The Single demo traces a
  heart with uniform rods from 2.453 rad and −2.7727 rad.
- **Multiple pendulums animation** lets you pick a point, zoom into the
  map, and position a square selection. The pendulums in the square share
  a playback clock. **Watch demo** starts near 85.06° and 141.61°.

For manual selections, wait for the fade and press Enter or select
**Play**. **Pause** holds the current frame, **Stop** returns to the start,
and the playback slider lets you seek to a time. Each pendulum takes its
map color after its first flip and keeps moving to the playback horizon.

## Run locally

Install dp-vislab with 64-bit Python 3.13 by following the
[quickstart](quickstart.md). Then run the following command.

```console
dp-vislab map --size 96 --dt 0.01 --seconds 10 --show
```

Click a cell to animate it. The command also writes `first-turn-map.json`
to the current directory. For a single trajectory from Python, pass the
two initial angles in radians and the two angular velocities in rad/s.

```python
from dp_vislab import UNIFORM_RODS, simulate

times, states = simulate((0.2, 0.0, 0.0, 0.0), dt=0.001, steps=100, model=UNIFORM_RODS)
```

The default model uses point masses at the tips. Use `--model uniform-rods`
to generate a map of uniform rods, or
`--model custom` with `--rod1` and `--rod2` for a custom pair. Local CPU and
CUDA generation support all three models. For grids larger than 8K, use
the tiled export from the command line.
[Local model settings](quickstart.md#choose-a-model) · [High-resolution export](quickstart.md#export-high-resolution-maps)

The physical model guide describes the angle convention and flip criterion.
The web guide covers browser tests, the build, and deployment.
[Physical model](model.md) · [Web guide](https://github.com/ppvGH/dp-vislab/blob/main/web/README.md)
