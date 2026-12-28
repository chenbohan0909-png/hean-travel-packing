// Only the backend reads the local project provider credential. The browser
// and Vite receive neither the key nor an option to choose a provider URL.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

if (
  process.env.NODE_ENV !== "development" ||
  process.env.DEMO_RULES !== "false"
)
  throw new Error("此入口仅用于本机在线联调");
try {
  const credentials = readFileSync(
    join(homedir(), ".dsh", ".credentials.yaml"),
    "utf8",
  );
  const key = credentials.match(
    /^\s*AIHUBMIX_API_KEY:[ \t]*["']?([^\s"'#]+)/m,
  )?.[1];
  if (!key) throw Error();
  process.env.MODEL_ENDPOINT = "https://aihubmix.com/v1/chat/completions";
  process.env.MODEL_API_KEY = key;
  process.env.ALLOW_PAID = "true";
} catch {
  console.warn("未找到 AIHubMix 配置。仍可查天气和手动编辑清单。");
}
await import("../dist/server.js");
