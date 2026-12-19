import { flipColors, type MapWindow } from "./map-view";
import type { GridSamples, SavedManifest } from "./saved-tiles";

export type RasterRequest = { type: "render"; id: number; view: MapWindow; pixels: number; steps: number; preview?: boolean };
export type SavedMapRequest = { type: "load"; manifest: SavedManifest } | RasterRequest;
export type SavedMapEvent =
  | { type: "progress"; rows: number }
  | { type: "raster"; id: number; width: number; height: number; top: number; buffer: ArrayBuffer }
  | { type: "error"; message: string };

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
