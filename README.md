# RevyLO-Web

Invite-only landing page for REVERB — a single-window Counter-Strike 2 loader — plus the legacy `api/`
license backend from an earlier design. The shipping loader authenticates against KeyAuth
directly and does not call `api/`.

The public page is a locked gate: nothing behind it is viewable without a signed-in member
session, and no account exists without a valid invite key. Every member gets 2 invites to share.

- `index.html` — public gate at `/`: AXON-style pure-black HUD with a raw-WebGL particle field, chromatic-split "Seven DLLs. One key. No walk-ins." headline, stat strip, and a Sign in / Redeem invite panel with live invite-key validation, deep-linked share links (`/?invite=INV-XXXX-XXXX-XXXX#join`), and a `noindex` tag. Contains no member content — pricing, DLL catalog, loader steps and download links live only in `app.html`.
- `app.html` — member page (AXON adaptation): fixed HUD (brand mark, chips for Overview / Loader / The Seven / Pricing / Invites / Download / Releases, `@user` chip, Sign out, round "07 dlls" counter, mobile menu) over a cursor-stirred particle torus-knot; full-viewport hero with a scrollable rail of the four loader steps (inline-SVG thumbs) and right text column (`[ info ] [ aims ] [ exploring ] [ access ]`); `#loader` with the coded 280×190 license screen (blinking key caret), requirements checklist and download CTA; `#seven` seven-DLL catalog rows and unlock panel; `#pricing` three plans; `#invites` the member's two invite keys with status, Copy key / Copy share link buttons and a share-link builder; `#download` final CTA; footer. Boots hidden behind a "Verifying member session…" screen until `/api/me` confirms the session, then hydrates the HUD and invites.
- `middleware/index.js`, `middleware/package.json`, `vercel.json` — Vercel Routing Middleware (ESM entrypoint, catch-all matcher, Node runtime): verifies the HMAC-SHA256 `rv_session` cookie, rewrites signed-in `/` and `/index.html` to `app.html`, redirects signed-out or forged requests on `/app` / `/app.html` (and case, slash or percent-encoded variants) back to `/`, and stamps `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow` and `Vary: Cookie` on every response.
- `api/_lib/member-store.js` — member/invite store on Upstash Redis REST (same Redis env as the legacy API), scrypt password hashes, HMAC session cookies, atomic Lua scripts for invite redemption and revoke.
- `api/signup.js`, `api/login.js`, `api/logout.js`, `api/me.js`, `api/session.js`, `api/invite.js`, `api/admin-invites.js` — member auth, invite redemption, session probe and admin invite management.
- `preview-desktop.png`, `preview-mobile.png` — member-page hero previews (1440×900 and 390×844, signed-in state)
- `robots.txt` — disallows all crawlers
- `package.json`, `package-lock.json` — only `@vercel/functions` (the `next`/`rewrite` helpers used by `middleware/index.js`); Vercel installs it automatically, there is no build step
- `assets/fonts` — Manrope variable for the page; legacy Anton and Stratum2 Mono files remain unused; the Renaissance Instrument Serif files were removed in the redesign (recoverable from commit `602f79e`)
- `assets/media` — the Renaissance Film set (`ren-hero.mp4` + `ren-hero-poster.jpg`, `ren-film.mp4`, `ren-clouds.webp`) was removed in the redesign and is recoverable from commit `602f79e`; the previous Emerald Grid and Circuit Glow loops with posters (`emerald-grid.mp4`/`.jpg`, `circuit-glow.mp4`/`.jpg`), partner marks and badges, and the retired WebGL-hero leftovers (`tear-sky.jpg`, `tear-emerald.jpg`, `painting-poster.jpg`) are still on disk but unused by the page
- `assets/Icon.ico` — REVERB tab icon (same icon the WPF loader ships with)
- `api/` — Vercel serverless functions (Node, CommonJS, zero npm dependencies)

Download buttons point at the tagged GitHub release asset (bump the tag in `index.html` on each release):

```
https://github.com/Reverbyyy/RevyLO-Web/releases/download/v1.4.0/ReverbLoader.exe
```

## Member access (invite-only)

- `/` — signed-out visitors get `index.html` (the gate). A request with a valid `rv_session` cookie is rewritten to `app.html` by `middleware/index.js`.
- `/app` and `/app.html` — any request without a valid session is redirected `307` to `/`; the middleware canonicalizes case, trailing slashes, repeated slashes and percent-encoded characters before deciding, so a path variant cannot reach the member page. Static assets (fonts, icons, previews) are served normally.
- Accounts are created only by redeeming a valid, unused, unrevoked invite key at the gate (`POST /api/signup`). The key is consumed atomically in Redis (Lua) together with the member record and the member's own two new invite keys; a bad key creates nothing.
- Every member receives exactly 2 invite keys (`INV-XXXX-XXXX-XXXX`), one use each. The member page lists them under Invites with Copy key / Copy share link (`/?invite=CODE#join`), shows which key was used by whom, and refreshes from `/api/me`.
- Admin-issued root invites seed the chain (the very first member has no one to invite them). Revoking an unused key kills it immediately; a used key cannot be revoked.
- Sessions: HMAC-SHA256 cookie `rv_session` = `v1.<base64url {u,iat,exp}>.<sig>`, 30-day expiry, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS. The middleware verifies the signature; the API re-checks the member record on disk.

### Member environment

| Variable | Where it comes from |
|---|---|
| `KV_REST_API_URL` | Upstash Redis REST URL (Vercel Marketplace integration or Upstash console) |
| `KV_REST_API_TOKEN` | Upstash Redis REST token |
| `SESSION_SECRET` | optional — signs `rv_session`; falls back to `ADMIN_SECRET` |
| `ADMIN_SECRET` | long random string, also the Bearer token for `/api/admin-invites` |

`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are accepted as fallbacks. Without Redis the
member endpoints return `503 storage_unavailable`; without `SESSION_SECRET` or `ADMIN_SECRET` the
middleware treats every request as signed out and login/signup return `503 auth_unconfigured`.

Member records live in Redis under `reverb:member:user:<lowercase username>` and invites under
`reverb:member:invite:<CODE>`. Passwords are scrypt hashes (N=16384, r=8, p=1, per-user salt).

### Bootstrap the first member

```bash
# issue one root invite (then redeem it on the gate under "Redeem invite")
curl -X POST https://revylo-web.vercel.app/api/admin-invites \
  -H "Authorization: Bearer $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"action":"issue","count":1}'
```

`POST /api/admin-invites` (header `Authorization: Bearer <ADMIN_SECRET>`) actions:

| Action | Body | Result |
|---|---|---|
| `issue` | `{"action":"issue","count":1}` (`count` 1–20, default 1) | `201 { ok, invites: [...] }` |
| `list` | `{"action":"list"}` | `200 { ok, invites: [...] }` |
| `revoke` | `{"action":"revoke","code":"INV-XXXX-XXXX-XXXX"}` | `200 { ok, invite }`; fails if already used |
| `unrevoke` | `{"action":"unrevoke","code":"INV-XXXX-XXXX-XXXX"}` | `200 { ok, invite }` |

### Member endpoints

| Endpoint | Method | Request → response |
|---|---|---|
| `/api/signup` | POST | `{ invite, username, password }` → `201 { ok, member }` + session cookie + 2 invites created. Username 3–20 `[a-z0-9_]`, password 8–128. Errors: `400 invalid_invite/invalid_request`, `403 invalid_invite/invite_used/invite_revoked`, `409 username_taken` |
| `/api/login` | POST | `{ username, password }` → `200 { ok, member }` + cookie; `401 invalid_credentials` |
| `/api/logout` | POST | clears `rv_session` → `200 { ok: true }` |
| `/api/me` | GET | `200 { ok, member, invites: [{ code, status, usedBy, usedByName, usedAt, ... }], invitesRemaining }`; `401 unauthorized` when signed out |
| `/api/invite?code=INV-…` | GET | `200 { ok, valid, status }` with `status` = `available` / `used` / `revoked` / `invalid` |
| `/api/session` | GET | always `200 { ok, authenticated, username? }` — soft probe used by the gate so signed-out visitors get no 401 noise |

### Local run

`vercel dev` (Vercel CLI) runs `middleware/index.js`, `api/*.js` and the static pages together the same
way production does. A plain `python -m http.server` serves the files but skips both the API and the
middleware, so the gate cannot sign anyone in and member pages are not rewritten. `scripts/dev-api.js`
predates the gate: it runs the legacy `/api/auth` and `/api/admin` handlers and does not invoke
`middleware/index.js`.

## Deploy (Vercel)

Import the repo, framework preset **Other**, root directory `./`, no build command. Vercel picks
up `api/*.js` as functions, installs `@vercel/functions` from `package.json` for the Routing
Middleware entrypoint declared in `vercel.json` (`proxy.entrypoint: "middleware/index.js"`, ESM via `middleware/package.json`), and serves
the rest statically.

Environment variables (Project → Settings → Environment Variables, Production + Preview):

| Variable | Where it comes from |
|---|---|
| `KV_REST_API_URL` | Vercel Marketplace → Upstash Redis integration (auto-added) or Upstash console |
| `KV_REST_API_TOKEN` | same integration |
| `ADMIN_SECRET` | a long random string you generate, e.g. `openssl rand -hex 32` |
| `SESSION_SECRET` | optional, a second long random string for session cookies; falls back to `ADMIN_SECRET` when unset |

`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are accepted as fallbacks for the two Redis
names. Redeploy after adding them. Without Redis env vars `/api/auth` and `/api/admin` return
`503 storage_unavailable`; without `ADMIN_SECRET` `/api/admin` returns `503 admin_unconfigured`.

License records are stored in Redis under `reverb:license:<KEY>` as JSON. Member records and invite
keys use the `reverb:member:*` namespace described above.

## License API

### `POST /api/auth` — legacy endpoint (not called by the current loader)

Request: `{ "key": "REVERB-XXXX-XXXX-XXXX-XXXX", "hwid": "<32-128 hex sha256>" }`

| Status | Body |
|---|---|
| 200 | `{ ok: true, plan, expiresAt, maxDevices, devices, serverTime }` (`expiresAt` is ms epoch or `null` for lifetime) |
| 400 | `{ ok: false, error: "invalid_request", message }` |
| 403 | `{ ok: false, error: "invalid_key" \| "expired" \| "revoked" \| "device_limit", message }` |
| 405 | non-POST |
| 502 / 503 | storage error / storage not configured |

The first valid check on a key binds the caller's `hwid` to a device slot. Same `hwid` again is
always accepted; a new `hwid` is accepted while `devices < maxDevices`, then `device_limit`.

Plans: `day` = 24 h, 1 device; `monthly` = 30 days, 2 devices; `lifetime` = no expiry, 3 devices.

### `POST /api/admin` — key management

Header: `Authorization: Bearer <ADMIN_SECRET>`, `Content-Type: application/json`.

```bash
# issue one monthly key
curl -X POST https://revylo-web.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"action":"issue","plan":"monthly"}'

# issue 5 day keys with a note
curl -X POST https://revylo-web.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"action":"issue","plan":"day","count":5,"note":"launch promo"}'

# list every license
curl -X POST https://revylo-web.vercel.app/api/admin \
  -H "Authorization: Bearer $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"action":"list"}'

# revoke / unrevoke
-d '{"action":"revoke","key":"REVERB-XXXX-XXXX-XXXX-XXXX"}'
-d '{"action":"unrevoke","key":"REVERB-XXXX-XXXX-XXXX-XXXX"}'

# reset bound devices (all, or one hwid)
-d '{"action":"reset","key":"REVERB-XXXX-XXXX-XXXX-XXXX"}'
-d '{"action":"reset","key":"REVERB-XXXX-XXXX-XXXX-XXXX","hwid":"<hex>"}'

# extend expiry by days (not valid on lifetime keys)
-d '{"action":"extend","key":"REVERB-XXXX-XXXX-XXXX-XXXX","days":30}'

# get one / delete
-d '{"action":"get","key":"REVERB-XXXX-XXXX-XXXX-XXXX"}'
-d '{"action":"delete","key":"REVERB-XXXX-XXXX-XXXX-XXXX"}'
```

`issue` accepts `plan` (`day` | `monthly` | `lifetime`), optional `days`, `maxDevices` (1-20),
`note` (≤120 chars) and `count` (1-50). It returns `{ ok: true, keys: [...] }`; the other actions
return `{ ok: true, license }` (or `{ ok: true, deleted: true }`).

## Local API test

`scripts/dev-api.js` serves the static site and `api/*.js` on one port, same routing Vercel does:

```powershell
$env:KV_REST_API_URL = "https://<your-db>.upstash.io"
$env:KV_REST_API_TOKEN = "<token>"
$env:ADMIN_SECRET = "dev-secret"
node scripts/dev-api.js 8787
```

Then hit `http://127.0.0.1:8787/api/admin` with `Authorization: Bearer dev-secret`. The current
loader has no `REVERB_API_URL` override and does not call this API; exercise it with direct HTTP
requests only.
