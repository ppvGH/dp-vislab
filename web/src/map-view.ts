export type Cell = { row: number; col: number };
export type MapWindow = Cell & { size: number };

const PALETTE = [0x440154, 0x3b528b, 0x21918c, 0x5ec962, 0xfde725];
export const MIN_WINDOW = 8;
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