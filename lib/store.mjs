// The private file in Vercel Blob storage that holds the list of people and the signing key.
// Both tools are connected to the same store, so adding or removing someone in one applies to the other.
// Same file in the Blast Tool and the VDA Tool: change both together.
import { get, head, put, BlobNotFoundError, BlobPreconditionFailedError } from '@vercel/blob';
import { Clash } from './errors.mjs';

const soon = () => AbortSignal.timeout(8000);

export const store = {
  // Vercel adds one of these settings when a store is connected to the project.
  ready: () => Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN),

  // The latest content, or null if the file does not exist.
  async read(path) {
    const f = await get(path, { access: 'private', useCache: false, abortSignal: soon() });
    return f ? new Response(f.stream).json() : null;
  },

  // For making a change: which version it is, then the content. In this order, a change made in between makes the
  // write below fail (and start again) rather than be lost.
  async readForChange(path) {
    const version = await head(path, { abortSignal: soon() }).then((h) => h.etag, (e) => { if (e instanceof BlobNotFoundError) return null; throw e; });
    return { data: version ? await this.read(path) : null, version };
  },

  // Saves only if the file is still the version we read (or still does not exist, when version is null).
  async write(path, data, version) {
    const options = { access: 'private', contentType: 'application/json', cacheControlMaxAge: 60, abortSignal: soon() };
    try {
      await put(path, JSON.stringify(data), { ...options, ...(version ? { allowOverwrite: true, ifMatch: version } : { allowOverwrite: false }) });
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError) throw new Clash();
      if (!version && (await this.readForChange(path)).version) throw new Clash();
      throw e;
    }
  },
};
