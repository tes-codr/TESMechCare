// Cookies (rule 3, architecture 8.1). The __Host- prefix makes browsers accept a cookie only
// with Secure, Path=/ and no Domain, so no other site or subdomain can set or read it.
// HttpOnly keeps it from scripts; SameSite=Lax keeps it off cross-site form posts.

export const SESSION_COOKIE = '__Host-mc_session';
export const DEVICE_COOKIE = '__Host-mc_device';
/** Browsers cap cookie lifetime at 400 days. */
export const DEVICE_COOKIE_SECONDS = 400 * 24 * 3_600;

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    if (!cookies.has(name)) cookies.set(name, part.slice(separator + 1).trim());
  }
  return cookies;
}

export function cookieHeader(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export const clearCookieHeader = (name: string): string => cookieHeader(name, '', 0);
