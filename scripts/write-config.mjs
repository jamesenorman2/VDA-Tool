// Vercel build step: writes config.js from environment variables, so site-wide settings (such as
// the MapTiler key) are set once in Vercel and reach every device. Run: node scripts/write-config.mjs
import { writeFileSync } from 'node:fs';

export function configSource(env) {
  const config = { maptilerKey: (env.MAPTILER_KEY || '').trim() };
  return `// Written at deploy time by scripts/write-config.mjs. Do not edit; set values in Vercel.\nwindow.VDA_CONFIG = ${JSON.stringify(config)};\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Without its private store nobody could sign in, so a live version is refused and the current one stays up.
  if (process.env.VERCEL_ENV === 'production' && !process.env.BLOB_STORE_ID && !process.env.BLOB_READ_WRITE_TOKEN) {
    console.error('Not going live: the private store for the sign-in list is not connected to this project (Vercel > Storage).');
    process.exit(1);
  }
  writeFileSync(new URL('../config.js', import.meta.url), configSource(process.env));
  console.log(`config.js written (MapTiler key ${process.env.MAPTILER_KEY ? 'set' : 'not set'})`);
}
