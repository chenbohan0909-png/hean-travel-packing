import EmbeddedPostgres from "embedded-postgres";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";

export async function freePort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

export async function isolatedPostgres() {
  const port = await freePort();
  const dir = mkdtempSync(tmpdir() + "/packing-");
  const password = randomUUID();
  const user = "postgres";
  const server = new EmbeddedPostgres({
    databaseDir: dir,
    user,
    password,
    port,
    persistent: true,
    autoRehydrateSymlinks: true,
    postgresFlags: ["-h", "127.0.0.1"],
    onLog: () => {},
  });
  try {
    await server.initialise();
    await server.start();
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return {
    url:
      "postgresql://" +
      user +
      ":" +
      password +
      "@127.0.0.1:" +
      port +
      "/postgres",
    async close() {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
