// Vercel Routing Middleware: runs before any file is served. Every page except the sign-in page and the few small files
// it needs is for signed-in people on the list. The rules are in lib/guard.mjs.
import { createGuard } from './lib/guard.mjs';
import { APP } from './lib/app.mjs';

export const config = {
  matcher: ['/((?!login\\.html|signin\\.js|auth\\.js|api/|favicon\\.ico|icons/|site\\.webmanifest|install\\.js|sw\\.js|offline\\.html|src/version\\.js|src/theme\\.js).*)'],
};

export default createGuard({ app: APP, env: process.env });
