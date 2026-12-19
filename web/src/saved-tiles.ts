import type { Precision } from "./trajectory";
import type { Cell } from "./map-view";
import { checkedCoefficients, type PendulumModel } from "./pendulum-model";

export const FLIP_CRITERION = "upright-crossing";
export const SAVED_MAPS = [
  { id: "uniform-rods", directory: "flip-tiles-uniform-rods", name: "Uniform rods" },
  { id: "point-masses", directory: "flip-tiles-upright", name: "Point masses" },
] as const;
export type SavedMapId = typeof SAVED_MAPS[number]["id"];

export type TileManifest = {
  flip_criterion: typeof FLIP_CRITERION;
  size: number;
  tile_size: number;
  dt_s: number;
  steps: number;
  model?: PendulumModel;
} & (
  | { version: 2 }
  | { version: 3; precision: Precision; sample_bytes: 2 | 4 }
);

export type GridSamples = Uint16Array | Uint32Array;
export type SavedManifest = TileManifest & { dataset: SavedMapId };
export type LocalTileSource = { directory: FileSystemDirectoryHandle } | { files: Map<string, File> };
export type LocalMap = { name: string; manifest: TileManifest; source: LocalTileSource };
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function tileRoot(dataset: SavedMapId): string {
  const map = SAVED_MAPS.find(({ id }) => id === dataset)!;
  return import.meta.env.BASE_URL + map.directory + "/";
}

function sampleBytes(manifest: TileManifest): 2 | 4 {
  return manifest.version === 2 ? 2 : manifest.sample_bytes;
}

function validateManifest(manifest: TileManifest): TileManifest {
  if (!manifest || (manifest.version !== 2 && manifest.version !== 3)
    || manifest.flip_criterion !== FLIP_CRITERION
    || manifest.tile_size !== 256 || !Number.isInteger(Math.log2(manifest.size))
    || !Number.isSafeInteger(manifest.size) || manifest.size < manifest.tile_size
    || !Number.isFinite(manifest.dt_s) || manifest.dt_s <= 0
    || !Number.isInteger(manifest.steps) || manifest.steps < 0 || manifest.steps > 0x7fff_ffff
    || !Number.isFinite(manifest.dt_s * manifest.steps)
    || (manifest.version === 3 && manifest.precision !== "float32" && manifest.precision !== "float64")
    || (sampleBytes(manifest) !== 2 && sampleBytes(manifest) !== 4)
    || (sampleBytes(manifest) === 2 && manifest.steps > 65535)) {
    throw new Error("The map manifest is invalid.");
  }
  if (manifest.model !== undefined) {
    if (!Array.isArray(manifest.model) || manifest.model.length !== 2) throw new Error("Invalid saved map model.");
    checkedCoefficients(manifest.model, manifest.version === 3 ? manifest.precision : "float64");
  }
  return manifest;
}

export async function readManifest(signal: AbortSignal, dataset: SavedMapId): Promise<SavedManifest | null> {
  const response = await fetch(tileRoot(dataset) + "manifest.json", { signal });
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
  return { ...validateManifest(await response.json()), dataset };
}

async function localFile(source: LocalTileSource, path: string): Promise<File> {
  try {
    if ("files" in source) {
      const file = source.files.get(path);
      if (file) return file;
    } else {
      const [folder, filename] = path.split("/");
      const directory = filename ? await source.directory.getDirectoryHandle(folder) : source.directory;
      return await (await directory.getFileHandle(filename ?? folder)).getFile();
    }
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error;
  }
  throw new Error(`Missing ${path} in the local map folder.`);
}

export async function readLocalMap(name: string, source: LocalTileSource): Promise<LocalMap> {
  const file = await localFile(source, "manifest.json");
  let manifest: TileManifest;
  try {
    manifest = JSON.parse(await file.text());
  } catch {
    throw new Error("Could not read manifest.json as JSON.");
  }
  return { name, manifest: validateManifest(manifest), source };
}

export function localMapFiles(files: FileList): { name: string; source: LocalTileSource } {
  const name = files[0].webkitRelativePath.split("/")[0];
  const paths = new Map<string, File>();
  for (const file of Array.from(files)) {
    const path = file.webkitRelativePath.slice(name.length + 1);
    if (path === "manifest.json" || /^\d+\/\d+-\d+\.bin\.gz$/.test(path)) paths.set(path, file);
  }
  return { name, source: { files: paths } };
}

export function decodeTileSamples(manifest: TileManifest, bytes: ArrayBuffer): GridSamples {
  const count = manifest.tile_size ** 2;
  const width = sampleBytes(manifest);
  if (bytes.byteLength !== count * width) throw new Error("The saved map tile has the wrong length.");
  if (littleEndian) return width === 4 ? new Uint32Array(bytes) : new Uint16Array(bytes);

  const view = new DataView(bytes);
  if (width === 4) {
    return Uint32Array.from({ length: count }, (_, index) => view.getUint32(index * width, true));
  }
  return Uint16Array.from({ length: count }, (_, index) => view.getUint16(index * width, true));
}

async function decodeTile(manifest: TileManifest, bytes: ArrayBuffer, signal: AbortSignal): Promise<GridSamples> {
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
  if (header[0] === 31 && header[1] === 139) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await new Response(stream).arrayBuffer();
  }
  signal.throwIfAborted();

  return decodeTileSamples(manifest, bytes);
}

async function readTile(
  manifest: SavedManifest, row: number, col: number, signal: AbortSignal,
): Promise<GridSamples> {
  const response = await fetch(tileRoot(manifest.dataset) + tilePath(manifest.size, row, col), { signal });
  if (!response.ok) throw new Error("Could not load the saved map tile (" + response.status + ").");
  return decodeTile(manifest, await response.arrayBuffer(), signal);
}

function tilePath(level: number, row: number, col: number): string {
  return `${level}/${row}-${col}.bin.gz`;
}

const LOCAL_TILE_CACHE_SIZE = 32;

export function localTileReader(map: LocalMap) {
  const cache = new Map<string, GridSamples>();
  return async (level: number, row: number, col: number, signal: AbortSignal): Promise<GridSamples> => {
    signal.throwIfAborted();
    const path = tilePath(level, row, col);
    const cached = cache.get(path);
    if (cached) {
      cache.delete(path);
      cache.set(path, cached);
      return cached;
    }
    const file = await localFile(map.source, path);
    signal.throwIfAborted();
    const tile = await decodeTile(map.manifest, await file.arrayBuffer(), signal);
    cache.set(path, tile);
    if (cache.size > LOCAL_TILE_CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return tile;
  };
}

export type LocalTileReader = ReturnType<typeof localTileReader>;

export async function readLocalCellSamples(
  manifest: TileManifest, read: LocalTileReader, cells: Cell[], signal: AbortSignal,
): Promise<number[]> {
  const width = manifest.tile_size;
  const groups = new Map<string, { row: number; col: number; indices: number[] }>();
  cells.forEach(({ row, col }, i) => {
    const tileRow = Math.floor(row / width);
    const tileCol = Math.floor(col / width);
    const key = `${tileRow}-${tileCol}`;
    const group = groups.get(key) ?? { row: tileRow, col: tileCol, indices: [] };
    group.indices.push(i);
    groups.set(key, group);
  });
  const result = new Array<number>(cells.length);
  for (const group of groups.values()) {
    const tile = await read(manifest.size, group.row, group.col, signal);
    for (const i of group.indices) {
      const { row, col } = cells[i];
      result[i] = tile[(row % width) * width + col % width];
    }
  }
  return result;
}

export async function readCellSamples(
  manifest: SavedManifest, cells: Cell[], signal: AbortSignal,
): Promise<number[]> {
  const width = manifest.tile_size;
  const tiles = new Map<number, Promise<GridSamples>>();
  return Promise.all(cells.map(async ({ row, col }) => {
    const tileRow = Math.floor(row / width);
    const tileCol = Math.floor(col / width);
    const id = tileRow * manifest.size / width + tileCol;
    let tile = tiles.get(id);
    if (!tile) {
      tile = readTile(manifest, tileRow, tileCol, signal);
      tiles.set(id, tile);
    }
    const samples = await tile;
    return samples[(row % width) * width + col % width];
  }));
}

export async function readNativeGrid(
  manifest: SavedManifest, onRows: (samples: GridSamples, readyRows: number) => void,
): Promise<void> {
  const { size, tile_size: tileSize } = manifest;
  const side = size / tileSize;
  const samples = sampleBytes(manifest) === 2 ? new Uint16Array(size ** 2) : new Uint32Array(size ** 2);
  const request = new AbortController();

  async function copyTile(row: number, col: number) {
    const load = () => readTile(manifest, row, col, request.signal);
    const tile = await load().catch(() => load());
    const top = row * tileSize;
    const left = col * tileSize;
    for (let y = 0; y < tileSize; y++) {
      const start = y * tileSize;
      samples.set(tile.subarray(start, start + tileSize), (top + y) * size + left);
    }
  }

  try {
    for (let row = 0; row < side; row++) {
      await Promise.all(Array.from({ length: side }, (_, col) => copyTile(row, col)));
      onRows(samples, (row + 1) * tileSize);
    }
  } catch (error) {
    request.abort();
    throw error;
  }
}
