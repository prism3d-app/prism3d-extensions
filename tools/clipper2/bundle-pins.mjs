import { readFileSync } from "node:fs";
import { checkedInput } from "../manifold/package-candidate.mjs";

export const bundles = Object.freeze({
  caller: "5407d1bf74418cf2a7e4bd2768d36b91ee666efeb91556a0356d35899e88c384",
  worker: "4692fb907899e48fa2d8f62ef04a0ba3de88a334b0cce134c0511a7680f5ac0c",
});

export function checkBundles() {
  const caller = checkedInput("Clipper2 caller", readFileSync("dist/clipper-caller.js"), bundles.caller);
  const worker = checkedInput("Clipper2 worker", readFileSync("dist/clipper-worker.js"), bundles.worker);
  return { caller, worker };
}
