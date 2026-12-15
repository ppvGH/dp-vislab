import { generateGpuMap, gpuGridLimit, previewSize, simulateGpuTrajectory } from "../src/webgpu";
import {
  decodeTileSamples, halfResolutionSample, halfResolutionView, recenterSavedView,
  savedCell, savedOpening, savedOverview, type TileManifest,
} from "../src/saved-tiles";
import type { State } from "../src/trajectory";
import { boxPosition, cellBounds, flipColors, mapPixel, panWindow, sampleRegion, zoomWindow } from "../src/map-view";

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

  for (const { row, col, expected } of cases) {
    const sample = previous[row * size + col];
    check(sample > 0 && Math.abs(sample - expected) <= 2, "A regression cell flipped at the wrong time");
    const trajectory = await simulateGpuTrajectory(size, row, col, dt, steps, signal);
    check(trajectory.states.length === steps + 1, "The trajectory is missing samples");
    check(trajectory.firstFlipSample === sample, "Map and animation disagree");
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
  }
}

async function testScaling() {
  const size = 1024;
  if (await gpuGridLimit() >= size) {
    const signal = new AbortController().signal;
    const pixels = previewSize(size);
    const stride = size / pixels;
    const steps = 40;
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
  const selected = sampleRegion(region, 9);
  check(selected.length === 9 && new Set(selected.map(({ row, col }) => [row, col].join(","))).size === 9,
    "A comparison region did not produce distinct cells");
  check(selected.every(({ row, col }) => row >= 3 && row <= 20 && col >= 6 && col <= 50),
    "A comparison point escaped its region");
  const thin = sampleRegion(cellBounds({ row: 0, col: 5 }, { row: 90, col: 5 }), 4);
  check(thin.length === 4 && thin[0].row - thin[3].row > 60, "A thin region was sampled unevenly");
  const tiny = cellBounds({ row: 47, col: 27 }, { row: 47, col: 28 });
  check(sampleRegion(tiny, 9).length === 2, "A small region repeated a cell");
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
  const opening = savedOpening(manifest);
  const half = halfResolutionView(opening);
  check(opening.level === 8192 && opening.size === 256, "The map did not open at native resolution");
  check(half.level === 4096 && half.row * 2 === opening.row && half.col * 2 === opening.col
    && half.size * 2 === opening.size, "The opening comparison covers different areas");
  const edge = { level: 8192, row: 7935, col: 7936, size: 256 };
  const edgeHalf = halfResolutionView(edge);
  const edgeSamples = new Uint16Array(edgeHalf.size ** 2);
  edgeSamples[128 * edgeHalf.size + 128] = 1234;
  check(halfResolutionSample({ manifest, address: edgeHalf, samples: edgeSamples }, edge, { row: 255, col: 255 })
    === 1234, "The 4K image shifted when the native view crossed a tile boundary");

  const overview = savedOverview(manifest);
  check(overview.size === 1024 && overview.level === 1024, "The full view lost its 1024-sample overview");
  const anchor = { row: 1023, col: 1023 };
  const lastOverviewCell = savedCell(manifest, overview, anchor);
  check(lastOverviewCell.row === 8188 && lastOverviewCell.col === 8188, "An overview sample mapped to the wrong conditions");
  const nativeCorner = recenterSavedView(overview, manifest.size, anchor);
  const last = savedCell(manifest, nativeCorner, anchor);
  check(last.row === 8191 && last.col === 8191, "The native view does not reach the grid boundary");
  const center = recenterSavedView(overview, 2048, { row: 300, col: 700 });
  check(center.row === 89 && center.col === 889, "Zoom did not preserve the selected center");
}


const output = document.querySelector<HTMLElement>("#result")!;
Promise.all([testMap(), testScaling(), testTimeSteps()]).then(([frames]) => {
  output.dataset.result = "pass";
  output.textContent = "PASS: " + frames + " progressive frames, crossing regressions, time-step presets, tile formats, region selection, zoom and matching trajectories.";
}, (error: unknown) => {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
});
