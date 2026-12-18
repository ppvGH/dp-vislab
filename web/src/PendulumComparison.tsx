import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MapWindow, RegionGrid } from "./map-view";
import type { RegionMotion, State, Trajectory } from "./trajectory";

type Trail = { seconds: number; opacity: number };

export type PendulumAnimation = { autoPlay?: boolean } & (
  | { kind: "single"; angles: [number, number]; trajectory: Trajectory; flipColor: string; trail?: Trail }
  | { kind: "region"; grid: RegionGrid; motion: RegionMotion; viewport: MapWindow; flipColors: string[] }
);

const BEFORE_FLIP = "#fff";
const PENDULUM_OUTLINE = "#0b1119";
const PENDULUM_RIM = "#eff5fa";
const DEFAULT_TRAIL: Trail = { seconds: 0.9, opacity: 0.38 };

function drawPendulum(
  ctx: CanvasRenderingContext2D, width: number, trajectory: Trajectory, step: number, color: string, dt: number,
  trail = DEFAULT_TRAIL,
) {
  const center = width / 2;
  const length = width * 0.21;
  function geometry([theta1, theta2]: State) {
    const x1 = center + length * Math.sin(theta1);
    const y1 = center + length * Math.cos(theta1);
    return [x1, y1, x1 + length * Math.sin(theta2), y1 + length * Math.cos(theta2)];
  }

  const history = Math.max(1, Math.round(trail.seconds / dt));
  const first = Math.max(0, step - history);
  const stride = Math.max(1, Math.ceil(Math.round(DEFAULT_TRAIL.seconds / dt) / 40));
  ctx.strokeStyle = BEFORE_FLIP;
  ctx.lineWidth = Math.max(1, width * 0.0015);
  for (let from = first; from < step; from += stride) {
    const to = Math.min(step, from + stride);
    const [, , x0, y0] = geometry(trajectory.states[from]);
    const [, , x1, y1] = geometry(trajectory.states[to]);
    ctx.globalAlpha = trail.opacity * (1 - (step - to) / history);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  const [x1, y1, x2, y2] = geometry(trajectory.states[step]);
  const arms = new Path2D();
  arms.moveTo(center, center);
  arms.lineTo(x1, y1);
  arms.lineTo(x2, y2);
  ctx.strokeStyle = PENDULUM_OUTLINE;
  ctx.lineWidth = width * 0.011;
  ctx.stroke(arms);
  ctx.strokeStyle = PENDULUM_RIM;
  ctx.lineWidth = width * 0.008;
  ctx.stroke(arms);
  ctx.strokeStyle = color;
  ctx.lineWidth = width * 0.006;
  ctx.stroke(arms);

  ctx.fillStyle = color;
  for (const [x, y] of [[x1, y1], [x2, y2]]) {
    ctx.beginPath();
    ctx.arc(x, y, width * 0.009, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = PENDULUM_OUTLINE;
    ctx.lineWidth = width * 0.0045;
    ctx.stroke();
    ctx.strokeStyle = PENDULUM_RIM;
    ctx.lineWidth = width * 0.002;
    ctx.stroke();
  }
}

function drawRegion(
  ctx: CanvasRenderingContext2D, width: number,
  { grid, motion, viewport, flipColors }: Extract<PendulumAnimation, { kind: "region" }>,
  position: number, step: number,
) {
  const { cells, bounds, columns } = grid;
  const scale = width / viewport.size;
  const length = 0.24 * (bounds.maxCol - bounds.minCol + 1) * scale / columns;
  const frame = Math.floor(position / motion.stride);
  const nextFrame = Math.min(frame + 1, Math.ceil(motion.steps / motion.stride));
  const from = frame * motion.stride;
  const to = Math.min(motion.steps, nextFrame * motion.stride);
  const weight = to > from ? (position - from) / (to - from) : 0;
  const frameOffset = frame * cells.length * 2;
  const nextOffset = nextFrame * cells.length * 2;
  const paths = new Map<string, Path2D>();

  function angle(offset: number) {
    const start = motion.angles[frameOffset + offset];
    return weight === 0 ? start : start + (motion.angles[nextOffset + offset] - start) * weight;
  }

  for (let i = 0; i < cells.length; i++) {
    const theta1 = angle(2 * i);
    const theta2 = angle(2 * i + 1);
    if (!Number.isFinite(theta1) || !Number.isFinite(theta2)) continue;

    const { row, col } = cells[i];
    const x = (col - viewport.col + 0.5) * scale;
    const y = (viewport.row + viewport.size - row - 0.5) * scale;
    const x1 = x + length * Math.sin(theta1);
    const y1 = y + length * Math.cos(theta1);
    const flip = motion.firstFlips[i];
    const color = flip > 0 && step >= flip ? flipColors[i] : BEFORE_FLIP;
    let path = paths.get(color);
    if (!path) {
      path = new Path2D();
      paths.set(color, path);
    }
    path.moveTo(x, y);
    path.lineTo(x1, y1);
    path.lineTo(x1 + length * Math.sin(theta2), y1 + length * Math.cos(theta2));
  }

  ctx.lineWidth = Math.max(1.7, length * 0.26);
  for (const [color, path] of paths) {
    ctx.strokeStyle = color;
    ctx.stroke(path);
  }
}

export function PendulumComparison({ animation, digits, mapFrame, instructionsTarget }: {
  animation: PendulumAnimation;
  digits: number;
  mapFrame: HTMLDivElement;
  instructionsTarget?: HTMLDivElement | null;
}) {
  const dt = animation.kind === "region" ? animation.motion.dt : animation.trajectory.times[1] ?? 1;
  const steps = animation.kind === "region" ? animation.motion.steps : animation.trajectory.times.length - 1;
  const lastTime = steps * dt;
  const [playing, setPlaying] = useState(false);
  const [awaitingStart, setAwaitingStart] = useState(true);
  const [fadeComplete, setFadeComplete] = useState(false);
  const [revision, setRevision] = useState(0);
  const clock = useRef(0);
  const label = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const start = performance.now() - 1000 * clock.current;
    const surface = canvas.current;
    const ctx = surface?.getContext("2d");
    if (!surface || !ctx) return;
    const width = surface.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    let frame = 0;
    let lastStep = -1;

    function paint(now: number) {
      if (playing) clock.current = Math.min(lastTime, Math.max(0, (now - start) / 1000));
      const position = clock.current >= lastTime ? steps : clock.current / dt;
      const step = Math.min(steps, Math.floor(position + 1e-8));
      const stepChanged = step !== lastStep;
      if (stepChanged) {
        const time = (step * dt).toFixed(digits) + " s";
        if (label.current) label.current.textContent = time;
        if (slider.current) {
          slider.current.value = String(step);
          slider.current.setAttribute("aria-valuetext", time);
        }
        lastStep = step;
      }
      if (stepChanged || (animation.kind === "region" && playing)) {
        ctx!.clearRect(0, 0, width, width);
        if (animation.kind === "region") {
          drawRegion(ctx!, width, animation, position, step);
        } else {
          const flip = animation.trajectory.firstFlipSample;
          const color = flip > 0 && step >= flip ? animation.flipColor : BEFORE_FLIP;
          drawPendulum(ctx!, width, animation.trajectory, step, color, dt, animation.trail);
        }
      }
      if (playing) {
        if (clock.current < lastTime) frame = requestAnimationFrame(paint);
        else setPlaying(false);
      }
    }
    paint(performance.now());
    return () => cancelAnimationFrame(frame);
  }, [animation, digits, dt, lastTime, playing, revision, steps]);

  useEffect(() => {
    if (!awaitingStart || !fadeComplete || steps === 0) return;

    function startWithEnter(event: KeyboardEvent) {
      if (event.key !== "Enter" || event.repeat || event.defaultPrevented
        || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.isContentEditable || target.closest("input, textarea, select, button, a"))) return;
      event.preventDefault();
      setAwaitingStart(false);
      setPlaying(true);
    }

    globalThis.addEventListener("keydown", startWithEnter);
    return () => globalThis.removeEventListener("keydown", startWithEnter);
  }, [awaitingStart, fadeComplete, steps]);

  function seek(step: number, play: boolean) {
    clock.current = step * dt;
    setPlaying(play && steps > 0);
    setRevision((value) => value + 1);
  }

  function finishFade() {
    setFadeComplete(true);
    if (animation.autoPlay && steps > 0) {
      setAwaitingStart(false);
      setPlaying(true);
    }
  }

  const promptAtTop = animation.kind === "region"
    && animation.grid.bounds.minRow + animation.grid.bounds.maxRow + 1
      <= 2 * animation.viewport.row + animation.viewport.size;
  const waiting = awaitingStart && steps > 0;
  const startPrompt = <>Press <kbd>Enter</kbd> or select <strong>Play</strong> to start.</>;

  return <>
    {createPortal(<>
      <div className="animation-dim" aria-hidden="true" onAnimationEnd={finishFade} />
      <canvas ref={canvas} className="animation-overlay" width={900} height={900}
        aria-label={animation.kind === "region" ? "Animated field of " + animation.grid.cells.length + " double pendulums" : "Double pendulum animation"} />
      {!instructionsTarget && waiting && <p className={promptAtTop ? "playback-prompt top" : "playback-prompt"} role="status">
        {fadeComplete ? startPrompt : "Preparing playback…"}
      </p>}
    </>, mapFrame)}
    {instructionsTarget && createPortal(<p>
      {waiting
        ? fadeComplete ? startPrompt : "Wait for the map to darken."
        : "Use the playback controls to pause, restart, or move to a specific time."}
    </p>, instructionsTarget)}
    <div className="playback-controls">
      <button type="button" onClick={() => seek(0, false)} disabled={awaitingStart}>Stop</button>
      <button type="button" onClick={() => {
        setAwaitingStart(false);
        if (clock.current >= lastTime) seek(0, true);
        else setPlaying((value) => !value);
      }} disabled={steps === 0 || !fadeComplete}>{playing ? "Pause" : "Play"}</button>
      <button type="button" onClick={() => seek(0, true)} disabled={steps === 0 || awaitingStart}>Restart</button>
      <label className="playback-position">
        <span className="visually-hidden">Playback time</span>
        <input ref={slider} type="range" min={0} max={steps} step={1} defaultValue={0} disabled={steps === 0 || awaitingStart}
          onChange={(event) => seek(Number(event.target.value), false)} />
      </label>
      <span className="playback-clock"><span ref={label}>0 s</span> / {lastTime.toFixed(digits)} s</span>
    </div>
    {animation.kind === "single" ? <dl className="animation-details single-details">
      <div><dt>θ₁</dt><dd>= {(animation.angles[0] * 180 / Math.PI).toFixed(2)}°</dd></div>
      <div><dt>θ₂</dt><dd>= {(animation.angles[1] * 180 / Math.PI).toFixed(2)}°</dd></div>
      <div className="single-flip-time">
        <dt>First flip time</dt>
        <dd>{animation.trajectory.firstFlipSample > 0
          ? "= " + animation.trajectory.times[animation.trajectory.firstFlipSample].toFixed(digits) + " s"
          : "No flip"}</dd>
      </div>
    </dl> : <p className="animation-details">
      {animation.grid.columns} × {animation.grid.rows} samples · {animation.grid.cells.length.toLocaleString("en")} pendulums
    </p>}
  </>;
}
