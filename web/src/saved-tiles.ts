import { panWindow, type Cell, type MapWindow } from "./map-view";
import type { Precision } from "./trajectory";

export const FLIP_CRITERION = "upright-crossing";
const tileRoot = import.meta.env.BASE_URL + "flip-tiles-upright/";

export type TileManifest = {
  flip_criterion: typeof FLIP_CRITERION;
  size: number;
  tile_size: number;
  dt_s: number;
  steps: number;
} & (
  | { version: 2 }
  | { version: 3; precision: Precision; sample_bytes: 2 | 4 }
);

const OVERVIEW_SIZE = 1024;
export const HIGH_RESOLUTION_SIZE = 8192;

type TileAddress = { level: number; row: number; col: number };
export type SavedAddress = MapWindow & { level: number };
export type SavedView = {
  manifest: TileManifest;
  address: SavedAddress;
  samples: Uint16Array | Uint32Array;
};

export function savedOverview(manifest: TileManifest): SavedAddress {
  const size = Math.min(manifest.size, OVERVIEW_SIZE);
  return { level: size, row: 0, col: 0, size };
}

export function savedOpening(manifest: TileManifest): SavedAddress {
  if (manifest.size !== HIGH_RESOLUTION_SIZE) return savedOverview(manifest);
  const { size: level, tile_size: size } = manifest;
  // Open on a boundary where adjacent initial conditions have visibly different flip times.
  const row = level * 5 / 32 - size / 2;
  const col = level * 23 / 32 - size / 2;
  return { level, row, col, size };
}

export function recenterSavedView(
  address: SavedAddress, level: number, anchor: Cell, size = address.size,
): SavedAddress {
  const scale = level / address.level;
  const origin = (start: number, point: number) => Math.floor((start + point + 0.5) * scale - size / 2);
  const view = panWindow({ row: 0, col: 0, size }, level,
    origin(address.row, anchor.row), origin(address.col, anchor.col));
  return { ...view, level };
}

export function halfResolutionView(address: SavedAddress): SavedAddress {
  const level = address.level / 2;
  const row = Math.floor(address.row / 2);
  const col = Math.floor(address.col / 2);
  const height = Math.ceil((address.row + address.size) / 2) - row;
  const width = Math.ceil((address.col + address.size) / 2) - col;
  const size = Math.max(height, width);
  const view = panWindow({ row: 0, col: 0, size }, level, row, col);
  return { ...view, level };
}

export function halfResolutionSample(view: SavedView, nativeAddress: SavedAddress, point: Cell): number {
  const row = Math.floor((nativeAddress.row + point.row) / 2) - view.address.row;
  const col = Math.floor((nativeAddress.col + point.col) / 2) - view.address.col;
  return view.samples[row * view.address.size + col];
}

function sampleBytes(manifest: TileManifest): 2 | 4 {
  return manifest.version === 2 ? 2 : manifest.sample_bytes;
}

export async function readManifest(signal: AbortSignal): Promise<TileManifest | null> {
  const response = await fetch(tileRoot + "manifest.json", { signal });
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;

  const manifest: TileManifest = await response.json();
  if ((manifest.version !== 2 && manifest.version !== 3)
    || manifest.flip_criterion !== FLIP_CRITERION
    || manifest.tile_size !== 256 || !Number.isInteger(Math.log2(manifest.size))
    || manifest.size < manifest.tile_size || !Number.isFinite(manifest.dt_s) || manifest.dt_s <= 0
    || !Number.isInteger(manifest.steps) || manifest.steps < 0 || manifest.steps > 0x7fff_ffff
    || (manifest.version === 3 && manifest.precision !== "float32" && manifest.precision !== "float64")
    || (sampleBytes(manifest) !== 2 && sampleBytes(manifest) !== 4)
    || (sampleBytes(manifest) === 2 && manifest.steps > 65535)) {
    throw new Error("The saved map manifest is invalid.");
  }
  return manifest;
}

export function decodeTileSamples(manifest: TileManifest, bytes: ArrayBuffer): SavedView["samples"] {
  const count = manifest.tile_size ** 2;
  const width = sampleBytes(manifest);
  if (bytes.byteLength !== count * width) throw new Error("The saved map tile has the wrong length.");
  const view = new DataView(bytes);
  if (width === 4) {
    return Uint32Array.from({ length: count }, (_, index) => view.getUint32(index * width, true));
  }
  return Uint16Array.from({ length: count }, (_, index) => view.getUint16(index * width, true));
}

async function readTile(
  manifest: TileManifest, address: TileAddress, signal: AbortSignal,
): Promise<SavedView["samples"]> {
  const { level, row, col } = address;
  const response = await fetch(tileRoot + level + "/" + row + "-" + col + ".bin.gz", { signal });
  if (!response.ok) throw new Error("Could not load the saved map tile (" + response.status + ").");
  let bytes = await response.arrayBuffer();
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2));
  if (header[0] === 31 && header[1] === 139) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await new Response(stream).arrayBuffer();
  }
  signal.throwIfAborted();

  return decodeTileSamples(manifest, bytes);
}

export async function readSavedView(
  manifest: TileManifest, address: SavedAddress, signal: AbortSignal,
): Promise<SavedView> {
  const { tile_size: tileSize } = manifest;
  const { level, row: startRow, col: startCol, size } = address;
  const endRow = startRow + size;
  const endCol = startCol + size;
  const samples = sampleBytes(manifest) === 2 ? new Uint16Array(size ** 2) : new Uint32Array(size ** 2);
  const transfers: Promise<void>[] = [];

  async function copyTile(row: number, col: number) {
    const tile = await readTile(manifest, { level, row, col }, signal);
    const top = row * tileSize;
    const left = col * tileSize;
    const firstCol = Math.max(startCol, left);
    const width = Math.min(endCol, left + tileSize) - firstCol;
    for (let y = Math.max(startRow, top); y < Math.min(endRow, top + tileSize); y++) {
      const first = (y - top) * tileSize + firstCol - left;
      const destination = (y - startRow) * size + firstCol - startCol;
      samples.set(tile.subarray(first, first + width), destination);
    }
  }

  for (let row = Math.floor(startRow / tileSize); row * tileSize < endRow; row++) {
    for (let col = Math.floor(startCol / tileSize); col * tileSize < endCol; col++) {
      transfers.push(copyTile(row, col));
    }
  }
  await Promise.all(transfers);
  return { manifest, address, samples };
}

export function savedCell(manifest: TileManifest, address: SavedAddress, { row, col }: Cell): Cell {
  const stride = manifest.size / address.level;
  const offset = Math.floor(stride / 2);
  return {
    row: (address.row + row) * stride + offset,
    col: (address.col + col) * stride + offset,
  };
}
