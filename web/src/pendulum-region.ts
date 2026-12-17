import type { RegionMotion, RegionRequest, RegionResult } from "./trajectory";

export async function simulateWasmRegion(request: RegionRequest, signal: AbortSignal): Promise<RegionMotion> {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./pendulum-region.worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    function close() {
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    }
    function cancel() {
      close();
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<RegionResult>) => {
      close();
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.motion);
    };
    worker.onerror = (event) => {
      close();
      reject(new Error(event.message || "The pendulum simulation worker stopped."));
    };
    worker.postMessage(request);
  });
}
