// Signed tokens: a few facts plus a signature. Anyone holding one can read it, but only the private key can make one.
// Used for the sign-in cookie and for one-time links. Web Crypto only, so the same code runs in middleware.js.
// Same file in the Blast Tool and the VDA Tool: change both together.
const MINUTE = 60, DAY = 86400;
export const CHECK_EVERY = 15 * MINUTE;  // how long a cookie is trusted before the list of people is looked at again
export const KEEP_FOR = 90 * DAY;        // stay signed in this long after the last visit
export const GRACE = 30 * DAY;           // if the list cannot be read, people already signed in can carry on this long

const enc = new TextEncoder();
const CURVE = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' };

export const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const toBytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const readJson = (text) => JSON.parse(new TextDecoder().decode(toBytes(text)));
export const random = (bytes) => toText(crypto.getRandomValues(new Uint8Array(bytes)));

export async function makeKey() {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { id: random(6), public: { kty, crv, x, y }, private: { kty, crv, x, y, d } };
}

// facts: t = kind ('s' sign-in, 'l' link), a = which tool, e = email, x = when it runs out (seconds), and more by kind.
export async function seal(facts, key) {
  const signer = await crypto.subtle.importKey('jwk', key.private, CURVE, false, ['sign']);
  const body = `${key.id}.${toText(enc.encode(JSON.stringify(facts)))}`;
  return `${body}.${toText(await crypto.subtle.sign(SIGNING, signer, enc.encode(body)))}`;
}

// state: 'ok', 'expired', 'bad' (made up, altered, or meant for something else) or 'unknown' (signed by a key we do not hold).
export async function unseal(token, { key, kind, app, now }) {
  const parts = typeof token === 'string' && token.length < 2000 ? token.split('.') : [];
  if (parts.length !== 3 || !parts.every((p) => /^[\w-]+$/.test(p))) return { state: 'bad' };
  const [id, body, signature] = parts;
  if (!key || key.id !== id) return { state: 'unknown' };
  try {
    const checker = await crypto.subtle.importKey('jwk', key.public, CURVE, false, ['verify']);
    if (!await crypto.subtle.verify(SIGNING, checker, toBytes(signature), enc.encode(`${id}.${body}`))) return { state: 'bad' };
    const facts = readJson(body);
    if (facts.t !== kind || facts.a !== app) return { state: 'bad' };
    return { state: facts.x > now ? 'ok' : 'expired', facts };
  } catch { return { state: 'bad' }; }
}

export function cookieFrom(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}
