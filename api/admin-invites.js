// POST /api/admin-invites — root invite management (separate from the legacy /api/admin license tool).
// Header: Authorization: Bearer <ADMIN_SECRET>, Content-Type: application/json.
// Actions:
//   { "action": "issue", "count": 1..20 }  -> { ok: true, invites: [publicInvite...] }
//   { "action": "list" }                   -> { ok: true, invites: [...], members: [...] }
//   { "action": "revoke", "code": "INV-..." } -> { ok: true, invite }
//   { "action": "unrevoke", "code": "INV-..." } -> { ok: true, invite }

const {
  MAX_ADMIN_ISSUE,
  adminAuthorized,
  adminSecret,
  createInvite,
  isValidInviteFormat,
  listAll,
  normalizeInvite,
  publicInvite,
  readBody,
  sendJson,
  setInviteRevoked,
  storageConfigured,
} = require("./_lib/member-store");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return sendJson(res, 405, { ok: false, error: "method_not_allowed", message: "Use POST." });
  }
  if (!adminSecret()) {
    return sendJson(res, 503, { ok: false, error: "admin_unconfigured", message: "ADMIN_SECRET is not set on this project." });
  }
  if (!adminAuthorized(req)) {
    return sendJson(res, 401, { ok: false, error: "unauthorized", message: "Invalid admin token." });
  }
  if (!storageConfigured()) {
    return sendJson(res, 503, { ok: false, error: "storage_unavailable", message: "Member storage is not configured yet." });
  }

  const body = await readBody(req);
  if (!body || typeof body !== "object") {
    return sendJson(res, 400, { ok: false, error: "invalid_request", message: "Malformed request body." });
  }

  const action = typeof body.action === "string" ? body.action : "";
  try {
    if (action === "issue") {
      const count = body.count === undefined ? 1 : body.count;
      if (!Number.isInteger(count) || count < 1 || count > MAX_ADMIN_ISSUE) {
        return sendJson(res, 400, { ok: false, error: "invalid_count", message: `count must be an integer from 1 to ${MAX_ADMIN_ISSUE}.` });
      }
      const now = Date.now();
      const invites = [];
      for (let i = 0; i < count; i++) {
        invites.push(publicInvite(await createInvite({ createdBy: "root", createdByName: "admin", now })));
      }
      return sendJson(res, 201, { ok: true, invites });
    }

    if (action === "list") {
      const all = await listAll();
      return sendJson(res, 200, { ok: true, ...all });
    }

    if (action === "revoke" || action === "unrevoke") {
      const code = normalizeInvite(body.code);
      if (!isValidInviteFormat(code)) {
        return sendJson(res, 400, { ok: false, error: "invalid_invite", message: "Invite keys look like INV-XXXX-XXXX-XXXX." });
      }
      const result = await setInviteRevoked(code, action === "revoke");
      if (!result.ok && result.code === "not_found") {
        return sendJson(res, 404, { ok: false, error: "not_found", message: "Invite key not found." });
      }
      if (!result.ok && result.code === "used") {
        return sendJson(res, 409, { ok: false, error: "invite_used", message: "A used invite key cannot be revoked." });
      }
      return sendJson(res, 200, { ok: true, invite: publicInvite(result.record) });
    }

    return sendJson(res, 400, { ok: false, error: "unknown_action", message: "Use issue, list, revoke, or unrevoke." });
  } catch (err) {
    console.error("admin-invites failed", err);
    return sendJson(res, 502, { ok: false, error: "storage_error", message: "Member storage could not be reached." });
  }
};
