// Sign in with Google: checks the signed note ("ID token") that Google hands back, using Google's published keys.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { toBytes, readJson } from './token.mjs';
import { Refusal } from './errors.mjs';

const KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

export function createGoogle({ clientId, fetch: send, now }) {
  let keys = new Map(), askedAt = -Infinity;

  async function keyFor(id) {
    // Google changes its keys every so often. Only ask again after a few minutes, however many odd tokens turn up.
    if (!keys.has(id) && now() - askedAt > 300) {
      const r = await send(KEYS, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (!r?.ok) throw new Refusal(503, 'google_down', 'Google could not be reached to check your sign-in. Please try again shortly.');
      keys = new Map((await r.json()).keys.map((k) => [k.kid, k]));
      askedAt = now();
    }
    return keys.get(id);
  }

  return {
    // Where to send someone who presses "Continue with Google". `once` comes back inside the token, so an old or
    // borrowed token is no use.
    address: ({ back, once, state }) => 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: clientId, redirect_uri: back, response_type: 'id_token', scope: 'openid email', prompt: 'select_account', nonce: once, state,
    }),

    // The verified email address, or a Refusal.
    async email(token, once) {
      const no = () => new Refusal(401, 'google', 'Google sign-in did not finish. Please try again.');
      const parts = String(token).split('.');
      if (parts.length !== 3 || !once) throw no();
      let head, claims;
      try { head = readJson(parts[0]); claims = readJson(parts[1]); } catch { throw no(); }
      const jwk = head.alg === 'RS256' ? await keyFor(head.kid) : null;
      if (!jwk) throw no();
      const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, RSA, false, ['verify']);
      const genuine = await crypto.subtle.verify(RSA.name, key, toBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`)).catch(() => false);
      const ours = ISSUERS.includes(claims.iss) && claims.aud === clientId && claims.nonce === once && claims.exp > now();
      if (!genuine || !ours || claims.email_verified !== true || !claims.email) throw no();
      return String(claims.email).toLowerCase();
    },
  };
}
