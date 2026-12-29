import { invocation } from "./messages";
import { execute } from "./serial";

self.addEventListener(
  "message",
  async ({ data }: MessageEvent<unknown>) => {
    if (!invocation(data)) return self.postMessage({ status: "invalid" });
    const result = await execute(data);
    const transfer = result.status === "complete" ? [result.output] : [];
    self.postMessage({ id: data.id, ...result }, { transfer });
  },
  { once: true },
);
