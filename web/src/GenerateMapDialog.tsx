import { useEffect, useRef } from "react";
import { GPU_GRID_SIZES } from "./webgpu";

const TIME_STEPS = [
  { value: 0.01, label: "0.01 (faster)" },
  { value: 0.001, label: "0.001 (more accurate)" },
];

export type GenerationConfig = { size: number; dt: number; duration: number };
export type GenerationEstimate = { state: "measuring" } | { state: "ready"; seconds: number } | null;
export type GenerationStatus = "running" | "paused" | "stopped" | "completed" | null;

type Props = {
  config: GenerationConfig;
  maxDuration: number;
  gpuName: string;
  gpuLimit: number | undefined;
  estimate: GenerationEstimate;
  status: GenerationStatus;
  progress: { fraction: number; refining: boolean; remaining: number | null } | null;
  error: string;
  onConfigChange: (config: GenerationConfig) => void;
  onEstimate: () => void;
  onStart: () => void;
  onPause: () => void;
  onStop: () => void;
  onClose: () => void;
};

function formatTime(seconds: number): string {
  if (seconds < 1) return "< 1 s";
  const time = Math.round(seconds);
  const minutes = Math.floor(time / 60);
  return minutes ? minutes + " min " + (time % 60) + " s" : time + " s";
}

export function GenerateMapDialog({
  config, maxDuration, gpuName, gpuLimit, estimate, status, progress, error,
  onConfigChange, onEstimate, onStart, onPause, onStop, onClose,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const gpuGuide = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = modal.current;
    const guide = gpuGuide.current;
    dialog?.showModal();
    return () => {
      guide?.close();
      dialog?.close();
    };
  }, []);

  const active = status === "running" || status === "paused";
  const measuring = estimate?.state === "measuring";
  const supported = gpuLimit !== undefined && config.size <= gpuLimit;
  const steps = Math.round(config.duration / config.dt);
  const resultMiB = config.size ** 2 * (steps <= 65535 ? 2 : 4) / 2 ** 20;

  return <>
    <dialog ref={modal} className="generate-dialog" aria-labelledby="generate-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <h2 id="generate-title">Generate map</h2>
      <div className="generate-adapter">
        <p><strong>GPU detected</strong> {gpuName}</p>
        <button type="button" className="gpu-help-button" aria-label="Help choosing a dedicated GPU"
          aria-haspopup="dialog" onClick={() => gpuGuide.current?.showModal()}>?</button>
      </div>
      <div className="map-settings">
        <div className="map-setting">
          <label htmlFor="generate-grid">Grid size</label>
          <select id="generate-grid" value={config.size} disabled={active}
            onChange={(event) => onConfigChange({ ...config, size: Number(event.target.value) })}>
            {GPU_GRID_SIZES.map(size => <option key={size} value={size}>{size} × {size}{size === 96 ? " (test)" : ""}</option>)}
          </select>
          {config.size > 4096 && <p className="map-hint">Preview first, then native detail. Full map uses {resultMiB} MiB of browser memory.</p>}
        </div>
        <div className="map-setting">
          <label htmlFor="generate-step">Time step (s)</label>
          <select id="generate-step" value={config.dt} disabled={active}
            onChange={(event) => onConfigChange({ ...config, dt: Number(event.target.value) })}>
            {TIME_STEPS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <label className="time-control">
          <span>Simulation time</span>
          <input type="range" min="10" max={maxDuration} step="1" value={config.duration} disabled={active}
            aria-label="Simulation time (seconds)" aria-valuetext={config.duration + " s"}
            onChange={(event) => onConfigChange({ ...config, duration: Number(event.target.value) })} />
          <output>{config.duration} s</output>
        </label>
      </div>
      {!active && <div className="generate-estimate" role="status">
        {gpuLimit === 0 ? "WebGPU is unavailable."
          : gpuLimit === undefined ? "Detecting the WebGPU adapter…"
            : !supported ? "This grid exceeds the GPU storage limit."
              : measuring ? "Measuring GPU speed…"
                : estimate?.state === "ready" ? <>Estimated generation time <strong>{formatTime(estimate.seconds)}</strong></>
                  : "Estimate the generation time before starting."}
      </div>}
      {status && progress && <div className="generate-progress">
        <p>{status === "paused" ? "Paused" : status === "stopped" ? "Stopped" : status === "completed" ? "Complete"
          : progress.refining ? "Computing native detail…" : "Generating map…"}</p>
        <progress aria-label="Map generation progress" value={progress.fraction} max={1} />
        <span>{Math.floor(progress.fraction * 100)}%</span>
        {active && <p>{progress.remaining === null ? "Calculating time remaining…" : "Estimated time remaining " + formatTime(progress.remaining)}</p>}
      </div>}
      {error && <p className="map-status" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" onClick={onClose}>Close</button>
        {active ? <>
          <button type="button" className="stop" onClick={onStop}>Stop</button>
          <button type="button" onClick={onPause}>{status === "paused" ? "Resume" : "Pause"}</button>
        </> : <>
          <button type="button" disabled={!supported || measuring} onClick={onEstimate}>Estimate time</button>
          <button type="button" className="primary" disabled={!supported || estimate?.state !== "ready"} onClick={onStart}>Start generation</button>
        </>}
      </div>
    </dialog>
    <dialog ref={gpuGuide} className="generate-dialog gpu-guide" aria-labelledby="gpu-guide-title">
      <h2 id="gpu-guide-title">Use your dedicated GPU on Windows</h2>
      <p>If your dedicated GPU isn’t listed, set a graphics preference for the browser you use to open DP VisLab.</p>
      <ol>
        <li>Open Windows <strong>Settings → System → Display → Graphics</strong>.</li>
        <li>Select your browser, such as <strong>Google Chrome</strong>. If it’s missing, add it as a desktop app.</li>
        <li>Open <strong>Options</strong>, choose <strong>High performance</strong>, check that Windows lists your dedicated GPU, then save.</li>
        <li>Close the browser completely and reopen DP VisLab. Check <strong>GPU detected</strong> again.</li>
      </ol>
      <form method="dialog" className="dialog-actions">
        <button type="submit">Close guide</button>
      </form>
    </dialog>
  </>;
}
