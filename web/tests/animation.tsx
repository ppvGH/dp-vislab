import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import App from "../src/App";
import { MapMenus } from "../src/MapMenus";
import { PendulumComparison } from "../src/PendulumComparison";
import { sampleRegion } from "../src/map-view";
import { simulateWasmRegion } from "../src/pendulum-region";
import { simulateTrajectory, type RegionMotion, type RegionRequest, type State } from "../src/trajectory";
import { POINT_MASSES, type PendulumModel } from "../src/pendulum-model";
import { gpuGridLimit } from "../src/webgpu";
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
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 16));
  }
}

function checkInfoPanel() {
  const host = document.createElement("div");
  host.style.cssText = "position: fixed; top: 20dvh; left: 16px; width: min(300px, 90vw)";
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<MapMenus savedMaps={[]} generatedMaps={[]} onGenerate={() => {}}
      info={<div style={{ height: "100dvh" }}>Model details</div>} />));
    const trigger = host.querySelector<HTMLButtonElement>("#map-menu-info");
    const panel = host.querySelector<HTMLDivElement>("#map-panel-info");
    check(trigger && panel, "The Info menu fixture did not mount");
    flushSync(() => trigger.click());
    const { top, bottom } = panel.getBoundingClientRect();
    check(top >= 10 && bottom <= document.documentElement.clientHeight - 10,
      "The open Info panel extends beyond the visible page");
    panel.scrollTop = panel.scrollHeight;
    check(panel.scrollTop > 0, "The long Info panel does not scroll internally");
  } finally {
    root.unmount();
    host.remove();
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
  const pressEnter = () => !mapFrame.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  }));

  try {
    await until(() => button("Play"), "The region player did not mount");
    const slider = controls.querySelector<HTMLInputElement>("input[type=range]");
    const canvas = mapFrame.querySelector<HTMLCanvasElement>("canvas");
    const fade = mapFrame.querySelector(".animation-dim")?.getAnimations()[0];
    check(slider && canvas && fade?.effect?.getTiming().duration === 2000, "The player did not start a two-second fade");
    check(button("Play")?.disabled, "Playback could start before the fade finished");
    check(!pressEnter(), "Enter was handled during the fade");
    await until(() => mapFrame.querySelector(".playback-prompt")?.textContent?.includes("Press Enter"),
      "The Enter prompt did not appear after the fade");
    check(slider.valueAsNumber === 0 && hasColor(canvas, 255, 255, 255), "The pendulums moved or recolored before Enter");
    check(pressEnter(), "The prompt appeared before Enter could be handled");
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
      if (page === "single") {
        const angles = Array.from(host.querySelectorAll(".single-details dd")).slice(0, 2).map(dd => dd.textContent);
        const expected = [2.453, -2.7727].map(angle => "= " + (angle * 180 / Math.PI).toFixed(2) + "°");
        check(angles.join("/") === expected.join("/"), "Single did not use the heart demo's starting angles");
      }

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

async function checkMapModels() {
  if (await gpuGridLimit() < 96) return false;
  const fixture = document.querySelector<HTMLDivElement>("#player");
  check(fixture, "The model fixture is missing");
  const host = fixture;
  const originalUrl = location.href;
  history.replaceState(history.state, "", "#map");
  const root = createRoot(host);
  root.render(<App />);

  const button = (text: string) => Array.from(host.querySelectorAll("button"))
    .find(element => !element.closest("[hidden]") && element.textContent === text);
  function click(text: string) {
    const element = button(text);
    check(element && !element.disabled, text + " is unavailable");
    flushSync(() => element.click());
  }
  function change(selector: string, value: string) {
    const input = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
    check(input, "Missing control " + selector);
    const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
    check(setValue, "Control has no value setter");
    setValue.call(input, value);
    flushSync(() => input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })));
  }
  async function checkInfo(source: string, model: string, positions: string[], duration: number) {
    click("Info");
    const info = host.querySelector("#map-panel-info .map-info");
    check(info, "Info did not open");
    const value = (label: string) => Array.from(info.querySelectorAll("dt"))
      .find(term => term.textContent === label)?.nextElementSibling?.textContent;
    await until(() => value("Grid size") === source && value("Configuration") === model,
      "Info did not show the active map and model");
    check(value("Simulation time") === duration + " s", "Info showed the wrong map duration");
    const shown = Array.from(info.querySelectorAll(".map-model-rod dt"))
      .filter(term => term.textContent === "Position from pivot")
      .map(term => term.nextElementSibling?.textContent);
    check(shown.join(",") === positions.join(","), "Info showed the wrong point mass positions");
    click("Info");
  }
  const savedChoice = (model: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("#saved-maps button"))
    .find(choice => choice.textContent?.includes("8K · " + model));
  const generatedChoices = () => Array.from(host.querySelectorAll<HTMLButtonElement>("#generated-maps button"));
  function chooseMap(choice: HTMLButtonElement | null | undefined) {
    check(choice && !choice.disabled && !choice.closest("[hidden]"), "The map choice is unavailable");
    flushSync(() => choice.click());
  }
  function workspaceGeometry() {
    return Array.from(host.querySelectorAll(".map-navigation, .map-content, .map-sidebar"), panel => {
      const { x, y, width } = panel.getBoundingClientRect();
      return [x, y, width].join(",");
    }).join("|");
  }
  function mapPixels() {
    const canvas = host.querySelector<HTMLCanvasElement>("canvas.map");
    const context = canvas?.getContext("2d");
    check(canvas && context, "The map canvas is unavailable");
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  async function runGeneration(inBackground = false, stop = false) {
    await until(() => button("Estimate time")?.disabled === false, "The model could not be estimated");
    click("Estimate time");
    await until(() => button("Start generation")?.disabled === false, "The estimate did not finish");
    const originalFrame = globalThis.requestAnimationFrame;
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    const geometry = workspaceGeometry();
    try {
      // Hide the page while generation is waiting for its first paint.
      if (inBackground) globalThis.requestAnimationFrame = () => -1;
      click("Start generation");
      check(!host.querySelector(".generate-dialog"), "The generation dialog remained open after starting");
      check(host.querySelector(".map-header .generation-controls progress"), "Progress was missing from the header");
      check(workspaceGeometry() === geometry, "Generation moved the map or the side panels");
      if (stop) {
        const progress = host.querySelector<HTMLProgressElement>(".generation-controls progress");
        check(progress, "The progress bar is missing");
        await until(() => progress.value > 0 && progress.value < 1
          && mapPixels().some((channel, index) => index % 4 !== 3 && channel !== 255),
        "The map did not show a flip before it was stopped");
        click("Pause");
        check(button("Resume"), "The header did not expose Resume after pausing");
        const stoppedFrame = mapPixels();
        click("Resume");
        check(button("Pause"), "The header did not expose Pause after resuming");
        click("Stop");
        check(!host.querySelector(".generation-controls") && button("Generate new map")?.disabled === false,
          "Stopping did not remove the controls and restore generation");
        return stoppedFrame;
      }
      if (inBackground) {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      }
      await until(() => !host.querySelector(".generation-controls"),
        inBackground ? "The map did not finish with the page hidden" : "The generated map did not finish", 15000);
    } finally {
      if (inBackground) {
        globalThis.requestAnimationFrame = originalFrame;
        if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
        else Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      }
    }
  }
  async function checkSingle(expected: number) {
    location.hash = "single";
    await until(() => button("Use angles")?.disabled === false, "Single did not accept manual angles");
    change('input[name="theta1"]', "174");
    change('input[name="theta2"]', "150");
    click("Use angles");
    await until(() => button("Play animation"), "The manual angle confirmation did not open");
    click("Play animation");
    await until(() => host.querySelector(".single-flip-time dd")?.textContent === "= " + expected.toFixed(2) + " s",
      "Single with manual angles did not use the active map's model", 15000);
    location.hash = "map";
    await until(() => button("Select map"), "The map menu did not return");
  }

  try {
    await until(() => button("Select map"), "The model test could not open the map");
    const mapDuration = () => host.querySelector<HTMLInputElement>(".map-duration input");
    check(mapDuration()?.max === "70" && mapDuration()?.value === "70", "The saved map must open at its 70 s horizon");
    const entries = Array.from(host.querySelectorAll(".map-menu-toggle"), element => element.textContent);
    check(entries.join("|") === "Select map|Generate new map|Animations|Info", "The left menu has the wrong entries or order");
    click("Select map");
    await until(() => savedChoice("Uniform rods")?.disabled === false && savedChoice("Point masses")?.disabled === false,
      "The 8K maps did not load");
    check(savedChoice("Uniform rods")?.getAttribute("aria-current") === "true" && generatedChoices().length === 0,
      "The demo did not start with the saved Uniform rods map");
    await checkInfo("8192 × 8192", "Uniform rods", [], 70);
    click("Select map");
    chooseMap(savedChoice("Point masses"));
    await checkInfo("8192 × 8192", "Point masses", ["100%", "100%"], 70);

    click("Generate new map");
    await until(() => host.querySelector("#model-preset"), "The model controls did not open");
    const generationDuration = host.querySelector<HTMLInputElement>(".generate-dialog input[type=range]");
    check(generationDuration?.max === "120" && generationDuration.value === "70", "Generation must offer 120 s and default to 70 s");
    change("#generate-grid", "96");
    change(".generate-dialog input[type=range]", "10");
    change("#model-preset", "Uniform rods");
    click("Customize");
    const field = (rod: number, label: string) => `input[aria-label="Rod ${rod} ${label}"]`;
    const update = (rod: number, label: string, value: string) => change(field(rod, label), value);
    const mass = host.querySelector<HTMLInputElement>(field(2, "Rod mass (kg)"));
    check(mass?.value === "1", "Uniform rods did not set the rod mass");
    check(host.querySelector(field(2, "Position from pivot (%)")), "Generate hid the position control for Uniform rods");
    update(2, "Rod mass (kg)", "0");
    await until(() => host.querySelector(".generate-model [role=alert]")?.textContent?.includes("degenerate")
      && button("Estimate time")?.disabled, "A degenerate inertia matrix was accepted");
    update(2, "Rod mass (kg)", "1");
    update(1, "Length (m)", "1.5");
    update(1, "Point mass (kg)", "1.2");
    update(1, "Position from pivot (%)", "50");
    update(2, "Length (m)", "0.75");
    await runGeneration(true);
    await checkInfo("96 × 96", "Custom", ["50%"], 10);

    // Both models flip from these manual angles, at different times.
    const custom: PendulumModel = [{ l: 1.5, mu: 1, m: 1.2, p: 0.5 }, { l: 0.75, mu: 1, m: 0, p: 1 }];
    const initial: State = [174 * Math.PI / 180, 150 * Math.PI / 180, 0, 0];
    const signal = new AbortController().signal;
    const [customTrack, savedTrack] = await Promise.all([custom, POINT_MASSES].map(model =>
      simulateTrajectory(initial, 0.01, 1000, signal, "float32", model)));
    check(customTrack.firstFlipSample > 0 && savedTrack.firstFlipSample > 0
      && customTrack.firstFlipSample !== savedTrack.firstFlipSample, "Manual angle fixture must distinguish the models");
    await checkSingle(customTrack.firstFlipSample / 100);

    click("Select map");
    chooseMap(savedChoice("Point masses"));
    await checkInfo("8192 × 8192", "Point masses", ["100%", "100%"], 70);
    await checkSingle(savedTrack.firstFlipSample / 100);

    click("Select map");
    chooseMap(generatedChoices()[0]);
    await checkInfo("96 × 96", "Custom", ["50%"], 10);
    await checkSingle(customTrack.firstFlipSample / 100);

    for (const [model, duration] of [["Uniform rods", "11"], ["Point masses", "12"], ["Uniform rods", "120"]]) {
      click("Generate new map");
      await until(() => host.querySelector("#model-preset"), "The generation dialog did not reopen");
      change("#model-preset", model);
      change(".generate-dialog input[type=range]", duration);
      await runGeneration();
      check(mapDuration()?.max === duration && mapDuration()?.value === duration,
        "The generated map slider did not reach its actual horizon");
    }

    click("Select map");
    const recent = generatedChoices();
    check(recent.length === 3 && recent.every((choice, index) => choice.textContent?.includes(`· ${[120, 12, 11][index]} s ·`)),
      "Select map did not keep the last three generated maps in reverse completion order");
    chooseMap(recent[2]);
    await checkInfo("96 × 96", "Uniform rods", [], 11);
    check(mapDuration()?.max === "11", "The map slider did not follow the restored map");
    click("Select map");
    check(generatedChoices()[2].getAttribute("aria-current") === "true", "Select map did not mark the restored map as active");
    click("Generate new map");
    change(".generate-dialog input[type=range]", "13");
    const stoppedFrame = await runGeneration(false, true);
    check(stoppedFrame, "The stopped map has no captured frame");
    click("Select map");
    const stopped = generatedChoices()[0];
    check(generatedChoices().length === 3 && stopped?.textContent?.includes("Stopped"),
      "The stopped map was not saved as the newest generated map");
    check(stopped.getAttribute("aria-current") === "true", "The stopped map was not the active result");
    chooseMap(savedChoice("Uniform rods"));
    click("Select map");
    chooseMap(stopped);
    await until(() => {
      const restored = mapPixels();
      return restored.length === stoppedFrame.length && restored.every((value, index) => value === stoppedFrame[index]);
    }, "Reopening the stopped map did not restore the last partial frame");
    check(host.querySelector(".map-legend .map-hint")?.textContent?.includes("Pending at stop"),
      "The restored map no longer distinguishes pending cells");
    return true;
  } finally {
    root.unmount();
    history.replaceState(history.state, "", originalUrl);
  }
}

const output = document.querySelector<HTMLElement>("#result");
check(output, "Test result element is missing");
try {
  checkInfoPanel();
  await checkCancellation();
  await checkWorker("float32");
  await checkPlayer(await checkWorker("float64"));
  await checkDemos();
  const mapModels = await checkMapModels();
  output.dataset.result = "pass";
  output.textContent = "PASS: Info panel bounds, WebAssembly worker frames, first flips, cancellation, manual playback, radian entry, demo autoplay."
    + (mapModels ? " Non-shifting generation controls, paused and stopped maps, background generation, saved and generated maps, and manual angles with the active model."
      : " Map switching test requires WebGPU.");
} catch (error) {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
}
