import { checkedCoefficients, POINT_MASSES, type Coefficients, type PendulumModel } from "./pendulum-model";

export type Precision = "float32" | "float64";

export type State = [number, number, number, number];
export type Trajectory = { times: number[]; states: State[]; firstFlipSample: number };
export type RegionMotion = {
  angles: Float32Array<ArrayBuffer>;
  firstFlips: Uint32Array<ArrayBuffer>;
  dt: number;
  steps: number;
  stride: number;
};
export type RegionRequest = { states: State[]; dt: number; steps: number; precision: Precision; model?: PendulumModel };
export type RegionResult = { motion: RegionMotion } | { error: string };

export function playbackStride(dt: number): number {
  return Math.max(1, Math.ceil(1 / (60 * dt)));
}

export function playbackFrameCount(steps: number, stride: number): number {
  return Math.ceil(steps / stride) + 1;
}

type CaptureAngles = (
  theta1: number, theta2: number, omega1: number, omega2: number,
  dt: number, steps: number, stride: number, model?: Coefficients,
) => { angles: Float32Array; firstFlipSample: number };

type PendulumModule = {
  simulateTrajectory(
    theta1: number, theta2: number, omega1: number, omega2: number,
    dt: number, steps: number, model?: Coefficients,
  ): { samples: Float64Array; firstFlipSample: number };
  simulateTrajectory32(
    theta1: number, theta2: number, omega1: number, omega2: number,
    dt: number, steps: number, model?: Coefficients,
  ): { samples: Float32Array; firstFlipSample: number };
  captureAngles: CaptureAngles;
  captureAngles32: CaptureAngles;
};

type PendulumFactory = () => Promise<PendulumModule>;

async function loadPendulum(): Promise<PendulumModule> {
  const url = new URL(import.meta.env.BASE_URL + "wasm/pendulum.js", location.href).href;
  const { default: createPendulum } = await import(/* @vite-ignore */ url) as {
    default: PendulumFactory;
  };
  return createPendulum();
}

let engine: Promise<PendulumModule> | undefined;

function getPendulum(): Promise<PendulumModule> {
  return engine ??= loadPendulum().catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
}

export async function simulateTrajectory(
  initial: State, dt: number, steps: number, signal: AbortSignal, precision: Precision = "float64",
  model: PendulumModel = POINT_MASSES,
): Promise<Trajectory> {
  const coefficients = checkedCoefficients(model, precision);
  const wasm = await getPendulum();
  signal.throwIfAborted();

  const { samples, firstFlipSample } = precision === "float32"
    ? wasm.simulateTrajectory32(...initial, dt, steps, coefficients)
    : wasm.simulateTrajectory(...initial, dt, steps, coefficients);
  if (!samples.subarray(-4).every(Number.isFinite)) {
    throw new Error("The simulation became unstable. Try a smaller time step.");
  }
  const times = Array.from({ length: steps + 1 }, (_, i) => i * dt);
  const states = times.map((_, i): State => {
    const j = 4 * i;
    return [samples[j], samples[j + 1], samples[j + 2], samples[j + 3]];
  });

  return { times, states, firstFlipSample };
}

export async function captureRegion({
  states, dt, steps, precision, model = POINT_MASSES,
}: RegionRequest): Promise<RegionMotion> {
  const coefficients = checkedCoefficients(model, precision);
  const wasm = await getPendulum();
  const stride = playbackStride(dt);
  const frames = playbackFrameCount(steps, stride);
  const count = states.length;
  const angles = new Float32Array(frames * count * 2);
  const firstFlips = new Uint32Array(count);
  const capture = precision === "float32" ? wasm.captureAngles32 : wasm.captureAngles;
  for (let index = 0; index < count; index++) {
    const track = capture(...states[index], dt, steps, stride, coefficients);
    if (!track.angles.subarray(-2).every(Number.isFinite)) {
      throw new Error("The simulation became unstable. Try a smaller time step.");
    }
    firstFlips[index] = track.firstFlipSample;
    for (let frame = 0; frame < frames; frame++) {
      const offset = (frame * count + index) * 2;
      angles[offset] = track.angles[frame * 2];
      angles[offset + 1] = track.angles[frame * 2 + 1];
    }
  }
  return { angles, firstFlips, dt, steps, stride };
}
