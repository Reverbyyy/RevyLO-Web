// POST /api/auth — license activation and launch check for ReverbLoader.exe.
// Body: { "key": "REVERB-XXXX-XXXX-XXXX-XXXX", "hwid": "<sha256 hex>" }
// 200: { ok: true, plan, expiresAt, maxDevices, devices, serverTime }
// 4xx/5xx: { ok: false, error, message }

const {
  authorize,
  isValidKeyFormat,
  normalizeKey,
  readLicense,
  storageConfigured,
} = require("./_lib/store");

const HWID_RE = /^[a-f0-9]{32,128}$/;
const MAX_BODY_BYTES = 4096;

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === "string" && req.body.length > 0) {
    try {
      return Promise.resolve(JSON.parse(req.body));
    } catch {
      return Promise.resolve(null);
    }
  }
  if (req.readableEnded) return Promise.resolve(null);
  return new Promise((resolve) => {
    let raw = "";
    let overflow = false;
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        overflow = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (overflow) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { ok: false, error: "method_not_allowed", message: "Use POST." });
  }

  if (!storageConfigured()) {
    return send(res, 503, {
      ok: false,
      error: "storage_unavailable",
      message: "License server is not configured yet.",
    });
  }

  const body = await readBody(req);
  if (!body || typeof body !== "object") {
    return send(res, 400, { ok: false, error: "invalid_request", message: "Malformed request body." });
  }

  const key = normalizeKey(body.key);
  const hwid = typeof body.hwid === "string" ? body.hwid.trim().toLowerCase() : "";
  if (!key || !HWID_RE.test(hwid)) {
    return send(res, 400, { ok: false, error: "invalid_request", message: "Send a license key and hardware id." });
  }
  if (!isValidKeyFormat(key)) {
    return send(res, 403, { ok: false, error: "invalid_key", message: "License key not recognized." });
  }

  try {
    const record = await readLicense(key);
    if (!record) {
      return send(res, 403, { ok: false, error: "invalid_key", message: "License key not recognized." });
    }

    const verdict = await authorize(record, hwid);
    if (!verdict.ok) {
      const payload = { ok: false, error: verdict.code, message: verdict.message };
      if (typeof verdict.expiresAt === "number") payload.expiresAt = verdict.expiresAt;
      return send(res, 403, payload);
    }

    return send(res, 200, {
      ok: true,
      plan: record.plan,
      expiresAt: typeof record.expiresAt === "number" ? record.expiresAt : null,
      maxDevices: record.maxDevices,
      devices: record.hwids.length,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error("auth failed", err);
    return send(res, 502, {
      ok: false,
      error: "storage_error",
      message: "License server could not reach its database.",
    });
  }
};
