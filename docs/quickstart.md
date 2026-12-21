# Quickstart

## Install a CPU wheel

Use 64-bit CPython 3.13 on Windows or Linux x86-64. Open the latest
successful run of the [CI workflow](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml).
Sign in to GitHub to download workflow artifacts. Under **Artifacts**, download
`wheel-cp313-windows-2025` or `wheel-cp313-ubuntu-24.04` for your platform.
Extract the `.whl` file into your working directory.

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
.venv/bin/python -m pip install ./dp_vislab-0.1.0-cp313-cp313-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl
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

### Choose a model

Both CPU and CUDA support `--model point-masses` (the default),
`--model uniform-rods`, and `--model custom`. To preview the uniform rods
model, run the following command.

```console
dp-vislab map --model uniform-rods --show
```

With `--model custom`, pass `--rod1` and `--rod2` in the order **length in
metres, uniform rod mass in kg, point mass in kg, point-mass position**.
Position is a fraction of the rod length from its own pivot, with `0` at
the pivot and `1` at the tip.

```console
dp-vislab map --model custom --rod1 1.5 0.25 1.2 0.5 --rod2 0.75 0.5 0.8 1 --show
```

From Python, set `model=UNIFORM_RODS` or pass a pair of `Rod` values to
`simulate` or `dp_vislab.maps.first_turn_map`.

```python
from dp_vislab import Rod, simulate

model = (Rod(length=1.5, rod_mass=0.25, point_mass=1.2, position=0.5),
         Rod(length=0.75, rod_mass=0.5, point_mass=0.8))
times, states = simulate((0.2, 0.0, 0.0, 0.0), dt=0.001, steps=100, model=model)
```

JSON files and tile manifests record the two rods. The local single-pendulum
animation uses the selected model, including rod lengths and point-mass positions.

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

### Export high-resolution maps

Use `--tiles` to export a large square grid in a power-of-two size (256 or
larger). Local generation can exceed the 8,192 × 8,192 limit for live
WebGPU generation. This CUDA example writes 16,384 × 16,384 samples to a new
directory. It runs without a Matplotlib window.

```console
dp-vislab map --backend cuda --model uniform-rods --precision float32 --size 16384 --dt 0.01 --seconds 70 --tiles build/flip-tiles-16k
```

The exporter computes row batches and compresses one tile at a time. At 16K,
allow 512 MiB of temporary disk space for up to 65,535 integration steps or
1 GiB for longer runs, plus the compressed output. A 70 s run at a 0.01 s
step uses 7,000 integration steps. At 0.001 s it uses 70,000 steps. The first-flip
time and the model affect how long generation takes.

Open the folder containing `manifest.json` with **Select map → Open local map**
in the web demo. The browser reads the tiles from disk and uses WebAssembly
for playback. The tutorial includes a 32K CUDA export and a smaller CPU
example. [Export and open a map](manual.md#open-a-map-from-your-computer)

### Build with CUDA

The optional CUDA backend requires an NVIDIA GPU, the CUDA Toolkit, and a
compatible C++ compiler. From the repository root, activate your Python 3.13
environment and build the package with pip. Quote the `-C` arguments in PowerShell.

```console
python -m pip install . "-Ccmake.define.DP_VISLAB_ENABLE_CUDA=ON"
```

To target the RTX 4060 used for the 32K example, add
`"-Ccmake.define.CMAKE_CUDA_ARCHITECTURES=89"` to the command.

## Run the Python tests

From the repository root, activate an environment with `dp-vislab` installed
from the same revision and run the test suite.

```console
python -m unittest discover -s tests -p test_api.py -v
```

The first-flip regression checks three initial conditions on the default
96 × 96 grid. It verifies that a flip is detected for each condition
and that its reported time is within one integration step of the expected time.
The suite also checks CLI exports, incompatible options, and preservation of
existing files when an export fails. Headless Matplotlib tests check playback
through the first flip and confirm that progressive generation saves a JSON map
after the last frame. With the optional CUDA extension and a compatible GPU,
the suite checks that progressive generation retains previously detected flips
and compares its final grid and the tiled export samples with CPU results in
both precisions.

### View the Python coverage report

The Windows CPU wheel job measures line coverage for the installed Python
package while it runs the tests. Download `python-coverage` from the
**Artifacts** section of a successful [CI run](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml).
Extract the archive and open `index.html` to see which lines the tests exercise.
The Python coverage badge in the README shows the coverage of the same suite
on the CPU package built during the latest GitHub Pages deployment.

## Run the native C++ tests

From the repository root, configure the C++ test target with a C++17 compiler
and CMake 3.20 or newer. This build requires the native toolchain only.

```console
cmake -S . -B build/native -DBUILD_PY=OFF -DBUILD_TESTING=ON -DCMAKE_BUILD_TYPE=Release
cmake --build build/native --config Release --parallel
ctest --test-dir build/native -C Release --output-on-failure --no-tests=error
```

CTest checks equilibrium, the map's early stop at the first flip, and integration
with parameterized rods. A trajectory starting at the upward vertical must
cross the next upright boundary before it registers a flip.
The [browser tests](https://github.com/ppvGH/dp-vislab/blob/main/web/README.md#test-the-web-demo)
exercise WebGPU, WebAssembly playback, and local map import. Download the
`typescript-coverage` artifact from the CI run for line coverage of the web code.

### View the C++ coverage report

The README badge shows the percentage of C++ lines under `include/` executed
by the native tests during the latest GitHub Pages deployment. The
[CI workflow](https://github.com/ppvGH/dp-vislab/actions/workflows/ci.yml)
also runs the native tests on Linux with GCC coverage. To see the line-by-line
results, download the `cpp-coverage` artifact from a CI run, extract it, and
open `index.html`.
