// Sign in with Google for neulab apps: OAuth 2.0 authorization code flow with PKCE, no SDK.
// Framework-free (Web Crypto + fetch): works in Cloudflare Workers, Node 18+ and Deno.
// Same file in every app; the app only maps the verified email to its own user and session.
//
// Flow state (state, PKCE verifier, nonce, next) travels in one HttpOnly cookie, HMAC-signed with
// the client secret and valid 10 minutes, so no server storage is needed. The callback only succeeds
// in the browser that started it (login CSRF protection), and the state is checked against it.
//
//   start:    const { url, cookie } = await googleStart(cfg, { next, secure });  -> Set-Cookie + 302 url
//   callback: const r = await googleCallback(cfg, { query, cookieValue });        -> clear cookie
//             r.ok ? { email, name, sub, next } : { error }   error: cancel | state | failed | unverified
//   cfg = { clientId, clientSecret, redirectUri, tokenUrl? }
//   tokenUrl is for local end-to-end tests only (a fake Google on http://localhost); anything else is ignored.
//
// The ID token is taken straight from Google's token endpoint over TLS, authenticated with the client
// secret, so its claims are validated without checking the signature (OpenID Connect Core 3.1.3.7).
export const GOOGLE_COOKIE = 'g_oauth';
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const TTL = 600;

const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const rand = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha256u = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
function same(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const googleEnabled = (cfg) => !!(cfg && cfg.clientId && cfg.clientSecret && cfg.redirectUri);

export function cookieHeader(value, { secure = true, maxAge = TTL } = {}) {
  return `${GOOGLE_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export const clearCookieHeader = ({ secure = true } = {}) => cookieHeader('', { secure, maxAge: 0 });

export async function googleStart(cfg, { next = '', secure = true } = {}) {
  const flow = { s: rand(24), v: rand(48), n: rand(18), next: String(next || ''), exp: Date.now() + TTL * 1000 };
  const body = b64u(enc.encode(JSON.stringify(flow)));
  const value = body + '.' + await hmac(cfg.clientSecret, body);
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: 'openid email profile',
    state: flow.s, nonce: flow.n, code_challenge: await sha256u(flow.v), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return { url: AUTH + '?' + q, cookie: cookieHeader(value, { secure }), value };
}

export async function readFlow(cfg, cookieValue) {
  if (!cookieValue || typeof cookieValue !== 'string') return null;
  const [body, sig] = cookieValue.split('.');
  if (!body || !sig || !same(sig, await hmac(cfg.clientSecret, body))) return null;
  try {
    const flow = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return flow && flow.exp > Date.now() ? flow : null;
  } catch { return null; }
}

// query: URLSearchParams (or object) of the callback URL; cookieValue: value of the g_oauth cookie.
export async function googleCallback(cfg, { query, cookieValue, fetchImpl = fetch }) {
  const q = query instanceof URLSearchParams ? query : new URLSearchParams(query || {});
  const flow = await readFlow(cfg, cookieValue);
  const state = q.get('state') || '';
  if (!flow || !state || !same(state, flow.s)) return { error: 'state' };
  if (q.get('error')) return { error: q.get('error') === 'access_denied' ? 'cancel' : 'failed', next: flow.next };
  const code = q.get('code');
  if (!code) return { error: 'failed', next: flow.next };
  let claims;
  try {
    const tokenUrl = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(cfg.tokenUrl || '') ? cfg.tokenUrl : TOKEN;
    const res = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code', code_verifier: flow.v }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id_token) return { error: 'failed', next: flow.next, detail: 'token ' + res.status + ' ' + (data.error || '') };
    claims = JSON.parse(new TextDecoder().decode(unb64u(data.id_token.split('.')[1])));
  } catch (e) {
    return { error: 'failed', next: flow.next, detail: String(e && e.message || e) };
  }
  const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  if (!issOk || claims.aud !== cfg.clientId || !(claims.exp * 1000 > Date.now()) || claims.nonce !== flow.n) {
    return { error: 'failed', next: flow.next, detail: 'claims' };
  }
  const email = String(claims.email || '').trim().toLowerCase();
  if (claims.email_verified !== true || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'unverified', next: flow.next };
  return { ok: true, email, name: claims.name ? String(claims.name).trim().slice(0, 80) : '', sub: String(claims.sub || ''), next: flow.next };
}

// For password apps: a value that can never match a real password hash, stored for Google-created accounts.
export const unusablePassword = () => '!google!' + rand(32);

// A tiny page that moves on to `url` from our own origin. Use it as the callback response when the
// app's session cookie is SameSite=Strict: a redirect chain that started on accounts.google.com is
// cross-site, so a plain 302 would load the first page without the new session cookie.
export function hopPage(url) {
  const u = String(url).replace(/[^A-Za-z0-9\/?#=&._~%:+-]/g, '');
  return `<!DOCTYPE html><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${u}"><title>…</title><a href="${u}">Lanjut</a>`;
}

// Reads one cookie from a Cookie header (for apps without a cookie helper).
export function readCookie(header, name) {
  if (!header) return null;
  for (const part of String(header).split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}
