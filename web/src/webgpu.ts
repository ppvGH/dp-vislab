import kernel from "./pendulum.wgsl?raw";
import type { State, Trajectory } from "./trajectory";

export const WEBGPU_PRECISION = "float32";
export type GpuSupport = { gridLimit: number; adapterName: string | null };

export type GpuMapFrame = {
  step: number;
  firstFlips: Uint32Array;
  adapterName?: string;
  fullFirstFlips?: Uint32Array;
};

type Engine = { device: GPUDevice; pipeline: GPUComputePipeline };

const WORKGROUP_SIZE = 64;
const STATE_BYTES = 16; // vec4f in WGSL.
const SAMPLE_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const PARAMETER_BYTES = 48;
const MAX_LIVE_SIZE = 4096;
let adapterRequest: Promise<GPUAdapter | null> | undefined;
let engine: Promise<Engine> | undefined;

function requestAdapter(): Promise<GPUAdapter | null> {
  return adapterRequest ??= navigator.gpu?.requestAdapter({ powerPreference: "high-performance" })
    ?? Promise.resolve(null);
}

function bufferLimit(limits: GPUSupportedLimits): number {
  return Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize, MAX_LIVE_SIZE ** 2 * STATE_BYTES);
}

function adapterName(info: GPUAdapterInfo | undefined): string {
  if (!info) return "Name unavailable";
  const name = info.description || [info.vendor, info.architecture].filter(Boolean).join(" · ");
  return info.isFallbackAdapter ? (name || "Software adapter") : (name || "Name unavailable");
}

export async function gpuSupport(): Promise<GpuSupport> {
  const adapter = await requestAdapter();
  if (!adapter) return { gridLimit: 0, adapterName: null };
  return {
    gridLimit: Math.floor(Math.sqrt(bufferLimit(adapter.limits) / STATE_BYTES)),
    adapterName: adapterName(adapter.info),
  };
}

export async function gpuGridLimit(): Promise<number> {
  return (await gpuSupport()).gridLimit;
}

export function previewSize(size: number): number {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError("Grid size must be a positive integer");
  let stride = Math.max(1, Math.ceil(size / 512));
  while (size % stride) stride++;
  return size / stride;
}

async function createEngine(): Promise<Engine> {
  const adapter = await requestAdapter();
  if (!adapter) throw new Error("WebGPU is unavailable. You can still explore the saved map.");

  const limit = bufferLimit(adapter.limits);
  const device = await adapter.requestDevice({
    requiredLimits: { maxBufferSize: limit, maxStorageBufferBindingSize: limit },
  });
  try {
    const module = device.createShaderModule({ code: kernel });
    const pipeline = await device.createComputePipelineAsync({
      layout: "auto",
      compute: { module, entryPoint: "advance" },
    });
    device.lost.then(() => {
      engine = undefined;
      adapterRequest = undefined;
    });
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
  if (count * STATE_BYTES > bufferLimit(device.limits)) {
    throw new Error("This grid exceeds the storage limit of the WebGPU device.");
  }
  const visible = captureSteps === null ? previewSize(size) : 1;
  const flipBytes = visible ** 2 * SAMPLE_BYTES;
  const fullBytes = count * SAMPLE_BYTES;
  const downsample = captureSteps === null && visible < size;
  const groups = Math.ceil(count / WORKGROUP_SIZE);
  const groupsX = Math.min(groups, 1024);
  const groupsY = Math.ceil(groups / groupsX);
  const captureBytes = captureSteps === null ? 0 : (captureSteps + 1) * 16;
  const params = new ArrayBuffer(PARAMETER_BYTES);
  const words = new DataView(params);
  words.setUint32(0, size, true);
  words.setUint32(4, count, true);
  words.setUint32(8, firstCell, true);
  words.setFloat32(20, dt, true);
  words.setUint32(24, Number(captureSteps !== null), true);
  words.setUint32(28, groupsX * WORKGROUP_SIZE, true);
  words.setUint32(32, downsample ? visible : 0, true);

  const uniform = device.createBuffer({
    size: PARAMETER_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const states = device.createBuffer({ size: count * STATE_BYTES, usage: GPUBufferUsage.STORAGE });
  const flips = device.createBuffer({
    size: fullBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const preview = device.createBuffer({
    size: downsample ? flipBytes : SAMPLE_BYTES,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const history = device.createBuffer({
    size: Math.max(16, captureBytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const readback = device.createBuffer({
    size: flipBytes + captureBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const binding = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [uniform, states, flips, history, preview].map((buffer, i) => ({
      binding: i, resource: { buffer },
    })),
  });

  async function advance(
    start: number, end: number, batchSize: number, signal: AbortSignal, complete = false,
  ): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    const fullReadback = complete && downsample
      ? device.createBuffer({ size: flipBytes + fullBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
      : null;
    const target = fullReadback ?? readback;

    try {
      // Keep each dispatch bounded, but read back only at the end of a visual frame.
      let from = start;
      do {
        const to = Math.min(end, from + batchSize);
        words.setUint32(12, from, true);
        words.setUint32(16, to, true);
        device.queue.writeBuffer(uniform, 0, params);
        const commands = device.createCommandEncoder();
        const pass = commands.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, binding);
        pass.dispatchWorkgroups(groupsX, groupsY);
        pass.end();
        if (to === end) {
          commands.copyBufferToBuffer(downsample ? preview : flips, 0, target, 0, flipBytes);
          if (captureBytes) commands.copyBufferToBuffer(history, 0, target, flipBytes, captureBytes);
          if (fullReadback) commands.copyBufferToBuffer(flips, 0, target, flipBytes, fullBytes);
        }
        device.queue.submit([commands.finish()]);
        from = to;
      } while (from < end);

      await target.mapAsync(GPUMapMode.READ);
      try {
        signal.throwIfAborted();
        return target.getMappedRange().slice(0);
      } finally {
        target.unmap();
      }
    } finally {
      fullReadback?.destroy();
    }
  }

  return {
    advance,
    dispose: () => [uniform, states, flips, history, preview, readback].forEach((buffer) => buffer.destroy()),
  };
}

export async function* generateGpuMap(
  size: number, dt: number, steps: number, signal: AbortSignal,
): AsyncGenerator<GpuMapFrame> {
  const activeEngine = await getEngine(signal);
  const name = adapterName(activeEngine.device.adapterInfo ?? (await requestAdapter())?.info);
  const simulation = prepareSimulation(activeEngine, size, size * size, 0, dt, null);
  const pixels = previewSize(size);
  const batchSize = Math.max(1, Math.floor(16_000_000 / size ** 2));
  const frameSize = Math.max(1, Math.ceil(steps / 40));
  try {
    let start = 0;
    do {
      const interval = start === 0 ? Math.min(batchSize, frameSize) : frameSize;
      const step = Math.min(start + interval, steps);
      const data = await simulation.advance(start, step, batchSize, signal, step === steps);
      const firstFlips = new Uint32Array(data, 0, pixels ** 2);
      const fullFirstFlips = step !== steps ? undefined : pixels === size
        ? firstFlips
        : new Uint32Array(data, firstFlips.byteLength, size ** 2);
      yield { step, firstFlips, fullFirstFlips, adapterName: name };
      start = step;
    } while (start < steps);
  } finally {
    simulation.dispose();
  }
}

export async function simulateGpuTrajectory(
  size: number, row: number, col: number, dt: number, steps: number, signal: AbortSignal,
): Promise<Trajectory> {
  const simulation = prepareSimulation(await getEngine(signal), size, 1, row * size + col, dt, steps);
  try {
    const bytes = await simulation.advance(0, steps, Math.max(1, steps), signal);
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
