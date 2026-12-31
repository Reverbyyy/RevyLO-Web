// POST /api/signup — redeem an invite key and create a member account (auto-login).
// Body: { "invite": "INV-XXXX-XXXX-XXXX", "username": "handle", "password": "..." }
// 201: { ok: true, member, invites: [2 x publicInvite] } + Set-Cookie rv_session
// 4xx: { ok: false, error, message }

const {
  INVITES_PER_MEMBER,
  PASSWORD_MAX,
  isSecureRequest,
  isValidInviteFormat,
  issueSession,
  normalizeInvite,
  normalizeUsername,
  passwordProblem,
  publicInvite,
  publicMember,
  readBody,
  readInvite,
  readMember,
  registerMember,
  sendJson,
  sessionCookie,
  sessionSecret,
  storageConfigured,
  usernameProblem,
} = require("./_lib/member-store");

const INVITE_PROBLEMS = {
  invalid: { status: 403, error: "invalid_invite", message: "That invite key is not valid." },
  used: { status: 403, error: "invite_used", message: "That invite key has already been used." },
  revoked: { status: 403, error: "invite_revoked", message: "That invite key has been revoked." },
  username_taken: { status: 409, error: "username_taken", message: "That username is already taken." },
};

function inviteProblem(record) {
  if (!record) return INVITE_PROBLEMS.invalid;
  if (record.usedBy) return INVITE_PROBLEMS.used;
  if (record.revoked) return INVITE_PROBLEMS.revoked;
  return null;
}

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

  const invite = normalizeInvite(body.invite);
  const username = normalizeUsername(body.username);
  const password = typeof body.password === "string" ? body.password : "";

  const userIssue = usernameProblem(username);
  if (userIssue) return sendJson(res, 400, { ok: false, error: "invalid_username", message: userIssue });
  const passIssue = passwordProblem(password);
  if (passIssue) return sendJson(res, 400, { ok: false, error: "invalid_password", message: passIssue });
  if (!isValidInviteFormat(invite)) {
    return sendJson(res, 400, { ok: false, error: "invalid_invite", message: "Invite keys look like INV-XXXX-XXXX-XXXX." });
  }
  if (password.length > PASSWORD_MAX) {
    return sendJson(res, 400, { ok: false, error: "invalid_password", message: "Password is too long." });
  }

  try {
    if (await readMember(username)) {
      return sendJson(res, 409, INVITE_PROBLEMS.username_taken);
    }
    const problem = inviteProblem(await readInvite(invite));
    if (problem) return sendJson(res, problem.status, { ok: false, error: problem.error, message: problem.message });

    const result = await registerMember({ invite, username, password });
    if (!result.ok) {
      const mapped = INVITE_PROBLEMS[result.code] || { status: 403, error: "invalid_invite", message: "That invite key cannot be used." };
      return sendJson(res, mapped.status, { ok: false, error: mapped.error, message: mapped.message });
    }

    const token = issueSession(result.member.username);
    if (!token) {
      return sendJson(res, 503, { ok: false, error: "auth_unconfigured", message: "Session signing is not configured yet." });
    }
    res.setHeader("Set-Cookie", sessionCookie(token, { secure: isSecureRequest(req) }));
    return sendJson(res, 201, {
      ok: true,
      member: publicMember(result.member),
      invites: result.inviteRecords.map(publicInvite),
      invitesRemaining: INVITES_PER_MEMBER,
    });
  } catch (err) {
    console.error("signup failed", err);
    return sendJson(res, 502, { ok: false, error: "storage_error", message: "Member storage could not be reached." });
  }
};
