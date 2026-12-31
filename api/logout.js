// POST /api/logout — clear the member session cookie.

const { clearSessionCookie, isSecureRequest, sendJson } = require("./_lib/member-store");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use POST." });
  }
  res.setHeader("Set-Cookie", clearSessionCookie({ secure: isSecureRequest(req) }));
  return sendJson(res, 200, { ok: true });
};
