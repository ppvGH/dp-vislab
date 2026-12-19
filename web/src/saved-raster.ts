import { flipColors, type MapWindow } from "./map-view";
import type { GridSamples, LocalMap, LocalTileReader, SavedManifest, TileManifest } from "./saved-tiles";

export type RasterRequest = { type: "render"; id: number; view: MapWindow; pixels: number; steps: number; preview?: boolean };
export type SavedMapRequest = { type: "load"; manifest: SavedManifest } | { type: "load-local"; map: LocalMap } | RasterRequest;
export type SavedMapEvent =
  | { type: "progress"; rows: number }
  | { type: "raster"; id: number; width: number; height: number; top: number; buffer: ArrayBuffer }
  | { type: "error"; message: string; id?: number };

export function localRasterLevel(manifest: TileManifest, { view, pixels }: RasterRequest): number {
  const stride = 2 ** Math.max(0, Math.floor(Math.log2(view.size / pixels)));
  return Math.max(manifest.tile_size, manifest.size / stride);
}

export async function renderLocalView(
  manifest: TileManifest, read: LocalTileReader, request: RasterRequest, level: number, signal: AbortSignal,
) {
  const { view, pixels, steps } = request;
  const { tile_size: width } = manifest;
  const stride = manifest.size / level;
  const colors = flipColors(steps);
  colors.set([223, 228, 236]);
  const image = new Uint8ClampedArray(4 * pixels ** 2);

  function bins(origin: number) {
    const groups: { tile: number; start: number; offsets: number[] }[] = [];
    for (let pixel = 0; pixel < pixels; pixel++) {
      const sample = Math.floor((origin + (pixel + 0.5) * view.size / pixels) / stride);
      const tile = Math.floor(sample / width);
      const last = groups.at(-1);
      if (last?.tile === tile) last.offsets.push(sample % width);
      else groups.push({ tile, start: pixel, offsets: [sample % width] });
    }
    return groups;
  }

  const rows = bins(view.row);
  const columns = bins(view.col);
  for (const y of rows) {
    for (const x of columns) {
      const tile = await read(level, y.tile, x.tile, signal);
      for (let row = 0; row < y.offsets.length; row++) {
        const offset = y.offsets[row] * width;
        const output = 4 * ((pixels - 1 - y.start - row) * pixels + x.start);
        for (let col = 0; col < x.offsets.length; col++) {
          const sample = tile[offset + x.offsets[col]];
          const color = sample <= steps ? 3 * sample : 0;
          const i = output + 4 * col;
          image[i] = colors[color];
          image[i + 1] = colors[color + 1];
          image[i + 2] = colors[color + 2];
          image[i + 3] = 255;
        }
      }
    }
  }
  return image;
}

export function renderRows(
  samples: GridSamples, gridSize: number, request: RasterRequest, startRow: number, endRow: number,
) {
  const { view, pixels, steps, preview } = request;
  const colors = flipColors(steps);
  colors.set([223, 228, 236]);

  const image = new Uint8ClampedArray(4 * pixels * (endRow - startRow));
  if (preview) {
    // Sample one cell per pixel during a camera move. The final view is area-weighted.
    const offsets = Array.from({ length: pixels }, (_, pixel) => Math.floor((pixel + 0.5) * view.size / pixels));
    for (let y = startRow; y < endRow; y++) {
      const row = (view.row + offsets[y]) * gridSize + view.col;
      for (let x = 0; x < pixels; x++) {
        const sample = samples[row + offsets[x]];
        const color = sample <= steps ? 3 * sample : 0;
        const i = 4 * ((endRow - 1 - y) * pixels + x);
        image[i] = colors[color];
        image[i + 1] = colors[color + 1];
        image[i + 2] = colors[color + 2];
        image[i + 3] = 255;
      }
    }
    return image;
  }

  const starts = new Int32Array(pixels);
  const ends = new Int32Array(pixels);
  const leading = new Int32Array(pixels);
  const trailing = new Int32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const start = i * view.size;
    const end = start + view.size;
    starts[i] = Math.floor(start / pixels);
    ends[i] = Math.ceil(end / pixels);
    leading[i] = (starts[i] + 1) * pixels - start;
    trailing[i] = end - (ends[i] - 1) * pixels;
  }

  // A pixel covers a box in grid coordinates. Boundary cells contribute in
  // proportion to their overlap, so every native cell contributes on zoom out.
  const area = view.size ** 2;
  for (let y = startRow; y < endRow; y++) {
    for (let x = 0; x < pixels; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let row = starts[y]; row < ends[y]; row++) {
        const yWeight = row === starts[y] ? leading[y] : row === ends[y] - 1 ? trailing[y] : pixels;
        const offset = (view.row + row) * gridSize + view.col;
        for (let col = starts[x]; col < ends[x]; col++) {
          const xWeight = col === starts[x] ? leading[x] : col === ends[x] - 1 ? trailing[x] : pixels;
          const weight = xWeight * yWeight;
          const sample = samples[offset + col];
          const color = sample <= steps ? 3 * sample : 0;
          red += weight * colors[color];
          green += weight * colors[color + 1];
          blue += weight * colors[color + 2];
        }
      }
      const i = 4 * ((endRow - 1 - y) * pixels + x);
      image[i] = red / area;
      image[i + 1] = green / area;
      image[i + 2] = blue / area;
      image[i + 3] = 255;
    }
  }
  return image;
}
