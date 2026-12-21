import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import coverage from "istanbul-lib-coverage";
import instrument from "istanbul-lib-instrument";
import sourceMaps from "istanbul-lib-source-maps";
import reports from "istanbul-reports";
import report from "istanbul-lib-report";
import { createServer, normalizePath } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const sources = normalizePath(join(root, "src"));
const output = join(root, "coverage");
const coverageMap = coverage.createCoverageMap({});
const initialCoverage = new Map();
const instrumenter = instrument.createInstrumenter({
  esModules: true,
  produceSourceMap: true,
  coverageGlobalScope: "globalThis",
  coverageGlobalScopeFunc: false,
});

const server = await createServer({
  root,
  logLevel: "warn",
  server: { host: "127.0.0.1", port: 0, strictPort: true, hmr: false },
  plugins: [{
    name: "browser-test-coverage",
    enforce: "post",
    transform(code, id) {
      const file = normalizePath(id.split("?")[0]);
      if (!file.startsWith(`${sources}/`) || !/\.tsx?$/.test(file) || file.endsWith(".d.ts")) return;
      const inputMap = this.getCombinedSourcemap();
      // Vite adds a query to the worker entry URL. Report the original file.
      inputMap.sources = inputMap.sources.map(source => source.split("?")[0]);
      let js = instrumenter.instrumentSync(code, file, inputMap);
      initialCoverage.set(file, instrumenter.lastFileCoverage());
      if (file.endsWith(".worker.ts")) {
        // A worker can be terminated as soon as its result reaches the page.
        // Send its counters first and omit the frequent progress-only messages.
        js += `\n{
          const send = self.postMessage.bind(self);
          self.postMessage = (message, ...options) => {
            if (message?.type !== "progress") send({ dpVislabWorkerCoverage: globalThis.__coverage__ });
            send(message, ...options);
          };
        }`;
      }
      return { code: js, map: instrumenter.lastSourceMap() };
    },
  }],
});

const softwareGpu = process.argv.includes("--software-gpu");
const suites = [
  "tests/local-maps.html",
  "tests/local-maps.html?file-input",
  "tests/animation.html",
  `tests/webgpu.html${softwareGpu ? "?software-gpu" : ""}`,
];

async function waitForHorizontalAxis(page, previous = "") {
  const updated = await page.waitForFunction(old => {
    const ticks = Array.from(document.querySelectorAll(".angle-x .angle-tick"));
    const axis = ticks.map(tick => `${tick.textContent}@${tick.style.left}`).join("|");
    return axis && axis !== old ? axis : false;
  }, previous);
  const axis = await updated.jsonValue();
  await updated.dispose();
  return axis;
}

async function checkMapGestures(page) {
  const canvas = page.getByLabel("First-flip map", { exact: true });
  const reset = page.getByRole("button", { name: "Reset zoom" });
  const fullAxis = await waitForHorizontalAxis(page);
  assert.equal(await reset.isEnabled(), false, "The initial map is already zoomed in");

  await canvas.hover();
  await page.mouse.wheel(0, -160);
  const zoomedAxis = await waitForHorizontalAxis(page, fullAxis);
  assert(await reset.isEnabled(), "Scrolling over the map did not zoom in");

  const box = await canvas.boundingBox();
  assert(box, "The zoomed map canvas is missing");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x + box.width / 5, y, { steps: 4 });
  await page.mouse.up({ button: "right" });
  const pannedAxis = await waitForHorizontalAxis(page, zoomedAxis);
  assert.notEqual(pannedAxis, fullAxis, "Right-drag unexpectedly reset the view");

  await canvas.press("Home");
  await reset.and(page.locator(":disabled")).waitFor();
  assert.equal(await waitForHorizontalAxis(page, pannedAxis), fullAxis, "Home did not reset the view");
}

let browser;
try {
  await server.listen();
  const { port } = server.httpServer.address();
  const baseURL = `http://127.0.0.1:${port}/dp-vislab/`;
  browser = await chromium.launch({
    channel: "chromium",
    args: ["--enable-unsafe-webgpu", ...(softwareGpu ? [
      "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader", "--enable-unsafe-swiftshader",
    ] : [])],
  });

  for (const suite of ["", ...suites]) {
    const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
    page.on("pageerror", error => console.error(error));
    await page.addInitScript(() => {
      const snapshots = [];
      globalThis.dpVislabWorkerCoverage = snapshots;
      globalThis.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          const slot = snapshots.push(null) - 1;
          this.addEventListener("message", event => {
            if (event.data?.dpVislabWorkerCoverage) {
              snapshots[slot] = event.data.dpVislabWorkerCoverage;
              event.stopImmediatePropagation();
            }
          });
        }
      };
    });

    try {
      console.log(`Running ${suite || "the demo"}`);
      await page.goto(suite || baseURL);
      if (suite) {
        const status = page.locator("#result:is([data-result=pass], [data-result=fail])");
        await status.waitFor({ timeout: 240_000 });
        const message = await status.textContent();
        assert.equal(await status.getAttribute("data-result"), "pass", message);
        console.log(message);
      } else {
        await page.getByRole("heading", { name: "Time to first flip" }).waitFor();
        const adapter = await page.evaluate(async () => {
          const gpu = await navigator.gpu?.requestAdapter();
          return gpu && `${gpu.info.vendor} ${gpu.info.architecture}`.trim();
        });
        assert(adapter !== undefined && adapter !== null, "Chromium has no WebGPU adapter");
        console.log(`WebGPU adapter: ${adapter || "unnamed"}`);
        const info = page.getByRole("button", { name: "Info", exact: true });
        await info.click();
        await page.getByText("Uniform rods", { exact: true }).waitFor();
        await info.click();
        await checkMapGestures(page);
        console.log("PASS: the demo opens the saved Uniform rods map, zooms with the wheel, pans with a right-drag, and resets with Home.");
      }
      const hits = await page.evaluate(() => [globalThis.__coverage__, ...globalThis.dpVislabWorkerCoverage]);
      assert(hits[0], `Missing coverage counters for ${suite || "the demo"}`);
      for (const hit of hits.filter(Boolean)) coverageMap.merge(hit);
    } finally {
      await page.close();
    }
  }

  const expectedSources = [];
  for (const file of await readdir(sources, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    const path = normalizePath(join(sources, file));
    expectedSources.push(path);
    if (coverageMap.files().includes(path)) continue;
    await server.transformRequest(`/src/${normalizePath(file)}`);
    assert(initialCoverage.has(path), `Missing coverage metadata for ${file}`);
    coverageMap.addFileCoverage(initialCoverage.get(path));
  }
  // Refuse to publish a report if the worker counters were lost at teardown.
  for (const file of ["pendulum-region.worker.ts", "saved-map.worker.ts"]) {
    const hits = coverageMap.fileCoverageFor(`${sources}/${file}`).s;
    assert(Object.values(hits).some(Boolean), `Missing worker coverage for ${file}`);
  }

  const store = sourceMaps.createSourceMapStore();
  const mapped = await store.transformCoverage(coverageMap);
  assert.deepEqual(mapped.files().map(normalizePath).sort(), expectedSources.sort());
  const context = report.createContext({ dir: output, coverageMap: mapped, sourceFinder: store.sourceFinder });
  for (const format of ["html", "json-summary", "text"]) reports.create(format).execute(context);

  const lines = mapped.getCoverageSummary().lines;
  assert(lines.total > 0, "The browser suites produced no TypeScript line coverage");
  const label = `${lines.pct.toFixed(1)}%`;
  const color = lines.pct >= 90 ? "#287a3d" : lines.pct >= 75 ? "#946119" : "#ab3e36";
  await writeFile(join(output, "typescript-coverage.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="20"
     role="img" aria-label="TypeScript line coverage ${label}">
  <title>TypeScript line coverage ${label}</title>
  <rect width="185" height="20" rx="3" fill="${color}"/>
  <path d="M3 0H128V20H3Q0 20 0 17V3Q0 0 3 0" fill="#404650"/>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,sans-serif" font-size="11">
    <text x="64" y="14">TypeScript coverage</text>
    <text x="156" y="14">${label}</text>
  </g>
</svg>\n`, "utf8");
} finally {
  await browser?.close();
  await server.close();
}
