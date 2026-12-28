// The LAN listener shares the live API on the same port as the Mac preview.
// Never serve Vite, project source or the backend's credentials over Wi-Fi.
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const localOrigin = "http://127.0.0.1:5190";
const discover = "/__packing_url";
const privateIP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const number = (ip) =>
  ip.split(".").reduce((v, octet) => (v << 8) | Number(octet), 0);
function localInterface() {
  return Object.entries(networkInterfaces())
    .filter(([name]) =>
      /^(en\d+|eth\d+|wlan\d+|wlp\w+|Ethernet|Wi-Fi)$/.test(name),
    )
    .flatMap(([, interfaces]) => interfaces)
    .find(
      (i) => !i.internal && i.family === "IPv4" && privateIP.test(i.address),
    );
}

function forward(req, res, target) {
  const headers = {};
  for (const k of [
    "authorization",
    "content-type",
    "if-match",
    "idempotency-key",
  ]) {
    if (req.headers[k]) headers[k] = req.headers[k];
  }
  const upstream = request(
    target + req.url,
    { method: req.method, headers },
    (reply) => {
      for (const k of [
        "content-type",
        "x-packing-assistant",
        "x-request-id",
        "retry-after",
      ]) {
        if (reply.headers[k]) res.setHeader(k, reply.headers[k]);
      }
      res.statusCode = reply.statusCode;
      reply.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (res.headersSent) return res.destroy();
    res
      .writeHead(502, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: { code: "NETWORK" } }));
  });
  res.once("close", () => upstream.destroy());
  req.pipe(upstream);
}

const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
};
function sharedServer(root, iface, host, key, target) {
  const network = number(iface.address) & number(iface.netmask);
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    if (
      req.headers.host !== host ||
      (number(req.socket.remoteAddress) & number(iface.netmask)) !== network ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      return res.writeHead(403).end();
    }
    const pathname = req.url.split("?")[0];
    if (pathname.startsWith("/v1/")) {
      if (
        req.headers["x-hean-preview"] !== key ||
        !/^\/v1\/[a-z0-9\/-]+$/i.test(pathname) ||
        !["GET", "POST", "PATCH", "DELETE", "PUT"].includes(req.method)
      )
        return res.writeHead(403).end();
      return forward(req, res, target);
    }
    if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end();
    try {
      const file =
        pathname === "/demo/" + key + "/"
          ? "index.html"
          : decodeURIComponent(pathname.slice(1));
      if (file !== "index.html" || pathname !== "/demo/" + key + "/") {
        if (
          !/^(assets\/[\w-]+\.(js|css)|[\p{L}\p{N}_-]+\.(svg|png))$/u.test(file)
        )
          return res
            .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
            .end("请使用电脑上的完整预览链接或重新扫码。");
      }
      const asset = await readFile(join(root, "dist", file));
      const type = file.split(".").at(-1);
      if (type !== "html")
        res.setHeader("Cache-Control", "private, max-age=300");
      res
        .writeHead(200, {
          "Content-Type": types[type],
          "Content-Length": asset.length,
        })
        .end(asset);
    } catch {
      res.writeHead(404).end();
    }
  });
}

export async function getSharedURL() {
  try {
    const r = await fetch(localOrigin + discover, {
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return;
    const u = new URL(await r.text());
    if (
      u.protocol === "http:" &&
      u.port === "5190" &&
      privateIP.test(u.hostname) &&
      /^\/demo\/[\w-]{22}\/$/.test(u.pathname)
    )
      return u.href;
  } catch {
    /* The Mac may be offline. */
  }
}

export function unifiedPreview() {
  return {
    name: "hean-unified-preview",
    apply: "serve",
    configureServer(vite) {
      if (!process.argv[1]?.endsWith("demo.mjs")) return;
      const port = vite.config.server.port;
      if ([5173, 5188].includes(port)) {
        // Old local bookmarks only. Existing temporary databases are left intact.
        vite.middlewares.use(async (req, res, next) => {
          if (req.url !== "/" || req.method !== "GET") return next();
          const address = await getSharedURL();
          if (!address) return next();
          res
            .writeHead(302, { Location: address, "Cache-Control": "no-store" })
            .end();
        });
        return;
      }
      const target = process.env.API_TARGET;
      if (port !== 5190 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(target)) return;
      const key = randomBytes(16).toString("base64url");
      let url, listener, active;
      const update = () => {
        const iface = localInterface();
        if (active === iface?.address) return;
        listener?.close();
        active = iface?.address;
        url = undefined;
        if (!iface) return;
        const host = iface.address + ":" + port;
        const server = sharedServer(vite.config.root, iface, host, key, target);
        listener = server;
        server.on("error", (e) => {
          if (listener === server) {
            active = undefined;
            url = undefined;
          }
          console.warn("局域网预览暂不可用", e.code);
        });
        server.listen(port, iface.address, () => {
          if (listener === server)
            url = "http://" + host + "/demo/" + key + "/";
        });
      };
      vite.httpServer.once("listening", () => {
        update();
        const timer = setInterval(update, 15000);
        timer.unref();
        vite.httpServer.once("close", () => {
          clearInterval(timer);
          listener?.close();
        });
      });
      vite.middlewares.use((req, res, next) => {
        if (req.url !== discover) return next();
        if (!["127.0.0.1:5190", "localhost:5190"].includes(req.headers.host))
          return res.writeHead(403).end();
        res
          .writeHead(url ? 200 : 503, {
            "Cache-Control": "no-store",
            "Content-Type": "text/plain",
          })
          .end(url || "");
      });
    },
  };
}
