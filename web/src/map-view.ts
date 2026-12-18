export type Cell = { row: number; col: number };
export type MapWindow = Cell & { size: number };

const PALETTE = [0x440154, 0x3b528b, 0x21918c, 0x5ec962, 0xfde725];
export const MIN_WINDOW = 8;
export const REGION_VIEW_SIDE = 212;
export const REGION_SIDE = 104;
export const REGION_PADDING = 2;
export const REGION_SAMPLE_SIDE = 26;
export const COLOR_SCALE = "linear-gradient(to right, "
  + PALETTE.map((color) => "#" + color.toString(16).padStart(6, "0")).join(", ") + ")";

export function flipColors(steps: number): Uint8ClampedArray {
  const colors = new Uint8ClampedArray(3 * (steps + 1));
  for (let sample = 1; sample <= steps; sample++) {
    // Stretch early flips so they remain distinguishable on long simulations.
    const scaled = Math.sqrt(sample / steps) * (PALETTE.length - 1);
    const index = Math.min(Math.floor(scaled), PALETTE.length - 2);
    const weight = scaled - index;
    for (let channel = 0; channel < 3; channel++) {
      const shift = (2 - channel) * 8;
      const a = (PALETTE[index] >> shift) & 255;
      const b = (PALETTE[index + 1] >> shift) & 255;
      colors[3 * sample + channel] = a + weight * (b - a);
    }
  }
  return colors;
}

export function zoomWindow(view: MapWindow, mapSize: number, anchor: Cell | null, grow: boolean): MapWindow {
  const size = grow ? Math.min(mapSize, 2 * view.size) : Math.max(MIN_WINDOW, Math.ceil(view.size / 2));
  const row = anchor?.row ?? view.row + Math.floor(view.size / 2);
  const col = anchor?.col ?? view.col + Math.floor(view.size / 2);
  const origin = (center: number) => Math.min(mapSize - size, Math.max(0, center - Math.floor(size / 2)));
  return { row: origin(row), col: origin(col), size };
}

export function mapPixel(view: MapWindow, pixels: number, row: number, col: number): Cell {
  return {
    row: view.row + Math.floor((row + 0.5) * view.size / pixels),
    col: view.col + Math.floor((col + 0.5) * view.size / pixels),
  };
}

export function sampledIndex(cell: Cell, size: number, sourceSize: number): number {
  const stride = size / sourceSize;
  return Math.floor(cell.row / stride) * sourceSize + Math.floor(cell.col / stride);
}

export type CellBounds = { minRow: number; maxRow: number; minCol: number; maxCol: number };

export function cellBounds(first: Cell, last: Cell): CellBounds {
  return {
    minRow: Math.min(first.row, last.row),
    maxRow: Math.max(first.row, last.row),
    minCol: Math.min(first.col, last.col),
    maxCol: Math.max(first.col, last.col),
  };
}

export type RegionGrid = { bounds: CellBounds; cells: Cell[]; rows: number; columns: number };

export function sampleRegion(bounds: CellBounds, density: number): RegionGrid {
  const height = bounds.maxRow - bounds.minRow + 1;
  const width = bounds.maxCol - bounds.minCol + 1;
  const rows = Math.min(height, density);
  const columns = Math.min(width, density);
  const cells: Cell[] = [];
  for (let i = 0; i < rows; i++) {
    const row = bounds.maxRow - Math.floor((i + 0.5) * height / rows);
    for (let j = 0; j < columns; j++) {
      const col = bounds.minCol + Math.floor((j + 0.5) * width / columns);
      cells.push({ row, col });
    }
  }
  return { bounds, cells, rows, columns };
}

export function panWindow(view: MapWindow, mapSize: number, rows: number, cols: number): MapWindow {
  const limit = mapSize - view.size;
  return {
    row: Math.min(limit, Math.max(0, view.row + rows)),
    col: Math.min(limit, Math.max(0, view.col + cols)),
    size: view.size,
  };
}

export function centeredSquare(view: MapWindow, center: Cell, size: number): MapWindow {
  const offset = Math.floor(size / 2);
  const position = panWindow({ row: 0, col: 0, size }, view.size,
    center.row - view.row - offset, center.col - view.col - offset);
  return { row: view.row + position.row, col: view.col + position.col, size };
}

export function interpolateWindow(from: MapWindow, to: MapWindow, progress: number, mapSize: number): MapWindow {
  const scale = from.size * (to.size / from.size) ** progress;
  const size = Math.round(scale);
  // Follow the same camera path as the zoom so an off-center target stays in view.
  const travel = from.size === to.size ? progress : (from.size - scale) / (from.size - to.size);
  const row = Math.round(from.row + (to.row - from.row) * travel);
  const col = Math.round(from.col + (to.col - from.col) * travel);
  return panWindow({ row: 0, col: 0, size }, mapSize, row, col);
}

export function insetWindow(view: MapWindow, padding: number): MapWindow {
  return { row: view.row + padding, col: view.col + padding, size: view.size - 2 * padding };
}

export function windowBounds(view: MapWindow): CellBounds {
  return {
    minRow: view.row, maxRow: view.row + view.size - 1,
    minCol: view.col, maxCol: view.col + view.size - 1,
  };
}

export function flipColor(colors: Uint8ClampedArray, step: number): string {
  const offset = 3 * step;
  if (step <= 0 || offset + 2 >= colors.length) return "#dfe4ec";
  return `rgb(${colors[offset]} ${colors[offset + 1]} ${colors[offset + 2]})`;
}

export function boxPosition(bounds: CellBounds, view: MapWindow) {
  const left = Math.max(bounds.minCol, view.col);
  const right = Math.min(bounds.maxCol + 1, view.col + view.size);
  const bottom = Math.max(bounds.minRow, view.row);
  const top = Math.min(bounds.maxRow + 1, view.row + view.size);
  if (left >= right || bottom >= top) return null;
  const percent = 100 / view.size;
  return {
    left: (left - view.col) * percent + "%",
    top: (view.row + view.size - top) * percent + "%",
    width: (right - left) * percent + "%",
    height: (top - bottom) * percent + "%",
  };
}
