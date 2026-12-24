// Sends someone to Google to sign in; Google sends them back to login.html. See lib/access.mjs.
import { access } from '../lib/live.mjs';
export default { fetch: access.google };
