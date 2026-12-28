import {
  isolatedPostgres,
  freePort,
} from "../backend/tests/helpers/postgres.mjs";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "vite";
import { getSharedURL } from "./preview-server.mjs";
export async function demo({
  rules = true,
  port: webPort = 0,
  live = false,
} = {}) {
  const cwd = new URL("../backend/", import.meta.url);
  if (live)
    execFileSync("npm", ["run", "build"], {
      cwd: new URL("./", import.meta.url),
    });
  execFileSync("npm", ["run", "build"], { cwd });
  const db = await isolatedPostgres();
  let child, vite;
  async function close() {
    await vite?.close();
    if (child && child.exitCode === null && !child.signalCode)
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill();
      });
    await db.close();
  }
  try {
    const port = await freePort();
    const env = {
      DATABASE_URL: db.url,
      TOKEN_KEY: randomUUID(),
      NODE_ENV: "development",
      PORT: String(port),
      ALLOW_EXTERNAL: String(live),
      ALLOW_PAID: "false",
      FREE_WEATHER: String(live),
      BUDGET_MAX_CALLS: live ? process.env.BUDGET_MAX_CALLS || "24" : "0",
      DEMO_GUEST: "true",
      DEMO_RULES: String(!live && rules),
      ...(live
        ? {
            HOME: process.env.HOME,
            BUDGET_BATCH: "packing-demo-" + randomUUID(),
            MODEL_TIMEOUT_MS: "85000",
          }
        : {}),
    };
    execFileSync(process.execPath, ["dist/server.js", "--migrate"], {
      cwd,
      env,
    });
    child = spawn(
      process.execPath,
      [live ? "scripts/live.mjs" : "dist/server.js"],
      {
        cwd,
        env,
        stdio: ["ignore", live ? "inherit" : "ignore", "inherit"],
      },
    );
    process.env.API_TARGET = "http://127.0.0.1:" + port;
    for (let n = 0; ; n++) {
      if (child.exitCode !== null || n > 400) throw Error("后端启动失败或超时");
      if (
        (await fetch(process.env.API_TARGET + "/v1/trips").catch(() => null))
          ?.status === 401
      )
        break;
      await new Promise((r) => setTimeout(r, 100));
    }
    vite = await createServer({
      cacheDir: live
        ? "node_modules/.vite-live"
        : webPort
          ? "node_modules/.vite-demo"
          : "node_modules/.vite-test",
      server: {
        host: "127.0.0.1",
        port: webPort || (await freePort()),
        strictPort: true,
        cors: false,
        watch: { ignored: ["**/android/**", "**/ios/**", "**/previews/**"] },
      },
    });
    await vite.listen();
    if (!live) vite.printUrls();
    return { url: vite.resolvedUrls.local[0], close };
  } catch (e) {
    await close();
    throw e;
  }
}
if (import.meta.main) {
  const live = process.argv.includes("--live");
  let entry = live && (await getSharedURL());
  if (!entry) {
    const { url, close } = await demo({ port: live ? 5190 : 0, live });
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    entry = (live && (await getSharedURL())) || url;
  }
  if (process.stdout.isTTY) console.log("预览地址", entry);
  if (process.platform === "darwin" && process.argv.includes("--open")) {
    try {
      execFileSync("open", [entry]);
    } catch {
      console.warn("请在浏览器打开", entry);
    }
  }
}
