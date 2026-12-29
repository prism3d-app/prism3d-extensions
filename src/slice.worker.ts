import { executeSlice } from "./slice-abi";
import { sliceInvocation } from "./slice-messages";

self.addEventListener(
  "message",
  async ({ data }: MessageEvent<unknown>) => {
    if (!sliceInvocation(data)) return self.postMessage({ status: "invalid" });
    const { id } = data;
    const result = await executeSlice(data, (percent) => self.postMessage({ id, status: "progress", percent }));
    const transfer = result.status === "complete" ? [result.output] : [];
    self.postMessage({ id, ...result }, { transfer });
  },
  { once: true },
);
