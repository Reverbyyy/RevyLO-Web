// POST /api/admin — key management for the Reverb license backend.
// Auth: Authorization: Bearer <ADMIN_SECRET> (env var on the Vercel project).
// Body: { "action": "issue" | "list" | "get" | "revoke" | "unrevoke" | "reset" | "extend" | "delete", ... }
//   issue:    { action:"issue", plan:"day"|"monthly"|"lifetime", days?, maxDevices?, note?, count? } -> { ok, keys:[record] }
//   list:     { action:"list" } -> { ok, licenses:[record] }
//   get:      { action:"get", key } -> { ok, license }
//   revoke:   { action:"revoke", key } -> { ok, license }
//   unrevoke: { action:"unrevoke", key } -> { ok, license }
//   reset:    { action:"reset", key, hwid? } -> { ok, license }   (omit hwid to clear every bound device)
//   extend:   { action:"extend", key, days } -> { ok, license }
//   delete:   { action:"delete", key } -> { ok, deleted:true }

const crypto = require("node:crypto");
const {
  MAX_ISSUE_COUNT,
  deleteLicense,
  isValidKeyFormat,
  issueLicense,
  listLicenses,
  normalizeKey,
  planDefaults,
  readLicense,
  storageConfigured,
  writeLicense,
} = require("./_lib/store");

const MAX_BODY_BYTES = 8192;
const DAY_MS = 24 * 60 * 60 * 1000;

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

function authorized(req) {
  const secret = process.env.ADMIN_SECRET || "";
  if (!secret) return false;
  const header = String(req.headers.authorization || "");
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const given = crypto.createHash("sha256").update(match[1]).digest();
  const expected = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(given, expected);
}

async function loadKeyOrFail(key, res) {
  if (!isValidKeyFormat(key)) {
    send(res, 400, { ok: false, error: "invalid_request", message: "Bad key format." });
    return null;
  }
  const record = await readLicense(key);
  if (!record) {
    send(res, 404, { ok: false, error: "not_found", message: "No such license key." });
    return null;
  }
  return record;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { ok: false, error: "method_not_allowed", message: "Use POST." });
  }
  if (!process.env.ADMIN_SECRET) {
    return send(res, 503, { ok: false, error: "admin_unconfigured", message: "ADMIN_SECRET is not set on this project." });
  }
  if (!authorized(req)) {
    return send(res, 401, { ok: false, error: "unauthorized", message: "Bad or missing admin secret." });
  }
  if (!storageConfigured()) {
    return send(res, 503, { ok: false, error: "storage_unavailable", message: "Redis storage is not configured." });
  }

  const body = await readBody(req);
  if (!body || typeof body !== "object" || typeof body.action !== "string") {
    return send(res, 400, { ok: false, error: "invalid_request", message: "Send a JSON body with an action." });
  }

  try {
    const action = body.action.trim().toLowerCase();

    if (action === "issue") {
      const plan = typeof body.plan === "string" ? body.plan.trim().toLowerCase() : "monthly";
      if (!planDefaults(plan)) {
        return send(res, 400, { ok: false, error: "bad_plan", message: "Plan must be day, monthly or lifetime." });
      }
      const count = body.count === undefined ? 1 : Number(body.count);
      if (!Number.isInteger(count) || count < 1 || count > MAX_ISSUE_COUNT) {
        return send(res, 400, { ok: false, error: "bad_count", message: `count must be 1..${MAX_ISSUE_COUNT}.` });
      }
      const days = body.days === undefined ? undefined : Number(body.days);
      const maxDevices = body.maxDevices === undefined ? undefined : Number(body.maxDevices);
      const note = typeof body.note === "string" ? body.note : undefined;
      const keys = [];
      for (let i = 0; i < count; i++) {
        keys.push(await issueLicense({ plan, days, maxDevices, note }));
      }
      return send(res, 200, { ok: true, keys });
    }

    if (action === "list") {
      const licenses = await listLicenses();
      return send(res, 200, { ok: true, licenses });
    }

    const key = normalizeKey(body.key);
    if (action === "get") {
      const record = await loadKeyOrFail(key, res);
      if (!record) return;
      return send(res, 200, { ok: true, license: record });
    }

    if (action === "revoke" || action === "unrevoke") {
      const record = await loadKeyOrFail(key, res);
      if (!record) return;
      record.revoked = action === "revoke";
      await writeLicense(record);
      return send(res, 200, { ok: true, license: record });
    }

    if (action === "reset") {
      const record = await loadKeyOrFail(key, res);
      if (!record) return;
      const hwid = typeof body.hwid === "string" ? body.hwid.trim().toLowerCase() : "";
      record.hwids = hwid ? (record.hwids || []).filter((id) => id !== hwid) : [];
      await writeLicense(record);
      return send(res, 200, { ok: true, license: record });
    }

    if (action === "extend") {
      const record = await loadKeyOrFail(key, res);
      if (!record) return;
      const days = Number(body.days);
      if (!Number.isFinite(days) || days === 0) {
        return send(res, 400, { ok: false, error: "bad_days", message: "days must be a non-zero number." });
      }
      const now = Date.now();
      if (record.expiresAt === null || record.expiresAt === undefined) {
        // Lifetime keys have no expiry to extend.
        return send(res, 400, { ok: false, error: "lifetime_key", message: "Lifetime keys do not expire." });
      }
      const base = Math.max(record.expiresAt, now);
      record.expiresAt = base + Math.round(days * DAY_MS);
      await writeLicense(record);
      return send(res, 200, { ok: true, license: record });
    }

    if (action === "delete") {
      if (!isValidKeyFormat(key)) {
        return send(res, 400, { ok: false, error: "invalid_request", message: "Bad key format." });
      }
      await deleteLicense(key);
      return send(res, 200, { ok: true, deleted: true });
    }

    return send(res, 400, { ok: false, error: "unknown_action", message: "Unknown action." });
  } catch (err) {
    console.error("admin failed", err);
    return send(res, 500, { ok: false, error: "server_error", message: err && err.message ? err.message : "Admin call failed." });
  }
};
