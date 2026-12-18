import { useEffect, useRef, useState } from "react";
import {
  checkedCoefficients, modelName, POINT_MASSES, positionPercent, UNIFORM_RODS, type PendulumModel, type Rod,
} from "./pendulum-model";
import { GPU_GRID_SIZES } from "./webgpu";

const TIME_STEPS = [
  { value: 0.01, label: "0.01 (faster)" },
  { value: 0.001, label: "0.001 (more accurate)" },
];

const ROD_FIELDS = [
  { key: "l", label: "Length (m)" },
  { key: "mu", label: "Rod mass (kg)" },
  { key: "m", label: "Point mass (kg)" },
  { key: "p", label: "Position from pivot (%)" },
] as const;

export type GenerationConfig = { size: number; dt: number; duration: number; model: PendulumModel };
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
  const preset = modelName(config.model);
  const [customize, setCustomize] = useState(preset === "Custom");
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
  let modelError = "";
  try {
    checkedCoefficients(config.model, "float32");
  } catch (reason) {
    modelError = reason instanceof Error ? reason.message : String(reason);
  }

  function changeRod(index: number, key: keyof Rod, value: number) {
    const rod = { ...config.model[index], [key]: key === "p" ? value / 100 : value };
    const model: PendulumModel = index === 0 ? [rod, config.model[1]] : [config.model[0], rod];
    onConfigChange({ ...config, model });
  }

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
      <section className="generate-model" aria-labelledby="model-title">
        <h3 id="model-title">Model</h3>
        <div className="model-controls">
          <label className="visually-hidden" htmlFor="model-preset">Model preset</label>
          <select id="model-preset" value={preset} disabled={active}
            onChange={(event) => onConfigChange({
              ...config, model: event.target.value === "Uniform rods" ? UNIFORM_RODS : POINT_MASSES,
            })}>
            <option>Point masses</option>
            <option>Uniform rods</option>
            {preset === "Custom" && <option disabled>Custom</option>}
          </select>
          <button type="button" aria-expanded={customize} aria-controls="model-rods"
            onClick={() => setCustomize(!customize)}>Customize</button>
        </div>
        <div id="model-rods" className="model-rods" hidden={!customize}>
          {config.model.map((rod, index) => <fieldset disabled={active} key={index}>
            <legend>Rod {index + 1}</legend>
            {ROD_FIELDS.map(({ key, label }) => <label key={key}>
              {label}
              <input type="number" step="any" min="0" max={key === "p" ? 100 : undefined} required
                aria-label={`Rod ${index + 1} ${label}`}
                value={Number.isNaN(rod[key]) ? "" : key === "p" ? positionPercent(rod.p) : rod[key]}
                onChange={(event) => changeRod(index, key, event.currentTarget.valueAsNumber)} />
            </label>)}
          </fieldset>)}
        </div>
        {modelError && <p className="map-status" role="alert">{modelError}</p>}
      </section>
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
          <button type="button" disabled={!supported || measuring || Boolean(modelError)} onClick={onEstimate}>Estimate time</button>
          <button type="button" className="primary" disabled={!supported || estimate?.state !== "ready" || Boolean(modelError)}
            onClick={onStart}>Start generation</button>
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
