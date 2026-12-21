import { createRoot } from "react-dom/client";
import App from "../src/App";
import { flipColor, flipColors } from "../src/map-view";
import { FLIP_CRITERION, localTileReader, readLocalCellSamples, readLocalMap, type TileManifest } from "../src/saved-tiles";
import "../src/index.css";

const size = 32768;
const width = 256;
const center = size / 2;
const dt = 0.01;
const steps = 7000;
const manifest: TileManifest = {
  version: 3, size, tile_size: width, dt_s: dt, steps,
  flip_criterion: FLIP_CRITERION, precision: "float64", sample_bytes: 2,
  model: [{ l: 1.5, mu: 1, m: 0, p: 1 }, { l: 0.75, mu: 0.5, m: 1, p: 0.5 }],
};
const palette = flipColors(steps);

function nativeSample(row: number, col: number) {
  return 80 + (row >= center ? 40 : 0) + (col >= center ? 20 : 0) + 3 * (row % 7) + col % 11;
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function checkReadError(read: Promise<unknown>, message: string) {
  const error = await read.then(() => "", (reason: unknown) => String(reason));
  check(error.includes(message), `Expected “${message}”, received “${error}”`);
}

async function checkInvalidTiles() {
  const manifestFile = (data: TileManifest) => new File([JSON.stringify(data)], "manifest.json");
  const files = new Map([["manifest.json", manifestFile({ ...manifest, size: 1000 })]]);
  await checkReadError(readLocalMap("invalid size", { files }), "The map manifest is invalid");

  files.set("manifest.json", manifestFile(manifest));
  const local = await readLocalMap("incomplete map", { files });
  const tile = "256/0-0.bin.gz";
  const read = localTileReader(local);
  const signal = new AbortController().signal;
  await checkReadError(read(256, 0, 0, signal), `Missing ${tile}`);
  files.set(tile, new File([new Uint8Array(4)], "0-0.bin.gz"));
  await checkReadError(read(256, 0, 0, signal), "The saved map tile has the wrong length");
}

async function until(condition: () => unknown, message: string, timeout = 12000) {
  const end = performance.now() + timeout;
  while (!condition()) {
    check(performance.now() < end, message);
    await new Promise<void>(resolve => setTimeout(resolve, 25));
  }
}

async function gzipTile(sample: (row: number, col: number) => number) {
  const bytes = new DataView(new ArrayBuffer(width ** 2 * 2));
  for (let row = 0; row < width; row++) {
    for (let col = 0; col < width; col++) bytes.setUint16(2 * (row * width + col), sample(row, col), true);
  }
  const compressed = new Blob([bytes.buffer]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(compressed).blob();
}

async function fixture() {
  const files = new Map<string, Blob>([["manifest.json", new Blob([JSON.stringify(manifest)])]]);
  for (let level = width; level <= size; level *= 2) {
    const side = level / width;
    const lo = side <= 4 ? 0 : side / 2 - 3;
    const hi = side <= 4 ? side : side / 2 + 3;
    const overview = level < size ? await gzipTile(() => level === width ? 600 : 300) : null;
    for (let row = lo; row < hi; row++) {
      for (let col = lo; col < hi; col++) {
        files.set(`${level}/${row}-${col}.bin.gz`, overview ?? await gzipTile((y, x) =>
          nativeSample(row * width + y, col * width + x)));
      }
    }
  }
  files.set(`${size}/127-127.bin.gz`, await gzipTile((row, col) => nativeSample(size - width + row, size - width + col)));
  return files;
}

async function writeFixture(target: FileSystemDirectoryHandle, files: Map<string, Blob>) {
  for (const [path, content] of files) {
    const [part, filename] = path.split("/");
    const folder = filename ? await target.getDirectoryHandle(part, { create: true }) : target;
    const file = await folder.getFileHandle(filename ?? part, { create: true });
    const writer = await file.createWritable();
    await writer.write(content);
    await writer.close();
  }
}

function withColor(canvas: HTMLCanvasElement, colors: readonly (readonly number[])[]) {
  const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] === 255 && colors.some(rgb => rgb.every((value, channel) => value === data[index + channel]))) return true;
  }
  return false;
}

async function checkLocalMap(host: HTMLElement) {
  const files = await fixture();
  const useFileInput = new URLSearchParams(location.search).has("file-input");
  const storage = useFileInput ? undefined : await navigator.storage.getDirectory?.();
  const id = "dp-vislab-test-" + crypto.randomUUID();
  const directory = await storage?.getDirectoryHandle(id, { create: true });
  const picker = Object.getOwnPropertyDescriptor(globalThis, "showDirectoryPicker");
  const gpu = Object.getOwnPropertyDescriptor(navigator, "gpu");
  const originalUrl = location.href;
  const root = createRoot(host);
  try {
    if (directory) await writeFixture(directory, files);
    Object.defineProperty(globalThis, "showDirectoryPicker", {
      configurable: true, value: directory ? async () => directory : undefined,
    });
    Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined });
    const localFiles = new Map(Array.from(files, ([path, blob]) => [path, new File([blob], path.split("/").at(-1)!)]));
    const local = await readLocalMap("fixture", directory ? { directory } : { files: localFiles });
    const coords = [{ row: 32767, col: 32767 }, { row: center, col: center - 1 }, { row: center - 1, col: center }];
    const values = await readLocalCellSamples(local.manifest, localTileReader(local), coords, new AbortController().signal);
    check(values.every((value, i) => value === nativeSample(coords[i].row, coords[i].col)),
      "The 32K native tile lookup returned the wrong cells");

    history.replaceState(history.state, "", "#map");
    root.render(<App />);
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find(element =>
      !element.closest("[hidden]") && (element.textContent === label || element.getAttribute("aria-label") === label));
    function click(label: string) {
      const target = button(label);
      check(target && !target.disabled, label + " is unavailable");
      target.click();
    }
    const canvas = () => host.querySelector<HTMLCanvasElement>("canvas.map");
    const enter = () => canvas()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const color = (sample: number) => Array.from(palette.slice(3 * sample, 3 * sample + 3));
    const field = (label: string) => Array.from(host.querySelectorAll("#map-panel-info dt"))
      .find(node => node.textContent === label)?.nextElementSibling?.textContent;

    await until(() => button("Select map"), "The map viewer did not open");
    click("Select map");
    await until(() => button("Open local map"), "The local map option is missing");
    if (directory) click("Open local map");
    else {
      const input = host.querySelector<HTMLInputElement>("input[webkitdirectory]");
      check(input, "The directory input is missing");
      let opened = false;
      input.click = () => { opened = true; };
      click("Open local map");
      check(opened, "Open local map did not open the directory input");

      const corrupt = new File(["{"], "manifest.json");
      Object.defineProperty(corrupt, "webkitRelativePath", { value: "broken/manifest.json" });
      const brokenFolder = new DataTransfer();
      brokenFolder.items.add(corrupt);
      input.files = brokenFolder.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await until(() => host.querySelector('[role="alert"]')?.textContent?.includes("Could not read manifest.json as JSON"),
        "A malformed manifest did not show a readable import error");
      click("Info");
      check(field("Source") === "Saved", "A failed import replaced the active saved map");
      click("Info");

      click("Select map");
      await until(() => button("Open local map"), "The directory input could not be reopened after an error");
      click("Open local map");
      const transfer = new DataTransfer();
      for (const [path, file] of localFiles) {
        Object.defineProperty(file, "webkitRelativePath", { value: `fixture/${path}` });
        transfer.items.add(file);
      }
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await until(() => canvas() && withColor(canvas()!, [color(300)]), "The local overview did not render");
    check(!host.querySelector('[role="alert"]'), "A successful import did not clear the error");
    click("Info");
    await until(() => field("Source") === "Local folder", "The local map was not selected");
    check(field("Grid size") === "32768 × 32768" && field("Precision") === "float64"
      && field("Configuration") === "Custom" && field("Simulation time") === "70 s", "Info did not use the imported manifest");
    click("Info");
    await until(() => button("Zoom in")?.disabled === false, "Zoom is unavailable");
    click("Zoom in");
    await until(() => button("Pan")?.disabled === false, "Zoom did not enable panning");
    click("Native detail");
    await until(() => {
      const surface = canvas();
      if (!surface) return false;
      const midpoint = Math.floor(surface.width / 2);
      const data = surface.getContext("2d")!.getImageData(midpoint, surface.height - 1 - midpoint, 1, 1).data;
      return color(nativeSample(center, center)).every((value, i) => data[i] === value);
    }, "Native detail did not render the correct center cell");
    const beforePan = canvas()?.toDataURL();
    canvas()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await until(() => canvas()?.toDataURL() !== beforePan, "Panning did not render a different native region");

    location.hash = "single";
    await until(() => host.querySelector(".map-header h1")?.textContent === "Single pendulum animation", "Single did not open");
    enter();
    await until(() => button("Play animation"), "Single did not select the center cell");
    click("Play animation");
    const flipTime = (nativeSample(center, center) * dt).toFixed(2);
    await until(() => host.querySelector(".single-flip-time dd")?.textContent === `= ${flipTime} s`,
      "Single did not report the native tile's flip time", 20000);
    check(host.querySelector(".single-details dd")?.textContent === "= 0.01°", "The center cell angle was wrong");

    location.hash = "multiple";
    await until(() => host.querySelector(".map-header h1")?.textContent === "Multiple pendulums animation", "Multiple did not open");
    enter();
    await until(() => host.querySelector(".animation-instructions")?.textContent?.includes("Position the square"),
      "Multiple did not open the native selection");
    enter();
    await until(() => button("Play")?.disabled === false, "The imported region could not be animated", 30000);
    const overlay = host.querySelector<HTMLCanvasElement>("canvas.animation-overlay");
    const slider = host.querySelector<HTMLInputElement>(".playback-position input");
    check(overlay && overlay.getAttribute("aria-label")?.includes("676") && slider?.max === "7000",
      "Multiple did not use the sampled 26 × 26 field and the imported horizon");
    check(withColor(overlay, [[255, 255, 255]]), "The pendulums did not start white");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(slider, "200");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    const expected = new Set<number>();
    for (let offset = -50; offset < 52; offset += 4) expected.add(nativeSample(center + offset, center + offset));
    await until(() => slider.getAttribute("aria-valuetext") === "2.00 s" && withColor(overlay, Array.from(expected, color)),
      `The imported flip did not apply its map color (${flipColor(palette, nativeSample(center, center))})`);
  } finally {
    root.unmount();
    history.replaceState(history.state, "", originalUrl);
    if (picker) Object.defineProperty(globalThis, "showDirectoryPicker", picker);
    else Reflect.deleteProperty(globalThis, "showDirectoryPicker");
    if (gpu) Object.defineProperty(navigator, "gpu", gpu);
    else Reflect.deleteProperty(navigator, "gpu");
    if (storage && directory) await storage.removeEntry(id, { recursive: true });
  }
}

const output = document.querySelector<HTMLElement>("#result")!;
try {
  await checkInvalidTiles();
  await checkLocalMap(document.querySelector<HTMLElement>("#viewer")!);
  output.dataset.result = "pass";
  output.textContent = "PASS: sparse 32K folder, tile addressing, zoom and pan, native detail, and Single and Multiple playback without WebGPU."
    + " Invalid manifests and missing or truncated tiles are rejected."
    + (new URLSearchParams(location.search).has("file-input") ? " The directory input recovers after a failed import." : "");
} catch (error) {
  output.dataset.result = "fail";
  output.textContent = "FAIL: " + String(error);
}
