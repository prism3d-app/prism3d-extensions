import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const credit = /^(?:co-authored-by:|assisted-by:|generated-by:|apply suggestion from |(?:generated|written|created|assisted|powered|summary) (?:by|with) )/i;
const agent = /\b(?:chatgpt|copilot|codex|coderabbit|claude code|devin ai|gemini|cursor|delta cloud runner|ai agent|openai)\b|\[bot\]|@(?:anthropic|cursor|openai)\.com|runner@delta\.dev/i;

export function creditsAgent(message) {
  let fence;
  for (const raw of message.split("\n")) {
    const line = raw.trim();
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && marker === line) fence = undefined;
    } else if (marker) {
      fence = marker;
    } else {
      const text = line.replace(/^(?:[-*] |#+ )?(?:🤖 *)?/, "");
      if (credit.test(text) && agent.test(text)) return true;
      if (/^(?:—|–|--) (?:Claude|Codex|ChatGPT|GitHub Copilot|Delta|Gemini|Cursor|AI)$/i.test(text)) return true;
    }
  }
  return false;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const messages = execFileSync("git", ["log", "-z", "--format=%B", `${pr.base.sha}..${pr.head.sha}`, "--"], {
    encoding: "utf8",
  }).split("\0");
  if ([pr.body ?? "", ...messages].some(creditsAgent)) {
    console.error("Remove agent credits from the PR description or commit messages.");
    process.exitCode = 1;
  }
}
