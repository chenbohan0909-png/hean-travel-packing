import { ZodError } from "zod";
import { Pool } from "pg";
import { buildApp } from "./app";
import { migrate, verifySchema } from "./adapters/db";
import { config } from "./config";
import { startWorker } from "./modules/operations/worker";
async function main() {
  const { url, key, login, providers, port, settings } = config(process.env);
  const connectionString = new URL(url).hostname.endsWith(".neon.tech")
    ? url.replace(/([?&]sslmode=)require(?=&|$)/, "$1verify-full")
    : url;
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 20000 });
  pool.on("error", () => console.error("数据库连接中断"));
  try {
    if (process.argv.includes("--migrate")) {
      await migrate(pool);
      await pool.end();
      console.info("数据库迁移完成");
      return;
    }
    await verifySchema(pool);
    const app = await buildApp(pool, key, login, providers, {
      ...settings,
      log: (entry) => console.info(JSON.stringify(entry)),
    });
    let stop: (() => Promise<void>) | undefined;
    app.addHook("onClose", async () => {
      await stop?.();
      await pool.end();
    });
    await app.listen({ host: "127.0.0.1", port });
    stop = startWorker(pool, providers);
    console.info(
      `后端已启动 http://127.0.0.1:${port} · AI ${providers.budget ? "已配置" : providers.complete ? "本地规则" : "未配置"} · 天气 ${providers.weather ? "已配置" : "未配置"}`,
    );
    for (const signal of ["SIGTERM", "SIGINT"])
      process.once(signal, () => void app.close());
  } catch (e) {
    await pool.end();
    throw e;
  }
}
main().catch((error: unknown) => {
  // Never print the raw driver error: it can contain connection details.
  const hints: Record<string, string> = {
    EADDRINUSE: "端口已被占用，请检查 PORT",
    ENOTFOUND: "无法解析数据库地址，请检查 DATABASE_URL 和 DNS",
    ECONNREFUSED: "数据库拒绝连接，请检查主机、端口和数据库服务",
    ECONNRESET: "数据库连接中断，请检查网络并重试",
    ETIMEDOUT: "数据库连接超时，请检查网络和端口后重试",
    "28P01": "数据库认证失败，请核对角色和密码",
    "3D000": "数据库不存在，请检查数据库名称",
    "42501": "数据库权限不足，请使用有建表权限的角色",
    "42P01": "数据库缺少表，请先执行 --migrate",
  };
  if (error instanceof ZodError) {
    console.error(
      "请检查环境变量",
      error.issues.map((i) => i.path[0]).join(", "),
    );
  } else {
    const code = String((error as NodeJS.ErrnoException)?.code ?? "");
    const msg = error instanceof Error ? error.message : "";
    const hint = Object.hasOwn(hints, code)
      ? hints[code]
      : msg === "Pending migrations"
        ? "请执行 --migrate 更新数据库"
        : msg === "Migration history mismatch"
          ? "迁移历史与当前版本不一致，请核对数据库和代码版本"
          : /timeout|timed out/i.test(msg)
            ? hints.ETIMEDOUT
            : "请检查环境配置、数据库连接和迁移状态";
    console.error(
      process.argv.includes("--migrate") ? "迁移失败" : "启动失败",
      hint,
    );
  }
  process.exitCode = 1;
});
