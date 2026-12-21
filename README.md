# dp-vislab

[![Live demo](https://img.shields.io/badge/Live%20demo-Open-0f766e)](https://ppvgh.github.io/dp-vislab/)
[![C++ line coverage](https://ppvgh.github.io/dp-vislab/badges/cpp-coverage.svg)](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
[![Python line coverage](https://ppvgh.github.io/dp-vislab/badges/python-coverage.svg)](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
[![TypeScript line coverage](https://ppvgh.github.io/dp-vislab/badges/typescript-coverage.svg)](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
[![Read the Docs](https://app.readthedocs.org/projects/dp-vislab/badge/?version=latest)](https://dp-vislab.readthedocs.io/en/latest/manual/)

dp-vislab maps the motion of a double pendulum in the browser and in Python.
Each point represents a double pendulum starting at angles θ₁ and θ₂. Its
color shows when either rod first crosses the upward vertical. 
Map generation uses WebGPU in the browser and supports optional CUDA acceleration in the local Python package. 
Open **Info** in the demo for details about the physical model. The C++ core uses a
fixed-step fourth-order Runge–Kutta integrator.

## Web demo

**[Open the live demo](https://ppvgh.github.io/dp-vislab/)**

[![First-flip map for the saved 8K Uniform rods dataset, with angle axes, zoom controls, and a 70 s color scale](docs/images/first-flip-map.webp)](https://ppvgh.github.io/dp-vislab/)

The web demo opens the **Uniform rods** first-flip map at 8,192 × 8,192,
with a 0.01 s time step and 70 s of simulation. The **Point masses** map
is also available under **Select map → Saved maps**.
From **Animations**, choose **Single pendulum animation** to replay a map
cell or enter initial angles in degrees or radians. Choose **Multiple pendulums
animation** to sample a square region and replay up to 676 pendulums on one
clock. In Single, **Watch demo** traces a heart from θ₁ = 2.453 rad and
θ₂ = −2.7727 rad. Both modes offer pause, restart, and seeking.

| Single pendulum | Multiple pendulums |
| --- | --- |
| [![A double pendulum traces a heart at 3.32 s](docs/images/single-pendulum.webp)](docs/images/single-pendulum.webp) | [![A 26 by 26 grid of pendulums animates over the selected map region](docs/images/multiple-pendulums.webp)](docs/images/multiple-pendulums.webp) |

Saved-map playback uses the C++ simulator compiled to WebAssembly. Open
**Generate new map** to compute a float32 map with WebGPU at up to
8,192 × 8,192 cells and 120 s of simulation. Choose **Point masses**,
**Uniform rods**, or configure your own rods with **Customize**. Select
**Estimate time** and then **Start generation**. **Select map → Generated maps** keeps the three most recent
results and their models for the current page session.

**Select map → Open local map** opens a tiled export from your computer.
You can pan, zoom to native detail, and animate one pendulum or a region of
the grid. The viewer reads the visible tiles directly from your folder.

The generation dialog shows the graphics adapter chosen by the browser.
On Windows, if that is the integrated GPU and you want to use the dedicated
one, set your browser to **High performance** in **Settings → System →
Display → Graphics**. See the [Windows GPU instructions](web/README.md#choose-a-gpu-on-windows).

## Run locally

Install the Python package and run the following command in your activated
virtual environment. [Installation quickstart](https://dp-vislab.readthedocs.io/en/latest/quickstart/)

```console
dp-vislab map --model uniform-rods --show
```

The command saves `first-turn-map.json` and opens an interactive Matplotlib
window. Click a cell to animate its pendulum with the map's physical model.
The CLI and Python API support **Point masses**, **Uniform rods**, and
custom rod lengths, masses, and point-mass positions. Use the Python API
to compute a single trajectory or generate a map on CPU or CUDA.
[Local models](https://dp-vislab.readthedocs.io/en/latest/quickstart/#choose-a-model)

### Export a 32K map and open it in the demo

Run this command with the CUDA-enabled package to export a 32,768 × 32,768
grid of uniform rods over 60 s.

```console
dp-vislab map --backend cuda --model uniform-rods --precision float32 --size 32768 --seconds 60 --dt 0.01 --tiles build/flip-tiles-32k-60s
```

After the export finishes, open **Select map → Open local map** in the demo
and choose `build/flip-tiles-32k-60s`, the folder containing `manifest.json`.
The export stays on your computer. [Export and animation tutorial](https://dp-vislab.readthedocs.io/en/latest/manual/#open-a-map-from-your-computer)

## Documentation

The user manual, quickstart, and physical model are available on
**[Read the Docs](https://dp-vislab.readthedocs.io/en/latest/)**.

### Developer documentation

- [Web build, browser tests, and deployment](web/README.md)
- [Native C++ tests](docs/quickstart.md#run-the-native-c-tests)
