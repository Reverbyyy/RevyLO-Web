// GET /api/invite?code=INV-XXXX-XXXX-XXXX — validity check for the signup form.
// 200: { ok: true, valid: boolean, status: "available" | "used" | "revoked" | "invalid" }
// Never reveals who used a key.

const {
  inviteStatus,
  isValidInviteFormat,
  normalizeInvite,
  readInvite,
  requestQuery,
  sendJson,
  storageConfigured,
} = require("./_lib/member-store");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use GET." });
  }
  if (!storageConfigured()) {
    return sendJson(res, 503, { ok: false, error: "storage_unavailable", message: "Member storage is not configured yet." });
  }

  const query = requestQuery(req);
  const raw = Array.isArray(query.code) ? query.code[0] : query.code;
  const code = normalizeInvite(raw);
  if (!isValidInviteFormat(code)) {
    return sendJson(res, 200, { ok: true, valid: false, status: "invalid" });
  }

  try {
    const record = await readInvite(code);
    const status = inviteStatus(record);
    return sendJson(res, 200, { ok: true, valid: status === "available", status });
  } catch (err) {
    console.error("invite check failed", err);
    return sendJson(res, 502, { ok: false, error: "storage_error", message: "Member storage could not be reached." });
  }
};
