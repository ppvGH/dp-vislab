# dp-vislab

[![CI](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
[![C++ line coverage](https://ppvgh.github.io/dp-vislab/badges/cpp-coverage.svg)](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
[![GitHub Pages](https://github.com/ppvGH/dp-vislab/actions/workflows/pages.yml/badge.svg?branch=main)](https://ppvgh.github.io/dp-vislab/)

dp-vislab is a Python package for simulating a double pendulum. Its C++ core
uses a fixed-step fourth-order Runge–Kutta integrator. The package can simulate
individual trajectories and map the time until either arm first crosses the
upward vertical.

## Run locally

Install the package using the [quickstart](docs/quickstart.md). Then run the
following command in your activated virtual environment.

```console
dp-vislab map --show
```

The command saves the map to `first-turn-map.json` and opens an interactive
desktop window. Click a cell to animate the pendulum from the corresponding
initial angles.

## Web demo

The web demo opens the **Uniform rods** first-flip map at 8,192 × 8,192,
with a 0.01 s time step and 70 s of simulation. The **Point masses** map
is also available under **Select map → Saved maps**.
From **Animations**, choose **Single pendulum animation** to replay a map
cell or enter initial angles in degrees or radians. Choose **Multiple pendulums
animation** to sample a square region and replay up to 676 pendulums on one
clock. In Single, **Watch demo** traces a heart from θ₁ = 2.453 rad and
θ₂ = −2.7727 rad. Both modes offer pause, restart, and seeking.
[Live demo](https://ppvgh.github.io/dp-vislab/)

Saved-map playback uses the C++ simulator compiled to WebAssembly. Open
**Generate new map** to compute a float32 map with WebGPU at up to
8,192 × 8,192 cells. Choose **Point masses**, **Uniform rods**, or configure
your own rods with **Customize**. Select **Estimate time** and then **Start
generation**. **Select map → Generated maps** keeps the three most recent
completed maps and their models for the current page session.

The generation dialog shows the graphics adapter chosen by the browser.
On Windows, if that is the integrated GPU and you want to use the dedicated
one, set your browser to **High performance** in **Settings → System →
Display → Graphics**. See the [Windows GPU instructions](web/README.md#choose-a-gpu-on-windows).

## Documentation

- [User manual](docs/manual.md)
- [Installation and examples](docs/quickstart.md)
- [Physical model and first-flip definition](docs/model.md)
- [Web demo, build, and deployment](web/README.md)
- [Native C++ tests](docs/quickstart.md#run-the-native-c-tests)
- [Browser tests](web/README.md#test-the-web-demo)

The coverage badge reports C++ line coverage for `include/` from the last
Pages deployment. CI publishes the detailed HTML report in the
`cpp-coverage` artifact.
