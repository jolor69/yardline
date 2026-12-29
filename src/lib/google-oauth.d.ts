// Types for google-oauth.js (copy both files into TypeScript projects).
export const GOOGLE_COOKIE: string
export interface GoogleConfig { clientId?: string; clientSecret?: string; redirectUri: string; tokenUrl?: string }
export type GoogleResult =
  | { ok: true; email: string; name: string; sub: string; next: string; error?: undefined; detail?: undefined }
  | { ok?: undefined; error: 'state' | 'cancel' | 'failed' | 'unverified'; next?: string; detail?: string }
export function googleEnabled(cfg: GoogleConfig): boolean
export function cookieHeader(value: string, opts?: { secure?: boolean; maxAge?: number }): string
export function clearCookieHeader(opts?: { secure?: boolean }): string
export function googleStart(cfg: GoogleConfig, opts?: { next?: string; secure?: boolean }): Promise<{ url: string; cookie: string; value: string }>
export function readFlow(cfg: GoogleConfig, cookieValue: string | null | undefined): Promise<{ s: string; v: string; n: string; next: string; exp: number } | null>
export function googleCallback(cfg: GoogleConfig, args: { query: URLSearchParams | Record<string, string>; cookieValue: string | null | undefined; fetchImpl?: typeof fetch }): Promise<GoogleResult>
export function unusablePassword(): string
export function hopPage(url: string): string
export function readCookie(header: string | null | undefined, name: string): string | null
