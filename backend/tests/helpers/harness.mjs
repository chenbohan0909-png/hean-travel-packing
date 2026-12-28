import { isolatedPostgres } from "./postgres.mjs";
import { Pool } from "pg";

import { randomUUID } from "node:crypto";

import assert from "node:assert/strict";
import { buildApp } from "../../dist/app.js";
import { migrate } from "../../dist/adapters/db.js";
export async function harness(t, providers = {}, settings = {}) {
  const pg = await isolatedPostgres();
  const disconnected = [];
  t.after(async () => {
    await pool.end();
    // pg-pool resolves end() before all sockets finish their shutdown handshake.
    await Promise.all(disconnected);
    await pg.close();
  });
  const pool = new Pool({ connectionString: pg.url });
  pool.on("connect", (client) =>
    disconnected.push(new Promise((resolve) => client.once("end", resolve))),
  );
  await migrate(pool);
  await migrate(pool);
  const app = await buildApp(
    pool,
    randomUUID(),
    async (subject) => ({
      appId: "test",
      subject,
    }),
    providers,
    settings,
  );
  t.after(() => app.close());
  await app.ready();
  const clients = new Map();
  const req = async (
    user,
    url,
    payload,
    status = 200,
    key = randomUUID(),
    headers = {},
    method = payload ? "POST" : "GET",
  ) => {
    if (!clients.has(user)) clients.set(user, "127.0.0." + (clients.size + 1));
    const r = await app.inject({
      remoteAddress: clients.get(user),
      method,
      url: "/v1/" + url,
      payload,
      headers: {
        authorization: "Bearer " + user,
        "idempotency-key": key,
        ...headers,
      },
    });
    if (status)
      assert.equal(r.statusCode, status, url + " " + r.body.slice(0, 220));
    return { status: r.statusCode, ...(r.body ? r.json() : {}) };
  };
  const login = async (code) =>
    (await req("", "sessions/wechat", { code })).data.session_token;
  return { req, login, app, pool };
}
