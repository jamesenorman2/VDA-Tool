// GET who am I, POST sign in, DELETE sign out. See lib/access.mjs.
import { access } from '../lib/live.mjs';
export default { fetch: access.session };
