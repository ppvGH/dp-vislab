import kernel from "./pendulum.wgsl?raw";
import type { State, Trajectory } from "./trajectory";

export type GpuMapFrame = {
  step: number;
  firstFlips: Uint32Array;
};

type Engine = { device: GPUDevice; pipeline: GPUComputePipeline };

const WORKGROUP_SIZE = 64;
const CELL_BYTES = 48; // WGSL Pendulum has a 16-byte alignment.
const PARAMETER_BYTES = 32;
let engine: Promise<Engine> | undefined;

async function createEngine(): Promise<Engine> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("WebGPU is unavailable. You can still explore the saved map.");

  const device = await adapter.requestDevice();
  try {
    const module = device.createShaderModule({ code: kernel });
    const pipeline = await device.createComputePipelineAsync({
      layout: "auto",
      compute: { module, entryPoint: "advance" },
    });
    device.lost.then(() => { engine = undefined; });
    return { device, pipeline };
  } catch (error) {
    device.destroy();
    throw error;
  }
}

async function getEngine(signal: AbortSignal): Promise<Engine> {
  signal.throwIfAborted();
  engine ??= createEngine().catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
  const result = await engine;
  signal.throwIfAborted();
  return result;
}

function prepareSimulation(
  { device, pipeline }: Engine,
  size: number,
  count: number,
  firstCell: number,
  dt: number,
  captureSteps: number | null,
) {
  const flipBytes = count * Uint32Array.BYTES_PER_ELEMENT;
  const captureBytes = captureSteps === null ? 0 : (captureSteps + 1) * 16;
  const params = new ArrayBuffer(PARAMETER_BYTES);
  const words = new DataView(params);
  words.setUint32(0, size, true);
  words.setUint32(4, count, true);
  words.setUint32(8, firstCell, true);
  words.setFloat32(20, dt, true);
  words.setUint32(24, Number(captureSteps !== null), true);

  const uniform = device.createBuffer({
    size: PARAMETER_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const states = device.createBuffer({ size: count * CELL_BYTES, usage: GPUBufferUsage.STORAGE });
  const flips = device.createBuffer({
    size: flipBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const history = device.createBuffer({
    size: Math.max(16, captureBytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: flipBytes + captureBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const binding = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [uniform, states, flips, history].map((buffer, i) => ({
      binding: i, resource: { buffer },
    })),
  });

  async function advance(start: number, end: number, signal: AbortSignal): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    words.setUint32(12, start, true);
    words.setUint32(16, end, true);
    device.queue.writeBuffer(uniform, 0, params);
    const commands = device.createCommandEncoder();
    const pass = commands.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, binding);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_SIZE));
    pass.end();
    commands.copyBufferToBuffer(flips, 0, readback, 0, flipBytes);
    if (captureBytes) commands.copyBufferToBuffer(history, 0, readback, flipBytes, captureBytes);
    device.queue.submit([commands.finish()]);

    await readback.mapAsync(GPUMapMode.READ);
    try {
      signal.throwIfAborted();
      return readback.getMappedRange().slice(0);
    } finally {
      readback.unmap();
    }
  }

  return {
    advance,
    dispose: () => [uniform, states, flips, history, readback].forEach((buffer) => buffer.destroy()),
  };
}

export async function* generateGpuMap(
  size: number, dt: number, steps: number, signal: AbortSignal,
): AsyncGenerator<GpuMapFrame> {
  const simulation = prepareSimulation(await getEngine(signal), size, size * size, 0, dt, null);
  const batchSize = Math.max(1, Math.ceil(steps / 40));
  try {
    for (let start = 0; start < Math.max(1, steps); start += batchSize) {
      const step = Math.min(start + batchSize, steps);
      const data = await simulation.advance(start, step, signal);
      yield { step, firstFlips: new Uint32Array(data) };
    }
  } finally {
    simulation.dispose();
  }
}

export async function simulateGpuTrajectory(
  size: number, row: number, col: number, dt: number, steps: number, signal: AbortSignal,
): Promise<Trajectory & { firstFlipSample: number }> {
  const simulation = prepareSimulation(await getEngine(signal), size, 1, row * size + col, dt, steps);
  try {
    const bytes = await simulation.advance(0, steps, signal);
    const firstFlipSample = new Uint32Array(bytes, 0, 1)[0];
    const samples = new Float32Array(bytes, Uint32Array.BYTES_PER_ELEMENT);
    const times = Array.from({ length: steps + 1 }, (_, step) => step * dt);
    const states = times.map((_, step): State => {
      const i = step * 4;
      return [samples[i], samples[i + 1], samples[i + 2], samples[i + 3]];
    });
    return { firstFlipSample, times, states };
  } finally {
    simulation.dispose();
  }
}
