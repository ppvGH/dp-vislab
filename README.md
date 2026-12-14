# dp-vislab

dp-vislab is a Python package for simulating a double pendulum. Its C++ core
uses a fixed-step fourth-order Runge–Kutta integrator. The package can simulate
individual trajectories and map the time until either arm completes a flip without reversing direction.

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

Open the [live demo](https://ppvgh.github.io/dp-vislab/) and click a cell to
animate its trajectory. The browser loads a precomputed map and uses the same
C++ simulator compiled to WebAssembly to compute the selected trajectory.
Select **Generate with WebGPU** to compute a new map and see the cells change
color as their pendulums flip.

## Documentation

- [Installation and examples](docs/quickstart.md)
- [Physical model and first-flip definition](docs/model.md)
- [Web build and deployment](web/README.md)
