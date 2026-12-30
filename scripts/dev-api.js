// Local dev server: static site + Vercel-style api/*.js handlers on one port.
// Usage: KV_REST_API_URL=... KV_REST_API_TOKEN=... ADMIN_SECRET=... node scripts/dev-api.js 8787
// (PowerShell: $env:KV_REST_API_URL="..."; node scripts/dev-api.js 8787)

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PORT = Number(process.argv[2] || 8787);
const API_DIR = path.join(ROOT, "api");
const MAX_BODY = 16 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
};

function apiHandler(name) {
  try {
    return require(path.join(API_DIR, name + ".js"));
  } catch {
    return null;
  }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) {
    res.statusCode = 403;
    return res.end("forbidden");
  }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.statusCode = 404;
      return res.end("not found");
    }
    res.setHeader("Content-Type", MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const pathname = (req.url || "/").split("?")[0];

  if (pathname.startsWith("/api/")) {
    const name = pathname.slice("/api/".length);
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ ok: false, error: "not_found" }));
    }
    const fn = apiHandler(name);
    if (!fn) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ ok: false, error: "not_found" }));
    }
    let raw = "";
    let overflow = false;
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY) {
        overflow = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (overflow) {
        res.statusCode = 413;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        return res.end(JSON.stringify({ ok: false, error: "payload_too_large" }));
      }
      if (raw) {
        const ct = String(req.headers["content-type"] || "");
        if (ct.includes("application/json")) {
          try {
            req.body = JSON.parse(raw);
          } catch {
            req.body = raw;
          }
        } else {
          req.body = raw;
        }
      }
      Promise.resolve(fn(req, res)).catch((err) => {
        console.error(err);
        if (!res.writableEnded) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: false, error: "server_error" }));
        }
      });
    });
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`site  http://127.0.0.1:${PORT}/`);
  console.log(`api   http://127.0.0.1:${PORT}/api/auth`);
});
