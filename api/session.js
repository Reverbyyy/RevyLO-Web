// GET /api/session — soft probe for the gate page. Always 200 so the public
// gate does not log a 401 in the console for every signed-out visitor.
// 200: { ok: true, authenticated: boolean, username?: string }
// Never returns member data or invites; /api/me stays the real check.

const {
  readMember,
  sendJson,
  sessionFromRequest,
  sessionSecret,
  storageConfigured,
} = require("./_lib/member-store");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use GET." });
  }
  if (!storageConfigured() || !sessionSecret()) {
    return sendJson(res, 200, { ok: true, authenticated: false, configured: false });
  }
  const session = sessionFromRequest(req);
  if (!session) return sendJson(res, 200, { ok: true, authenticated: false });
  try {
    const member = await readMember(session.u);
    if (!member) return sendJson(res, 200, { ok: true, authenticated: false });
    return sendJson(res, 200, { ok: true, authenticated: true, username: member.username });
  } catch (err) {
    console.error("session probe failed", err);
    return sendJson(res, 200, { ok: true, authenticated: false });
  }
};
