// GET /api/me — who is signed in, plus their two invites with status.
// 200: { ok: true, member: { id, username, createdAt }, invites: [...], invitesRemaining }
// 401: { ok: false, error: "unauthorized", message }

const {
  getMemberView,
  readMember,
  sendJson,
  sessionFromRequest,
  sessionSecret,
  storageConfigured,
} = require("./_lib/member-store");

const UNAUTHORIZED = { ok: false, error: "unauthorized", message: "Sign in required." };

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use GET." });
  }
  if (!storageConfigured()) {
    return sendJson(res, 503, { ok: false, error: "storage_unavailable", message: "Member storage is not configured yet." });
  }
  if (!sessionSecret()) {
    return sendJson(res, 503, { ok: false, error: "auth_unconfigured", message: "Session signing is not configured yet." });
  }

  const session = sessionFromRequest(req);
  if (!session) return sendJson(res, 401, UNAUTHORIZED);

  try {
    const member = await readMember(session.u);
    if (!member) return sendJson(res, 401, UNAUTHORIZED);
    const view = await getMemberView(member);
    return sendJson(res, 200, { ok: true, ...view });
  } catch (err) {
    console.error("me failed", err);
    return sendJson(res, 502, { ok: false, error: "storage_error", message: "Member storage could not be reached." });
  }
};
