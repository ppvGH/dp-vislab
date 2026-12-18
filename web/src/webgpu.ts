import kernel from "./pendulum.wgsl?raw";
import { playbackFrameCount, playbackStride, type RegionMotion, type State, type Trajectory } from "./trajectory";
import type { Cell } from "./map-view";

export const WEBGPU_PRECISION = "float32";
export type GpuSupport = { gridLimit: number; adapterName: string | null };

export type GpuMapFrame = {
  step: number;
  firstFlips: Uint32Array;
  adapterName?: string;
  fullFirstFlips?: Uint32Array;
};

type Engine = { device: GPUDevice; pipeline: GPUComputePipeline; capturePipeline: GPUComputePipeline };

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
    const [pipeline, capturePipeline] = await Promise.all(["advance", "capture_many"].map((entryPoint) =>
      device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } })));
    device.lost.then(() => {
      engine = undefined;
      adapterRequest = undefined;
    });
    return { device, pipeline, capturePipeline };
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
    size: fullBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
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
    waitUntilRunning?: () => Promise<void>,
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
        if (waitUntilRunning) await waitUntilRunning();
        signal.throwIfAborted();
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
        if (waitUntilRunning && from < end) await device.queue.onSubmittedWorkDone();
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
    setFirstFlips: (samples: Uint32Array<ArrayBuffer>) => device.queue.writeBuffer(flips, 0, samples),
    dispose: () => [uniform, states, flips, history, preview, readback].forEach((buffer) => buffer.destroy()),
  };
}

function mapBatchSize(size: number): number {
  return Math.max(1, Math.floor(16_000_000 / size ** 2));
}

function mapFrameSize(steps: number): number {
  return Math.max(1, Math.ceil(steps / 40));
}

// Expand a coarse flip map into the active/inactive pattern at a given step.
// Adjacent cells stay adjacent, so a group of GPU lanes can skip work together.
function seedBenchmarkFlips(
  target: Uint32Array, size: number, profile: Uint32Array, width: number, step: number,
) {
  for (let row = 0; row < width; row++) {
    const first = Math.ceil(row * size / width);
    const end = Math.ceil((row + 1) * size / width);
    const line = target.subarray(first * size, (first + 1) * size);
    for (let col = 0; col < width; col++) {
      const flip = profile[row * width + col];
      line.fill(Number(flip > 0 && flip <= step),
        Math.ceil(col * size / width), Math.ceil((col + 1) * size / width));
    }
    for (let dest = first + 1; dest < end; dest++) target.set(line, dest * size);
  }
}

export async function estimateGpuMapSeconds(
  size: number, dt: number, steps: number, signal: AbortSignal,
): Promise<number> {
  const activeEngine = await getEngine(signal);
  const width = Math.min(size, 128);
  const batch = mapBatchSize(size);
  // Use the generator's queue pacing so the timing includes browser/GPU synchronization.
  const waitUntilRunning = async () => { signal.throwIfAborted(); };
  if (size === width || steps <= batch * 24) {
    const startedAt = performance.now();
    for await (const frame of generateGpuMap(size, dt, steps, signal, waitUntilRunning)) {
      if (frame.step === steps) return (performance.now() - startedAt) / 1000;
    }
  }

  const profile = prepareSimulation(activeEngine, width, width ** 2, 0, dt, null);
  let samples: Uint32Array;
  try {
    samples = new Uint32Array(await profile.advance(0, steps, mapBatchSize(width), signal, true));
  } finally {
    profile.dispose();
  }

  const simulation = prepareSimulation(activeEngine, size, size ** 2, 0, dt, null);
  const mask = new Uint32Array(size ** 2);
  const frame = mapFrameSize(steps);
  const block = Math.min(batch * 24, Math.max(batch * 8, Math.floor(steps / 24)));
  // Give more resolution to the beginning, when the flip rate changes fastest.
  const boundaries = [0, 1 / 16, 1 / 4, 1 / 2, 1];
  let total = 0;
  try {
    for (let i = 1; i < boundaries.length; i++) {
      const start = Math.round(boundaries[i - 1] * steps);
      const end = Math.round(boundaries[i] * steps);
      seedBenchmarkFlips(mask, size, samples, width, Math.floor((start + end) / 2));
      const timings: number[] = [];
      for (let trial = 0; trial < 3; trial++) {
        signal.throwIfAborted();
        simulation.setFirstFlips(mask);
        // Drain the upload and warm the kernel before timing sustained dispatches.
        await simulation.advance(0, batch, batch, signal, false, waitUntilRunning);
        const startedAt = performance.now();
        for (let step = batch; step < block;) {
          const next = Math.min(step + frame, block);
          await simulation.advance(step, next, batch, signal, false, waitUntilRunning);
          step = next;
        }
        timings.push((performance.now() - startedAt) / (block - batch));
      }
      timings.sort((a, b) => a - b);
      total += (end - start) * timings[1];
    }
    return total / 1000;
  } finally {
    simulation.dispose();
  }
}

export async function* generateGpuMap(
  size: number, dt: number, steps: number, signal: AbortSignal, waitUntilRunning?: () => Promise<void>,
): AsyncGenerator<GpuMapFrame> {
  const activeEngine = await getEngine(signal);
  const name = adapterName(activeEngine.device.adapterInfo ?? (await requestAdapter())?.info);
  const simulation = prepareSimulation(activeEngine, size, size * size, 0, dt, null);
  const pixels = previewSize(size);
  const batchSize = mapBatchSize(size);
  const frameSize = mapFrameSize(steps);
  try {
    let start = 0;
    do {
      const interval = start === 0 ? Math.min(batchSize, frameSize) : frameSize;
      const step = Math.min(start + interval, steps);
      const data = await simulation.advance(start, step, batchSize, signal, step === steps, waitUntilRunning);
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

export async function simulateGpuRegion(
  gridSize: number, cells: Cell[], dt: number, steps: number, signal: AbortSignal,
): Promise<RegionMotion> {
  const { device, capturePipeline } = await getEngine(signal);
  const count = cells.length;
  const stride = playbackStride(dt);
  const frames = playbackFrameCount(steps, stride);
  const flipBytes = count * SAMPLE_BYTES;
  const historyBytes = frames * count * 2 * Float32Array.BYTES_PER_ELEMENT;
  if (historyBytes > device.limits.maxStorageBufferBindingSize
    || historyBytes + flipBytes > device.limits.maxBufferSize) {
    throw new Error("This region exceeds the WebGPU device’s playback buffer limit.");
  }

  const params = new DataView(new ArrayBuffer(PARAMETER_BYTES));
  params.setUint32(0, gridSize, true);
  params.setUint32(4, count, true);
  params.setFloat32(20, dt, true);
  params.setUint32(36, stride, true);
  params.setUint32(40, steps, true);

  const uniform = device.createBuffer({ size: PARAMETER_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const states = device.createBuffer({ size: count * STATE_BYTES, usage: GPUBufferUsage.STORAGE });
  const flips = device.createBuffer({ size: flipBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const indices = device.createBuffer({ size: flipBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const history = device.createBuffer({ size: historyBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({
    size: flipBytes + historyBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const buffers = [uniform, states, flips, indices, history];
  try {
    const binding = device.createBindGroup({
      layout: capturePipeline.getBindGroupLayout(0),
      entries: [0, 1, 2, 5, 6].map((binding, i) => ({ binding, resource: { buffer: buffers[i] } })),
    });
    device.queue.writeBuffer(indices, 0, Uint32Array.from(cells, ({ row, col }) => row * gridSize + col));
    const groups = Math.ceil(count / WORKGROUP_SIZE);
    let start = 0;
    do {
      signal.throwIfAborted();
      const end = Math.min(steps, start + 512);
      params.setUint32(12, start, true);
      params.setUint32(16, end, true);
      device.queue.writeBuffer(uniform, 0, params);
      const commands = device.createCommandEncoder();
      const pass = commands.beginComputePass();
      pass.setPipeline(capturePipeline);
      pass.setBindGroup(0, binding);
      pass.dispatchWorkgroups(groups);
      pass.end();
      if (end === steps) {
        commands.copyBufferToBuffer(flips, 0, readback, 0, flipBytes);
        commands.copyBufferToBuffer(history, 0, readback, flipBytes, historyBytes);
      }
      device.queue.submit([commands.finish()]);
      await device.queue.onSubmittedWorkDone();
      start = end;
    } while (start < steps);

    await readback.mapAsync(GPUMapMode.READ);
    signal.throwIfAborted();
    const captured = readback.getMappedRange().slice(0);
    return {
      angles: new Float32Array(captured, flipBytes),
      firstFlips: new Uint32Array(captured, 0, count),
      dt, steps, stride,
    };
  } finally {
    [...buffers, readback].forEach((buffer) => buffer.destroy());
  }
}
