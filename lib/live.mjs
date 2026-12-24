// The real thing: joins the rules in access.mjs to this site's storage and settings. Tests join them to stand-ins instead.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { createAccess } from './access.mjs';
import { createOld } from './old.mjs';
import { store } from './store.mjs';
import { APP, TOOLS, GOOGLE_CLIENT_ID } from './app.mjs';

export const access = createAccess({
  app: APP, tools: TOOLS, googleClientId: GOOGLE_CLIENT_ID, store, env: process.env,
  old: createOld({ fetch }),   // old way: remove when everyone has moved
});
