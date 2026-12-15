import { COLOR_SCALE, MIN_WINDOW, flipColors, mapPixel, sampledIndex, zoomWindow, type Cell, type MapWindow } from "./map-view";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { simulateTrajectory, type Precision, type State, type Trajectory } from "./trajectory";
import { generateGpuMap, gpuSupport, previewSize, simulateGpuTrajectory, WEBGPU_PRECISION, type GpuMapFrame, type GpuSupport } from "./webgpu";
import { FLIP_CRITERION, readManifest, readTile, tileCell, type SavedTile, type TileAddress } from "./saved-tiles";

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

function drawPendulum(canvas: HTMLCanvasElement, state: State, time: number, flipped: boolean, timeDigits: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const [theta1, theta2] = state;
  const x = canvas.width / 2;
  const y = canvas.height / 2;
  const length = canvas.width * 0.21;
  const x1 = x + length * Math.sin(theta1);
  const y1 = y + length * Math.cos(theta1);
  const x2 = x1 + length * Math.sin(theta2);
  const y2 = y1 + length * Math.cos(theta2);

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = flipped ? "#c2410c" : "#17263d";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.fillStyle = flipped ? "#c2410c" : "#2563eb";
  for (const [px, py] of [[x1, y1], [x2, y2]]) {
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.fillStyle = "#17263d";
  ctx.font = "16px system-ui";
  ctx.fillText("t = " + time.toFixed(timeDigits) + " s", 16, 28);
}

export default function App() {
  const [map, setMap] = useState<MapData | null>(null);
  const [gpuMap, setGpuMap] = useState<GpuMap | null>(null);
  const [savedTile, setSavedTile] = useState<SavedTile | null>(null);
  const [gridSize, setGridSize] = useState(512);
  const [duration, setDuration] = useState(10);
  const [timeStep, setTimeStep] = useState<number>(0.01);
  const [gpu, setGpu] = useState<GpuSupport | null>(null);
  const [running, setRunning] = useState(false);
  const [loadingTile, setLoadingTile] = useState(false);
  const [cell, setCell] = useState<Cell | null>(null);
  const [window, setWindow] = useState<MapWindow | null>(null);
  const [trajectory, setTrajectory] = useState<Trajectory | null>(null);
  const [error, setError] = useState("");
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const pendulumCanvas = useRef<HTMLCanvasElement>(null);
  const trajectoryRequest = useRef<AbortController | null>(null);
  const gpuRequest = useRef<AbortController | null>(null);
  const tileRequest = useRef<AbortController | null>(null);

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
      const tile = manifest
        ? await readTile(manifest, { level: manifest.tile_size, row: 0, col: 0 }, request.signal).catch(() => null)
        : null;
      if (request.signal.aborted) return;
      setMap(snapshot);
      if (tile) {
        setSavedTile(tile);
        if (tile.manifest.size === 8192) setGridSize(8192);
      }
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
      tileRequest.current?.abort();
    };
  }, []);

  const tile = gpuMap ? null : savedTile;
  const gridLimit = gpu?.gridLimit ?? 0;
  const dt = gpuMap?.dt ?? tile?.manifest.dt_s ?? map?.dt_s ?? 0.01;
  const savedPrecision = tile
    ? tile.manifest.version === 3 ? tile.manifest.precision : "float64"
    : map?.precision ?? "float64";
  const precision = gpuMap ? WEBGPU_PRECISION : savedPrecision;
  const timeDigits = Math.min(9, Math.max(2, Math.ceil(-Math.log10(dt))));
  const steps = gpuMap?.steps ?? Math.min(
    tile?.manifest.steps ?? map?.steps ?? 0, Math.round(duration / dt),
  );
  const size = gpuMap?.size ?? tile?.manifest.tile_size ?? map?.theta1_rad.length ?? 0;
  const row = window?.row ?? 0;
  const col = window?.col ?? 0;
  const viewSize = window?.size ?? size;
  const fullSamples = gpuMap?.frame.fullFirstFlips;
  const samples = fullSamples ?? gpuMap?.frame.firstFlips ?? tile?.samples;
  const sourceSize = gpuMap && !fullSamples ? previewSize(size) : size;
  const pixels = Math.min(sourceSize, viewSize, 512);
  const horizon = Number((steps * dt).toPrecision(6));
  const pending = Boolean(gpuMap && gpuMap.frame.step < steps);
  const colors = useMemo(() => flipColors(steps), [steps]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!map || !canvas) return;
    drawMap(canvas, { row, col, size: viewSize }, colors, (point) => {
      if (samples) return samples[sampledIndex(point, size, sourceSize)];
      const time = map.first_flip_s[point.row][point.col];
      return time === null ? 0 : Math.round(time / dt);
    }, steps, pending, cell);
  }, [map, samples, size, sourceSize, row, col, viewSize, colors, steps, dt, pending, cell]);

  useEffect(() => {
    const canvas = pendulumCanvas.current;
    if (!canvas) return;
    if (!trajectory) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const { times, states, firstFlipSample } = trajectory;
    const start = performance.now();
    let sample = 0;
    let frame = requestAnimationFrame(animate);

    function animate(now: number) {
      const elapsed = (now - start) / 1000;
      while (sample + 1 < times.length && times[sample + 1] <= elapsed) sample++;
      const flipped = firstFlipSample > 0 && sample >= firstFlipSample;
      drawPendulum(canvas as HTMLCanvasElement, states[sample], times[sample], flipped, timeDigits);
      if (sample < times.length - 1) frame = requestAnimationFrame(animate);
    }

    return () => cancelAnimationFrame(frame);
  }, [trajectory, timeDigits]);

  function clearSelection() {
    trajectoryRequest.current?.abort();
    setCell(null);
    setTrajectory(null);
    setError("");
  }

  function showSavedMap() {
    gpuRequest.current?.abort();
    setRunning(false);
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

  async function changeTile(address: TileAddress) {
    if (!tile) return;
    tileRequest.current?.abort();
    const request = new AbortController();
    tileRequest.current = request;
    setLoadingTile(true);
    try {
      const next = await readTile(tile.manifest, address, request.signal);
      if (request.signal.aborted) return;
      clearSelection();
      setSavedTile(next);
      setWindow(null);
    } catch (reason) {
      if (!request.signal.aborted) setError(String(reason));
    } finally {
      if (!request.signal.aborted) setLoadingTile(false);
    }
  }

  const view = { row, col, size: viewSize };

  function zoomIn() {
    if (tile && tile.address.level < tile.manifest.size) {
      const { address, manifest } = tile;
      const point = cell ?? { row: Math.floor(viewSize / 2), col: Math.floor(viewSize / 2) };
      void changeTile({
        level: address.level * 2,
        row: 2 * address.row + Math.floor(2 * point.row / manifest.tile_size),
        col: 2 * address.col + Math.floor(2 * point.col / manifest.tile_size),
      });
      return;
    }
    setWindow(zoomWindow(view, size, cell, false));
  }

  function zoomOut() {
    if (window) {
      setWindow(viewSize * 2 >= size ? null : zoomWindow(view, size, null, true));
    } else if (tile) {
      const { address } = tile;
      void changeTile({ level: address.level / 2, row: Math.floor(address.row / 2), col: Math.floor(address.col / 2) });
    }
  }

  function resetZoom() {
    setWindow(null);
    if (tile && tile.address.level > tile.manifest.tile_size) {
      void changeTile({ level: tile.manifest.tile_size, row: 0, col: 0 });
    }
  }

  function anglesAt({ row, col }: Cell): [number, number] {
    if (gpuMap) return [angleAt(col, size, precision), angleAt(row, size, precision)];
    if (tile) {
      const sampled = tileCell(tile, row, col);
      return [
        angleAt(sampled.col, tile.manifest.size, precision),
        angleAt(sampled.row, tile.manifest.size, precision),
      ];
    }
    return [map!.theta1_rad[col], map!.theta2_rad[row]];
  }

  function selectCell(event: MouseEvent<HTMLCanvasElement>) {
    if (!map || loadingTile) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.min(pixels - 1, Math.max(0, Math.floor((event.clientX - rect.left) / rect.width * pixels)));
    const fromTop = Math.min(pixels - 1, Math.max(0, Math.floor((event.clientY - rect.top) / rect.height * pixels)));
    const selected = mapPixel(view, pixels, pixels - 1 - fromTop, x);
    if (pending && samples && !samples[sampledIndex(selected, size, sourceSize)]) return;
    setCell(selected);
    setTrajectory(null);
    setError("");

    trajectoryRequest.current?.abort();
    const request = new AbortController();
    trajectoryRequest.current = request;

    const [omega1, omega2] = map.initial_angular_velocities_rad_per_s;
    const result = gpuMap
      ? simulateGpuTrajectory(gpuMap.size, selected.row, selected.col, dt, steps, request.signal)
      : simulateTrajectory(
        [...anglesAt(selected), ...(tile ? [0, 0] as const : [omega1, omega2] as const)],
        dt, steps, request.signal, precision,
      );
    result.then((value) => {
      if (!request.signal.aborted) setTrajectory(value);
    }).catch((reason) => {
      if (!request.signal.aborted) setError(String(reason));
    });
  }

  function changeDuration(value: number) {
    setDuration(value);
    if (!gpuMap) clearSelection();
  }

  if (!map) {
    return <main><p role={error ? "alert" : "status"}>{error || "Loading map…"}</p></main>;
  }

  const sample = cell && samples ? samples[sampledIndex(cell, size, sourceSize)] : undefined;
  const time = sample === undefined
    ? cell ? map.first_flip_s[cell.row][cell.col] : null
    : sample ? sample * dt : null;
  const shownTime = trajectory
    ? trajectory.firstFlipSample > 0 ? trajectory.times[trajectory.firstFlipSample] : null
    : time;
  const flipTime = shownTime !== null && shownTime <= steps * dt + Number.EPSILON ? shownTime : null;
  const angles = cell && anglesAt(cell);
  const savedSelected = gridSize === 8192;
  const canGenerate = !savedSelected && gridSize <= gridLimit;
  const remaining = gpuMap?.remaining;
  const adapter = gpuMap?.frame.adapterName ?? gpu?.adapterName;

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
            <button type="button" disabled={running || loadingTile || !canGenerate} onClick={generateMap}>Generate with WebGPU</button>
            {gpuMap && <button type="button" onClick={showSavedMap}>Saved map</button>}
            <button type="button" disabled={running || loadingTile || viewSize <= MIN_WINDOW} onClick={zoomIn}>Zoom in</button>
            <button type="button" disabled={running || loadingTile || !(window || (tile && tile.address.level > tile.manifest.tile_size))} onClick={zoomOut}>Zoom out</button>
            <button type="button" disabled={running || loadingTile || !(window || (tile && tile.address.level > tile.manifest.tile_size))} onClick={resetZoom}>Reset zoom</button>
          </div>
          <p>WebGPU · {WEBGPU_PRECISION} · {adapter ?? (gpu ? "Unavailable" : "Detecting adapter…")}</p>
          <p>{gpuMap ? "Live map" : "Saved map"} · {precision} · Δt {dt} s</p>
          {gpuMap && <p>Simulated time {(gpuMap.frame.step * dt).toFixed(timeDigits)} / {horizon} s</p>}
          {remaining != null && pending && <p>Estimated remaining time {formatEta(remaining)}</p>}
          {tile && <p>Saved {tile.manifest.size} × {tile.manifest.size} map · Zoom level {tile.address.level} · {horizon} s</p>}
          {savedSelected && !tile && !gpuMap && <p>The high-resolution saved map is unavailable.</p>}
          {!savedSelected && gridLimit > 0 && !canGenerate && <p>This grid exceeds the WebGPU device's storage limit.</p>}
          <canvas
            ref={mapCanvas}
            className="map"
            width={pixels}
            height={pixels}
            onClick={selectCell}
            aria-label="First-flip map. Click a cell to simulate its pendulum."
          />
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
            ? <p><span className="empty pending" /> Waiting for first flip</p>
            : <p><span className="empty" /> No flip by {horizon} s</p>}
        </section>
        <section>
          <h2>Selected pendulum</h2>
          <canvas ref={pendulumCanvas} width={480} height={480} aria-label="Double pendulum animation" />
          {angles
            ? <p>θ₁ {angles[0].toFixed(3)} rad · θ₂ {angles[1].toFixed(3)} rad
                {flipTime !== null && " · first flip in " + flipTime.toFixed(timeDigits) + " s"}
              </p>
            : <p>Click a cell to animate its pendulum.</p>}
          {cell && !trajectory && !error && <p role="status">Computing trajectory…</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
