export type State = [number, number, number, number];
export type Trajectory = { times: number[]; states: State[] };

type PendulumModule = {
  simulateTrajectory(
    theta1: number, theta2: number, omega1: number, omega2: number,
    dt: number, steps: number,
  ): Float64Array;
};

type PendulumFactory = () => Promise<PendulumModule>;

async function loadPendulum(): Promise<PendulumModule> {
  const url = import.meta.env.BASE_URL + "wasm/pendulum.js";
  const { default: createPendulum } = await import(/* @vite-ignore */ url) as {
    default: PendulumFactory;
  };
  return createPendulum();
}

let engine: Promise<PendulumModule> | undefined;

export async function simulateTrajectory(
  initial: State, dt: number, steps: number, signal: AbortSignal,
): Promise<Trajectory> {
  engine ??= loadPendulum().catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
  const wasm = await engine;
  signal.throwIfAborted();

  const samples = wasm.simulateTrajectory(...initial, dt, steps);
  const times = Array.from({ length: steps + 1 }, (_, i) => i * dt);
  const states = times.map((_, i): State => {
    const j = 4 * i;
    return [samples[j], samples[j + 1], samples[j + 2], samples[j + 3]];
  });

  return { times, states };
}