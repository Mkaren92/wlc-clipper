// The profile pictures of the channels in the sources list, shown beside a
// streamer's name when they are credited.
//
//   data/source-pictures/<source id>.png
//
// This is the second and last thing the tool takes from outside (the first is
// `fetch`, in fetch.js), and it is as narrow: only the picture of a channel
// that is in the owner's saved list, and only after the channel YouTube (or,
// since 2026-11-23, Twitch) reports for that address is checked to be the one
// in the list. Whatever
// comes back is decoded and drawn again, so nothing but a plain round PNG the
// tool made itself is ever kept.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inTurn, LIST_CHANGED, readList, writeList } from './listFile.js';
import { run } from './run.js';
import { ADDRESS_FORMS, agreedSourceOf, changeSources, channelKey, readSources } from './sources.js';

/** @typedef {import('./sources.js').Source} Source */

/** Side of the stored picture in pixels. It is drawn much smaller. */
export const PICTURE_PIXELS = 256;
// Where YouTube and Twitch serve channel pictures from. An address anywhere else is refused.
// Twitch's was seen on 2026-11-23.
const PICTURE_HOSTS = new Set(['yt3.googleusercontent.com', 'yt3.ggpht.com', 'static-cdn.jtvnw.net']);
const MAX_BYTES = 5_000_000;

const pictureDir = (dataDir) => path.join(path.resolve(dataDir), 'source-pictures');
/** Where a channel's picture is kept. */
export const pictureFile = (dataDir, sourceId) => path.join(pictureDir(dataDir), `${sourceId}.png`);

/** The plain address of the channel a source names, rebuilt from its handle, id or Twitch login. */
export function channelAddress(source) {
  const key = channelKey(source.url);
  if (!key) throw new Error(`"${source.name}" has no channel address that can be used.`);
  if ('twitch' in key) return `https://www.twitch.tv/${key.twitch}`;
  return `https://www.youtube.com/${'handle' in key ? key.handle : `channel/${key.channelId}`}`;
}

/** The site a channel is on, by name, for messages. */
const siteName = (channel) => (channel?.site === 'twitch' ? 'Twitch' : 'YouTube');

/** Check a picture's address before anything is asked of it. It comes from outside, so it is not trusted. */
export function checkPictureUrl(address, site = 'YouTube') {
  let url;
  try {
    url = new URL(String(address));
  } catch {
    throw new Error(`${site} gave no picture for this channel.`);
  }
  if (url.protocol !== 'https:' || !PICTURE_HOSTS.has(url.hostname) || url.username || url.port) {
    throw new Error('The picture is not at an address this tool takes pictures from.');
  }
  return url.href;
}

/**
 * Get a picture's bytes. Nothing is sent but the request itself, and it is
 * not followed anywhere else.
 *
 * @param {string} address   already checked by checkPictureUrl
 * @returns {Promise<Buffer>}
 */
export async function downloadPicture(address) {
  const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new Error('The picture could not be reached. Try again.');
  });
  if (!response.ok) throw new Error('The picture could not be fetched. Try again.');
  if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('The picture is too large to keep.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw new Error('The picture is too large to keep, or empty.');
  return bytes;
}

/**
 * Fetch one channel's picture and keep it as a round PNG.
 *
 * @param {object} options
 * @param {Source} options.source
 * @param {string} options.dataDir
 * @param {import('./fetch.js').Downloader} options.downloader
 * @param {(address: string) => Promise<Buffer>} [options.download]   replaced in tests
 * @param {Awaited<ReturnType<import('./fetch.js').Downloader['channel']>>} [options.channel]
 *   what YouTube said about the channel, when it has just been asked
 * @returns {Promise<string>} the file written
 */
export async function fetchPicture({ source, dataDir, downloader, download = downloadPicture, channel: known }) {
  if (source.status !== 'agreed') throw new Error(`"${source.name}" is not a channel that has agreed.`);
  const channel = known ?? await downloader.channel(channelAddress(source));
  // The same test as fetching a video: the channel YouTube reports must be the one in the list.
  if (!agreedSourceOf([source], channel)) throw new Error(`The address of "${source.name}" leads to another channel, "${channel.name}". Check it.`);
  // The same answer says how many subscribers the channel has; that is kept even if the picture cannot be had.
  await saveSubscribers(dataDir, source.id, channel.subscribers);
  const bytes = await download(checkPictureUrl(channel.pictureUrl, siteName(channel)));

  const dir = pictureDir(dataDir);
  await mkdir(dir, { recursive: true });
  const raw = path.join(dir, `.${source.id}.fetched`);
  const partial = path.join(dir, `.${source.id}.partial.png`);
  const size = PICTURE_PIXELS;
  const half = size / 2;
  try {
    await writeFile(raw, bytes);
    // Decoded, cropped to a square, and drawn again as a disc with a soft edge.
    // Only this picture is kept; the bytes that came from outside are thrown away.
    const disc = `a='255*clip(${half}-hypot(X-${half - 0.5},Y-${half - 0.5}),0,1)'`;
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-frames:v', '1',
      '-vf', `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':${disc}`,
      '-f', 'image2', '-c:v', 'png', partial,
    ]).catch(() => {
      throw new Error(`What ${siteName(channel)} sent for "${source.name}" is not a picture that can be read.`);
    });
    await rename(partial, pictureFile(dataDir, source.id));
  } finally {
    await rm(raw, { force: true });
    await rm(partial, { force: true });
  }
  return pictureFile(dataDir, source.id);
}

/** A channel's name as YouTube gives it, made fit for the list: one line, no control characters, at most 80 long. */
const tidyName = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
const sameChannel = (a, b) => JSON.stringify(channelKey(a)) === JSON.stringify(channelKey(b));

/**
 * Fill a channel in from its address alone: ask YouTube about the channel,
 * take its name when none was typed, put it in the saved list, and fetch its
 * picture. A name the owner typed is kept: credits and the names of fetched
 * files are matched on it.
 *
 * Pressing this is the owner adding the channel, so it is saved as agreed,
 * like every channel added on the page.
 *
 * @param {object} options
 * @param {{ id: string, url: string, name?: string, clubs?: string[] }} options.source   the row as typed
 * @returns {Promise<{ source: Source, named: boolean, picture: boolean, pictureError: string, subscribers: number | null }>}
 *   `named` says the name came from YouTube; `subscribers` is the count it gave (followers on Twitch), null when it gave none
 */
export async function syncSource({ source, dataDir, downloader, download }) {
  const typed = { id: String(source?.id ?? ''), url: String(source?.url ?? '').trim(), name: String(source?.name ?? '').trim() };
  // The clubs chosen on a row that is not saved yet come along, so syncing it does not lose them.
  // On a saved row a club is saved the moment it is chosen, so there the saved ones are the ones to keep.
  const clubs = Array.isArray(source?.clubs) ? source.clubs : [];
  if (!channelKey(typed.url)) throw new Error(`Give the channel address first: ${ADDRESS_FORMS}`);
  const refuseTwin = (list) => {
    const twin = list.find((other) => other.id !== typed.id && sameChannel(other.url, typed.url));
    if (twin) throw new Error(`This channel is already in your list, as "${twin.name}".`);
  };
  const saved = await readSources(dataDir);
  refuseTwin(saved);
  const wasSaved = saved.some((other) => other.id === typed.id);

  const channel = await downloader.channel(channelAddress({ name: typed.name || 'This channel', url: typed.url }));
  if (!agreedSourceOf([{ ...typed, name: typed.name || 'x', status: 'agreed', note: '' }], channel)) {
    throw new Error(`That address leads to another channel, "${tidyName(channel.name)}". Check it.`);
  }
  const name = typed.name || tidyName(channel.name);
  if (!name) throw new Error(`${siteName(channel)} gave no name for this channel. Type one.`);

  // The list is read again here: YouTube takes seconds to answer, and until 2026-12-22 the list read
  // before was written back, which undid every club, star and removal saved in those seconds.
  // The whole list is checked, the id included, before anything is written.
  const sources = await changeSources(dataDir, (list) => {
    refuseTwin(list);
    const now = list.find((other) => other.id === typed.id);
    if (!now && wasSaved) throw new Error(`"${name}" was removed from your list while it was looked up, so it was not added again.`);
    // The clubs and the favourite mark are saved the moment they are made, so the saved ones are kept.
    const entry = { id: typed.id, name, url: typed.url, status: 'agreed', note: now?.note ?? '', clubs: now?.clubs ?? clubs, favourite: now?.favourite ?? false };
    return now ? list.map((other) => (other === now ? entry : other)) : [...list, entry];
  });
  const kept = sources.find((other) => other.id === typed.id);

  // The channel is in the list now even if its picture cannot be had.
  let pictureError = '';
  await fetchPicture({ source: kept, dataDir, downloader, download, channel }).catch((error) => {
    pictureError = error.message;
  });
  return { source: kept, named: !typed.name, picture: !pictureError, pictureError, subscribers: isCount(channel.subscribers) ? channel.subscribers : null };
}

/**
 * Fetch the picture of every channel in the list, one after another.
 *
 * @returns {Promise<{ fetched: string[], failed: { name: string, error: string }[], uncounted: string[] }>} by
 *   channel name; `uncounted` are those that came without a subscriber count, so the page can say so
 */
export async function fetchPictures({ sources, dataDir, downloader, download, onStep = () => {} }) {
  const fetched = [];
  const failed = [];
  const uncounted = [];
  for (const [index, source] of sources.filter((known) => known.status === 'agreed').entries()) {
    onStep('pictures', { done: index, name: source.name });
    try {
      const channel = await downloader.channel(channelAddress(source));
      if (!isCount(channel.subscribers)) uncounted.push(source.name);
      await fetchPicture({ source, dataDir, downloader, download, channel });
      fetched.push(source.name);
    } catch (error) {
      failed.push({ name: source.name, error: error.message });
    }
  }
  return { fetched, failed, uncounted };
}

/** Which channels have a picture, with a number that changes when the picture does. */
export async function listPictures(dataDir, sources) {
  const found = {};
  for (const source of sources) {
    const info = await stat(pictureFile(dataDir, source.id)).catch(() => null);
    if (info?.isFile()) found[source.id] = Math.round(info.mtimeMs);
  }
  return found;
}

/** Remove pictures, and subscriber counts, of channels that are no longer in the list. */
export async function removeOtherPictures(dataDir, sources) {
  const kept = new Set(sources.map((source) => `${source.id}.png`));
  for (const name of await readdir(pictureDir(dataDir)).catch(() => [])) {
    if (!kept.has(name)) await rm(path.join(pictureDir(dataDir), name), { force: true });
  }
  const ids = new Set(sources.map((source) => source.id));
  await inTurn(countsFile(dataDir), async () => {
    const counts = await readCounts(dataDir);
    if (Object.keys(counts).some((id) => !ids.has(id))) await writeCounts(dataDir, Object.fromEntries(Object.entries(counts).filter(([id]) => ids.has(id))));
  });
}

// --- Subscriber counts -----------------------------------------------------------
//
//   data/source-subscribers.json    { "<source id>": { "count": 18000, "checked": "2026-11-20T15:04:05.000Z" } }
//
// A number YouTube gives with the picture, and when it was read. It is kept
// apart from the sources list, which is the owner's own record.

const countsFile = (dataDir) => path.join(path.resolve(dataDir), 'source-subscribers.json');
const isCount = (value) => Number.isInteger(value) && value >= 0 && value <= 100_000_000_000;

/** Every count on file, with anything that is not a count left out. */
async function readCounts(dataDir) {
  try {
    const data = JSON.parse(await readFile(countsFile(dataDir), 'utf8'));
    return Object.fromEntries(Object.entries(data).filter(([, one]) => isCount(one?.count) && typeof one?.checked === 'string'));
  } catch {
    return {};
  }
}

/** Write the counts. Only inside a turn on them (`inTurn`). */
const writeCounts = (dataDir, counts) => writeList(countsFile(dataDir), `${JSON.stringify(counts, null, 2)}\n`);

/**
 * Put a whole set of subscriber counts in place of the saved one, as a sync does. Anything that is not a count is left out.
 *
 * @param {string} dataDir
 * @param {unknown} counts
 * @param {{ still?: (text: string | null) => boolean }} [options]   as for `saveSources` in sources.js
 */
export async function replaceSubscribers(dataDir, counts, { still } = {}) {
  const kept = Object.fromEntries(Object.entries(counts ?? {}).filter(([id, one]) => /^[a-z0-9][a-z0-9-]{0,79}$/.test(id) && isCount(one?.count) && typeof one?.checked === 'string'));
  await inTurn(countsFile(dataDir), async () => {
    if (still && !still(await readList(countsFile(dataDir)))) throw new Error(LIST_CHANGED);
    await writeCounts(dataDir, kept);
  });
}

/** Keep a channel's subscriber count with the time it was read. Anything that is not a count is ignored. */
async function saveSubscribers(dataDir, sourceId, count) {
  if (!isCount(count)) return;
  await inTurn(countsFile(dataDir), async () => writeCounts(dataDir, { ...(await readCounts(dataDir)), [sourceId]: { count, checked: new Date().toISOString() } }));
}

/**
 * The subscriber counts of the channels in the list, by source id.
 *
 * @returns {Promise<Record<string, { count: number, checked: string }>>}
 */
export async function listSubscribers(dataDir, sources) {
  const counts = await readCounts(dataDir);
  return Object.fromEntries(sources.filter((source) => counts[source.id]).map((source) => [source.id, counts[source.id]]));
}

/**
 * Pictures for the credits of a compilation, by the channel's name in lower
 * case. A credit gets a picture only when it is spelled like the name.
 *
 * @returns {Promise<Record<string, string>>} name to file
 */
export async function creditPictures(dataDir, sources) {
  const pictures = {};
  for (const source of sources.filter((known) => known.status === 'agreed')) {
    const file = pictureFile(dataDir, source.id);
    if (await stat(file).then((info) => info.isFile(), () => false)) pictures[source.name.toLowerCase()] = file;
  }
  return pictures;
}
