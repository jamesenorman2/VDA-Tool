// TEMPORARY, for the changeover from Supabase only. It lets someone who is signed in the old way straight into the new
// sign-in, and brings the list of people across the first time an administrator does so.
// Once everyone has moved: delete this file, its line in live.mjs, and the parts marked "old way" in signin.js and login.html.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { Refusal } from './errors.mjs';

const URL_ = 'https://rabgawsevqkcdpbxzgak.supabase.co';
// Public by design: it only says which project is meant. What it can reach is decided by the database's own rules.
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJhYmdhd3NldnFrY2RwYnh6Z2FrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ5MTEwNTksImV4cCI6MjExMDQ4NzA1OX0._KgqB_MBSIZIrvHxAg6eJ5Bx5pmNvz4zshOZeeNJQVc';

export function createOld({ fetch: send }) {
  const ask = async (path, token, options = {}) => {
    const r = await send(URL_ + path, {
      ...options, signal: AbortSignal.timeout(9000),
      headers: { apikey: ANON, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    }).catch(() => null);
    if (r?.status === 401 || r?.status === 403) throw new Refusal(401, 'old_expired', 'That old sign-in has ended. Please sign in again.');
    if (!r?.ok) throw new Refusal(503, 'old_down', 'The old sign-in is not answering. Please try again shortly.');
    return r.json();
  };

  return {
    // Whose old sign-in is this? Supabase checks it.
    async email(token) {
      const user = await ask('/auth/v1/user', token);
      if (!user?.email) throw new Refusal(401, 'old_expired', 'That old sign-in has ended. Please sign in again.');
      return String(user.email).toLowerCase();
    },
    // The list as it stands in Supabase. Only an administrator's sign-in may fetch it.
    async list(token) {
      if (await ask('/rest/v1/rpc/my_role', token, { method: 'POST', body: '{}' }) !== 'admin') {
        throw new Refusal(403, 'not_ready', 'The new sign-in has not been set up yet. The administrator needs to sign in first.');
      }
      const rows = await ask('/rest/v1/allowed_users?select=email,role,note,added_by,added_at', token);
      return rows.map((r) => ({
        email: String(r.email).trim().toLowerCase(), role: r.role === 'admin' ? 'admin' : 'user',
        note: r.note || '', by: r.added_by || '', added: String(r.added_at || '').slice(0, 10), since: 0,
      }));
    },
  };
}
