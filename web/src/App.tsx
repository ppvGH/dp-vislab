import {
  COLOR_SCALE, MIN_WINDOW, REGION_PADDING, REGION_SAMPLE_SIDE, REGION_SIDE, REGION_VIEW_SIDE,
  boxPosition, cellBounds, centeredSquare, flipColor, flipColors, insetWindow, interpolateWindow,
  mapPixel, panWindow, sampledIndex, sampleRegion, windowBounds, zoomWindow,
  type Cell, type CellBounds, type MapWindow,
} from "./map-view";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { simulateTrajectory, type Precision, type State } from "./trajectory";
import { AngleAxes, type AngleExtent, type DegreeRange } from "./AngleAxes";
import { ConfirmPendulum } from "./ConfirmPendulum";
import { GenerateMapDialog, GenerationControls, type GenerationConfig, type GenerationEstimate, type GenerationStatus } from "./GenerateMapDialog";
import { MapMenus } from "./MapMenus";
import { PendulumComparison, type PendulumAnimation } from "./PendulumComparison";
import { modelName, POINT_MASSES, positionPercent, UNIFORM_RODS, type PendulumModel } from "./pendulum-model";
import { simulateWasmRegion } from "./pendulum-region";
import {
  estimateGpuMapSeconds, generateGpuMap, gpuSupport, previewSize, simulateGpuRegion, simulateGpuTrajectory, WEBGPU_PRECISION,
  type GpuMapFrame, type GpuSupport,
} from "./webgpu";
import {
  FLIP_CRITERION, localMapFiles, localTileReader, readCellSamples, readLocalCellSamples, readLocalMap, readManifest, SAVED_MAPS,
  type LocalMap, type LocalTileSource, type SavedManifest, type SavedMapId, type TileManifest,
} from "./saved-tiles";
import type { SavedMapEvent, SavedMapRequest } from "./saved-raster";

type MapData = {
  flip_criterion: typeof FLIP_CRITERION;
  theta1_rad: number[];
  theta2_rad: number[];
  dt_s: number;
  precision?: Precision;
  steps: number;
  first_flip_s: (number | null)[][];
  initial_angular_velocities_rad_per_s: [number, number];
};



async function readJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Request failed (" + response.status + ").");
  return response.json();
}

const DEFAULT_DURATION = 70;
const MAX_GENERATION_DURATION = 120;
const GENERATED_MAP_LIMIT = 3;
const HEART_ANGLES: [number, number] = [2.453, -2.7727];
const MULTIPLE_DEMO_DEGREES = [85.06, 141.61] as const;
type AnimationPage = "map" | "single" | "multiple";
type AngleUnit = "degrees" | "radians";
type Selection = { cell: Cell; angles?: [number, number] };
type AnimationJob = {
  count: number;
  prepare: (signal: AbortSignal, steps: number, palette: Uint8ClampedArray) => Promise<PendulumAnimation>;
};
type Gesture = { id: number; x: number; y: number } & (
  { mode: "select" } | { mode: "pan"; view: MapWindow }
);

function currentPage(): AnimationPage {
  const page = globalThis.location.hash.slice(1);
  return page === "single" || page === "multiple" ? page : "map";
}

type GpuMap = {
  size: number;
  dt: number;
  steps: number;
  model: PendulumModel;
  frame: GpuMapFrame;
  remaining: number | null;
};

type GeneratedMap = {
  id: number;
  savedAt: number;
  map: GpuMap;
  stopped: boolean;
};

type GenerationRun = {
  request: AbortController;
  paused: { at: number; ready: Promise<void>; resume: () => void } | null;
  pausedMs: number;
};

function resizeMapCanvas(canvas: HTMLCanvasElement, pixels: number) {
  if (canvas.width !== pixels) canvas.width = pixels;
  if (canvas.height !== pixels) canvas.height = pixels;
}

function drawMap(
  canvas: HTMLCanvasElement, pixels: number, view: MapWindow, colors: Uint8ClampedArray,
  sampleAt: (cell: Cell) => number, steps: number, pending: boolean, selected: Cell | null,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx || !pixels) return;

  const image = ctx.createImageData(pixels, pixels);
  for (let y = 0; y < pixels; y++) {
    for (let x = 0; x < pixels; x++) {
      const cell = mapPixel(view, pixels, pixels - 1 - y, x);
      const sample = sampleAt(cell);
      const pixel = 4 * (y * pixels + x);
      const visible = sample > 0 && sample <= steps;
      image.data[pixel] = visible ? colors[3 * sample] : pending ? 255 : 223;
      image.data[pixel + 1] = visible ? colors[3 * sample + 1] : pending ? 255 : 228;
      image.data[pixel + 2] = visible ? colors[3 * sample + 2] : pending ? 255 : 236;
      image.data[pixel + 3] = 255;
    }
  }
  resizeMapCanvas(canvas, pixels);
  ctx.putImageData(image, 0, 0);
  if (!selected) return;

  const x = (selected.col - view.col + 0.5) * pixels / view.size;
  const y = pixels - (selected.row - view.row + 0.5) * pixels / view.size;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.strokeRect(Math.floor(x) - 2, Math.floor(y) - 2, 5, 5);
  ctx.strokeStyle = "#17263d";
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.floor(x) - 2, Math.floor(y) - 2, 5, 5);
}

function waitForPreviewFrame(signal: AbortSignal): Promise<void> {
  if (signal.aborted || document.visibilityState !== "visible") return Promise.resolve();

  return new Promise((resolve) => {
    const frame = requestAnimationFrame(finish);
    // An occluded window can miss paint callbacks before its visibility changes.
    const timer = globalThis.setTimeout(finish, 100);
    function finish() {
      cancelAnimationFrame(frame);
      globalThis.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") finish();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
    else onVisibilityChange();
  });
}

function angleAt(index: number, size: number, precision: Precision): number {
  if (precision === "float64") return -Math.PI + (index + 0.5) * (2 * Math.PI / size);
  const pi = Math.fround(Math.PI);
  const spacing = Math.fround(2 * pi / size);
  return Math.fround(-pi + Math.fround((index + 0.5) * spacing));
}

function regionGeometry(viewSize: number) {
  const capacity = Math.min(REGION_SIDE, Math.floor(viewSize / 2));
  const stride = Math.max(1, Math.ceil(capacity / REGION_SAMPLE_SIDE));
  const sampleSide = Math.floor(capacity / stride) * stride;
  const padding = Math.min(REGION_PADDING, Math.floor((viewSize - sampleSide) / 2));
  return { side: sampleSide + 2 * padding, stride, padding };
}

export default function App() {
  const [map, setMap] = useState<MapData | null>(null);
  const [gpuMap, setGpuMap] = useState<GpuMap | null>(null);
  const [generatedMaps, setGeneratedMaps] = useState<GeneratedMap[]>([]);
  const [savedMaps, setSavedMaps] = useState<SavedManifest[]>([]);
  const [savedMapId, setSavedMapId] = useState<SavedMapId | "local">(SAVED_MAPS[0].id);
  const [localMap, setLocalMap] = useState<LocalMap | null>(null);
  const [localMapError, setLocalMapError] = useState("");
  const [duration, setDuration] = useState(DEFAULT_DURATION);
  const [generationConfig, setGenerationConfig] = useState<GenerationConfig>({
    size: 512, dt: 0.01, duration: DEFAULT_DURATION, model: POINT_MASSES,
  });
  const [estimate, setEstimate] = useState<GenerationEstimate>(null);
  const [generationError, setGenerationError] = useState("");
  const [generationStatus, setGenerationStatus] = useState<GenerationStatus>(null);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [gpu, setGpu] = useState<GpuSupport | null>(null);
  const [loadedRows, setLoadedRows] = useState(0);
  const [savedError, setSavedError] = useState("");
  const [downloadAttempt, setDownloadAttempt] = useState(0);
  const [screenPixels, setScreenPixels] = useState(512);
  const [cell, setCell] = useState<Cell | null>(null);
  const [window, setWindow] = useState<MapWindow | null>(null);
  const [zoomFrame, setZoomFrame] = useState<MapWindow | null>(null);
  const [comparison, setComparison] = useState<{ id: number; animation: PendulumAnimation } | null>(null);
  const [computing, setComputing] = useState(0);
  const [page, setPage] = useState(currentPage);
  const [angleUnit, setAngleUnit] = useState<AngleUnit>("degrees");
  const [dragMode, setDragMode] = useState<"select" | "pan">("select");
  const [panning, setPanning] = useState(false);
  const [wheelPreview, setWheelPreview] = useState(false);
  const [candidate, setCandidate] = useState<Selection | null>(null);
  const [regionAnchor, setRegionAnchor] = useState<Cell | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<MapWindow | null>(null);
  const [error, setError] = useState("");
  const mapCanvas = useRef<HTMLCanvasElement>(null);
  const [mapFrame, setMapFrame] = useState<HTMLDivElement | null>(null);
  const [animationGuide, setAnimationGuide] = useState<HTMLDivElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const comparisonId = useRef(0);
  const trajectoryRequest = useRef<AbortController | null>(null);
  const animationJob = useRef<AnimationJob | null>(null);
  const durationTimer = useRef<number | null>(null);
  const generation = useRef<GenerationRun | null>(null);
  const mapId = useRef(0);
  const estimateRequest = useRef<AbortController | null>(null);
  const zoomRequest = useRef(0);
  const savedWorker = useRef<Worker | null>(null);
  const rasterId = useRef(0);
  const localFolderInput = useRef<HTMLInputElement>(null);
  const localImportId = useRef(0);

  const cancelPlayback = useCallback(() => {
    trajectoryRequest.current?.abort();
    if (durationTimer.current !== null) {
      globalThis.clearTimeout(durationTimer.current);
      durationTimer.current = null;
    }
  }, []);

  useEffect(() => {
    const request = new AbortController();
    async function init() {
      const snapshot = await readJson<MapData>(
        import.meta.env.BASE_URL + "first-turn-map.json?criterion=" + FLIP_CRITERION, request.signal,
      );
      if (snapshot.flip_criterion !== FLIP_CRITERION || !Array.isArray(snapshot.first_flip_s)) {
        throw new Error("The saved overview needs to be regenerated for the upright-crossing criterion.");
      }
      const manifests = await Promise.all(SAVED_MAPS.map(({ id }) =>
        readManifest(request.signal, id).catch(() => null)));
      if (request.signal.aborted) return;
      setMap(snapshot);
      setSavedMaps(manifests.filter(manifest => manifest !== null));
      const initial = manifests.find(manifest => manifest !== null) ?? snapshot;
      setDuration(initial.steps * initial.dt_s);
    }
    void init().catch((reason) => {
      if (!request.signal.aborted) setError(String(reason));
    });
    void gpuSupport().then((support) => {
      if (!request.signal.aborted) setGpu(support);
    }, () => {
      if (!request.signal.aborted) setGpu({ gridLimit: 0, adapterName: null });
    });
    return () => {
      request.abort();
      cancelPlayback();
      generation.current?.request.abort();
      generation.current?.paused?.resume();
      estimateRequest.current?.abort();
      cancelAnimationFrame(zoomRequest.current);
    };
  }, [cancelPlayback]);

  const selectedLocal = savedMapId === "local" ? localMap : null;
  const selectedPublished = savedMaps.find(({ dataset }) => dataset === savedMapId) ?? savedMaps[0];
  const local = gpuMap ? null : selectedLocal;
  const published = gpuMap || local ? null : selectedPublished;
  const saved = local?.manifest ?? published;
  const readLocalTile = useMemo(() => local && localTileReader(local), [local]);
  const activeModel = gpuMap?.model ?? saved?.model ?? POINT_MASSES;
  const activeModelName = modelName(activeModel);
  const running = generationStatus === "running" || generationStatus === "paused";
  const gridLimit = gpu?.gridLimit ?? 0;
  const dt = gpuMap?.dt ?? saved?.dt_s ?? map?.dt_s ?? 0.01;
  const savedPrecision = saved
    ? saved.version === 3 ? saved.precision : "float64"
    : map?.precision ?? "float64";
  const precision = gpuMap ? WEBGPU_PRECISION : savedPrecision;
  const timeDigits = Math.min(9, Math.max(2, Math.ceil(-Math.log10(dt))));
  const availableSteps = gpuMap?.steps ?? saved?.steps ?? map?.steps ?? 0;
  const durationLimit = availableSteps * dt;
  const steps = Math.min(availableSteps, Math.round(duration / dt));
  const size = gpuMap?.size ?? saved?.size ?? map?.theta1_rad.length ?? 0;
  const view = zoomFrame ?? window ?? { row: 0, col: 0, size };
  const { row, col, size: viewSize } = view;
  const zooming = zoomFrame !== null;
  const previewing = zooming || panning || wheelPreview;
  const cameraLocked = running || zooming || Boolean(comparison || computing || candidate);
  const fullSamples = gpuMap?.frame.fullFirstFlips;
  const samples = fullSamples ?? gpuMap?.frame.firstFlips;
  const sourceSize = gpuMap && !fullSamples ? previewSize(size) : size;
  const detailPixels = saved ? screenPixels : Math.min(screenPixels, 512);
  const pixels = Math.min(sourceSize, window?.size ?? size, detailPixels);
  const nativeResolution = !zooming && viewSize === pixels && sourceSize === size;
  const canInspect = !running && sourceSize === size;
  const { side: regionSide } = regionGeometry(viewSize);
  const canPlace = page === "multiple" && regionAnchor !== null && nativeResolution
    && regionSide > 0 && !comparison && !computing;
  const horizon = Number((steps * dt).toPrecision(6));
  const pending = Boolean(gpuMap && gpuMap.frame.step < steps);
  const colors = useMemo(() => flipColors(steps), [steps]);

  useEffect(() => {
    if (!local && !published) return;

    function clearMapCanvas() {
      const canvas = mapCanvas.current;
      if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (local) clearMapCanvas();
    const worker = new Worker(new URL("./saved-map.worker.ts", import.meta.url), { type: "module" });
    savedWorker.current = worker;
    let displayedRaster = -1;
    worker.onmessage = ({ data }: MessageEvent<SavedMapEvent>) => {
      if (data.type === "progress") {
        setLoadedRows(data.rows);
      } else if (data.type === "error") {
        if (data.id === undefined || data.id === rasterId.current) {
          if (local && displayedRaster !== data.id) clearMapCanvas();
          setSavedError(data.message);
        }
      } else if (data.id === rasterId.current) {
        const canvas = mapCanvas.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        const image = new ImageData(new Uint8ClampedArray(data.buffer), data.width, data.height);
        if (displayedRaster !== data.id) {
          // Changing the backing size clears it. Do it only when the replacement pixels arrive.
          resizeMapCanvas(canvas, data.width);
          if (data.height !== data.width) ctx.clearRect(0, 0, data.width, data.width);
          displayedRaster = data.id;
        }
        ctx.putImageData(image, 0, data.top);
        if (local) setSavedError("");
      }
    };
    worker.onerror = (event) => setSavedError(event.message || "The saved map worker stopped.");
    if (local) worker.postMessage({ type: "load-local", map: local } satisfies SavedMapRequest);
    else if (published) worker.postMessage({ type: "load", manifest: published } satisfies SavedMapRequest);
    return () => {
      worker.terminate();
      savedWorker.current = null;
    };
  }, [local, published, downloadAttempt]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!canvas) return;
    function measure() {
      const width = Math.round(canvas!.getBoundingClientRect().width * globalThis.devicePixelRatio);
      setScreenPixels(Math.max(1, width));
    }
    function watchResolution() {
      const query = globalThis.matchMedia(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
      query.addEventListener("change", resolutionChanged, { once: true });
      return query;
    }
    function resolutionChanged() {
      resolution = watchResolution();
      measure();
    }
    let resolution = watchResolution();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", resolutionChanged);
    };
  }, [map]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!canvas || cameraLocked) return;
    let settle: number | undefined;

    function zoomWithWheel(event: WheelEvent) {
      if (!event.deltaY || event.ctrlKey) return;
      event.preventDefault();
      if (gesture.current) return;

      const rect = canvas!.getBoundingClientRect();
      const fraction = (position: number, length: number) => Math.min(1, Math.max(0, position / length));
      const col = fraction(event.clientX - rect.left, rect.width);
      const row = 1 - fraction(event.clientY - rect.top, rect.height);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = Math.min(160, Math.max(-160, event.deltaY * unit));
      const scale = Math.exp(delta * 0.004);
      if (settle === undefined) setWheelPreview(true);
      globalThis.clearTimeout(settle);
      settle = globalThis.setTimeout(() => {
        settle = undefined;
        setWheelPreview(false);
      }, 120);

      setWindow((current) => {
        const from = current ?? { row: 0, col: 0, size };
        const scaled = Math.round(from.size * scale);
        const nextSize = Math.min(size, Math.max(Math.min(MIN_WINDOW, size),
          scaled === from.size ? scaled + Math.sign(delta) : scaled));
        if (nextSize === from.size) return current;
        if (nextSize === size) return null;

        const shift = from.size - nextSize;
        return panWindow({ ...from, size: nextSize }, size, Math.round(shift * row), Math.round(shift * col));
      });
    }

    canvas.addEventListener("wheel", zoomWithWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", zoomWithWheel);
      if (settle !== undefined) {
        globalThis.clearTimeout(settle);
        setWheelPreview(false);
      }
    };
  }, [map, size, cameraLocked]);

  useEffect(() => {
    if (!saved || !pixels) return;
    const id = ++rasterId.current;
    savedWorker.current?.postMessage({
      type: "render", id, view: { row, col, size: viewSize }, pixels, steps, preview: previewing,
    } satisfies SavedMapRequest);
    return () => { rasterId.current = id + 1; };
  }, [saved, downloadAttempt, row, col, viewSize, pixels, steps, previewing]);

  useEffect(() => {
    const canvas = mapCanvas.current;
    if (!map || !canvas || saved) return;
    drawMap(canvas, pixels, { row, col, size: viewSize }, colors, (point) => {
      if (samples) return samples[sampledIndex(point, size, sourceSize)];
      const time = map.first_flip_s[point.row][point.col];
      return time === null ? 0 : Math.round(time / dt);
    }, steps, pending, cell);
  }, [map, saved, samples, size, sourceSize, row, col, viewSize, pixels, colors, steps, dt, pending, cell]);

  useEffect(() => {
    if (comparison) mapCanvas.current?.focus({ preventScroll: true });
  }, [comparison]);

  const clearSelection = useCallback(() => {
    cancelPlayback();
    cancelAnimationFrame(zoomRequest.current);
    gesture.current = null;
    setPanning(false);
    setZoomFrame(null);
    animationJob.current = null;
    setCell(null);
    setCandidate(null);
    setRegionAnchor(null);
    setSelectedRegion(null);
    setComparison(null);
    setComputing(0);
    setError("");
  }, [cancelPlayback]);

  useEffect(() => {
    function navigate() {
      setPage(currentPage());
      clearSelection();
      setWindow(null);
      setDragMode("select");
    }
    globalThis.addEventListener("hashchange", navigate);
    return () => globalThis.removeEventListener("hashchange", navigate);
  }, [clearSelection]);

  function cancelGeneration() {
    const run = generation.current;
    if (!run) return false;
    generation.current = null;
    run.request.abort();
    run.paused?.resume();
    return true;
  }

  function rememberGeneratedMap(map: GpuMap, stopped: boolean) {
    const entry = { id: ++mapId.current, savedAt: Date.now(), map, stopped };
    setGeneratedMaps(previous => [entry, ...previous].slice(0, GENERATED_MAP_LIMIT));
  }

  function stopGeneration() {
    if (!gpuMap || !cancelGeneration()) return;
    // Keep the frame visible at the time of the click, even if a newer frame was queued.
    setGpuMap(gpuMap);
    rememberGeneratedMap(gpuMap, true);
    setGenerationStatus("stopped");
  }

  function showMap(generated: GpuMap | null, manifest: TileManifest | undefined = selectedLocal?.manifest ?? selectedPublished) {
    const tiled = manifest ?? map;
    cancelGeneration();
    setGenerationStatus(null);
    setGpuMap(generated);
    setDuration(generated ? generated.steps * generated.dt : (tiled?.steps ?? 0) * (tiled?.dt_s ?? 0));
    setWindow(null);
    setSavedError("");
    setLocalMapError("");
    clearSelection();
  }

  async function importLocalMap(name: string, source: LocalTileSource, id: number) {
    try {
      const imported = await readLocalMap(name, source);
      if (id !== localImportId.current) return;
      setLocalMap(imported);
      setSavedMapId("local");
      showMap(null, imported.manifest);
    } catch (reason) {
      if (id === localImportId.current) setLocalMapError(String(reason));
    }
  }

  async function openLocalMap() {
    const picker = globalThis as typeof globalThis & {
      showDirectoryPicker?: (options: { mode: "read" }) => Promise<FileSystemDirectoryHandle>;
    };
    setLocalMapError("");
    if (!picker.showDirectoryPicker) {
      localFolderInput.current?.click();
      return;
    }
    const id = ++localImportId.current;
    try {
      const directory = await picker.showDirectoryPicker({ mode: "read" });
      await importLocalMap(directory.name, { directory }, id);
    } catch (reason) {
      if (id !== localImportId.current) return;
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setLocalMapError(String(reason));
    }
  }

  function openLocalFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    if (!input.files?.length) return;
    const { name, source } = localMapFiles(input.files);
    input.value = "";
    void importLocalMap(name, source, ++localImportId.current);
  }

  function changeGenerationConfig(config: GenerationConfig) {
    estimateRequest.current?.abort();
    setEstimate(null);
    setGenerationError("");
    setGenerationStatus(null);
    setGenerationConfig(config);
  }

  async function estimateMap() {
    if (generation.current || generationConfig.size > gridLimit) return;
    estimateRequest.current?.abort();
    const request = new AbortController();
    estimateRequest.current = request;
    setGenerationError("");
    setEstimate({ state: "measuring" });
    const { size, dt, duration, model } = generationConfig;
    try {
      const seconds = await estimateGpuMapSeconds(size, dt, Math.round(duration / dt), request.signal, model);
      if (!request.signal.aborted) setEstimate({ state: "ready", seconds });
    } catch (reason) {
      if (request.signal.aborted) return;
      setEstimate(null);
      setGenerationError(String(reason));
    }
  }

  function toggleGenerationPause() {
    const run = generation.current;
    if (!run) return;
    if (run.paused) {
      const pause = run.paused;
      run.paused = null;
      run.pausedMs += performance.now() - pause.at;
      pause.resume();
      setGenerationStatus("running");
    } else {
      let resume: () => void;
      const ready = new Promise<void>((resolve) => { resume = resolve; });
      run.paused = { at: performance.now(), ready, resume: () => resume() };
      setGenerationStatus("paused");
    }
  }

  async function generateMap() {
    const { size, dt, duration, model } = generationConfig;
    if (!map || generation.current || size > gridLimit || estimate?.state !== "ready") return;
    const request = new AbortController();
    const { signal } = request;
    const run: GenerationRun = { request, paused: null, pausedMs: 0 };
    generation.current = run;
    clearSelection();
    setGenerationError("");
    setGeneratorOpen(false);
    setGenerationStatus("running");
    setWindow(null);
    setDuration(duration);
    const total = Math.round(duration / dt);
    const pixels = previewSize(size);
    const initialFrame = { step: 0, firstFlips: new Uint32Array(pixels ** 2) };
    setGpuMap({ size, dt, steps: total, model, frame: initialFrame, remaining: estimate.seconds });
    let measuredFrom: { at: number; progress: number } | null = null;
    let completedMap: GpuMap | null = null;

    async function waitUntilRunning() {
      while (run.paused && !signal.aborted) await run.paused.ready;
      signal.throwIfAborted();
    }

    try {
      await waitForPreviewFrame(signal);
      for await (const frame of generateGpuMap(size, dt, total, signal, waitUntilRunning, model)) {
        await waitUntilRunning();
        const now = performance.now() - run.pausedMs;
        const progress = frame.progress ?? frame.step / total;
        const complete = progress === 1;
        const remaining = complete ? null : measuredFrom && progress > measuredFrom.progress
          ? Math.max(0, now - measuredFrom.at) / 1000 * (1 - progress) / (progress - measuredFrom.progress)
          : estimate.seconds;
        const nextMap = { size, dt, steps: total, model, frame, remaining };
        setGpuMap(nextMap);
        if (frame.progress === undefined || frame.step === total) measuredFrom ??= { at: now, progress };
        if (complete) completedMap = nextMap;
        else await waitForPreviewFrame(signal);
      }
      if (!signal.aborted && completedMap) {
        rememberGeneratedMap(completedMap, false);
        setGenerationStatus("completed");
      }
    } catch (reason) {
      if (!signal.aborted) {
        showMap(null);
        setGenerationError(String(reason));
      }
    } finally {
      if (generation.current === run) generation.current = null;
    }
  }

  function animateView(target: MapWindow, done?: () => void) {
    const from = view;
    if ((from.row === target.row && from.col === target.col && from.size === target.size)
      || globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setWindow(target);
      done?.();
      return;
    }

    const start = performance.now();
    const duration = from.size / target.size >= 4 ? 900 : 550;
    let last = start;
    setZoomFrame(from);

    function advance(now: number) {
      const progress = Math.min(1, (now - start) / duration);
      if (progress === 1) {
        setWindow(target);
        setZoomFrame(null);
        done?.();
        return;
      }
      if (now - last >= 27) {
        const eased = progress * progress * (3 - 2 * progress);
        setZoomFrame(interpolateWindow(from, target, eased, size));
        last = now;
      }
      zoomRequest.current = requestAnimationFrame(advance);
    }

    zoomRequest.current = requestAnimationFrame(advance);
  }

  function zoomIn() {
    if (running || viewSize <= MIN_WINDOW) return;
    setWindow(zoomWindow(view, size, cell, false));
  }

  function zoomOut() {
    if (!running && window) setWindow(viewSize * 2 >= size ? null : zoomWindow(view, size, null, true));
  }

  function viewCenter(): Cell {
    return { row: row + Math.floor(viewSize / 2), col: col + Math.floor(viewSize / 2) };
  }

  function nativeDetail(point = cell ?? viewCenter()) {
    setWindow(nativeWindow(point, viewSize));
  }

  function nativeWindow(point: Cell, currentSide: number, maxSide = detailPixels) {
    const zoomSide = Math.max(Math.min(MIN_WINDOW, currentSide), Math.ceil(currentSide / 2));
    const extent = currentSide > maxSide ? maxSide : zoomSide;
    return centeredSquare({ row: 0, col: 0, size }, point, extent);
  }

  function resetZoom() {
    setWindow(null);
  }

  function retrySavedMap() {
    setLoadedRows(0);
    setSavedError("");
    setDownloadAttempt((attempt) => attempt + 1);
  }

  function anglesAt({ row, col }: Cell): [number, number] {
    if (gpuMap || saved) return [angleAt(col, size, precision), angleAt(row, size, precision)];
    return [map!.theta1_rad[col], map!.theta2_rad[row]];
  }

  function cellAtAngles([theta1, theta2]: [number, number]): Cell {
    function nearest(angle: number, values: number[]): number {
      if (saved || gpuMap) {
        return Math.max(0, Math.min(size - 1, Math.floor((angle + Math.PI) * size / (2 * Math.PI))));
      }
      return values.reduce((best, value, index) => Math.abs(value - angle) < Math.abs(values[best] - angle)
        ? index : best, 0);
    }
    return { row: nearest(theta2, map!.theta2_rad), col: nearest(theta1, map!.theta1_rad) };
  }

  function angleExtent(bounds: CellBounds): AngleExtent {
    function range(values: number[], min: number, max: number): DegreeRange {
      if (gpuMap || saved) return [-180 + 360 * min / size, -180 + 360 * (max + 1) / size];
      if (values.length < 2) return [-180, 180];
      const left = min > 0 ? (values[min - 1] + values[min]) / 2 : (3 * values[0] - values[1]) / 2;
      const right = max + 1 < values.length
        ? (values[max] + values[max + 1]) / 2 : (3 * values[max] - values[max - 1]) / 2;
      return [left * 180 / Math.PI, right * 180 / Math.PI];
    }
    return {
      theta1: range(map!.theta1_rad, bounds.minCol, bounds.maxCol),
      theta2: range(map!.theta2_rad, bounds.minRow, bounds.maxRow),
    };
  }

  function runAnimation(job: AnimationJob, playbackSteps: number, palette: Uint8ClampedArray) {
    cancelPlayback();
    setComparison(null);
    setError("");
    setComputing(job.count);
    const request = new AbortController();
    trajectoryRequest.current = request;
    void job.prepare(request.signal, playbackSteps, palette).then((animation) => {
      if (!request.signal.aborted) setComparison({ id: ++comparisonId.current, animation });
    }).catch((reason) => {
      if (!request.signal.aborted) setError(String(reason));
    }).finally(() => {
      if (!request.signal.aborted) setComputing(0);
    });
  }

  function startAnimation(target: MapWindow, count: number, prepare: AnimationJob["prepare"]) {
    clearSelection();
    const job = { count, prepare };
    animationJob.current = job;
    animateView(target, () => runAnimation(job, steps, colors));
  }

  function initialState(angles: [number, number]): State {
    const velocities = saved || gpuMap ? [0, 0] as const : map!.initial_angular_velocities_rad_per_s;
    return [...angles, ...velocities];
  }

  async function selectedSamples(cells: Cell[], signal: AbortSignal): Promise<number[] | undefined> {
    if (local && readLocalTile) return readLocalCellSamples(local.manifest, readLocalTile, cells, signal);
    if (published) {
      return readCellSamples(published, cells, signal).catch(() => {
        signal.throwIfAborted();
        return undefined;
      });
    }
    if (gpuMap) {
      const exact = gpuMap.frame.fullFirstFlips ?? (sourceSize === size ? samples : undefined);
      return exact && cells.map(({ row, col }) => exact[row * size + col]);
    }
    return cells.map(({ row, col }) => Math.round((map!.first_flip_s[row][col] ?? 0) / dt));
  }

  function playSingle(selection: Selection, demo = false) {
    const angles = selection.angles ?? anglesAt(selection.cell);
    const model = demo ? UNIFORM_RODS : activeModel;
    const target = nativeWindow(selection.cell, demo ? size : viewSize);
    startAnimation(target, 1, async (signal, playbackSteps, palette) => {
      const { row, col } = selection.cell;
      const [trajectory, mapSamples] = await Promise.all([
        gpuMap && !selection.angles
          ? simulateGpuTrajectory(size, row, col, dt, playbackSteps, signal, model)
          : simulateTrajectory(initialState(angles), dt, playbackSteps, signal, precision, model),
        selection.angles ? undefined : selectedSamples([selection.cell], signal),
      ]);
      const sample = mapSamples?.[0];
      return {
        kind: "single", angles, model,
        trajectory: local && sample !== undefined
          ? { ...trajectory, firstFlipSample: sample <= playbackSteps ? sample : 0 } : trajectory,
        flipColor: flipColor(palette, sample ?? trajectory.firstFlipSample),
        autoPlay: demo, trail: demo ? { seconds: 6, opacity: 0.85 } : undefined,
      };
    });
    setCell(selection.cell);
  }

  function regionView(point: Cell): MapWindow {
    return nativeWindow(point, Math.min(viewSize, size), Math.min(detailPixels, REGION_VIEW_SIDE));
  }

  function playRegion(point: Cell, selectionView = view, autoPlay = false) {
    const { side: squareSide, stride, padding } = regionGeometry(selectionView.size);
    const square = centeredSquare(selectionView, point, squareSide);
    const center = {
      row: square.row + Math.floor(square.size / 2),
      col: square.col + Math.floor(square.size / 2),
    };
    const interior = insetWindow(square, padding);
    const zoomSide = Math.max(square.size, Math.floor(interior.size * 1.35));
    const centeredLimit = Math.min(2 * center.row + 1, 2 * center.col + 1, 2 * (size - center.row), 2 * (size - center.col));
    const side = Math.min(selectionView.size, zoomSide, centeredLimit);
    // Keep the viewport and selection centers aligned even at the edge of the grid.
    const viewport = centeredSquare({ row: 0, col: 0, size }, center, side - (side - square.size) % 2);
    const grid = sampleRegion(windowBounds(interior), interior.size / stride);
    startAnimation(viewport, grid.cells.length, async (signal, playbackSteps, palette) => {
      const [motion, mapSamples] = await Promise.all([
        gpuMap
          ? simulateGpuRegion(size, grid.cells, dt, playbackSteps, signal, activeModel)
          : simulateWasmRegion({
            states: grid.cells.map((point) => initialState(anglesAt(point))), dt, steps: playbackSteps, precision,
            model: activeModel,
          }, signal),
        selectedSamples(grid.cells, signal),
      ]);
      return {
        kind: "region", grid, viewport, autoPlay, model: activeModel,
        motion: local && mapSamples
          ? { ...motion, firstFlips: Uint32Array.from(mapSamples, sample => sample <= playbackSteps ? sample : 0) } : motion,
        flipColors: grid.cells.map((_, index) => flipColor(palette, mapSamples?.[index] ?? motion.firstFlips[index])),
      };
    });
    setSelectedRegion(square);
  }

  function watchDemo() {
    if (page === "single") {
      playSingle({ cell: cellAtAngles(HEART_ANGLES), angles: HEART_ANGLES }, true);
      return;
    }
    const [theta1, theta2] = MULTIPLE_DEMO_DEGREES;
    const point = cellAtAngles([theta1 * Math.PI / 180, theta2 * Math.PI / 180]);
    playRegion(point, regionView(point), true);
  }

  function choosePoint(point: Cell) {
    if (zooming || comparison || computing || candidate || !canInspect) return;
    if (page === "map") {
      setCell(point);
    } else if (page === "single") {
      setCandidate({ cell: point });
    } else if (canPlace) {
      playRegion(point);
    } else if (size > 1) {
      setRegionAnchor(point);
      animateView(regionView(point));
    }
  }

  function chooseAngles(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const theta1 = Number(data.get("theta1"));
    const theta2 = Number(data.get("theta2"));
    const angles: [number, number] = angleUnit === "radians" ? [theta1, theta2]
      : [theta1 / 180 * Math.PI, theta2 / 180 * Math.PI];
    setCandidate({ cell: cellAtAngles(angles), angles });
  }

  function changeAngleUnit(unit: AngleUnit, form: HTMLFormElement | null) {
    if (unit === angleUnit) return;
    for (const name of ["theta1", "theta2"]) {
      const input = form?.elements.namedItem(name);
      if (!(input instanceof HTMLInputElement) || !Number.isFinite(input.valueAsNumber)) continue;
      const value = input.valueAsNumber;
      input.value = String(unit === "radians" ? value / 180 * Math.PI : value / Math.PI * 180);
    }
    setAngleUnit(unit);
  }

  function pixelAt(event: PointerEvent<HTMLCanvasElement>): Cell {
    const rect = event.currentTarget.getBoundingClientRect();
    const pixel = (offset: number, length: number) => Math.min(pixels - 1,
      Math.max(0, Math.floor(offset / length * pixels)));
    return {
      col: pixel(event.clientX - rect.left, rect.width),
      row: pixels - 1 - pixel(event.clientY - rect.top, rect.height),
    };
  }

  function worldCell(pixel: Cell): Cell {
    return mapPixel(view, pixels, pixel.row, pixel.col);
  }

  function panMap(rows: number, cols: number) {
    if (!running && window) setWindow(panWindow(view, size, rows, cols));
  }

  function beginGesture(event: PointerEvent<HTMLCanvasElement>) {
    const rightButton = event.pointerType === "mouse" && event.button === 2;
    if ((!rightButton && event.button !== 0) || !event.isPrimary || !pixels || cameraLocked || gesture.current) return;
    if (rightButton && !window) return;

    const start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (rightButton || (window && !canPlace && dragMode === "pan")) {
      gesture.current = { ...start, mode: "pan", view };
      setPanning(true);
    } else {
      gesture.current = { ...start, mode: "select" };
    }
  }

  function updateGesture(event: PointerEvent<HTMLCanvasElement>) {
    const start = gesture.current;
    if (start?.mode === "pan") {
      if (start.id !== event.pointerId) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const next = panWindow(start.view, size,
        Math.round(dy * start.view.size / rect.height), Math.round(-dx * start.view.size / rect.width));
      setWindow((current) => current?.row === next.row && current.col === next.col ? current : next);
      return;
    }
    if (canPlace) setRegionAnchor(worldCell(pixelAt(event)));
  }

  function cancelGesture(event: PointerEvent<HTMLCanvasElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    setPanning(false);
  }

  function endGesture(event: PointerEvent<HTMLCanvasElement>) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    if (start.mode === "pan") updateGesture(event);
    cancelGesture(event);
    if (start.mode === "select" && event.button === 0 && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) {
      choosePoint(worldCell(pixelAt(event)));
    }
  }

  function moveSelection(rows: number, cols: number) {
    if (!canPlace || !regionAnchor) {
      const jump = Math.max(1, Math.floor(viewSize / 4));
      panMap(rows * jump, cols * jump);
      return;
    }
    setRegionAnchor({
      row: Math.max(row, Math.min(row + viewSize - 1, regionAnchor.row + rows)),
      col: Math.max(col, Math.min(col + viewSize - 1, regionAnchor.col + cols)),
    });
  }

  function mapKey(event: KeyboardEvent<HTMLCanvasElement>) {
    if (zooming || comparison || computing || (event.key === "Enter" && event.repeat)) return;
    const actions: Record<string, () => void> = {
      ArrowUp: () => moveSelection(1, 0),
      ArrowDown: () => moveSelection(-1, 0),
      ArrowLeft: () => moveSelection(0, -1),
      ArrowRight: () => moveSelection(0, 1),
      "+": zoomIn,
      "=": zoomIn,
      "-": zoomOut,
      Home: resetZoom,
      Enter: () => choosePoint(regionAnchor ?? cell ?? viewCenter()),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  function changeDuration(value: number) {
    const playbackSteps = Math.min(availableSteps, Math.round(value / dt));
    setDuration(playbackSteps * dt);
    const job = animationJob.current;
    if (!job || playbackSteps === steps) return;

    cancelPlayback();
    setComparison(null);
    setComputing(job.count);
    durationTimer.current = globalThis.setTimeout(() => runAnimation(job, playbackSteps, flipColors(playbackSteps)), 180);
  }

  if (!map) {
    return <main className="map-page">
      <header className="map-header">
        <p className="app-name">DP VisLab</p>
        <h1>Time to first flip</h1>
      </header>
      <p className="map-status" role={error ? "alert" : "status"}>{error || "Loading map…"}</p>
    </main>;
  }

  const adapter = gpuMap?.frame.adapterName ?? gpu?.adapterName;
  const gpuName = adapter ?? (!gpu ? "Detecting…" : gridLimit ? "Name unavailable" : "Unavailable");
  const placing = canPlace && regionAnchor ? centeredSquare(view, regionAnchor, regionSide) : null;
  const square = placing ?? selectedRegion;
  const marked = square ? windowBounds(square) : saved && cell ? cellBounds(cell, cell) : null;
  const regionStyle = marked ? boxPosition(marked, view) : null;
  const canPan = Boolean(window) && !canPlace && !zooming;
  const accumulating = Boolean(published && loadedRows < published.size);
  const mapDuration = Number((availableSteps * dt).toPrecision(6));
  const angleLabel = angleUnit === "radians" ? "rad" : "°";
  const angleLimit = angleUnit === "radians" ? Math.PI : 180;
  const title = page === "single" ? "Single pendulum animation"
    : page === "multiple" ? "Multiple pendulums animation" : "Time to first flip";

  let animationInstruction: ReactNode;
  if (!canInspect) {
    animationInstruction = "Finish generating the map or load the saved map to select native cells.";
  } else if (zooming) {
    animationInstruction = selectedRegion ? "Zooming in on the selected square…"
      : page === "single" ? "Zooming in on the selected cell…" : "Zooming in on the selected point…";
  } else if (computing) {
    animationInstruction = computing === 1 ? "Preparing the trajectory…"
      : `Preparing ${computing.toLocaleString("en")} trajectories…`;
  } else if (candidate) {
    animationInstruction = <>Confirm the selection with <strong>Play animation</strong>.</>;
  } else if (canPlace) {
    animationInstruction = "Position the square with the pointer or arrow keys, then click or press Enter to confirm.";
  } else {
    animationInstruction = page === "single"
      ? <>Choose a map cell or enter both angles and select <strong>Use angles</strong>.</>
      : "Choose a point on the map to zoom in.";
  }

  function renderMap() {
    return <AngleAxes extent={angleExtent(windowBounds(view))}>
      <div ref={setMapFrame} className="map-frame" aria-busy={zooming}>
        <canvas
          ref={mapCanvas}
          className={"map " + (saved && viewSize > pixels ? "averaged " : "")
            + (panning ? "dragging" : dragMode === "pan" && canPan ? "pan" : "")}
          tabIndex={comparison ? -1 : 0}
          onPointerDown={beginGesture}
          onPointerMove={updateGesture}
          onPointerUp={endGesture}
          onPointerCancel={cancelGesture}
          onLostPointerCapture={cancelGesture}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={mapKey}
          aria-label="First-flip map"
          aria-describedby={comparison || computing || zooming ? undefined : "map-instructions"}
        />
        {regionStyle && <div className={selectedRegion ? "region-box playing-region" : placing ? "region-box" : "region-box point"} style={regionStyle} />}
      </div>
    </AngleAxes>;
  }

  const durationControl = <label className="time-control">
    <span>Simulation time</span>
    <input type="range" min="0" max={durationLimit} step="any" value={Math.min(duration, durationLimit)} disabled={running || zooming}
      aria-label="Simulation time (seconds)" aria-valuetext={horizon + " s"}
      onChange={(event) => changeDuration(Number(event.target.value))} />
    <output>{horizon} s</output>
  </label>;

  const info = <div className="map-info">
    <h2>Compute</h2>
    <dl>
      <dt>Backend</dt><dd>{local ? "WebAssembly playback" : "WebGPU"}</dd>
      <dt>Precision</dt><dd>{local ? precision : WEBGPU_PRECISION}</dd>
      {!local && <><dt>GPU</dt><dd>{gpuName}</dd></>}
    </dl>
    <h2>Current map</h2>
    <dl>
      <dt>Source</dt><dd>{local ? "Local folder" : gpuMap ? "Generated" : saved ? "Saved" : "Saved overview"}</dd>
      <dt>Grid size</dt><dd>{size} × {size}</dd>
      {local && <><dt>Folder</dt><dd>{local.name}</dd></>}
      <dt>Simulation time</dt><dd>{mapDuration} s</dd>
      {gpuMap && <><dt>Simulated time</dt><dd>{(gpuMap.frame.step * dt).toFixed(timeDigits)} / {mapDuration} s</dd></>}
      {horizon !== mapDuration && <><dt>Shown through</dt><dd>{horizon} s</dd></>}
      <dt>Time step</dt><dd>{dt} s</dd>
      <dt>Precision</dt><dd>{precision}</dd>
      <dt>Cells in view</dt><dd>{viewSize} × {viewSize}</dd>
      {saved && accumulating && !savedError && <>
        <dt>Native grid</dt><dd>Loading · {Math.floor(100 * loadedRows / saved.size)}%</dd>
      </>}
    </dl>
    <h2>Model</h2>
    <dl>
      <dt>Configuration</dt><dd>{activeModelName}</dd>
    </dl>
    {activeModel.map(({ l, mu, m, p }, index) => <div className="map-model-rod" key={index}>
      <h3>Rod {index + 1}</h3>
      <dl>
        <dt>Length</dt><dd>{l} m</dd>
        <dt>Rod mass</dt><dd>{mu} kg</dd>
        <dt>Point mass</dt><dd>{m} kg</dd>
        {m > 0 && <><dt>Position from pivot</dt><dd>{positionPercent(p)}%</dd></>}
      </dl>
    </div>)}
  </div>;

  return (
    <main className="map-page">
      <header className="map-header">
        <p className="app-name">DP VisLab</p>
        <h1>{title}</h1>
        {page === "map" && running && gpuMap && <GenerationControls
          paused={generationStatus === "paused"}
          fraction={gpuMap.frame.progress ?? gpuMap.frame.step / gpuMap.steps}
          refining={gpuMap.frame.progress !== undefined && gpuMap.frame.step === gpuMap.steps && !gpuMap.frame.fullFirstFlips}
          remaining={gpuMap.remaining} onPause={toggleGenerationPause} onStop={stopGeneration} />}
        {page !== "map" && <a className="back-link" href="#map">
          <span className="back-label">Back to Time to first flip</span>
          <span className="back-label-short">Back to map</span>
        </a>}
      </header>
      <div className="map-workspace">
        {page === "map" ? <div className="map-navigation">
          <MapMenus savedMaps={[...SAVED_MAPS.map(({ id, name }) => {
            const manifest = savedMaps.find(({ dataset }) => dataset === id);
            return {
              id,
              title: "8K · " + name,
              details: "Δt " + (manifest?.dt_s ?? 0.01) + " s",
              active: published?.dataset === id,
              select: manifest ? () => {
                if (published?.dataset !== id) setLoadedRows(0);
                setSavedMapId(id);
                showMap(null, manifest);
              } : undefined,
            };
          }), ...(localMap ? [{
            id: "local",
            title: localMap.name,
            details: `Local · ${localMap.manifest.size} × ${localMap.manifest.size} · ${modelName(localMap.manifest.model ?? POINT_MASSES)}`,
            active: Boolean(local),
            select: () => { setSavedMapId("local"); showMap(null, localMap.manifest); },
          }] : [])]}
            generatedMaps={generatedMaps.map(({ id, savedAt, map, stopped }) => ({
              id,
              title: `${modelName(map.model)} · ${map.size} × ${map.size}`,
              details: `Δt ${map.dt} s · ${Number((map.steps * map.dt).toPrecision(6))} s · ${stopped ? "Stopped · " : ""}${new Date(savedAt).toLocaleTimeString()}`,
              active: gpuMap === map,
              select: () => showMap(map),
            }))}
            onGenerate={() => setGeneratorOpen(true)} onOpenLocal={openLocalMap} generating={running} info={info} />
          <section id="map-instructions" className="map-instructions" aria-labelledby="map-instructions-title">
            <h2 id="map-instructions-title">Explore the map</h2>
            <p>Each point represents a double pendulum starting at angles θ₁ and θ₂. Its color shows when
              either rod first crosses the upward vertical. Open <strong>Info</strong> for details about the physical model.</p>
            <p>Scroll to zoom. When zoomed in, right-drag to pan or use the controls on the right.</p>
            <p>Use <strong>Generate new map</strong> to run a simulation or <strong>Animations</strong> to watch pendulums.</p>
          </section>
        </div>
          : <div className="map-animation-settings">
            {page === "single" && !comparison && !computing && !zooming && <form className="angle-entry" onSubmit={chooseAngles}>
              <select aria-label="Angle unit" value={angleUnit}
                onChange={(event) => changeAngleUnit(event.currentTarget.value as AngleUnit, event.currentTarget.form)}>
                <option value="degrees">Degrees</option>
                <option value="radians">Radians</option>
              </select>
              <label>θ₁ ({angleLabel}) <input name="theta1" type="number" min={-angleLimit} max={angleLimit} step="any" required /></label>
              <label>θ₂ ({angleLabel}) <input name="theta2" type="number" min={-angleLimit} max={angleLimit} step="any" required /></label>
              <button type="submit" disabled={!canInspect}>Use angles</button>
            </form>}
            <section className="animation-instructions" aria-labelledby="animation-instructions-title">
              <h2 id="animation-instructions-title">How to play</h2>
              <div id="map-instructions" ref={setAnimationGuide} aria-live="polite" aria-atomic="true">
                {!comparison && <p>{animationInstruction}</p>}
              </div>
            </section>
            {!local && <section className="animation-demo" aria-labelledby="animation-demo-title">
              <h2 id="animation-demo-title">Demo</h2>
              <p>{page === "single" ? "Watch the tip of the uniform-rod pendulum trace a heart."
                : <>Compare pendulums starting near θ₁ = {MULTIPLE_DEMO_DEGREES[0]}° and θ₂ = {MULTIPLE_DEMO_DEGREES[1]}°.</>}</p>
              <button type="button" className="watch-demo" onClick={watchDemo}
                disabled={!canInspect || size < 2 || zooming || computing > 0}>Watch demo</button>
            </section>}
          </div>}
        <div className="map-content">{renderMap()}</div>
        <aside className="map-sidebar" aria-label="Map legend and tools">
          <div className="map-duration">{durationControl}</div>
          <div className="map-legend">
            <h2>First-flip time</h2>
            <div className="legend" role="group" aria-label="Time to first flip">
              <div className="scale" style={{ background: COLOR_SCALE }} />
              <div className="ticks">
                {[0, 0.25, 0.5, 0.75, 1].map((position) => (
                  <span key={position} style={{ left: position * 100 + "%" }}>
                    {Number((horizon * position ** 2).toFixed(1))} s
                  </span>
                ))}
              </div>
            </div>
            <p className="map-hint"><span className={pending ? "empty pending" : "empty"} /> {
              pending ? generationStatus === "paused" ? "Pending while paused"
                : running ? "Waiting for first flip" : "Pending at stop" : `No flip by ${horizon} s`
            }</p>
          </div>
          {!comparison && !computing && !zooming && <div className="map-dock">
            <div className="map-toolbar" role="group" aria-label="Map controls">
              <button type="button" aria-pressed={dragMode === "select" || !canPan} onClick={() => setDragMode("select")}>Select</button>
              <button type="button" aria-pressed={dragMode === "pan" && canPan} onClick={() => setDragMode("pan")} disabled={!canPan || running}>Pan</button>
              <button type="button" className="zoom-button" aria-label="Zoom out" title="Zoom out" disabled={running || !window} onClick={zoomOut}>−</button>
              <button type="button" className="zoom-button" aria-label="Zoom in" title="Zoom in" disabled={running || viewSize <= MIN_WINDOW} onClick={zoomIn}>+</button>
              <button type="button" disabled={running || !window} onClick={resetZoom}>Reset zoom</button>
              <button type="button" aria-pressed={nativeResolution} disabled={!canInspect || viewSize <= MIN_WINDOW}
                onClick={() => nativeDetail()}>Native detail</button>
            </div>
            {page !== "map" && <p className="map-hint">Scroll to zoom. Right-drag to pan.</p>}
          </div>}
          {(comparison || computing > 0 || zooming) && <div className="map-playback">
            {comparison && mapFrame && <PendulumComparison key={comparison.id}
              animation={comparison.animation} digits={timeDigits} mapFrame={mapFrame} instructionsTarget={animationGuide} />}
            <button className="choose-again" type="button" onClick={() => {
              clearSelection();
              resetZoom();
            }}>{computing || zooming ? "Cancel" : page === "single" ? "Choose another pendulum" : "Choose another region"}</button>
          </div>}
          {saved && savedError && <p className="map-status" role="alert">
            {local ? savedError : "Could not load the saved map."}{" "}
            <button type="button" onClick={retrySavedMap}>{local ? "Retry local tiles" : "Retry download"}</button>
          </p>}
          {localMapError && <p className="map-status" role="alert">{localMapError}</p>}
          {generationError && !generatorOpen && <p className="map-status" role="alert">{generationError}</p>}
          {error && <p className="map-status" role="alert">{error}</p>}
        </aside>
      </div>
      <input ref={localFolderInput} type="file" webkitdirectory="" hidden onChange={openLocalFiles} />
      {generatorOpen && <GenerateMapDialog config={generationConfig} maxDuration={MAX_GENERATION_DURATION}
        gpuName={gpuName} gpuLimit={gpu?.gridLimit} estimate={estimate}
        error={generationError} onConfigChange={changeGenerationConfig} onEstimate={estimateMap}
        onStart={generateMap}
        onClose={() => setGeneratorOpen(false)} />}
      {candidate && <ConfirmPendulum angles={candidate.angles ?? anglesAt(candidate.cell)}
        onConfirm={() => playSingle(candidate)} onCancel={() => setCandidate(null)} />}
    </main>
  );
}
