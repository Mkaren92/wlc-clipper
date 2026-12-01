// Sending one video file to YouTube, by Google's resumable upload: a session is opened with
// the video's title and settings, then the file goes up in pieces, and after a lost answer
// the session is asked how far it got before anything more is sent.
import { open, stat } from 'node:fs/promises';
import { MAX_DESCRIPTION_BYTES, MAX_TAGS_LENGTH, MAX_TITLE, tagsLength } from '../compilation/description.js';
import { STOPPED } from '../run.js';
import { GoogleError, LANGUAGE, UPLOAD, VIDEO_ID } from './google.js';

/** How much of the file goes in one request. Google wants a multiple of 256 KB. */
export const PIECE = 8 * 1024 * 1024;
/** Who can see a video. */
export const PRIVACIES = ['private', 'unlisted', 'public'];
/** A publish time must be at least this far ahead: YouTube publishes a past time at once. */
export const MIN_AHEAD_MS = 5 * 60 * 1000;
const MAX_AHEAD_MS = 2 * 365 * 24 * 3600 * 1000;
/** A thumbnail: YouTube's own limit for one is 2 MB; ours leaves room in the request that carries it. */
export const MAX_THUMBNAIL_BYTES = 1_400_000;
// How many times in a row an answer may be lost before the upload gives up.
const MAX_FAILURES = 6;
// Answers that mean "try again": Google's own list.
const AGAIN = new Set([500, 502, 503, 504]);

/**
 * @typedef {object} Details
 * @property {string} title
 * @property {string} description
 * @property {string[]} tags
 * @property {string | null} categoryId
 * @property {string | null} [language]   the language of the title, the description and the speech, such as "en"
 * @property {'private' | 'unlisted' | 'public'} privacy
 * @property {string | null} publishAt   when a private video goes public, as an ISO time
 * @property {boolean} madeForKids
 */

/**
 * Check a video's text and settings against YouTube's limits, before anything is sent.
 * Throws with a message for the owner.
 *
 * @param {Details} details
 * @param {number} [now]
 * @returns {Details} the same, tidied
 */
export function checkDetails(details, now = Date.now()) {
  const title = String(details.title ?? '').replace(/\s+/g, ' ').trim();
  const description = String(details.description ?? '').replace(/\r\n?/g, '\n').trim();
  const tags = (details.tags ?? []).map((tag) => String(tag).trim()).filter(Boolean);
  if (!title) throw new Error('The video needs a title.');
  if (title.length > MAX_TITLE) throw new Error(`The title is ${title.length} characters long. YouTube takes at most ${MAX_TITLE}.`);
  if (/[<>]/.test(title)) throw new Error('YouTube does not accept < or > in a title.');
  if (Buffer.byteLength(description) > MAX_DESCRIPTION_BYTES) {
    throw new Error(`The description is ${Buffer.byteLength(description)} bytes long. YouTube takes at most ${MAX_DESCRIPTION_BYTES}.`);
  }
  if (/[<>]/.test(description)) throw new Error('YouTube does not accept < or > in a description.');
  if (tags.some((tag) => /[<>,]/.test(tag))) throw new Error('A tag cannot hold <, > or a comma.');
  if (tagsLength(tags.join(',')) > MAX_TAGS_LENGTH) throw new Error(`The tags are too long together. YouTube takes at most ${MAX_TAGS_LENGTH} characters.`);
  if (!PRIVACIES.includes(details.privacy)) throw new Error('Choose who can see the video: private, unlisted or public.');
  if (details.categoryId !== null && !/^\d{1,3}$/.test(details.categoryId)) throw new Error('This is not one of YouTube\'s categories.');
  const language = details.language ?? null;
  if (language !== null && !LANGUAGE.test(language)) throw new Error('This is not a language as YouTube names them, such as "en".');

  let publishAt = null;
  if (details.publishAt !== null && details.publishAt !== undefined && details.publishAt !== '') {
    const time = Date.parse(details.publishAt);
    if (Number.isNaN(time)) throw new Error('The publish time is not a date and time.');
    // YouTube sets a publish time only on a private video, which then goes public by itself.
    if (details.privacy !== 'private') throw new Error('A publish time works only on a private video: it stays private until then.');
    if (time < now + MIN_AHEAD_MS) throw new Error('The publish time must be at least 5 minutes from now. YouTube publishes a past time at once.');
    if (time > now + MAX_AHEAD_MS) throw new Error('The publish time is more than two years away.');
    publishAt = new Date(time).toISOString();
  }
  return { title, description, tags, categoryId: details.categoryId, language, privacy: details.privacy, publishAt, madeForKids: details.madeForKids === true };
}

/** What YouTube is told about the video. Who can see it is always said: left out, YouTube makes a video public. */
export function videoResource({ title, description, tags, categoryId, language = null, privacy, publishAt, madeForKids }) {
  return {
    snippet: {
      title, description, ...(tags.length > 0 ? { tags } : {}), ...(categoryId ? { categoryId } : {}),
      // One choice for both: the language the title and description are written in, and the one spoken.
      ...(language ? { defaultLanguage: language, defaultAudioLanguage: language } : {}),
    },
    status: {
      privacyStatus: publishAt ? 'private' : privacy,
      ...(publishAt ? { publishAt } : {}),
      selfDeclaredMadeForKids: madeForKids,
    },
  };
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error(STOPPED));
  const stop = () => {
    clearTimeout(timer);
    reject(new Error(STOPPED));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', stop);
    resolve();
  }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

/** How many bytes the session has, from the `Range` header of its 308 answer (none: nothing yet). */
function received(response) {
  const range = /^bytes=0-(\d+)$/.exec(response.headers.get('range') ?? '');
  return range ? Number(range[1]) + 1 : 0;
}

/**
 * Upload a video file.
 *
 * @param {object} options
 * @param {import('./google.js').Google} options.google
 * @param {() => Promise<string>} options.token   a valid access token for the channel, asked before every request
 * @param {string} options.file
 * @param {Details} options.details   already through checkDetails
 * @param {(sent: number, size: number) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]   stops the upload
 * @param {number} [options.piece]
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.pause]   replaced in tests
 * @returns {Promise<{ videoId: string, privacy: string | null, publishAt: string | null }>}
 */
export async function uploadVideo({ google, token, file, details, onProgress = () => {}, signal, piece = PIECE, pause = wait }) {
  const { size } = await stat(file);
  if (size <= 0) throw new Error('The video file is empty.');
  const resource = JSON.stringify(videoResource(details));

  async function openSession() {
    const response = await google.ask(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: {
        ...google.bearer(await token()),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(size),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: resource,
      signal,
    });
    if (response.status !== 200) throw await google.failure(response);
    await response.body?.cancel().catch(() => {});
    // The token is sent to this address with every piece, so it must be Google's upload address.
    let session;
    try {
      session = new URL(response.headers.get('location') ?? '');
    } catch {
      throw new GoogleError(200, 'noSession');
    }
    if (session.protocol !== 'https:' || session.hostname !== 'www.googleapis.com' || !session.pathname.startsWith('/upload/youtube/v3/videos')) {
      throw new GoogleError(200, 'strangeSession');
    }
    return session.href;
  }

  /** The answer that ends an upload: the video YouTube made. */
  async function finished(response) {
    const video = await response.json().catch(() => null);
    if (!VIDEO_ID.test(video?.id ?? '')) {
      throw new Error('YouTube took the file but did not name the video. Look in YouTube Studio before uploading it again.');
    }
    return {
      videoId: video.id,
      privacy: PRIVACIES.includes(video.status?.privacyStatus) ? video.status.privacyStatus : null,
      publishAt: typeof video.status?.publishAt === 'string' && !Number.isNaN(Date.parse(video.status.publishAt)) ? video.status.publishAt : null,
    };
  }

  const handle = await open(file, 'r');
  try {
    let session = await openSession();
    let offset = 0;
    // After a lost answer nothing more is sent until the session has said how far it got:
    // pieces must follow one another exactly, and the lost answer may have been the last one.
    let sure = true;
    let failures = 0;
    let restarted = false;
    const buffer = Buffer.alloc(Math.min(piece, size));
    onProgress(0, size);

    for (;;) {
      if (signal?.aborted) throw new Error(STOPPED);
      let response = null;
      try {
        if (sure) {
          const length = Math.min(piece, size - offset);
          let filled = 0;
          while (filled < length) {
            const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
            if (bytesRead === 0) throw new Error('The video file changed while it was being uploaded.');
            filled += bytesRead;
          }
          response = await google.ask(session, {
            method: 'PUT',
            headers: { ...google.bearer(await token()), 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${offset}-${offset + length - 1}/${size}` },
            body: buffer.subarray(0, length),
            signal,
          });
        } else {
          response = await google.ask(session, {
            method: 'PUT',
            headers: { ...google.bearer(await token()), 'Content-Range': `bytes */${size}` },
            signal,
          });
        }
      } catch (error) {
        // Only a lost connection is tried again; a stop, a refused sign-in or a changed file is not.
        if (!(error instanceof GoogleError) || error.reason !== 'network') throw error;
      }

      if (response?.status === 200 || response?.status === 201) {
        const video = await finished(response);
        onProgress(size, size);
        return video;
      }
      if (response?.status === 308) {
        await response.body?.cancel().catch(() => {});
        offset = received(response);
        sure = true;
        failures = 0;
        onProgress(offset, size);
        continue;
      }
      if (response?.status === 404 && !restarted) {
        // The session is gone at Google. Only then is a new one opened, from the first byte:
        // opening one after any other failure could leave the same video on the channel twice.
        await response.body?.cancel().catch(() => {});
        restarted = true;
        session = await openSession();
        offset = 0;
        sure = true;
        onProgress(0, size);
        continue;
      }
      if (response && !AGAIN.has(response.status)) throw await google.failure(response);
      await response?.body?.cancel().catch(() => {});

      failures += 1;
      if (failures > MAX_FAILURES) {
        throw new Error('The connection to YouTube kept breaking, so the upload was given up. Look in YouTube Studio before uploading it again.');
      }
      sure = false;
      await pause(Math.min(60_000, 1000 * 2 ** failures), signal);
    }
  } finally {
    await handle.close();
  }
}

/** Whether these bytes are a JPG picture small enough to be a thumbnail. */
export function isThumbnail(image) {
  return Buffer.isBuffer(image) && image.length > 100 && image.length <= MAX_THUMBNAIL_BYTES
    && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
}

/**
 * Give an uploaded video its thumbnail. YouTube refuses this for a channel that has not
 * been verified by phone; the caller reports that apart from the upload, which stands.
 *
 * @param {{ google: import('./google.js').Google, token: () => Promise<string>, videoId: string, image: Buffer, signal?: AbortSignal }} options
 */
export async function setThumbnail({ google, token, videoId, image, signal }) {
  if (!VIDEO_ID.test(videoId) || !isThumbnail(image)) throw new Error('This is not a thumbnail for a video.');
  const response = await google.ask(`${UPLOAD}/thumbnails/set?videoId=${videoId}&uploadType=media`, {
    method: 'POST',
    headers: { ...google.bearer(await token()), 'Content-Type': 'image/jpeg' },
    body: image,
    signal,
  });
  if (response.status !== 200) throw await google.failure(response);
  await response.body?.cancel().catch(() => {});
}
