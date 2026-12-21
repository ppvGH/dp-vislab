import { estimateGpuMapSeconds, generateGpuMap, gpuGridLimit, previewSize, simulateGpuRegion, simulateGpuTrajectory } from "../src/webgpu";
import { decodeTileSamples, readCellSamples, readManifest, SAVED_MAPS, type TileManifest } from "../src/saved-tiles";
import { renderRows, type RasterRequest } from "../src/saved-raster";
import { playbackFrameCount, simulateTrajectory, type State } from "../src/trajectory";
import { modelName, UNIFORM_RODS, type PendulumModel } from "../src/pendulum-model";
import { boxPosition, cellBounds, centeredSquare, flipColor, flipColors, insetWindow, mapPixel, panWindow, REGION_PADDING, REGION_SAMPLE_SIDE, REGION_SIDE, REGION_VIEW_SIDE, sampleRegion, windowBounds, zoomWindow } from "../src/map-view";

const softwareGpu = new URLSearchParams(location.search).has("software-gpu");

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function firstFlip(states: State[]): number {
  const sample = states.findIndex(([theta1, theta2], index) =>
    index > 0 && (Math.abs(theta1) > Math.PI || Math.abs(theta2) > Math.PI));
  return Math.max(0, sample);
}

async function testMap() {
  const size = 96;
  const dt = 0.01;
  const steps = 1000;
  const signal = new AbortController().signal;
  const cases = [
    { row: 14, col: 63, expected: 556 },
    { row: 88, col: 94, expected: 31 },
    { row: 0, col: 49, expected: 23 },
  ];
  const appearedAt = cases.map(() => 0);
  let previous: Uint32Array = new Uint32Array(size ** 2);
  let end = 0;
  let frames = 0;
  for await (const frame of generateGpuMap(size, dt, steps, signal)) {
    check(frame.step > end && frame.step <= steps, "Simulated time did not advance");
    check(frame.adapterName, "The active WebGPU adapter is missing");
    for (let i = 0; i < frame.firstFlips.length; i++) {
      const sample = frame.firstFlips[i];
      check(sample <= frame.step, "A flip was reported before its simulation step");
      check(!previous[i] || previous[i] === sample, "A recorded first flip changed");
    }
    for (const [i, { row, col }] of cases.entries()) {
      if (!appearedAt[i] && frame.firstFlips[row * size + col]) appearedAt[i] = frame.step;
    }
    previous = frame.firstFlips;
    end = frame.step;
    frames++;
  }
  check(end === steps && frames > 1, "The map did not finish progressively");
  check(appearedAt[2] > 0 && appearedAt[2] < appearedAt[1] && appearedAt[1] < appearedAt[0],
    "Cells did not appear in flip order");
  check(previous[48 * size + 48] === 0, "A stable cell was marked as flipped");

  const batch = await simulateGpuRegion(size, cases, dt, steps, signal);
  check(batch.angles.length === playbackFrameCount(steps, batch.stride) * cases.length * 2,
    "The field has incomplete playback frames");
  for (const [index, { row, col, expected }] of cases.entries()) {
    const sample = previous[row * size + col];
    check(sample > 0 && Math.abs(sample - expected) <= 2, "A regression cell flipped at the wrong time");
    const trajectory = await simulateGpuTrajectory(size, row, col, dt, steps, signal);
    check(trajectory.states.length === steps + 1, "The trajectory is missing samples");
    check(trajectory.firstFlipSample === sample && batch.firstFlips[index] === sample, "Map and animation disagree");
    const frame = 2;
    const offset = (frame * cases.length + index) * 2;
    check(trajectory.states[frame * batch.stride].slice(0, 2)
      .every((angle, axis) => Math.abs(angle - batch.angles[offset + axis]) < 1e-5),
      "The field playback frame contains angles from the wrong cells");
    check(firstFlip(trajectory.states) === sample, "The animated arm did not cross the upward vertical at the reported step");
    check(trajectory.times[steps] === steps * dt && sample < steps, "The animation ended at its first flip");
    check(trajectory.states[steps].some((value, i) => value !== trajectory.states[sample][i]),
      "The animated pendulum stopped moving after its first flip");
  }
  return frames;
}

async function testTimeSteps() {
  const signal = new AbortController().signal;
  for (const dt of [0.1, 0.001]) {
    const steps = Math.round(0.6 / dt);
    let sample = 0;
    for await (const frame of generateGpuMap(96, dt, steps, signal)) {
      sample = frame.firstFlips[88 * 96 + 94];
    }
    const selected = await simulateGpuTrajectory(96, 88, 94, dt, steps, signal);
    check(sample > 0 && selected.firstFlipSample === sample, "A time-step preset disagrees with playback");
    check(Math.abs(selected.times[steps] - 0.6) < 1e-10, "A time-step preset changed the horizon");
    const field = await simulateGpuRegion(96, [{ row: 88, col: 94 }], dt, steps, signal);
    const finalAngles = field.angles.subarray(field.angles.length - 2);
    check(field.firstFlips[0] === sample && finalAngles.every((angle, axis) =>
      Math.abs(angle - selected.states[steps][axis]) < 1e-5), "Field playback lost the final integration step");
  }
}

async function testGenerationEstimate() {
  const size = !softwareGpu && await gpuGridLimit() >= 1024 ? 1024 : 96;
  const dt = 0.01;
  const steps = softwareGpu ? 600 : 3000;
  const signal = new AbortController().signal;
  const estimates: number[] = [];
  for (let trial = 0; trial < 3; trial++) {
    estimates.push(await estimateGpuMapSeconds(size, dt, steps, signal));
  }

  const start = performance.now();
  for await (const frame of generateGpuMap(size, dt, steps, signal, async () => {})) {
    if (frame.step === steps) break;
  }
  const actual = (performance.now() - start) / 1000;
  const report = `estimates ${estimates.map(seconds => seconds.toFixed(2)).join(", ")} s, actual ${actual.toFixed(2)} s`;
  check(estimates.every(seconds => Number.isFinite(seconds) && seconds > 0), "The estimator returned an invalid duration");
  if (softwareGpu) return report;
  // Keep slack for GPU clocks and browser scheduling on fast runs.
  check(estimates.every(seconds => Math.abs(seconds - actual) <= Math.max(0.2, actual * 0.45)),
    `The generation estimates are too far from the measured runtime (${report})`);
  check(Math.max(...estimates) - Math.min(...estimates) <= Math.max(0.15, actual * 0.35),
    `The same WebGPU settings gave inconsistent estimates (${report})`);
  return report;
}

async function testStripedMap() {
  const size = 8192;
  const dt = 0.1;
  const steps = 4;
  const model = UNIFORM_RODS;
  const signal = new AbortController().signal;
  const pixels = previewSize(size);
  let latest = -1;
  let refined = false;
  for await (const frame of generateGpuMap(size, dt, steps, signal, undefined, model)) {
    check(frame.progress !== undefined && frame.progress > latest && frame.progress <= 1,
      "The 8K map did not report increasing progress across stripes");
    latest = frame.progress;
    check(frame.firstFlips.length === pixels ** 2, "The preview exceeded the display grid");
    if (frame.progress < 1) {
      check(!frame.fullFirstFlips, "The partial grid appeared as a completed map");
      refined ||= frame.step === steps;
      continue;
    }

    const full = frame.fullFirstFlips;
    check(refined && full instanceof Uint16Array && full.length === size ** 2,
      "The 8K map lost native samples or skipped the refinement phase");
    check(frame.firstFlips.some(Boolean) && frame.firstFlips.every((sample, index) => {
      const { row, col } = mapPixel({ row: 0, col: 0, size }, pixels, Math.floor(index / pixels), index % pixels);
      return full[row * size + col] === sample;
    }), "The 8K preview and native cells disagree");
    for (const [row, col] of [[0, 2048], [2047, 8191], [4096, 0], [7552, 8064], [8191, 8191]]) {
      const trajectory = await simulateGpuTrajectory(size, row, col, dt, steps, signal, model);
      check(full[row * size + col] === trajectory.firstFlipSample, "A stripe used the wrong coordinates or model");
    }
  }
  check(latest === 1, "The 8K map never completed");
}

async function testParameterizedModels() {
  const signal = new AbortController().signal;
  const custom: PendulumModel = [{ l: 1.5, mu: 0.25, m: 1.2, p: 0.5 }, { l: 0.75, mu: 0.5, m: 0.8, p: 1 }];
  const size = 96;
  const dt = 0.01;
  const steps = 150;
  const point = { row: 88, col: 94 };
  const baseline = await simulateGpuTrajectory(size, point.row, point.col, dt, steps, signal);
  for (const model of [UNIFORM_RODS, custom]) {
    const seconds = await estimateGpuMapSeconds(size, dt, steps, signal, model);
    check(Number.isFinite(seconds) && seconds >= 0, "Estimation failed for a non-default model");
    let sample = 0;
    for await (const frame of generateGpuMap(size, dt, steps, signal, undefined, model)) {
      sample = frame.firstFlips[point.row * size + point.col];
    }
    const single = await simulateGpuTrajectory(size, point.row, point.col, dt, steps, signal, model);
    const multiple = await simulateGpuRegion(size, [point], dt, steps, signal, model);
    const wasm = await simulateTrajectory(single.states[0], dt, steps, signal, "float32", model);
    check(sample > 0 && single.firstFlipSample === sample && multiple.firstFlips[0] === sample
      && wasm.firstFlipSample === sample, "A model's map, Single, Multiple and WebAssembly disagree on the flip");
    const offset = multiple.angles.length - 2;
    check(single.states[steps].slice(0, 2).every((angle, axis) => Math.abs(angle - multiple.angles[offset + axis]) < 1e-5),
      "Multiple did not capture the same model as Single");
    check(single.states[40].every((value, i) => Math.abs(value - wasm.states[40][i]) < 2e-4)
      && Math.abs(single.states[40][1] - baseline.states[40][1]) > 0.01,
    "WebGPU and WebAssembly used different coefficients or fell back to the default");
  }
}

async function testSavedModel() {
  const signal = new AbortController().signal;
  const cells = [{ row: 7552, col: 8064 }, { row: 42, col: 4224 }, { row: 4096, col: 4096 }];
  const flipsAtFirstCell = [];
  for (const { id, name } of SAVED_MAPS) {
    const manifest = await readManifest(signal, id);
    check(manifest?.size === 8192 && manifest.model && modelName(manifest.model) === name
      && manifest.dt_s === 0.01 && manifest.steps === 7000 && manifest.version === 3 && manifest.precision === "float32",
      "The 8K manifest has the wrong parameters for " + name);
    const samples = await readCellSamples(manifest, cells, signal);
    check(samples[0] > 0 && samples[1] > 0 && samples[2] === 0, "The saved map fixture lacks crossings or a stable cell");
    flipsAtFirstCell.push(samples[0]);
    const pi = Math.fround(Math.PI);
    const spacing = Math.fround(2 * pi / manifest.size);
    const angle = (index: number) => Math.fround(-pi + Math.fround((index + 0.5) * spacing));
    for (const [index, { row, col }] of cells.entries()) {
      const trajectory = await simulateTrajectory([angle(col), angle(row), 0, 0],
        manifest.dt_s, 1000, signal, "float32", manifest.model);
      check(Math.abs(samples[index] - trajectory.firstFlipSample) <= 1,
        "The 8K tiles and playback disagree on a sampled flip for " + name);
    }
  }
  check(flipsAtFirstCell[0] !== flipsAtFirstCell[1], "Both saved entries loaded the same tiles");
}

async function testScaling() {
  const size = 1024;
  if (await gpuGridLimit() >= size) {
    const signal = new AbortController().signal;
    const pixels = previewSize(size);
    const stride = size / pixels;
    const steps = softwareGpu ? 12 : 40;
    let finished = false;
    for await (const frame of generateGpuMap(size, 0.01, steps, signal)) {
      check(frame.firstFlips.length === pixels ** 2, "The preview exceeded the display grid");
      if (frame.step < steps) {
        check(frame.fullFirstFlips === undefined, "The full grid was copied during a preview frame");
        continue;
      }
      const full = frame.fullFirstFlips;
      check(full?.length === size ** 2 && full.some(Boolean), "The finished map has no full-resolution flips");
      check(frame.firstFlips.every((sample, index) => {
        const { row, col } = mapPixel({ row: 0, col: 0, size }, pixels, Math.floor(index / pixels), index % pixels);
        return (row % stride === Math.floor(stride / 2)) && sample === full[row * size + col];
      }), "The preview and full-resolution cells disagree");
      finished = true;
    }
    check(finished, "The large grid did not reach its final step");
  }

  const view = zoomWindow({ row: 0, col: 0, size: 96 }, 96, { row: 95, col: 95 }, false);
  const corner = mapPixel(view, 48, 47, 47);
  check(view.size === 48 && corner.row === 95 && corner.col === 95, "Zoom changes the selected coordinates");
  const region = cellBounds({ row: 20, col: 6 }, { row: 3, col: 50 });
  const selected = sampleRegion(region, 32);
  check(selected.rows === 18 && selected.columns === 32
    && new Set(selected.cells.map(({ row, col }) => [row, col].join(","))).size === 18 * 32,
  "A comparison region did not produce distinct cells");
  check(selected.cells.every(({ row, col }) => row >= 3 && row <= 20 && col >= 6 && col <= 50),
    "A comparison point escaped its region");
  const thin = sampleRegion(cellBounds({ row: 0, col: 5 }, { row: 90, col: 5 }), 4);
  check(thin.columns === 1 && thin.cells.length === 4 && thin.cells[0].row - thin.cells[3].row > 60,
    "A thin region was sampled unevenly");
  const tiny = cellBounds({ row: 47, col: 27 }, { row: 47, col: 28 });
  check(sampleRegion(tiny, 32).cells.length === 2, "A small region repeated a cell");
  const nativeView = centeredSquare({ row: 0, col: 0, size: 8192 }, { row: 8191, col: 8191 }, REGION_VIEW_SIDE);
  const square = centeredSquare(nativeView, { row: 8191, col: 8191 }, REGION_SIDE + 2 * REGION_PADDING);
  const samplingArea = insetWindow(square, REGION_PADDING);
  const sampledGrid = sampleRegion(windowBounds(samplingArea), REGION_SAMPLE_SIDE);
  check(nativeView.size === 212 && square.size === 108 && square.row + square.size === 8192
    && square.col + square.size === 8192 && samplingArea.size === 104
    && samplingArea.row === square.row + 2 && samplingArea.col === square.col + 2
    && sampledGrid.rows === 26 && sampledGrid.columns === 26,
    "The padded square lost its two-cell margin or changed the sampling density");
  const { cells: sampledCells, columns: sampledColumns } = sampledGrid;
  check(sampledCells.every(({ row, col }, i) => {
    const left = sampledCells[i - 1];
    const above = sampledCells[i - sampledColumns];
    return (i % sampledColumns === 0 || col - left.col === 4)
      && (!above || above.row - row === 4);
  }), "The selected pendulums are not evenly spaced");
  check(flipColor(flipColors(1), 1) === "rgb(253 231 37)", "Playback lost its heatmap color");
  const moved = panWindow(view, 96, 10_000, -10_000);
  check(moved.row === 48 && moved.col === 0, "Panning escaped the map");
  check(boxPosition(region, { row: 0, col: 0, size: 96 }) !== null, "A visible region was not drawn");
  check(boxPosition(region, { row: 21, col: 3, size: 10 }) === null, "An off-screen region was drawn");
  const early = flipColors(1000).slice(3 * 20, 3 * 21);
  const late = flipColors(1000).slice(3 * 800, 3 * 801);
  check(early[2] > early[1] && late[1] > late[2], "Early and late flips use the same hue");

  const manifest: TileManifest = { version: 2, flip_criterion: "upright-crossing", size: 8192, tile_size: 256, dt_s: 0.01, steps: 7000 };
  const narrow = new ArrayBuffer(256 ** 2 * 2);
  new DataView(narrow).setUint16(0, 6000, true);
  check(decodeTileSamples(manifest, narrow)[0] === 6000, "A legacy tile sample was misread");
  const wide = new ArrayBuffer(256 ** 2 * 4);
  new DataView(wide).setUint32(0, 69999, true);
  const fine = { ...manifest, version: 3, precision: "float32", sample_bytes: 4, dt_s: 0.001, steps: 70000 } as const;
  check(decodeTileSamples(fine, wide)[0] === 69999, "A fine-step tile sample was truncated");
  const raster: RasterRequest = { type: "render", id: 1, view: { row: 0, col: 0, size: 3 }, pixels: 2, steps: 1 };
  const source = Uint16Array.of(0, 0, 0, 0, 1, 0, 0, 0, 0);
  const image = renderRows(source, 3, raster, 0, 2);
  check(image[0] === 226 && image[1] === 228 && image[2] === 214 && image[3] === 255,
    "The overview did not give a single cell its area-weighted contribution");
  check(image.every((value, i) => value === image[i % 4]), "Shared boundary cells should affect all four pixels equally");
  const top = renderRows(Uint16Array.of(0, 0, 1, 0), 2,
    { ...raster, view: { row: 0, col: 0, size: 2 } }, 1, 2);
  check(top[0] === 253 && top[1] === 231 && top[2] === 37
    && top[4] === 223 && top[5] === 228 && top[6] === 236,
    "Native pixels lost their color or row orientation");
}


const output = document.querySelector<HTMLElement>("#result")!;
Promise.all([testMap(), testScaling(), testTimeSteps(), testSavedModel()]).then(async ([frames]) => {
  await testParameterizedModels();
  const report = await testGenerationEstimate();
  await testStripedMap();
  output.dataset.result = "pass";
  output.textContent = "PASS: " + frames + " progressive frames, crossing regressions, time-step presets, 8K generation and saved samples, region selection, zoom, and model agreement across WebGPU and WebAssembly. " + report + ".";
}).catch((error: unknown) => {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
});
