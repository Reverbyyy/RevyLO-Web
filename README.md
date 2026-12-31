# RevyLO-Web

Landing page for REVERB — a single-window Counter-Strike 2 loader — plus the legacy `api/`
license backend from an earlier design. The shipping loader authenticates against KeyAuth
directly and does not call `api/`.

Static site, no build step. Serve the folder root:

```bash
python -m http.server 8123
# http://127.0.0.1:8123/index.html
```

- `index.html` — whole page, inline CSS/JS, dark Fatality-style layout: charcoal page with sticky uppercase icon nav (crimson active underline, "reverbyyy" user chip, crimson Download button), giant centered chromatic-split REVERB wordmark with four-stat strip, loader steps panel with a coded 280×190 license-screen preview (blinking key caret) and requirements panel, seven-DLL catalog rows with colored monogram tiles plus sidebar panels (catalog at a glance, unlock CTA), three pricing plans with monthly highlighted, pink-bordered download panel, three-column footer; mobile dropdown nav, rAF scrollspy, IntersectionObserver reveals, reduced-motion fallback
- `preview-desktop.png`, `preview-mobile.png` — page previews from the current build
- `assets/fonts` — Manrope variable for the page; legacy Anton and Stratum2 Mono files remain unused; the Renaissance Instrument Serif files were removed in the redesign (recoverable from commit `602f79e`)
- `assets/media` — the Renaissance Film set (`ren-hero.mp4` + `ren-hero-poster.jpg`, `ren-film.mp4`, `ren-clouds.webp`) was removed in the redesign and is recoverable from commit `602f79e`; the previous Emerald Grid and Circuit Glow loops with posters (`emerald-grid.mp4`/`.jpg`, `circuit-glow.mp4`/`.jpg`), partner marks and badges, and the retired WebGL-hero leftovers (`tear-sky.jpg`, `tear-emerald.jpg`, `painting-poster.jpg`) are still on disk but unused by the page
- `assets/Icon.ico` — REVERB tab icon (same icon the WPF loader ships with)
- `api/` — Vercel serverless functions (Node, CommonJS, zero npm dependencies)

Download buttons point at the tagged GitHub release asset (bump the tag in `index.html` on each release):

```
https://github.com/Reverbyyy/RevyLO-Web/releases/download/v1.4.0/ReverbLoader.exe
```

## Deploy (Vercel)

Import the repo, framework preset **Other**, root directory `./`, no build command. Vercel picks
up `api/*.js` as functions and serves the rest statically.

Environment variables (Project → Settings → Environment Variables, Production + Preview):

| Variable | Where it comes from |
|---|---|
| `KV_REST_API_URL` | Vercel Marketplace → Upstash Redis integration (auto-added) or Upstash console |
| `KV_REST_API_TOKEN` | same integration |
| `ADMIN_SECRET` | a long random string you generate, e.g. `openssl rand -hex 32` |

`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` are accepted as fallbacks for the two Redis
names. Redeploy after adding them. Without Redis env vars `/api/auth` and `/api/admin` return
`503 storage_unavailable`; without `ADMIN_SECRET` `/api/admin` returns `503 admin_unconfigured`.

License records are stored in Redis under `reverb:license:<KEY>` as JSON.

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
