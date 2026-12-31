// POST /api/login — member login with username + password.
// Body: { "username": "handle", "password": "..." }
// 200: { ok: true, member } + Set-Cookie rv_session
// 401: { ok: false, error: "invalid_credentials", message }

const {
  PASSWORD_MAX,
  USERNAME_RE,
  authenticate,
  isSecureRequest,
  issueSession,
  normalizeUsername,
  publicMember,
  readBody,
  sendJson,
  sessionCookie,
  sessionSecret,
  storageConfigured,
} = require("./_lib/member-store");

const BAD_CREDENTIALS = { ok: false, error: "invalid_credentials", message: "Wrong username or password." };

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use POST." });
  }
  if (!storageConfigured()) {
    return sendJson(res, 503, { ok: false, error: "storage_unavailable", message: "Member storage is not configured yet." });
  }
  if (!sessionSecret()) {
    return sendJson(res, 503, { ok: false, error: "auth_unconfigured", message: "Session signing is not configured yet." });
  }

  const body = await readBody(req);
  if (!body || typeof body !== "object") {
    return sendJson(res, 400, { ok: false, error: "invalid_request", message: "Malformed request body." });
  }

  const username = normalizeUsername(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  // Still run one scrypt round for malformed inputs so every failure costs the same.
  if (!USERNAME_RE.test(username) || password.length === 0 || password.length > PASSWORD_MAX) {
    await authenticate({ username: "___invalid___", password: password.slice(0, PASSWORD_MAX) || "x" });
    return sendJson(res, 401, BAD_CREDENTIALS);
  }

  try {
    const member = await authenticate({ username, password });
    if (!member) return sendJson(res, 401, BAD_CREDENTIALS);
    const token = issueSession(member.username);
    res.setHeader("Set-Cookie", sessionCookie(token, { secure: isSecureRequest(req) }));
    return sendJson(res, 200, { ok: true, member: publicMember(member) });
  } catch (err) {
    console.error("login failed", err);
    return sendJson(res, 502, { ok: false, error: "storage_error", message: "Member storage could not be reached." });
  }
};
