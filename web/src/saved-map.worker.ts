import { localRasterLevel, renderLocalView, renderRows, type RasterRequest, type SavedMapEvent, type SavedMapRequest } from "./saved-raster";
import { localTileReader, readNativeGrid, type GridSamples, type LocalTileReader, type TileManifest } from "./saved-tiles";

let samples: GridSamples | undefined;
let size = 0;
let readyRows = 0;
let renderedRows = 0;
let latest: RasterRequest | undefined;
let scheduled = false;
let local: { manifest: TileManifest; read: LocalTileReader; hasOverview: boolean } | undefined;
let localRequest: AbortController | undefined;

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

function renderLocal() {
  if (!local || !latest || localRequest) return;
  const { manifest, read } = local;
  const map = local;
  const request = latest;
  const { id, pixels } = request;
  const controller = new AbortController();
  localRequest = controller;

  async function paint(level: number) {
    const image = await renderLocalView(manifest, read, request, level, controller.signal);
    controller.signal.throwIfAborted();
    send({ type: "raster", id, width: pixels, height: pixels, top: 0, buffer: image.buffer }, [image.buffer]);
  }

  void (async () => {
    const level = localRasterLevel(manifest, request);
    if (!map.hasOverview && level !== manifest.tile_size) await paint(manifest.tile_size);
    map.hasOverview = true;
    await paint(level);
  })().catch((error) => {
    if (!controller.signal.aborted) send({ type: "error", id, message: String(error) });
  }).finally(() => {
    localRequest = undefined;
    if (latest?.id !== id) renderLocal();
  });
}

self.onmessage = ({ data }: MessageEvent<SavedMapRequest>) => {
  if (data.type === "load-local") {
    local = { manifest: data.map.manifest, read: localTileReader(data.map), hasOverview: false };
    return;
  }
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
  if (local) {
    localRequest?.abort();
    renderLocal();
  } else {
    renderedRows = 0;
    scheduleRender();
  }
};
