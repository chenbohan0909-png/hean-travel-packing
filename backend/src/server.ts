import { Pool } from "pg";
import { buildApp } from "./app";
import { migrate, verifySchema } from "./adapters/db";
import { config } from "./config";
import { startWorker } from "./modules/operations/worker";
async function main() {
  const { url, key, login, providers, port, settings } = config(process.env);
  const pool = new Pool({ connectionString: url });
  pool.on("error", () => console.error("数据库连接中断"));
  try {
    if (process.argv.includes("--migrate")) {
      await migrate(pool);
      await pool.end();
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
    for (const signal of ["SIGTERM", "SIGINT"])
      process.once(signal, () => void app.close());
  } catch (e) {
    await pool.end();
    throw e;
  }
}
main().catch(() => {
  console.error("启动失败，请检查环境配置、数据库迁移状态与端口");
  process.exitCode = 1;
});
