// Member accounts, invite keys, and signed sessions for the invite-only REVERB site.
// Backing store: the same Redis over REST as the license API (KV_REST_API_URL / KV_REST_API_TOKEN,
// fallbacks UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).
// Sessions: HMAC-SHA256 cookie signed with SESSION_SECRET (fallback ADMIN_SECRET).
// Invite consumption + member creation + the member's two fresh invites are one Lua script, so a
// used key can never exist without its member and a member can never exist without their invites.

const crypto = require("node:crypto");

const MEMBER_PREFIX = "reverb:member:user:";
const INVITE_PREFIX = "reverb:member:invite:";
const INVITES_PER_MEMBER = 2;
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_RE = /^INV(?:-[A-Z0-9]{4}){3}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const MAX_ADMIN_ISSUE = 20;
const MAX_BODY_BYTES = 16 * 1024;
const SESSION_COOKIE = "rv_session";
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const TOKEN_VERSION = "v1";
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

/* ---------------- env ---------------- */

function redisUrl() {
  return (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
}

function redisToken() {
  return (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
}

function storageConfigured() {
  return Boolean(redisUrl() && redisToken());
}

function sessionSecret() {
  return (process.env.SESSION_SECRET || process.env.ADMIN_SECRET || "").trim();
}

function adminSecret() {
  return (process.env.ADMIN_SECRET || "").trim();
}

/* ---------------- redis ---------------- */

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

/* ---------------- http helpers ---------------- */

function sendJson(res, status, body, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.end(JSON.stringify(body));
}

function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) {
      try {
        return Promise.resolve(JSON.parse(req.body.toString("utf8")));
      } catch {
        return Promise.resolve(null);
      }
    }
    if (typeof req.body === "object") return Promise.resolve(req.body);
    if (typeof req.body === "string" && req.body.length > 0) {
      try {
        return Promise.resolve(JSON.parse(req.body));
      } catch {
        return Promise.resolve(null);
      }
    }
  }
  if (req.readableEnded) return Promise.resolve(null);
  return new Promise((resolve) => {
    let raw = "";
    let overflow = false;
    req.on("data", (chunk) => {
      if (overflow) return;
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        overflow = true;
        raw = "";
      }
    });
    req.on("end", () => {
      if (overflow || !raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function isSecureRequest(req) {
  const proto = String((req.headers && req.headers["x-forwarded-proto"]) || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || Boolean(req.socket && req.socket.encrypted);
}

function requestQuery(req) {
  if (req.query && typeof req.query === "object") return req.query;
  try {
    const url = new URL(req.url || "/", "http://localhost");
    return Object.fromEntries(url.searchParams.entries());
  } catch {
    return {};
  }
}

/* ---------------- cookies + sessions ---------------- */

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || Object.prototype.hasOwnProperty.call(out, name)) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value if it was not percent-encoded.
    }
    out[name] = value;
  }
  return out;
}

function signSession(payload) {
  const secret = sessionSecret();
  if (!secret) return null;
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${TOKEN_VERSION}.${body}`).digest("base64url");
  return `${TOKEN_VERSION}.${body}.${sig}`;
}

function issueSession(username, now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  return signSession({ u: String(username).toLowerCase(), iat: issuedAt, exp: issuedAt + SESSION_TTL_SEC });
}

function verifySession(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  const secret = sessionSecret();
  if (!secret) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
  let given;
  try {
    given = Buffer.from(parts[2], "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  if (typeof payload.u !== "string" || !/^[a-z0-9_]{3,20}$/.test(payload.u)) return null;
  if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function sessionCookie(token, { secure }) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function clearSessionCookie({ secure }) {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function sessionFromRequest(req) {
  const cookies = parseCookies(req.headers && req.headers.cookie);
  return verifySession(cookies[SESSION_COOKIE]);
}

/* ---------------- passwords ---------------- */

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(password, salt);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

async function verifyPassword(password, stored) {
  try {
    if (typeof stored !== "string" || !stored.startsWith("scrypt$")) {
      // Burn the same work for unknown usernames so login timing does not reveal which names exist.
      await scryptAsync(password, Buffer.alloc(16, 7));
      return false;
    }
    const [algo, n, r, p, saltB64, hashB64] = stored.split("$");
    if (algo !== "scrypt" || Number(n) !== SCRYPT_N || Number(r) !== SCRYPT_R || Number(p) !== SCRYPT_P) return false;
    const salt = Buffer.from(saltB64, "base64url");
    const expected = Buffer.from(hashB64, "base64url");
    const key = await scryptAsync(password, salt);
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

/* ---------------- validation ---------------- */

function normalizeUsername(raw) {
  return typeof raw === "string" ? raw.trim() : "";
}

function usernameProblem(username) {
  if (typeof username !== "string" || !USERNAME_RE.test(username)) {
    return "Username must be 3-20 characters: letters, numbers, underscore.";
  }
  return null;
}

function passwordProblem(password) {
  if (typeof password !== "string" || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return `Password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters.`;
  }
  return null;
}

function normalizeInvite(raw) {
  if (typeof raw !== "string") return "";
  let value = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (/^INV[A-Z0-9]{12}$/.test(value)) {
    value = `INV-${value.slice(3, 7)}-${value.slice(7, 11)}-${value.slice(11, 15)}`;
  }
  return value;
}

function isValidInviteFormat(code) {
  return INVITE_RE.test(code);
}

function generateInviteCode() {
  const bytes = crypto.randomBytes(12);
  let out = "INV";
  for (let group = 0; group < 3; group++) {
    out += "-";
    for (let i = 0; i < 4; i++) {
      out += INVITE_ALPHABET[bytes[group * 4 + i] & 31];
    }
  }
  return out;
}

/* ---------------- records ---------------- */

function memberKey(lowerUsername) {
  return MEMBER_PREFIX + lowerUsername;
}

function inviteKey(code) {
  return INVITE_PREFIX + code;
}

function newInviteRecord({ code, createdBy, createdByName, now }) {
  // Empty strings, not null: cjson in the Lua scripts treats JSON null as a truthy value.
  return {
    code,
    createdBy,
    createdByName,
    createdAt: now,
    usedBy: "",
    usedByName: "",
    usedAt: 0,
    revoked: false,
  };
}

function inviteStatus(record) {
  if (!record || typeof record !== "object" || typeof record.code !== "string") return "invalid";
  if (record.usedBy) return "used";
  if (record.revoked) return "revoked";
  return "available";
}

function publicInvite(record) {
  if (!record || typeof record !== "object") return null;
  return {
    code: record.code,
    status: inviteStatus(record),
    createdBy: record.createdBy || "",
    createdByName: record.createdByName || "",
    createdAt: record.createdAt || 0,
    usedBy: record.usedBy || null,
    usedByName: record.usedByName || null,
    usedAt: record.usedAt || null,
    revoked: Boolean(record.revoked),
  };
}

function publicMember(member) {
  return { id: member.id, username: member.username, createdAt: member.createdAt };
}

function parseRecord(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const record = JSON.parse(raw);
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

async function readMember(username) {
  if (typeof username !== "string" || !USERNAME_RE.test(username.trim())) return null;
  const raw = await redis("GET", memberKey(username.trim().toLowerCase()));
  return parseRecord(raw);
}

async function readInvite(code) {
  if (!isValidInviteFormat(code)) return null;
  const raw = await redis("GET", inviteKey(code));
  return parseRecord(raw);
}

async function scanKeys(match) {
  let cursor = "0";
  const keys = [];
  for (let page = 0; page < 100; page++) {
    const reply = await redis("SCAN", cursor, "MATCH", match, "COUNT", 200);
    if (!Array.isArray(reply) || reply.length !== 2) break;
    cursor = String(reply[0]);
    if (Array.isArray(reply[1])) keys.push(...reply[1]);
    if (cursor === "0") break;
  }
  return keys;
}

async function mgetRecords(keys) {
  if (!keys || keys.length === 0) return [];
  const values = await redis("MGET", ...keys);
  if (!Array.isArray(values)) return [];
  return values.map(parseRecord).filter(Boolean);
}

/* ---------------- invite scripts ---------------- */

// KEYS: used invite, member key, new invite 1, new invite 2.
// ARGV: member JSON, invite1 JSON, invite2 JSON, usedBy lower, usedBy display, now ms.
const CONSUME_SCRIPT = `-- reverb:consume-invite-v1
local inv = redis.call('GET', KEYS[1])
if not inv then return 'invalid' end
local ok, obj = pcall(cjson.decode, inv)
if not ok or type(obj) ~= 'table' then return 'invalid' end
if obj.usedBy ~= nil and obj.usedBy ~= cjson.null and obj.usedBy ~= '' then return 'used' end
if obj.revoked == true or obj.revoked == 'true' then return 'revoked' end
if redis.call('EXISTS', KEYS[2]) == 1 then return 'username_taken' end
if redis.call('EXISTS', KEYS[3]) == 1 or redis.call('EXISTS', KEYS[4]) == 1 then return 'collision' end
redis.call('SET', KEYS[2], ARGV[1])
redis.call('SET', KEYS[3], ARGV[2])
redis.call('SET', KEYS[4], ARGV[3])
obj.usedBy = ARGV[4]
obj.usedByName = ARGV[5]
obj.usedAt = tonumber(ARGV[6])
redis.call('SET', KEYS[1], cjson.encode(obj))
return 'ok'
`;

// KEYS: invite key. ARGV[1]: "1" revoke, "0" unrevoke.
const REVOKE_SCRIPT = `-- reverb:revoke-invite-v1
local inv = redis.call('GET', KEYS[1])
if not inv then return 'invalid' end
local ok, obj = pcall(cjson.decode, inv)
if not ok or type(obj) ~= 'table' then return 'invalid' end
if obj.usedBy ~= nil and obj.usedBy ~= cjson.null and obj.usedBy ~= '' then return 'used' end
obj.revoked = (ARGV[1] == '1')
redis.call('SET', KEYS[1], cjson.encode(obj))
return 'ok'
`;

async function createInvite({ createdBy, createdByName, now }) {
  const timestamp = typeof now === "number" ? now : Date.now();
  for (let attempt = 0; attempt < 8; attempt++) {
    const record = newInviteRecord({ code: generateInviteCode(), createdBy, createdByName, now: timestamp });
    const stored = await redis("SET", inviteKey(record.code), JSON.stringify(record), "NX");
    if (stored === "OK") return record;
  }
  throw new Error("invite_generation_failed");
}

async function registerMember({ invite, username, password }) {
  const lower = username.toLowerCase();
  const passwordHash = await hashPassword(password);
  for (let attempt = 0; attempt < 8; attempt++) {
    const now = Date.now();
    const id = "m_" + crypto.randomBytes(10).toString("hex");
    let codes;
    do {
      codes = [generateInviteCode(), generateInviteCode()];
    } while (codes[0] === codes[1]);
    const inviteRecords = codes.map((code) => newInviteRecord({ code, createdBy: id, createdByName: username, now }));
    const member = {
      id,
      username,
      usernameLower: lower,
      password: passwordHash,
      createdAt: now,
      invites: codes,
    };
    const result = await redis(
      "EVAL",
      CONSUME_SCRIPT,
      4,
      inviteKey(invite),
      memberKey(lower),
      inviteKey(codes[0]),
      inviteKey(codes[1]),
      JSON.stringify(member),
      JSON.stringify(inviteRecords[0]),
      JSON.stringify(inviteRecords[1]),
      lower,
      username,
      String(now)
    );
    if (result === "ok") return { ok: true, member, inviteRecords };
    if (result === "collision") continue;
    if (result === "invalid" || result === "used" || result === "revoked" || result === "username_taken") {
      return { ok: false, code: result };
    }
    throw new Error("consume_invite_unexpected_" + String(result));
  }
  throw new Error("invite_code_collision");
}

async function setInviteRevoked(code, revoked) {
  const result = await redis("EVAL", REVOKE_SCRIPT, 1, inviteKey(code), revoked ? "1" : "0");
  if (result === "invalid") return { ok: false, code: "not_found" };
  if (result === "used") return { ok: false, code: "used" };
  if (result !== "ok") throw new Error("revoke_invite_unexpected_" + String(result));
  const record = await readInvite(code);
  return { ok: true, record };
}

/* ---------------- higher-level operations ---------------- */

async function authenticate({ username, password }) {
  const member = await readMember(username);
  const ok = await verifyPassword(password, member ? member.password : null);
  if (!member || !ok || member.usernameLower !== username.trim().toLowerCase()) return null;
  return member;
}

async function getMemberView(member) {
  const codes = Array.isArray(member.invites) ? member.invites.filter((code) => typeof code === "string") : [];
  const records = codes.length ? await mgetRecords(codes.map(inviteKey)) : [];
  const byCode = new Map(records.map((record) => [record.code, record]));
  const invites = codes.map((code) => publicInvite(byCode.get(code)) || { code, status: "invalid", createdBy: "", createdByName: "", createdAt: 0, usedBy: null, usedByName: null, usedAt: null, revoked: false });
  return {
    member: publicMember(member),
    invites,
    invitesRemaining: invites.filter((invite) => invite.status === "available").length,
  };
}

async function listAll() {
  const [inviteKeys, memberKeys] = await Promise.all([scanKeys(INVITE_PREFIX + "*"), scanKeys(MEMBER_PREFIX + "*")]);
  const [invites, members] = await Promise.all([mgetRecords(inviteKeys), mgetRecords(memberKeys)]);
  const sortedInvites = invites.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const byCode = new Map(sortedInvites.map((record) => [record.code, record]));

  const memberList = await Promise.all(
    members
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(async (member) => {
        const codes = Array.isArray(member.invites) ? member.invites : [];
        const missing = codes.filter((code) => !byCode.has(code));
        const extra = missing.length ? await mgetRecords(missing.map(inviteKey)) : [];
        const local = new Map(byCode);
        for (const record of extra) local.set(record.code, record);
        return {
          id: member.id,
          username: member.username,
          createdAt: member.createdAt,
          invites: codes.map((code) => publicInvite(local.get(code)) || { code, status: "invalid" }),
        };
      })
  );

  return {
    invites: sortedInvites.map(publicInvite),
    members: memberList,
  };
}

function adminAuthorized(req) {
  const secret = adminSecret();
  if (!secret) return false;
  const header = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const given = header.slice(7).trim();
  if (!given) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = {
  INVITE_ALPHABET,
  INVITE_RE,
  INVITES_PER_MEMBER,
  MAX_ADMIN_ISSUE,
  MEMBER_PREFIX,
  INVITE_PREFIX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  SESSION_COOKIE,
  SESSION_TTL_SEC,
  USERNAME_RE,
  adminAuthorized,
  adminSecret,
  authenticate,
  clearSessionCookie,
  createInvite,
  generateInviteCode,
  getMemberView,
  hashPassword,
  inviteStatus,
  isSecureRequest,
  isValidInviteFormat,
  issueSession,
  listAll,
  normalizeInvite,
  normalizeUsername,
  passwordProblem,
  publicInvite,
  publicMember,
  readBody,
  readInvite,
  readMember,
  registerMember,
  requestQuery,
  sendJson,
  sessionCookie,
  sessionFromRequest,
  sessionSecret,
  setInviteRevoked,
  storageConfigured,
  usernameProblem,
  verifyPassword,
  verifySession,
};
