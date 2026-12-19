# Quickstart

## Install a CPU wheel

Use 64-bit CPython 3.13 on Windows or Linux x86-64. Open the latest
successful run of the [CI workflow](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml).
Under **Artifacts**, download `wheel-cp313-windows-2025` or
`wheel-cp313-ubuntu-24.04` for your platform. Extract the `.whl` file into
your working directory.

Run the commands for your platform from that directory. If the downloaded
wheel has a different filename, use its actual name in the install command.

### Windows PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install .\dp_vislab-0.1.0-cp313-cp313-win_amd64.whl
```

### Linux

```bash
python3.13 -m venv .venv
.venv/bin/python -m pip install ./dp_vislab-0.1.0-cp313-cp313-manylinux_2_24_x86_64.manylinux_2_28_x86_64.whl
```

## Simulate a trajectory

Save this example as `simulate_once.py` in the same directory.

```python
from dp_vislab import simulate

initial = (0.2, 0.0, 0.0, 0.0)
times, states = simulate(initial, dt=0.001, steps=100)

print(f"Time array shape {times.shape}")
print(f"State array shape {states.shape}")
print(f"Final time {times[-1]:.3f} s")
print(f"First arm angle {states[0, 0]:.3f} -> {states[-1, 0]:.3f} rad")
```

On Windows, run `.\.venv\Scripts\python.exe simulate_once.py`.
On Linux, run `.venv/bin/python simulate_once.py`.

Expected output, rounded as shown:

```text
Time array shape (101,)
State array shape (101, 4)
Final time 0.100 s
First arm angle 0.200 -> 0.182 rad
```

The 101 samples include the initial state at time zero. Each row of
`states` contains the two angles in radians followed by their angular
velocities in radians per second. See the [physical model](model.md)
for the angle convention and solver details. Pass `precision="float32"` to
integrate and return states in single precision. The time array uses
float64 in both modes.

## Explore the first-flip map

After installing the wheel, run the command for your platform.

### Windows PowerShell

```powershell
.\.venv\Scripts\dp-vislab.exe map --show
```

### Linux

```bash
.venv/bin/dp-vislab map --show
```

The command simulates a 96 × 96 grid of initial angle pairs. Both arms start
at rest. Each simulation runs for up to 10 seconds with a time step of 0.01
seconds.

Map generation stops integrating a cell as soon as either arm crosses the
upward vertical. Gray cells indicate that neither arm crossed it by the
end of the simulated interval.

Click a cell to animate its trajectory for the whole interval. The pendulum
changes from blue to orange at its first flip and keeps moving.
See the [first-flip definition](model.md#time-to-first-flip) for details.

The command writes `first-turn-map.json` in the current directory. Omit
`--show` to export the map without opening a window. Use `--output` to set the
output path, or `--size`, `--dt`, and `--steps` to change the grid and
simulation settings.


### Precision and time step

Use `--precision float32` or `--precision float64` on either CPU or CUDA.
The default is float64. Choose `--dt 0.1` for a quick preview, `--dt 0.01`
for the standard map, or `--dt 0.001` for a finer time grid. A larger step
can move the detected crossing time by more than one sample in chaotic
regions. Set `--seconds` to compare on the same simulated interval.

```console
dp-vislab map --backend cuda --precision float32 --dt 0.01 --seconds 10 --show
```

A CUDA-enabled build is required for `--backend cuda`. JSON and tile
manifests record the map's precision and step, which the viewers use for
playback.

### Duration and progress

Use `--seconds 70` to set the simulated duration in seconds. The command
rounds the duration to the nearest integration step. The CPU and CUDA
backends report estimated remaining execution time while calculating.

For the high-resolution web dataset, use `--tiles` to export compressed
tiles instead of a JSON file. See the [web guide](../web/README.md#generate-and-explore-the-saved-high-resolution-map)
for the CUDA command.

## Run the Python tests

From the repository root, activate an environment with `dp-vislab` installed
from the same revision and run the test suite.

```console
python -m unittest discover -s tests -p test_api.py -v
```

The first-flip regression checks three initial conditions on the default
96 × 96 grid. It verifies that a flip is detected for each condition
and that its reported time is within one integration step of the expected time.

## Run the native C++ tests

From the repository root, configure the C++ test target with a C++17 compiler
and CMake 3.20 or newer. This build requires the native toolchain only.

```console
cmake -S . -B build/native -DBUILD_PY=OFF -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release
cmake --build build/native --config Release --parallel
ctest --test-dir build/native -C Release --output-on-failure --no-tests=error
```

CTest checks the equilibrium state, the map's early stop at the first flip,
and integration with parameterized rods. The **CI** workflow runs the native
tests on Linux and uploads the GCC coverage report as the `cpp-coverage` artifact.
The [browser tests](../web/README.md#test-the-web-demo) exercise WebGPU and
WebAssembly separately.
