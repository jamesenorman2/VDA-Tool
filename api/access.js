// The admin page's list of people: GET it, POST a change. Administrators only. See lib/access.mjs.
import { access } from '../lib/live.mjs';
export default { fetch: access.people };
