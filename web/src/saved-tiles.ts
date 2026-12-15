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

export type TileAddress = { level: number; row: number; col: number };
export type SavedTile = {
  manifest: TileManifest;
  address: TileAddress;
  samples: Uint16Array | Uint32Array;
};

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

export function decodeTileSamples(manifest: TileManifest, bytes: ArrayBuffer): SavedTile["samples"] {
  const count = manifest.tile_size ** 2;
  const width = sampleBytes(manifest);
  if (bytes.byteLength !== count * width) throw new Error("The saved map tile has the wrong length.");
  const view = new DataView(bytes);
  if (width === 4) {
    return Uint32Array.from({ length: count }, (_, index) => view.getUint32(index * width, true));
  }
  return Uint16Array.from({ length: count }, (_, index) => view.getUint16(index * width, true));
}

export async function readTile(
  manifest: TileManifest, address: TileAddress, signal: AbortSignal,
): Promise<SavedTile> {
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

  return { manifest, address, samples: decodeTileSamples(manifest, bytes) };
}

export function tileCell(tile: SavedTile, row: number, col: number) {
  const { manifest, address } = tile;
  const stride = manifest.size / address.level;
  const offset = Math.floor(stride / 2);
  return {
    row: (address.row * manifest.tile_size + row) * stride + offset,
    col: (address.col * manifest.tile_size + col) * stride + offset,
  };
}
