import { renderRows, type RasterRequest, type SavedMapEvent, type SavedMapRequest } from "./saved-raster";
import { readNativeGrid, type GridSamples } from "./saved-tiles";

let samples: GridSamples | undefined;
let size = 0;
let readyRows = 0;
let renderedRows = 0;
let latest: RasterRequest | undefined;
let scheduled = false;

function send(message: SavedMapEvent, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

function scheduleRender() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    if (!samples || !latest) return;

    const { id, view, pixels } = latest;
    const end = Math.min(pixels, Math.floor((readyRows - view.row) * pixels / view.size));
    if (end <= renderedRows) return;
    const image = renderRows(samples, size, latest, renderedRows, end);
    const height = end - renderedRows;
    renderedRows = end;
    send({ type: "raster", id, width: pixels, height, top: pixels - end, buffer: image.buffer }, [image.buffer]);
  }, 16);
}

self.onmessage = ({ data }: MessageEvent<SavedMapRequest>) => {
  if (data.type === "load") {
    size = data.manifest.size;
    void readNativeGrid(data.manifest, (grid, rows) => {
      samples = grid;
      readyRows = rows;
      send({ type: "progress", rows });
      scheduleRender();
    }).catch((error) => send({ type: "error", message: String(error) }));
    return;
  }
  latest = data;
  renderedRows = 0;
  scheduleRender();
};
