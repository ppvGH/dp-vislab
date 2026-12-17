import { captureRegion, type RegionRequest, type RegionResult } from "./trajectory";

self.onmessage = ({ data }: MessageEvent<RegionRequest>) => {
  void captureRegion(data).then(
    (motion) => self.postMessage({ motion } satisfies RegionResult, {
      transfer: [motion.angles.buffer, motion.firstFlips.buffer],
    }),
    (error: unknown) => self.postMessage({ error: String(error) } satisfies RegionResult),
  );
};
