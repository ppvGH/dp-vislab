import { useEffect, useRef, useState, type MouseEvent } from "react";
import { simulateTrajectory, type State, type Trajectory } from "./trajectory";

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
  if (cell) {
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 0.6;
    ctx.strokeRect(cell.col, canvas.height - 1 - cell.row, 1, 1);
  }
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
  const [cell, setCell] = useState<Cell | null>(null);
  const [trajectory, setTrajectory] = useState<Trajectory | null>(null);
  const [error, setError] = useState("");
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const pendulumCanvas = useRef<HTMLCanvasElement>(null);
  const trajectoryRequest = useRef<AbortController | null>(null);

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
    };
  }, []);

  useEffect(() => {
    if (map && mapCanvas.current) drawMap(mapCanvas.current, map, cell);
  }, [map, cell]);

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

  function selectCell(event: MouseEvent<HTMLCanvasElement>) {
    if (!map) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const cols = map.theta1_rad.length;
    const rows = map.theta2_rad.length;
    const col = Math.min(cols - 1, Math.max(0,
      Math.floor((event.clientX - rect.left) / rect.width * cols),
    ));
    const fromTop = Math.min(rows - 1, Math.max(0,
      Math.floor((event.clientY - rect.top) / rect.height * rows),
    ));
    const row = rows - 1 - fromTop;
    setCell({ row, col });
    setTrajectory(null);
    setError("");

    trajectoryRequest.current?.abort();
    const request = new AbortController();
    trajectoryRequest.current = request;
    const [omega1, omega2] = map.initial_angular_velocities_rad_per_s;
    simulateTrajectory(
      [map.theta1_rad[col], map.theta2_rad[row], omega1, omega2],
      map.dt_s,
      map.steps,
      request.signal,
    )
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

  const turnTime = cell ? map.first_full_turn_s[cell.row][cell.col] : null;
  const horizon = Number((map.dt_s * map.steps).toPrecision(6));
  return (
    <main>
      <h1>dp-vislab</h1>
      <div className="panels">
        <section>
          <h2>Time to first full turn</h2>
          <canvas
            ref={mapCanvas}
            className="map"
            width={map.theta1_rad.length}
            height={map.theta2_rad.length}
            onClick={selectCell}
            aria-label="First-turn map. Click a cell to simulate its pendulum."
          />
          <p>Initial θ₁ → · Initial θ₂ ↑ (rad)</p>
          <div className="legend"><span>0 s</span><span className="scale" /><span>{horizon} s</span></div>
          <p><span className="empty" /> No full turn by {horizon} s</p>
        </section>
        <section>
          <h2>Selected pendulum</h2>
          <canvas ref={pendulumCanvas} width={480} height={480} aria-label="Double pendulum animation" />
          {cell
            ? <p>θ₁ {map.theta1_rad[cell.col].toFixed(3)} rad · θ₂ {map.theta2_rad[cell.row].toFixed(3)} rad
                {turnTime !== null && " · first turn in " + turnTime.toFixed(2) + " s"}
              </p>
            : <p>Click a cell to animate its pendulum.</p>}
          {cell && !trajectory && !error && <p role="status">Computing trajectory…</p>}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}