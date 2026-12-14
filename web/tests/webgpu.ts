import { generateGpuMap, simulateGpuTrajectory } from "../src/webgpu";
import type { State } from "../src/trajectory";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function firstFlip(states: State[]): number {
  const anchors = states[0].slice(0, 2);
  const directions = [0, 0];
  for (let step = 1; step < states.length; step++) {
    for (let arm = 0; arm < 2; arm++) {
      const current = states[step][arm];
      const previous = states[step - 1][arm];
      const direction = Math.sign(current - previous);
      if (direction === 0) continue;
      if (directions[arm] && directions[arm] !== direction) anchors[arm] = previous;
      directions[arm] = direction;
      if (Math.abs(current - anchors[arm]) >= 2 * Math.PI) return step;
    }
  }
  return 0;
}

async function testMap() {
  const size = 96;
  const dt = 0.01;
  const steps = 1000;
  const signal = new AbortController().signal;
  const cases = [
    { row: 14, col: 63, expected: 599 },
    { row: 88, col: 94, expected: 386 },
  ];
  const appearedAt = [0, 0];
  let previous: Uint32Array = new Uint32Array(size ** 2);
  let end = 0;
  let frames = 0;
  for await (const frame of generateGpuMap(size, dt, steps, signal)) {
    check(frame.step > end && frame.step <= steps, "Simulated time did not advance");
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
  check(appearedAt[1] > 0 && appearedAt[1] < appearedAt[0], "Cells did not appear in flip order");
  check(previous[48 * size + 48] === 0, "A stable cell was marked as flipped");

  for (const { row, col, expected } of cases) {
    const sample = previous[row * size + col];
    check(sample > 0 && Math.abs(sample - expected) <= 2, "A regression cell flipped at the wrong time");
    const trajectory = await simulateGpuTrajectory(size, row, col, dt, steps, signal);
    check(trajectory.states.length === steps + 1, "The trajectory is missing samples");
    check(trajectory.firstFlipSample === sample, "Map and animation disagree");
    check(firstFlip(trajectory.states) === sample, "The animated arms did not reach a full flip at the reported step");
  }
  return frames;
}

const output = document.querySelector<HTMLElement>("#result")!;
testMap().then((frames) => {
  output.dataset.result = "pass";
  output.textContent = "PASS: " + frames + " progressive frames, both flip regressions, and matching trajectories.";
}, (error: unknown) => {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
});
