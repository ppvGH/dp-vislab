import { useEffect, useRef, useState } from "react";
import type { State, Trajectory } from "./trajectory";

export type PendulumTrack = { angles: [number, number]; trajectory: Trajectory };

function drawPendulum(
  canvas: HTMLCanvasElement, state: State, flipped: boolean,
) {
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
  ctx.strokeStyle = flipped ? "#c2410c" : "#1e3a8a";
  ctx.fillStyle = flipped ? "#c2410c" : "#2563eb";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  for (const [px, py] of [[x1, y1], [x2, y2]]) {
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, 2 * Math.PI);
    ctx.fill();
  }
}

export function PendulumComparison({ tracks, digits }: { tracks: PendulumTrack[]; digits: number }) {
  const { times } = tracks[0].trajectory;
  const lastTime = times[times.length - 1];
  const [playing, setPlaying] = useState(lastTime > 0);
  const [replay, setReplay] = useState(0);
  const clock = useRef(0);
  const label = useRef<HTMLSpanElement>(null);
  const canvas = useRef<Array<HTMLCanvasElement | null>>([]);

  useEffect(() => {
    const start = performance.now() - 1000 * clock.current;
    let sample = 0;
    let frame = 0;

    function paint(now: number) {
      if (playing) clock.current = Math.min(lastTime, (now - start) / 1000);
      while (sample + 1 < times.length && times[sample + 1] <= clock.current) sample++;
      if (label.current) label.current.textContent = times[sample].toFixed(digits) + " s";
      tracks.forEach(({ trajectory }, i) => {
        const surface = canvas.current[i];
        if (!surface) return;
        const flipped = trajectory.firstFlipSample > 0 && sample >= trajectory.firstFlipSample;
        drawPendulum(surface, trajectory.states[sample], flipped);
      });
      if (playing) {
        if (clock.current < lastTime) frame = requestAnimationFrame(paint);
        else setPlaying(false);
      }
    }

    paint(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [digits, lastTime, playing, replay, times, tracks]);

  function restart() {
    clock.current = 0;
    setReplay((value) => value + 1);
    setPlaying(lastTime > 0);
  }

  return <>
    <div className="playback-controls">
      <button type="button" onClick={() => {
        if (clock.current >= lastTime) restart();
        else setPlaying((value) => !value);
      }} disabled={lastTime === 0}>{playing ? "Pause" : "Play"}</button>
      <button type="button" onClick={restart} disabled={lastTime === 0}>Restart</button>
      <span className="playback-clock"><span ref={label}>0 s</span> / {lastTime.toFixed(digits)} s</span>
    </div>
    <div className={"pendulum-grid" + (tracks.length === 1 ? " single" : "")}>
      {tracks.map(({ angles, trajectory }, i) => {
        const sample = trajectory.firstFlipSample;
        return (
          <figure key={i} className="pendulum-card">
            <canvas ref={(node) => { canvas.current[i] = node; }} width={260} height={260}
              aria-label={"Pendulum " + (i + 1) + " animation"} />
            <figcaption>
              θ₁ {angles[0].toFixed(3)} · θ₂ {angles[1].toFixed(3)} rad
              <span>{sample > 0 ? "First flip " + trajectory.times[sample].toFixed(digits) + " s" : "No flip"}</span>
            </figcaption>
          </figure>
        );
      })}
    </div>
  </>;
}
