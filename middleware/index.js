// Routing Middleware for the invite-only REVERB site. ESM — middleware/package.json sets type=module
// so the root package.json and api/*.js stay CommonJS.
// - "/" and "/index.html": signed-in members are rewritten to the member page; everyone else gets the gate.
// - "/app" and "/app.html": signed-out or forged requests are redirected to the gate.
// The session cookie is HMAC-SHA256 verified here (Web Crypto); the API re-checks the member record.

import { next, rewrite } from "@vercel/functions";

const COOKIE_NAME = "rv_session";
const TOKEN_VERSION = "v1";
const USER_RE = /^[a-z0-9_]{3,20}$/;

function getCookie(header, name) {
  if (typeof header !== "string" || !header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value.
    }
    return value;
  }
  return "";
}

function base64urlToBytes(input) {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]+$/.test(input)) throw new Error("bad base64url");
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function sessionSecret() {
  return (process.env.SESSION_SECRET || process.env.ADMIN_SECRET || "").trim();
}

async function verifySession(token) {
  const secret = sessionSecret();
  if (!secret || typeof token !== "string" || token.length > 2048) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const signature = base64urlToBytes(parts[2]);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const valid = await crypto.subtle.verify("HMAC", key, signature, signed);
    if (!valid) return false;

    const payload = JSON.parse(new TextDecoder().decode(base64urlToBytes(parts[1])));
    if (!payload || typeof payload !== "object") return false;
    if (typeof payload.u !== "string" || !USER_RE.test(payload.u)) return false;
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return false;
    return true;
  } catch {
    return false;
  }
}

function harden(response) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Vercel-CDN-Cache-Control", "no-store");
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  response.headers.set("Vary", "Cookie");
  return response;
}

// Case, trailing slash and repeated slashes must not open a second door.
function canonicalPath(pathname) {
  let p = pathname;
  try {
    p = decodeURIComponent(p);
  } catch {
    // Keep raw path when it is not valid percent-encoding.
  }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p || "/";
}

export default async function middleware(request) {
  const url = new URL(request.url);
  const path = canonicalPath(url.pathname);
  const token = getCookie(request.headers.get("cookie") || "", COOKIE_NAME);
  const signedIn = await verifySession(token);

  // Member page aliases — anything that looks like a route to the loader page.
  if (path === "/app" || path === "/app.html" || path.startsWith("/app/") || path === "/app.htm") {
    if (!signedIn) {
      return harden(new Response(null, { status: 307, headers: { Location: "/" } }));
    }
    if (path !== "/app.html") {
      return harden(rewrite(new URL("/app.html", request.url)));
    }
    return harden(next());
  }

  // "/" and "/index.html": the member page lives behind a verified session cookie.
  if (path === "/" || path === "/index.html" || path === "/index.htm" || path === "/index") {
    if (signedIn) {
      return harden(rewrite(new URL("/app.html", request.url)));
    }
    return harden(next());
  }

  return harden(next());
}

export const config = {
  runtime: "nodejs",
};
