import { useEffect, useRef, useState, type MouseEvent } from "react";
import { simulateTrajectory, type State, type Trajectory } from "./trajectory";
import { generateGpuMap, simulateGpuTrajectory, type GpuMapFrame } from "./webgpu";

type MapData = {
  theta1_rad: number[];
  theta2_rad: number[];
  dt_s: number;
  steps: number;
  first_full_turn_s: (number | null)[][];
  initial_angular_velocities_rad_per_s: [number, number];
};

type Cell = { row: number; col: number };

async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Request failed (" + response.status + ").");
  return response.json();
}

function drawMap(canvas: HTMLCanvasElement, map: MapData, cell: Cell | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const horizon = map.dt_s * map.steps || 1;
  map.first_full_turn_s.forEach((row, j) => {
    row.forEach((time, i) => {
      ctx.fillStyle = time === null
        ? "#dfe4ec"
        : "hsl(200, 80%, " + (82 - 56 * time / horizon) + "%)";
      ctx.fillRect(i, canvas.height - 1 - j, 1, 1);
    });
  });
  markCell(ctx, canvas.height, cell);
}

type GpuMap = { size: number; frame: GpuMapFrame };

function drawGpuMap(canvas: HTMLCanvasElement, { size, frame }: GpuMap, steps: number, cell: Cell | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const image = ctx.createImageData(size, size);
  const completed = frame.step === steps;
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const sample = frame.firstFlips[row * size + col];
      const pixel = 4 * ((size - 1 - row) * size + col);
      if (sample === 0) {
        image.data[pixel] = completed ? 223 : 255;
        image.data[pixel + 1] = completed ? 228 : 255;
        image.data[pixel + 2] = completed ? 236 : 255;
      } else {
        const lightness = 0.82 - 0.56 * sample / steps;
        const chroma = (1 - Math.abs(2 * lightness - 1)) * 0.8;
        const base = lightness - chroma / 2;
        image.data[pixel] = 255 * base;
        image.data[pixel + 1] = 255 * (base + chroma * 2 / 3);
        image.data[pixel + 2] = 255 * (base + chroma);
      }
      image.data[pixel + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  markCell(ctx, size, cell);
}

function markCell(ctx: CanvasRenderingContext2D, height: number, cell: Cell | null) {
  if (!cell) return;
  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 0.6;
  ctx.strokeRect(cell.col, height - 1 - cell.row, 1, 1);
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

function angleAt(index: number, size: number): number {
  return -Math.PI + (index + 0.5) * (2 * Math.PI / size);
}

function drawPendulum(canvas: HTMLCanvasElement, state: State, time: number) {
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
  ctx.strokeStyle = "#17263d";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.fillStyle = "#2563eb";
  for (const [px, py] of [[x1, y1], [x2, y2]]) {
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.fillStyle = "#17263d";
  ctx.font = "16px system-ui";
  ctx.fillText("t = " + time.toFixed(2) + " s", 16, 28);
}

export default function App() {
  const [map, setMap] = useState<MapData | null>(null);
  const [gpuMap, setGpuMap] = useState<GpuMap | null>(null);
  const [gridSize, setGridSize] = useState(384);
  const [running, setRunning] = useState(false);
  const [cell, setCell] = useState<Cell | null>(null);
  const [trajectory, setTrajectory] = useState<Trajectory | null>(null);
  const [error, setError] = useState("");
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const pendulumCanvas = useRef<HTMLCanvasElement>(null);
  const trajectoryRequest = useRef<AbortController | null>(null);
  const gpuRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
      readJson<MapData>(import.meta.env.BASE_URL + "first-turn-map.json", request.signal)
      .then(setMap)
      .catch((reason) => {
        if (!request.signal.aborted) setError(String(reason));
      });
    return () => {
      request.abort();
      trajectoryRequest.current?.abort();
      gpuRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!map || !mapCanvas.current) return;
    if (gpuMap) drawGpuMap(mapCanvas.current, gpuMap, map.steps, cell);
    else drawMap(mapCanvas.current, map, cell);
  }, [map, gpuMap, cell]);

  useEffect(() => {
    const canvas = pendulumCanvas.current;
    if (!canvas) return;
    if (!trajectory) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const { times, states } = trajectory;
    const start = performance.now();
    let sample = 0;
    let frame = requestAnimationFrame(animate);

    function animate(now: number) {
      const elapsed = (now - start) / 1000;
      while (sample + 1 < times.length && times[sample + 1] <= elapsed) sample++;
      drawPendulum(canvas as HTMLCanvasElement, states[sample], times[sample]);
      if (sample < times.length - 1) frame = requestAnimationFrame(animate);
    }

    return () => cancelAnimationFrame(frame);
  }, [trajectory]);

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
    clearSelection();
  }

  async function generateMap() {
    if (!map) return;
    gpuRequest.current?.abort();
    const request = new AbortController();
    gpuRequest.current = request;
    clearSelection();
    setRunning(true);
    setGpuMap({ size: gridSize, frame: { step: 0, firstFlips: new Uint32Array(gridSize ** 2) } });
    try {
      await nextFrame(request.signal);
      for await (const frame of generateGpuMap(gridSize, map.dt_s, map.steps, request.signal)) {
        if (request.signal.aborted) break;
        setGpuMap({ size: gridSize, frame });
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

  function selectCell(event: MouseEvent<HTMLCanvasElement>) {
    if (!map) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const cols = gpuMap?.size ?? map.theta1_rad.length;
    const rows = gpuMap?.size ?? map.theta2_rad.length;
    const col = Math.min(cols - 1, Math.max(0,
      Math.floor((event.clientX - rect.left) / rect.width * cols),
    ));
    const fromTop = Math.min(rows - 1, Math.max(0,
      Math.floor((event.clientY - rect.top) / rect.height * rows),
    ));
    const row = rows - 1 - fromTop;
    if (gpuMap && gpuMap.frame.step < map.steps && !gpuMap.frame.firstFlips[row * cols + col]) return;
    setCell({ row, col });
    setTrajectory(null);
    setError("");

    trajectoryRequest.current?.abort();
    const request = new AbortController();
    trajectoryRequest.current = request;
    const [omega1, omega2] = map.initial_angular_velocities_rad_per_s;
    const result = gpuMap
      ? simulateGpuTrajectory(gpuMap.size, row, col, map.dt_s, map.steps, request.signal)
      : simulateTrajectory(
        [map.theta1_rad[col], map.theta2_rad[row], omega1, omega2], map.dt_s, map.steps, request.signal,
      );
    result
      .then((result) => {
        if (!request.signal.aborted) setTrajectory(result);
      })
      .catch((reason) => {
        if (!request.signal.aborted) setError(String(reason));
      });
  }

  if (!map) {
    return <main><p role={error ? "alert" : "status"}>{error || "Loading map…"}</p></main>;
  }

  const flipSample = gpuMap && cell ? gpuMap.frame.firstFlips[cell.row * gpuMap.size + cell.col] : 0;
  const flipTime = gpuMap ? (flipSample ? flipSample * map.dt_s : null)
    : cell ? map.first_full_turn_s[cell.row][cell.col] : null;
  const theta1 = cell && (gpuMap ? angleAt(cell.col, gpuMap.size) : map.theta1_rad[cell.col]);
  const theta2 = cell && (gpuMap ? angleAt(cell.row, gpuMap.size) : map.theta2_rad[cell.row]);
  const horizon = Number((map.dt_s * map.steps).toPrecision(6));
  const pending = gpuMap && gpuMap.frame.step < map.steps;
  return (
    <main>
      <h1>dp-vislab</h1>
      <div className="panels">
        <section>
          <h2>Time to first flip</h2>
          {navigator.gpu && (
            <div className="map-controls">
              <label>
                Grid size{" "}
                <select value={gridSize} disabled={running} onChange={(event) => setGridSize(Number(event.target.value))}>
                  {[96, 192, 384].map((size) => <option key={size} value={size}>{size} × {size}</option>)}
                </select>
              </label>
              <button type="button" disabled={running} onClick={generateMap}>Generate with WebGPU</button>
              {gpuMap && <button type="button" onClick={showSavedMap}>Saved map</button>}
            </div>
          )}
          {gpuMap
            ? <p>Simulated time {(gpuMap.frame.step * map.dt_s).toFixed(2)} / {horizon} s</p>
            : !navigator.gpu && <p>WebGPU unavailable. Showing the saved map.</p>}
          <canvas
            ref={mapCanvas}
            className="map"
            width={gpuMap?.size ?? map.theta1_rad.length}
            height={gpuMap?.size ?? map.theta2_rad.length}
            onClick={selectCell}
            aria-label="First-flip map. Click a cell to simulate its pendulum."
          />
          <p>Initial θ₁ → · Initial θ₂ ↑ (rad)</p>
          <div className="legend"><span>0 s</span><span className="scale" /><span>{horizon} s</span></div>
          {pending
            ? <p><span className="empty pending" /> Waiting for first flip</p>
            : <p><span className="empty" /> No flip by {horizon} s</p>}
        </section>
        <section>
          <h2>Selected pendulum</h2>
          <canvas ref={pendulumCanvas} width={480} height={480} aria-label="Double pendulum animation" />
          {cell
            ? <p>θ₁ {theta1?.toFixed(3)} rad · θ₂ {theta2?.toFixed(3)} rad
                {flipTime !== null && " · first flip in " + flipTime.toFixed(2) + " s"}
              </p>
            : <p>Click a cell to animate its pendulum.</p>}
          {cell && !trajectory && !error && <p role="status">Computing trajectory…</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
