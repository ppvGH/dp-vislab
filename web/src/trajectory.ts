export type Precision = "float32" | "float64";

export type State = [number, number, number, number];
export type Trajectory = { times: number[]; states: State[]; firstFlipSample: number };

type PendulumModule = {
  simulateTrajectory(
    theta1: number, theta2: number, omega1: number, omega2: number,
    dt: number, steps: number,
  ): { samples: Float64Array; firstFlipSample: number };
  simulateTrajectory32(
    theta1: number, theta2: number, omega1: number, omega2: number,
    dt: number, steps: number,
  ): { samples: Float32Array; firstFlipSample: number };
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

export async function simulateTrajectory(
  initial: State, dt: number, steps: number, signal: AbortSignal, precision: Precision = "float64",
): Promise<Trajectory> {
  engine ??= loadPendulum().catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
  const wasm = await engine;
  signal.throwIfAborted();

  const { samples, firstFlipSample } = precision === "float32"
    ? wasm.simulateTrajectory32(...initial, dt, steps)
    : wasm.simulateTrajectory(...initial, dt, steps);
  const times = Array.from({ length: steps + 1 }, (_, i) => i * dt);
  const states = times.map((_, i): State => {
    const j = 4 * i;
    return [samples[j], samples[j + 1], samples[j + 2], samples[j + 3]];
  });

  return { times, states, firstFlipSample };
}
