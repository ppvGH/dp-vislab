# dp-vislab user manual

dp-vislab simulates a double pendulum and maps the time until either arm
first crosses the upward vertical. You can explore the map in the browser,
animate selected pendulums, or run the simulator locally in Python.
[Physical model and flip criterion](model.md)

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
  The sidebar's **Simulation time** slider filters the displayed flip times
  up to the horizon of the active map.

[Web guide](https://github.com/ppvGH/dp-vislab/blob/main/web/README.md)

## Generate a map

1. Select **Generate new map**. For a first run, choose **96 × 96**, a
   **0.01 s** time step, and **10 s** of simulation. New maps default to
   70 s and can run for up to 120 s.
2. Select **Point masses**, **Uniform rods**, or **Customize** to set the
   rod lengths, rod masses, point masses, and their positions along the rods.
3. Select **Estimate time**, then **Start generation**. The dialog closes
   and the progress bar and **Pause**, **Resume**, and **Stop** controls
   appear above the map. For an 8K run, the preview appears first. Wait for
   **Computing native detail…** to finish before selecting individual cells.

Browser generation uses WebGPU. Keep the demo tab open during a run. Under
**Select map → Generated maps**, the browser keeps the three most recent
results for the current page session. **Stop** saves the current partial map
there so you can reopen it later in the session.

## Animate pendulums

Open **Animations** and choose a mode.

- **Single pendulum animation** lets you select a map cell or enter two
  angles in degrees or radians. Select **Use angles** when entering values
  manually, then confirm with **Play animation**.
- **Multiple pendulums animation** lets you compare pendulums on a shared
  clock. Click a point to zoom in, position the square, and click again to
  confirm the region.

For manual selections, wait for the fade and press Enter or select
**Play**. **Pause** holds the current frame, **Stop** returns to the start,
and the playback slider lets you seek to a time. Each pendulum takes its
map color after its first flip and keeps moving to the playback horizon.

**Watch demo** starts playback automatically. The Single demo traces a heart
with uniform rods from 2.453 rad and −2.7727 rad. The Multiple demo starts near
85.06° and 141.61°.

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
CUDA generation support all three models. [Local model settings](quickstart.md#choose-a-model)

## Open a map from your computer

### Export a tiled map

Run the following command from the repository root with the
[CUDA-enabled Python package](quickstart.md#build-with-cuda). It simulates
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
2. Select `build/flip-tiles-32k-60s` or your chosen export folder. It should
   contain `manifest.json` and the numbered tile folders.
3. Check the grid and model under **Info**. The **Simulation time** slider
   reaches 60 s for the 32K example. Use the standard controls to explore the
   map and play a cell or a region. [Map controls](#explore-the-web-demo) ·
   [Single and Multiple playback](#animate-pendulums)

The files stay on your computer. The browser shows an overview and reads the
tiles needed for the current view. For selected cells, it reads their recorded
flip times and computes their trajectories in WebAssembly using the export's
parameters. For manually entered angles, Single computes the flip time from
those exact angles. Local map viewing and playback work without WebGPU.

The folder is available from **Select map** during the current page session.
Choose it again after reloading the page.
