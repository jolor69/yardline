import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { createSession } from "../lib/auth";
import { insertAccount } from "../lib/db";
import { googleEnabled, googleStart, googleCallback, GOOGLE_COOKIE, clearCookieHeader } from "../lib/google-oauth.js";
import type { Env, Account } from "../lib/types";

// Sign in with Google, next to email + password and Telegram (lib/google-oauth.js does the OAuth part).
// - From /login: signs in the account whose email matches the Google-verified email. No account → back to
//   /login?gerr=noaccount (we never guess a role).
// - From /get-started: the visitor already picked buyer or seller (?role=), so a new account is created with
//   that role, the Google name as company name and no password (NO_PASSWORD_SENTINEL, like Telegram
//   accounts; "Forgot password?" can set one). An existing email simply signs in.
// Deactivated accounts get the same answer as unknown ones.
const app = new Hono<{ Bindings: Env }>();

const cfg = (c: { env: Env; req: { url: string } }) => ({
  clientId: c.env.GOOGLE_CLIENT_ID,
  clientSecret: c.env.GOOGLE_CLIENT_SECRET,
  tokenUrl: c.env.GOOGLE_TOKEN_URL_DEV,
  redirectUri: new URL(c.req.url).origin + "/api/auth/google/callback",
});
const home = (a: Account) => (a.role === "admin" ? "/admin" : a.role === "seller" ? "/seller" : "/buyer");

app.get("/options", (c) => c.json({ google: googleEnabled(cfg(c)) }));

app.get("/google", async (c) => {
  const conf = cfg(c);
  const from = c.req.query("role");
  const back = from ? "/get-started" : "/login";
  if (!googleEnabled(conf)) return c.redirect(`${back}?gerr=off`);
  const role = from === "buyer" || from === "seller" ? from : "";
  const { url, cookie } = await googleStart(conf, { next: role, secure: new URL(c.req.url).protocol === "https:" });
  c.header("Set-Cookie", cookie, { append: true });
  return c.redirect(url);
});

app.get("/google/callback", async (c) => {
  const conf = cfg(c);
  c.header("Set-Cookie", clearCookieHeader({ secure: new URL(c.req.url).protocol === "https:" }), { append: true });
  if (!googleEnabled(conf)) return c.redirect("/login?gerr=off");
  const r = await googleCallback(conf, { query: new URL(c.req.url).searchParams, cookieValue: getCookie(c, GOOGLE_COOKIE) });
  const back = r.next ? "/get-started" : "/login";
  if (!r.ok) {
    if (r.detail) console.error("google sign-in failed", r.detail);
    return c.redirect(`${back}?gerr=${r.error}`);
  }
  let account = await c.env.DB.prepare("SELECT * FROM accounts WHERE lower(email) = ?").bind(r.email).first<Account>();
  if (account?.deactivated_at) return c.redirect(`${back}?gerr=noaccount`);
  if (!account) {
    if (r.next !== "buyer" && r.next !== "seller") return c.redirect("/login?gerr=noaccount");
    account = await insertAccount(c.env, { role: r.next, company_name: r.name || r.email.split("@")[0]!, email: r.email });
  }
  await createSession(c.env, c, account.id);
  return c.redirect(home(account));
});

export default app;
