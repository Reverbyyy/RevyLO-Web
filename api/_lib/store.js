// License store for the Reverb loader API (RevyLO-Web).
// Backing store: Redis over REST (Upstash, or the Vercel Marketplace Redis integration).
// Env: KV_REST_API_URL + KV_REST_API_TOKEN (fallbacks: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).
// The other Vercel/Upstash vars (KV_REST_API_READ_ONLY_TOKEN, KV_URL, REDIS_URL) are not used:
// the read-only token cannot write and the two URLs are redis:// TCP endpoints, not REST.

const crypto = require("node:crypto");

const KEY_PREFIX = "reverb:license:";
const KEY_RE = /^REVERB(?:-[A-Z0-9]{4}){4}$/;
// 32 symbols, no 0/O/1/I so a key read off a screen cannot be mistyped into another valid key.
const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ISSUE_COUNT = 50;

const PLANS = {
  day: { days: 1, maxDevices: 1 },
  monthly: { days: 30, maxDevices: 2 },
  lifetime: { days: null, maxDevices: 3 },
};

function redisUrl() {
  return (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
}

function redisToken() {
  return (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
}

function storageConfigured() {
  return Boolean(redisUrl() && redisToken());
}

async function redis(...args) {
  if (!storageConfigured()) throw new Error("storage_not_configured");
  const res = await fetch(redisUrl(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redisToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // Non-JSON body from the proxy: fall through to the HTTP status check.
  }
  if (!res.ok || (payload && payload.error)) {
    throw new Error((payload && payload.error) || `redis_http_${res.status}`);
  }
  return payload ? payload.result : null;
}

function normalizeKey(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

function isValidKeyFormat(key) {
  return KEY_RE.test(key);
}

function generateKey() {
  let key = "REVERB";
  for (let group = 0; group < 4; group++) {
    key += "-";
    for (let i = 0; i < 4; i++) {
      key += KEY_ALPHABET[crypto.randomBytes(1)[0] & 31];
    }
  }
  return key;
}

function planDefaults(plan) {
  return PLANS[plan] || null;
}

function newRecord({ plan, days, maxDevices, note, now }) {
  const defaults = planDefaults(plan);
  const effectiveDays = days === undefined ? defaults.days : days;
  const effectiveMax = maxDevices === undefined ? defaults.maxDevices : maxDevices;
  return {
    key: "",
    plan,
    createdAt: now,
    expiresAt: effectiveDays === null ? null : now + Math.round(effectiveDays * DAY_MS),
    maxDevices: effectiveMax,
    hwids: [],
    revoked: false,
    note: typeof note === "string" ? note.slice(0, 120) : "",
    lastSeenAt: null,
  };
}

async function readLicense(key) {
  const raw = await redis("GET", KEY_PREFIX + key);
  if (typeof raw !== "string" || !raw) return null;
  try {
    const record = JSON.parse(raw);
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

async function writeLicense(record) {
  await redis("SET", KEY_PREFIX + record.key, JSON.stringify(record));
}

async function deleteLicense(key) {
  await redis("DEL", KEY_PREFIX + key);
}

async function issueLicense({ plan = "monthly", days, maxDevices, note, now = Date.now() }) {
  if (!planDefaults(plan)) throw new Error("unknown_plan");
  if (days !== undefined && (typeof days !== "number" || !Number.isFinite(days) || days <= 0)) {
    throw new Error("bad_days");
  }
  if (maxDevices !== undefined && (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20)) {
    throw new Error("bad_max_devices");
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const record = newRecord({ plan, days, maxDevices, note, now });
    record.key = generateKey();
    const existing = await redis("SET", KEY_PREFIX + record.key, JSON.stringify(record), "NX");
    if (existing === "OK") return record;
  }
  throw new Error("key_generation_failed");
}

async function listLicenses() {
  let cursor = "0";
  const keys = [];
  for (let page = 0; page < 100; page++) {
    const reply = await redis("SCAN", cursor, "MATCH", KEY_PREFIX + "*", "COUNT", 200);
    if (!Array.isArray(reply) || reply.length !== 2) break;
    cursor = String(reply[0]);
    if (Array.isArray(reply[1])) keys.push(...reply[1]);
    if (cursor === "0") break;
  }
  if (keys.length === 0) return [];
  const values = await redis("MGET", ...keys);
  return (values || [])
    .map((value) => {
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    })
    .filter((record) => record && typeof record === "object")
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/**
 * Decide whether a key may run on this machine. Mutates and persists the record
 * when the hardware id is new and a slot is free.
 * Returns { ok: true, record } or { ok: false, code, message, record? }.
 */
async function authorize(record, hwid, now = Date.now()) {
  if (record.revoked) {
    return { ok: false, code: "revoked", message: "This license key has been revoked." };
  }
  if (typeof record.expiresAt === "number" && now >= record.expiresAt) {
    return { ok: false, code: "expired", message: "This license key has expired.", expiresAt: record.expiresAt };
  }

  const hwids = Array.isArray(record.hwids) ? record.hwids : [];
  const maxDevices = Number.isInteger(record.maxDevices) && record.maxDevices > 0 ? record.maxDevices : 1;

  if (!hwids.includes(hwid)) {
    if (hwids.length >= maxDevices) {
      return { ok: false, code: "device_limit", message: "Device limit reached for this key." };
    }
    hwids.push(hwid);
    record.hwids = hwids;
  }
  record.lastSeenAt = now;
  await writeLicense(record);
  return { ok: true, record };
}

module.exports = {
  DAY_MS,
  MAX_ISSUE_COUNT,
  PLANS,
  authorize,
  deleteLicense,
  generateKey,
  isValidKeyFormat,
  issueLicense,
  listLicenses,
  normalizeKey,
  planDefaults,
  readLicense,
  storageConfigured,
  writeLicense,
};
