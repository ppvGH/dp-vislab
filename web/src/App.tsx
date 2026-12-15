import {
  COLOR_SCALE, MIN_WINDOW, boxPosition, cellBounds, flipColors,
  mapPixel, panWindow, sampledIndex, sampleRegion, zoomWindow,
  type Cell, type CellBounds, type MapWindow,
} from "./map-view";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { simulateTrajectory, type Precision } from "./trajectory";
import { PendulumComparison, type PendulumTrack } from "./PendulumComparison";
import { generateGpuMap, gpuSupport, previewSize, simulateGpuTrajectory, WEBGPU_PRECISION, type GpuMapFrame, type GpuSupport } from "./webgpu";
import { FLIP_CRITERION, readManifest, type TileManifest } from "./saved-tiles";
import type { SavedMapEvent, SavedMapRequest } from "./saved-raster";

type MapData = {
  flip_criterion: typeof FLIP_CRITERION;
  theta1_rad: number[];
  theta2_rad: number[];
  dt_s: number;
  precision?: Precision;
  steps: number;
  first_flip_s: (number | null)[][];
  initial_angular_velocities_rad_per_s: [number, number];
};



async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Request failed (" + response.status + ").");
  return response.json();
}

const TIME_STEPS = [0.1, 0.01, 0.001] as const;
const PENDULUM_COUNTS = [2, 4, 6, 9] as const;

type Gesture = { id: number; pixel: Cell; x: number; y: number; mode: "select" | "pan" };

type GpuMap = {
  size: number;
  dt: number;
  steps: number;
  frame: GpuMapFrame;
  remaining: number | null;
};

function formatEta(seconds: number): string {
  const time = Math.max(0, Math.round(seconds));
  return Math.floor(time / 60) + "m " + String(time % 60).padStart(2, "0") + "s";
}

function drawMap(
  canvas: HTMLCanvasElement, view: MapWindow, colors: Uint8ClampedArray,
  sampleAt: (cell: Cell) => number, steps: number, pending: boolean, selected: Cell | null,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const pixels = canvas.width;
  const image = ctx.createImageData(pixels, pixels);
  for (let y = 0; y < pixels; y++) {
    for (let x = 0; x < pixels; x++) {
      const cell = mapPixel(view, pixels, pixels - 1 - y, x);
      const sample = sampleAt(cell);
      const pixel = 4 * (y * pixels + x);
      const visible = sample > 0 && sample <= steps;
      image.data[pixel] = visible ? colors[3 * sample] : pending ? 255 : 223;
      image.data[pixel + 1] = visible ? colors[3 * sample + 1] : pending ? 255 : 228;
      image.data[pixel + 2] = visible ? colors[3 * sample + 2] : pending ? 255 : 236;
      image.data[pixel + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  if (!selected) return;

  const x = (selected.col - view.col + 0.5) * pixels / view.size;
  const y = pixels - (selected.row - view.row + 0.5) * pixels / view.size;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.strokeRect(Math.floor(x) - 2, Math.floor(y) - 2, 5, 5);
  ctx.strokeStyle = "#17263d";
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.floor(x) - 2, Math.floor(y) - 2, 5, 5);
}

function nextFrame(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const frame = requestAnimationFrame(finish);
    function finish() {
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

function angleAt(index: number, size: number, precision: Precision): number {
  if (precision === "float64") return -Math.PI + (index + 0.5) * (2 * Math.PI / size);
  const pi = Math.fround(Math.PI);
  const spacing = Math.fround(2 * pi / size);
  return Math.fround(-pi + Math.fround((index + 0.5) * spacing));
}

export default function App() {
  const [map, setMap] = useState<MapData | null>(null);
  const [gpuMap, setGpuMap] = useState<GpuMap | null>(null);
  const [savedManifest, setSavedManifest] = useState<TileManifest | null>(null);
  const [gridSize, setGridSize] = useState(512);
  const [duration, setDuration] = useState(10);
  const [timeStep, setTimeStep] = useState<number>(0.01);
  const [gpu, setGpu] = useState<GpuSupport | null>(null);
  const [running, setRunning] = useState(false);
  const [loadedRows, setLoadedRows] = useState(0);
  const [savedError, setSavedError] = useState("");
  const [downloadAttempt, setDownloadAttempt] = useState(0);
  const [screenPixels, setScreenPixels] = useState(512);
  const [cell, setCell] = useState<Cell | null>(null);
  const [window, setWindow] = useState<MapWindow | null>(null);
  const [comparison, setComparison] = useState<{ id: number; tracks: PendulumTrack[] } | null>(null);
  const [computing, setComputing] = useState(false);
  const [regionCount, setRegionCount] = useState(6);
  const [dragMode, setDragMode] = useState<"select" | "pan">("select");
  const [box, setBox] = useState<CellBounds | null>(null);
  const [draftBox, setDraftBox] = useState<CellBounds | null>(null);
  const [error, setError] = useState("");
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const comparisonId = useRef(0);
  const trajectoryRequest = useRef<AbortController | null>(null);
  const gpuRequest = useRef<AbortController | null>(null);
  const savedWorker = useRef<Worker | null>(null);
  const rasterId = useRef(0);

  useEffect(() => {
    const request = new AbortController();
    async function init() {
      const snapshot = await readJson<MapData>(
        import.meta.env.BASE_URL + "first-turn-map.json?criterion=" + FLIP_CRITERION, request.signal,
      );
      if (snapshot.flip_criterion !== FLIP_CRITERION || !Array.isArray(snapshot.first_flip_s)) {
        throw new Error("The saved overview needs to be regenerated for the upright-crossing criterion.");
      }
      const manifest = await readManifest(request.signal).catch(() => null);
      if (request.signal.aborted) return;
      setMap(snapshot);
      setSavedManifest(manifest);
      if (manifest?.size === 8192) setGridSize(8192);
    }
    void init().catch((reason) => {
      if (!request.signal.aborted) setError(String(reason));
    });
    void gpuSupport().then((support) => {
      if (!request.signal.aborted) setGpu(support);
    }, () => {
      if (!request.signal.aborted) setGpu({ gridLimit: 0, adapterName: null });
    });
    return () => {
      request.abort();
      trajectoryRequest.current?.abort();
      gpuRequest.current?.abort();
    };
  }, []);

  const saved = gpuMap ? null : savedManifest;
  const savedSelected = gridSize === 8192;
  const gridLimit = gpu?.gridLimit ?? 0;
  const dt = gpuMap?.dt ?? saved?.dt_s ?? map?.dt_s ?? 0.01;
  const savedPrecision = saved
    ? saved.version === 3 ? saved.precision : "float64"
    : map?.precision ?? "float64";
  const precision = gpuMap ? WEBGPU_PRECISION : savedPrecision;
  const timeDigits = Math.min(9, Math.max(2, Math.ceil(-Math.log10(dt))));
  const savedHorizon = saved ? Number((saved.steps * dt).toPrecision(6)) : null;
  const steps = gpuMap?.steps ?? Math.min(
    saved?.steps ?? map?.steps ?? 0, Math.round(duration / dt),
  );
  const size = gpuMap?.size ?? saved?.size ?? map?.theta1_rad.length ?? 0;
  const row = window?.row ?? 0;
  const col = window?.col ?? 0;
  const viewSize = window?.size ?? size;
  const fullSamples = gpuMap?.frame.fullFirstFlips;
  const samples = fullSamples ?? gpuMap?.frame.firstFlips;
  const sourceSize = gpuMap && !fullSamples ? previewSize(size) : size;
  const pixels = Math.min(sourceSize, viewSize, saved ? screenPixels : 512);
  const horizon = Number((steps * dt).toPrecision(6));
  const pending = Boolean(gpuMap && gpuMap.frame.step < steps);
  const colors = useMemo(() => flipColors(steps), [steps]);

  useEffect(() => {
    if (!savedManifest) return;

    const worker = new Worker(new URL("./saved-map.worker.ts", import.meta.url), { type: "module" });
    savedWorker.current = worker;
    worker.onmessage = ({ data }: MessageEvent<SavedMapEvent>) => {
      if (data.type === "progress") {
        setLoadedRows(data.rows);
      } else if (data.type === "error") {
        setSavedError(data.message);
      } else if (data.id === rasterId.current) {
        const ctx = mapCanvas.current?.getContext("2d");
        const image = new ImageData(new Uint8ClampedArray(data.buffer), data.width, data.height);
        ctx?.putImageData(image, 0, data.top);
      }
    };
    worker.onerror = (event) => setSavedError(event.message || "The saved map worker stopped.");
    worker.postMessage({ type: "load", manifest: savedManifest } satisfies SavedMapRequest);
    return () => {
      worker.terminate();
      savedWorker.current = null;
    };
  }, [savedManifest, downloadAttempt]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!saved || !canvas) return;
    function measure() {
      const width = Math.round(canvas!.getBoundingClientRect().width * globalThis.devicePixelRatio);
      setScreenPixels(Math.max(1, width));
    }
    function watchResolution() {
      const query = globalThis.matchMedia(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
      query.addEventListener("change", resolutionChanged, { once: true });
      return query;
    }
    function resolutionChanged() {
      resolution = watchResolution();
      measure();
    }
    let resolution = watchResolution();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", resolutionChanged);
    };
  }, [saved]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!saved || !canvas || !pixels) return;
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, pixels, pixels);
    const id = ++rasterId.current;
    savedWorker.current?.postMessage({
      type: "render", id, view: { row, col, size: viewSize }, pixels, steps,
    } satisfies SavedMapRequest);
    return () => { rasterId.current = id + 1; };
  }, [saved, downloadAttempt, row, col, viewSize, pixels, steps]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!map || !canvas || saved) return;
    drawMap(canvas, { row, col, size: viewSize }, colors, (point) => {
      if (samples) return samples[sampledIndex(point, size, sourceSize)];
      const time = map.first_flip_s[point.row][point.col];
      return time === null ? 0 : Math.round(time / dt);
    }, steps, pending, box ? null : cell);
  }, [map, saved, samples, size, sourceSize, row, col, viewSize, colors, steps, dt, pending, cell, box]);

  function clearSelection() {
    trajectoryRequest.current?.abort();
    setCell(null);
    setBox(null);
    setDraftBox(null);
    setComparison(null);
    setComputing(false);
    setError("");
  }

  function stopGeneration() {
    gpuRequest.current?.abort();
    setRunning(false);
  }

  function showSavedMap() {
    stopGeneration();
    setGpuMap(null);
    setWindow(null);
    clearSelection();
  }

  function selectSize(size: number) {
    setGridSize(size);
    if (size === 8192) showSavedMap();
  }

  async function generateMap() {
    if (!map || gridSize > gridLimit || gridSize === 8192) return;
    gpuRequest.current?.abort();
    const request = new AbortController();
    gpuRequest.current = request;
    clearSelection();
    setRunning(true);
    setWindow(null);
    const total = Math.round(duration / timeStep);
    const pixels = previewSize(gridSize);
    setGpuMap({ size: gridSize, dt: timeStep, steps: total, frame: { step: 0, firstFlips: new Uint32Array(pixels ** 2) }, remaining: null });
    let measuredFrom: { at: number; step: number } | null = null;
    try {
      await nextFrame(request.signal);
      for await (const frame of generateGpuMap(gridSize, timeStep, total, request.signal)) {
        if (request.signal.aborted) break;
        const now = performance.now();
        const remaining = measuredFrom && frame.step > measuredFrom.step && frame.step < total
          ? (now - measuredFrom.at) / 1000 * (total - frame.step) / (frame.step - measuredFrom.step)
          : null;
        setGpuMap({ size: gridSize, dt: timeStep, steps: total, frame, remaining });
        measuredFrom ??= { at: now, step: frame.step };
        await nextFrame(request.signal);
      }
    } catch (reason) {
      if (!request.signal.aborted) {
        showSavedMap();
        setError(String(reason));
      }
    } finally {
      if (!request.signal.aborted) setRunning(false);
    }
  }

  const view = { row, col, size: viewSize };

  function zoomIn() {
    if (running || viewSize <= MIN_WINDOW) return;
    setWindow(zoomWindow(view, size, cell, false));
  }

  function zoomOut() {
    if (!running && window) setWindow(viewSize * 2 >= size ? null : zoomWindow(view, size, null, true));
  }

  function nativeDetail() {
    const center = cell ?? { row: row + Math.floor(viewSize / 2), col: col + Math.floor(viewSize / 2) };
    const extent = Math.floor(pixels / 2);
    setWindow(panWindow({ row: 0, col: 0, size: pixels }, size, center.row - extent, center.col - extent));
  }

  function resetZoom() {
    setWindow(null);
  }

  function retrySavedMap() {
    setLoadedRows(0);
    setSavedError("");
    setDownloadAttempt((attempt) => attempt + 1);
  }

  function anglesAt({ row, col }: Cell): [number, number] {
    if (gpuMap || saved) return [angleAt(col, size, precision), angleAt(row, size, precision)];
    return [map!.theta1_rad[col], map!.theta2_rad[row]];
  }

  function animateCells(points: Cell[], bounds: CellBounds | null = null) {
    if (!map || !points.length) return;
    if (running && !bounds && pending && samples
      && !samples[sampledIndex(points[0], size, sourceSize)]) return;
    clearSelection();
    setCell(bounds ? {
      row: Math.floor((bounds.minRow + bounds.maxRow) / 2),
      col: Math.floor((bounds.minCol + bounds.maxCol) / 2),
    } : points[0]);
    setBox(bounds);
    setComputing(true);

    const request = new AbortController();
    trajectoryRequest.current = request;
    const omega = saved ? [0, 0] as const : map.initial_angular_velocities_rad_per_s;
    const tracks = points.map(async (point): Promise<PendulumTrack> => {
      const angles = anglesAt(point);
      const trajectory = gpuMap
        ? await simulateGpuTrajectory(size, point.row, point.col, dt, steps, request.signal)
        : await simulateTrajectory([...angles, ...omega], dt, steps, request.signal, precision);
      return { angles, trajectory };
    });
    Promise.all(tracks).then((values) => {
      if (!request.signal.aborted) {
        setComparison({ id: ++comparisonId.current, tracks: values });
      }
    }).catch((reason) => {
      if (!request.signal.aborted) setError(String(reason));
    }).finally(() => {
      if (!request.signal.aborted) setComputing(false);
    });
  }

  function pixelAt(event: PointerEvent<HTMLCanvasElement>): Cell {
    const rect = event.currentTarget.getBoundingClientRect();
    const pixel = (offset: number, length: number) => Math.min(pixels - 1,
      Math.max(0, Math.floor(offset / length * pixels)));
    return {
      col: pixel(event.clientX - rect.left, rect.width),
      row: pixels - 1 - pixel(event.clientY - rect.top, rect.height),
    };
  }

  function worldCell(pixel: Cell): Cell {
    return mapPixel(view, pixels, pixel.row, pixel.col);
  }

  function panMap(rows: number, cols: number) {
    if (!running && window) setWindow(panWindow(view, size, rows, cols));
  }

  function beginGesture(event: PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || !event.isPrimary || !pixels) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = {
      id: event.pointerId, pixel: pixelAt(event), x: event.clientX, y: event.clientY,
      mode: canPan && !running ? dragMode : "select",
    };
  }

  function updateGesture(event: PointerEvent<HTMLCanvasElement>) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId || start.mode !== "select") return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;
    setDraftBox(cellBounds(worldCell(start.pixel), worldCell(pixelAt(event))));
  }

  function endGesture(event: PointerEvent<HTMLCanvasElement>) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    setDraftBox(null);
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 4) {
      if (start.mode === "select") animateCells([worldCell(pixelAt(event))]);
      return;
    }
    if (start.mode === "pan") {
      const rect = event.currentTarget.getBoundingClientRect();
      panMap(Math.round(dy * viewSize / rect.height), Math.round(-dx * viewSize / rect.width));
      return;
    }
    const finish = pixelAt(event);
    const points = sampleRegion(cellBounds(start.pixel, finish), regionCount).map(worldCell);
    animateCells(points, cellBounds(worldCell(start.pixel), worldCell(finish)));
  }

  function cancelGesture() {
    gesture.current = null;
    setDraftBox(null);
  }

  function mapKey(event: KeyboardEvent<HTMLCanvasElement>) {
    const jump = Math.max(1, Math.floor(viewSize / 4));
    const actions: Record<string, () => void> = {
      ArrowUp: () => panMap(jump, 0),
      ArrowDown: () => panMap(-jump, 0),
      ArrowLeft: () => panMap(0, -jump),
      ArrowRight: () => panMap(0, jump),
      "+": zoomIn,
      "=": zoomIn,
      "-": zoomOut,
      Home: resetZoom,
      Enter: () => animateCells([worldCell({ row: Math.floor(pixels / 2), col: Math.floor(pixels / 2) })]),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  function changeDuration(value: number) {
    setDuration(value);
    if (!gpuMap) clearSelection();
  }

  if (!map) {
    return <main><p role={error ? "alert" : "status"}>{error || "Loading map…"}</p></main>;
  }

  const canGenerate = !savedSelected && gridSize <= gridLimit;
  const remaining = gpuMap?.remaining;
  const adapter = gpuMap?.frame.adapterName ?? gpu?.adapterName;
  const point = saved ? cell : null;
  const region = draftBox ?? box;
  const marked = region ?? (point && cellBounds(point, point));
  const regionStyle = marked ? boxPosition(marked, view) : null;
  const canPan = Boolean(window);
  const accumulating = Boolean(saved && loadedRows < saved.size);

  return (
    <main>
      <h1>dp-vislab</h1>
      <div className="panels">
        <section>
          <h2>Time to first flip</h2>
          <div className="map-controls">
            <label>
              Grid size{" "}
              <select value={gridSize} disabled={running} onChange={(event) => selectSize(Number(event.target.value))}>
                {[96, 512, 1024, 2048, 4096, 8192].map((size) => (
                  <option key={size} value={size}>{size} × {size}{size === 96 ? " (test)" : size === 8192 ? " (saved)" : ""}</option>
                ))}
              </select>
            </label>
            <label>
              Time step (s){" "}
              <select value={timeStep} disabled={running || savedSelected}
                onChange={(event) => setTimeStep(Number(event.target.value))}>
                {TIME_STEPS.map((step) => (
                  <option key={step} value={step}>{step}{step === 0.1 ? " (fast)" : ""}</option>
                ))}
              </select>
            </label>
            <label className="time-control">
              Duration <input type="range" min="10" max="70" step="1" value={duration} disabled={running}
                onChange={(event) => changeDuration(Number(event.target.value))} /> {duration} s
            </label>
            <button type="button" className="primary" disabled={running || !canGenerate} onClick={generateMap}>Generate with WebGPU</button>
            {running && <button type="button" className="stop" onClick={stopGeneration}>Stop generation</button>}
            {gpuMap && <button type="button" onClick={showSavedMap}>Saved map</button>}
          </div>
          <div className="map-toolbar" role="group" aria-label="Map controls">
            <button type="button" aria-pressed={dragMode === "select" || !canPan} onClick={() => setDragMode("select")}>Select</button>
            <button type="button" aria-pressed={dragMode === "pan" && canPan} onClick={() => setDragMode("pan")} disabled={!canPan || running}>Pan</button>
            <label>
              Pendulums{" "}
              <select value={regionCount} onChange={(event) => setRegionCount(Number(event.target.value))}>
                {PENDULUM_COUNTS.map((count) => <option key={count}>{count}</option>)}
              </select>
            </label>
            <button type="button" disabled={running || viewSize <= MIN_WINDOW} onClick={zoomIn}>Zoom in</button>
            <button type="button" disabled={running || !canPan} onClick={zoomOut}>Zoom out</button>
            <button type="button" disabled={running || !canPan} onClick={resetZoom}>Reset zoom</button>
            {saved && viewSize > pixels && <button type="button" onClick={nativeDetail}>Native detail</button>}
          </div>
          <p>WebGPU · {WEBGPU_PRECISION} · {adapter ?? (gpu ? "Unavailable" : "Detecting adapter…")}</p>
          <p>{gpuMap ? "Live map" : "Saved map"} · {precision} · Δt {dt} s</p>
          {gpuMap && <p>Simulated time {(gpuMap.frame.step * dt).toFixed(timeDigits)} / {horizon} s</p>}
          {remaining != null && running && pending && <p>Estimated remaining time {formatEta(remaining)}</p>}
          {saved && <p>
            Saved {saved.size} × {saved.size} map · {savedHorizon} s stored<br />
            {viewSize === pixels ? "One cell per pixel" : "Area-averaged display"} · {viewSize} × {viewSize} cells in view
          </p>}
          {saved && accumulating && !savedError && <p role="status">
            Loading native grid · {Math.floor(100 * loadedRows / saved.size)}%
          </p>}
          {saved && savedError && <p role="alert">
            Could not load the saved map. <button type="button" onClick={retrySavedMap}>Retry download</button>
          </p>}
          {savedSelected && !saved && !gpuMap && <p>The high-resolution saved map is unavailable.</p>}
          {!savedSelected && gridLimit > 0 && !canGenerate && <p>This grid exceeds the WebGPU device's storage limit.</p>}
          <div className="map-frame">
            <canvas
              ref={mapCanvas}
              className={"map " + (saved && viewSize > pixels ? "averaged " : "") + (dragMode === "pan" && canPan ? "pan" : "")}
              width={pixels}
              height={pixels}
              tabIndex={0}
              onPointerDown={beginGesture}
              onPointerMove={updateGesture}
              onPointerUp={endGesture}
              onPointerCancel={cancelGesture}
              onLostPointerCapture={cancelGesture}
              onKeyDown={mapKey}
              aria-label="First-flip map"
              aria-describedby="map-instructions"
            />
            {regionStyle && <div className={region ? "region-box" : "region-box point"} style={regionStyle} />}
          </div>
          <p id="map-instructions" className="map-hint">
            Click a cell or drag a region to compare. Use Pan or the arrow keys to navigate a zoomed map.
          </p>
          <p>Initial θ₁ → · Initial θ₂ ↑ (rad)</p>
          <div className="legend">
            <div className="scale" style={{ background: COLOR_SCALE }} />
            <div className="ticks">
              {[0, 0.25, 0.5, 0.75, 1].map((position) => (
                <span key={position}>{Number((horizon * position ** 2).toFixed(1))} s</span>
              ))}
            </div>
          </div>
          {pending
            ? <p><span className="empty pending" /> {running ? "Waiting for first flip" : "Pending at stop"}</p>
            : <p><span className="empty" /> No flip by {horizon} s</p>}
        </section>
        <section className="comparison-panel">
          <h2>Pendulum comparison</h2>
          {comparison && <PendulumComparison key={comparison.id} tracks={comparison.tracks} digits={timeDigits} />}
          {computing && <p role="status">Computing trajectories…</p>}
          {!comparison && !computing && !error && <p>Click a cell or drag a region on the map.</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
