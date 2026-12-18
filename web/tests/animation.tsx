import { createRoot } from "react-dom/client";
import App from "../src/App";
import { PendulumComparison } from "../src/PendulumComparison";
import { sampleRegion } from "../src/map-view";
import { simulateWasmRegion } from "../src/pendulum-region";
import { simulateTrajectory, type RegionMotion, type RegionRequest, type State } from "../src/trajectory";
import "../src/index.css";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const states: State[] = [
  [2.9, -1.22, 0, 0], [0, 0, 0, 0],
  [-2.9, 1.22, 0, 0], [1.05, 0.5, 0, 0],
];
const request: RegionRequest = { states, dt: 0.002, steps: 1103, precision: "float64" };

async function checkWorker(precision: RegionRequest["precision"]): Promise<RegionMotion> {
  const { dt, steps } = request;
  const signal = new AbortController().signal;
  const [field, singles] = await Promise.all([
    simulateWasmRegion({ ...request, precision }, signal),
    Promise.all(states.map((state) => simulateTrajectory(state, dt, steps, signal, precision))),
  ]);
  const { stride } = field;
  const frames = Math.ceil(steps / stride) + 1;
  check(stride > 1 && steps % stride !== 0, "The fixture must exercise the final partial frame");
  check(field.dt === dt && field.steps === steps && field.angles.length === frames * states.length * 2,
    "The worker returned the wrong playback interval");
  check(field.firstFlips[0] > 0 && field.firstFlips[1] === 0, "The fixture must include a flip and an equilibrium");

  for (const [index, single] of singles.entries()) {
    check(field.firstFlips[index] === single.firstFlipSample, "Worker and single first flips disagree");
    for (let frame = 0; frame < frames; frame++) {
      const expected = single.states[Math.min(frame * stride, steps)];
      const offset = (frame * states.length + index) * 2;
      check(field.angles[offset] === Math.fround(expected[0]) && field.angles[offset + 1] === Math.fround(expected[1]),
        "Worker and single playback angles disagree");
    }
  }
  return field;
}

async function checkCancellation() {
  const controller = new AbortController();
  const pending = simulateWasmRegion(request, controller.signal);
  controller.abort();
  const failure: unknown = await pending.catch((error: unknown) => error);
  check(failure === controller.signal.reason, "Cancelling a worker should reject the pending playback request");
}

async function until(condition: () => unknown, message: string, timeout = 5000) {
  const deadline = performance.now() + timeout;
  while (!condition()) {
    check(performance.now() < deadline, message);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

function hasColor(canvas: HTMLCanvasElement, red: number, green: number, blue: number): boolean {
  const context = canvas.getContext("2d");
  check(context, "Canvas 2D context is unavailable");
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === red && data[i + 1] === green && data[i + 2] === blue && data[i + 3] === 255) return true;
  }
  return false;
}

async function checkPlayer(motion: RegionMotion) {
  const mapFrame = document.querySelector<HTMLDivElement>("#map");
  const controls = document.querySelector<HTMLDivElement>("#player");
  check(mapFrame && controls, "The player fixture is missing");
  const root = createRoot(controls);
  const viewport = { row: 0, col: 0, size: 2 };
  const grid = sampleRegion({ minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 }, 2);
  const colors = states.map(() => "rgb(33 145 140)");
  root.render(<PendulumComparison mapFrame={mapFrame} digits={3} animation={{
    kind: "region", viewport, grid, motion, flipColors: colors,
  }} />);

  const button = (text: string) => Array.from(controls.querySelectorAll("button"))
    .find((element) => element.textContent === text);
  const pressEnter = () => mapFrame.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  }));

  try {
    await until(() => button("Play"), "The region player did not mount");
    const slider = controls.querySelector<HTMLInputElement>("input[type=range]");
    const canvas = mapFrame.querySelector<HTMLCanvasElement>("canvas");
    const fade = mapFrame.querySelector(".animation-dim")?.getAnimations()[0];
    check(slider && canvas && fade?.effect?.getTiming().duration === 2000, "The player did not start a two-second fade");
    check(button("Play")?.disabled, "Playback could start before the fade finished");
    pressEnter();
    await until(() => mapFrame.querySelector(".playback-prompt")?.textContent?.includes("Press Enter"),
      "The Enter prompt did not appear after the fade");
    check(slider.valueAsNumber === 0 && hasColor(canvas, 255, 255, 255), "The pendulums moved or recolored before Enter");
    pressEnter();
    await until(() => slider.valueAsNumber > 0, "Enter did not start playback");
    const pause = button("Pause");
    check(pause, "Playback did not expose a Pause control");
    pause.click();
    await until(() => button("Play"), "Pause did not stop playback");

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    check(setValue, "The range input cannot be set");
    const afterFlip = motion.firstFlips[0] + 1;
    setValue.call(slider, String(afterFlip));
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    const selectedTime = (afterFlip * motion.dt).toFixed(3) + " s";
    await until(() => slider.getAttribute("aria-valuetext") === selectedTime && hasColor(canvas, 33, 145, 140),
      "Seeking past the flip did not draw the selected frame with the first-flip color");
    check(slider.valueAsNumber === afterFlip, "Seeking did not hold the selected frame");
    button("Stop")?.click();
    await until(() => slider.valueAsNumber === 0 && hasColor(canvas, 255, 255, 255), "Stop did not restore the initial frame");
    button("Restart")?.click();
    await until(() => slider.valueAsNumber > 0 && button("Pause"), "Restart did not resume playback from the beginning");
  } finally {
    root.unmount();
  }
}

async function checkDemos() {
  const host = document.querySelector<HTMLDivElement>("#player");
  check(host, "The demo fixture is missing");
  const originalUrl = location.href;
  history.replaceState(history.state, "", "#single");
  const root = createRoot(host);
  root.render(<App />);

  const demoButton = () => host.querySelector<HTMLButtonElement>(".animation-demo button");
  const playbackButton = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(".playback-controls button"))
    .find((button) => button.textContent === text);

  try {
    for (const [page, title] of [["single", "Single pendulum animation"], ["multiple", "Multiple pendulums animation"]]) {
      if (location.hash !== `#${page}`) location.replace(`#${page}`);
      await until(() => host.querySelector("h1")?.textContent === title && demoButton()?.disabled === false,
        `${title} did not offer Watch demo`);
      if (page === "single") await checkRadianEntry(host);
      const watch = demoButton();
      check(watch?.textContent === "Watch demo", `${title} has no Watch demo button`);
      watch.click();

      const fadeAnimation = () => host.querySelector(".animation-dim")?.getAnimations()[0];
      await until(fadeAnimation, `${title} demo did not reach the fade`, 15000);
      const fade = fadeAnimation();
      const slider = host.querySelector<HTMLInputElement>(".playback-position input");
      const duration = fade?.effect?.getComputedTiming().activeDuration;
      check(fade && slider && typeof duration === "number" && duration > 0 && Number.isFinite(duration),
        `${title} demo has no timed fade or playback slider`);

      fade.pause();
      fade.currentTime = duration / 2;
      await fade.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      check(slider.valueAsNumber === 0 && playbackButton("Play")?.disabled, `${title} demo started during the fade`);

      fade.play();
      await until(() => slider.valueAsNumber > 0, `${title} demo did not start automatically after the fade`);
      check(fade.playState === "finished" && playbackButton("Pause"), `${title} demo started before the fade finished`);
    }
  } finally {
    root.unmount();
    history.replaceState(history.state, "", originalUrl);
  }
}

async function checkRadianEntry(host: HTMLElement) {
  const form = host.querySelector<HTMLFormElement>(".angle-entry");
  const unit = form?.querySelector<HTMLSelectElement>("select");
  const theta1 = form?.querySelector<HTMLInputElement>("[name=theta1]");
  const theta2 = form?.querySelector<HTMLInputElement>("[name=theta2]");
  check(form && unit && theta1 && theta2, "Single did not offer an angle unit selector");
  theta1.value = "90";
  unit.value = "radians";
  unit.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => theta1.max === String(Math.PI), "The range did not update to radians");
  check(theta1.valueAsNumber === Math.PI / 2, "Changing units altered the first angle");
  theta2.value = String(-Math.PI / 4);
  form.requestSubmit();
  const confirmation = () => host.querySelector<HTMLDialogElement>(".confirm-pendulum[open]");
  await until(confirmation, "Entering radians did not open the confirmation");
  check(confirmation()?.textContent?.includes("θ₁ 90.00° · θ₂ -45.00°"), "Confirmation showed the wrong angles in degrees");
  confirmation()?.querySelector("button")?.click();
  await until(() => !confirmation(), "The angle confirmation did not close");
  unit.value = "degrees";
  unit.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => theta2.max === "180", "The range did not return to degrees");
  check(theta2.valueAsNumber === -45, "Returning to degrees altered the second angle");
}

const output = document.querySelector<HTMLElement>("#result");
check(output, "Test result element is missing");
try {
  await checkCancellation();
  await checkWorker("float32");
  await checkPlayer(await checkWorker("float64"));
  await checkDemos();
  output.dataset.result = "pass";
  output.textContent = "PASS: WebAssembly worker frames, first flips, cancellation, manual playback, radian entry, and demo autoplay after the fade in both modes.";
} catch (error) {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
}
