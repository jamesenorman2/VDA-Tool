// The only file in lib/ that differs between the two tools: which one this is.
export const TOOLS = {
  blast: { id: 'blast', name: 'Blast Calculator', host: 'blast-tool-one.vercel.app', cookie: 'bt_in' },
  vda: { id: 'vda', name: 'VDA Tool', host: 'vda-tool.vercel.app', cookie: 'vda_in' },
};
export const APP = TOOLS.vda;

// Public by design: it only tells Google which app is asking.
export const GOOGLE_CLIENT_ID = '600756246926-n3tle3lg4o8fnn8aeb2uiod1ko6edqvl.apps.googleusercontent.com';
