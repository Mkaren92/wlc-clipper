// A small web server on this machine that ffmpeg reads a live YouTube stream through, so that
// a recording keeps up with its stream.
//
// A live stream is a playlist of short pieces that is read again and again. ffmpeg does all of
// it one request at a time, on a new connection for nearly every one: the playlist, a piece, the
// playlist, a piece. A stream set to YouTube's low latency has a piece for every second, so two
// slow answers in a second are enough to fall behind, and there is no slack to catch up with: on
// 2026-12-16 Papillon's recording fell 20 minutes behind on an idle line. Measured on that stream
// the same night: 1.55 times as fast as it plays through ffmpeg alone, 29.6 times with the
// connections kept open and six pieces asked for at once.
//
// So the relay reads the playlist itself, in the background, and has the next few pieces ready
// before ffmpeg asks for them. A dropped connection is asked again here, and ffmpeg, which would
// have ended within a second, never notices a short one.
//
// It listens on 127.0.0.1 only, on a port chosen by the system, for the length of one recording.
// ffmpeg is given addresses made here; only https addresses on googlevideo.com are asked for.
import http from 'node:http';
import { checkStreamUrl } from './rangeRelay.js';

// Pieces made ready ahead of ffmpeg: about this many seconds of the stream, and never more pieces than this.
const AHEAD_SECONDS = 12;
const MAX_AHEAD = 8;
// Every version of the stream is opened once and then left; only one that is read on is fetched ahead.
const READ_ON = 3;
const TIMEOUT = 15_000;
// A piece is asked for this many times, with growing waits, before it is given up.
const PIECE_ATTEMPTS = 6;
// So many failed looks at the playlist in a row, and the stream is taken as gone: ffmpeg is told,
// ends, and the recorder asks YouTube whether the stream is still live. Counted in looks and not
// in time, so a PC that slept does not give a stream up on waking.
const PLAYLIST_FAILURES = 10;
// A playlist nobody has asked for in this long is not read any more.
const IDLE = 15_000;
// Pieces kept in the playlist behind the one ffmpeg is at.
const BEHIND = 5;

/**
 * Read a playlist of pieces. Only what ffmpeg needs is taken from it.
 *
 * An hour of 1-second pieces is 5 MB, looked at every two seconds for each recording, in the
 * dashboard's own process. So the pieces before `from` are only counted, not read.
 *
 * @param {Buffer} bytes
 * @param {number} [from]   the first piece wanted, by its number in the stream
 * @returns {{ target: number, first: number, ended: boolean, pieces: Array<{ seconds: number, url: string, jump: boolean }> }}
 */
export function readPieces(bytes, from = 0) {
  const found = { target: 1, first: 0, ended: false, pieces: [] };
  if (bytes.toString('latin1', 0, 7) !== '#EXTM3U') throw new Error('YouTube gave no live playlist for this stream.');
  let start = bytes.indexOf('#EXTINF:');
  const head = bytes.toString('utf8', 0, start < 0 ? bytes.length : start);
  let skipped = 0;
  for (const first = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(head)?.[1] ?? 0); start >= 0 && first + skipped < from;) {
    const next = bytes.indexOf('#EXTINF:', start + 8);
    if (next < 0) break; // the newest piece is always kept
    start = next;
    skipped++;
  }
  const text = start < 0 ? head : head + bytes.toString('utf8', start);
  let seconds = 0;
  let jump = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) seconds = Number.parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) found.target = Number(line.slice(22)) || 1;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) found.first = Number(line.slice(22)) || 0;
    else if (line === '#EXT-X-DISCONTINUITY') jump = true;
    else if (line === '#EXT-X-ENDLIST') found.ended = true;
    // Neither is used by YouTube's live streams. Left out silently, the recording could not be played.
    else if (line.startsWith('#EXT-X-MAP') || (line.startsWith('#EXT-X-KEY') && !line.includes('METHOD=NONE'))) throw new Error('This live playlist is of a kind the relay does not read.');
    else if (line && !line.startsWith('#')) {
      found.pieces.push({ seconds, url: line, jump });
      jump = false;
    }
  }
  found.first += skipped;
  return found;
}

/**
 * Start the relay for one live stream.
 *
 * @param {string} manifest   the address of the stream's master playlist
 * @param {object} [options]
 * @param {string} [options.agent]   the name the downloader asked YouTube under
 * @param {typeof fetch} [options.fetchImpl]   replaced in tests
 * @param {number} [options.wait]   milliseconds before something that failed is asked for again (it grows); short in tests
 * @param {number} [options.look]   the shortest time between two looks at a playlist, in milliseconds
 */
export async function startLiveRelay(manifest, { agent, fetchImpl = fetch, wait = 400, look = 2000 } = {}) {
  const closing = new AbortController();
  const headers = agent ? { 'user-agent': agent } : {};
  const pause = (ms) => new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      closing.signal.removeEventListener('abort', done);
      resolve();
    }
    closing.signal.addEventListener('abort', done);
  });

  /** One address, whole. A redirect is followed only to another of YouTube's video hosts. */
  async function ask(address) {
    let url = checkStreamUrl(address);
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.any([closing.signal, AbortSignal.timeout(TIMEOUT)]) });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        url = checkStreamUrl(new URL(response.headers.get('location') ?? '', url).href);
        continue;
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`YouTube answered ${response.status}.`);
      }
      return Buffer.from(await response.arrayBuffer());
    }
    throw new Error('YouTube redirected too many times.');
  }

  // The versions of the stream, in the master playlist's order. Their addresses are replaced by ones made here.
  const versions = [];
  const version = (address) => {
    const url = checkStreamUrl(new URL(address, manifest).href);
    versions.push({ url, list: null, failures: 0, askedAt: 0, looking: null, at: null, taken: 0, ready: new Map() });
    return `/${versions.length - 1}.m3u8`;
  };
  const master = (await ask(manifest)).toString('utf8');
  if (!master.includes('#EXT-X-STREAM-INF')) throw new Error('YouTube gave no live playlist for this stream.');
  const rewritten = master.split('\n').map((raw) => {
    const line = raw.trim();
    if (!line) return '';
    if (!line.startsWith('#')) return version(line);
    return line.replace(/URI="([^"]*)"/g, (_, address) => `URI="${version(address)}"`);
  }).join('\n');

  let begun = false;
  const pieceAt = (one, number) => one.list?.pieces[number - one.list.first];

  /** Look at a version's playlist now. */
  async function read(one) {
    const bytes = await ask(one.url);
    // What ffmpeg has behind it is left out, once it is recording.
    one.list = readPieces(bytes, begun && one.at !== null ? one.at - BEHIND : 0);
    one.failures = 0;
    prepare(one);
  }

  /** Keep a version's playlist fresh for as long as ffmpeg goes on asking for it. */
  function keepLooking(one) {
    one.looking ??= (async () => {
      while (!closing.signal.aborted && !one.list.ended && Date.now() - one.askedAt < IDLE && one.failures < PLAYLIST_FAILURES) {
        await pause(one.failures > 0 ? Math.min(wait * 2 ** one.failures, 5000) : Math.max(look, (one.list.pieces.at(-1)?.seconds ?? 1) * 500));
        if (closing.signal.aborted) return;
        await read(one).catch(() => one.failures++);
      }
    })().finally(() => {
      one.looking = null;
    });
  }

  /** A piece, asked for again when it fails, at the address the newest playlist gives it. */
  function piece(one, number) {
    let pending = one.ready.get(number);
    if (pending) return pending;
    pending = (async () => {
      for (let attempt = 1; ; attempt++) {
        const here = pieceAt(one, number);
        if (!here) throw new Error('That piece is no longer in the stream.');
        try {
          return await ask(new URL(here.url, one.url).href);
        } catch (error) {
          if (closing.signal.aborted || attempt >= PIECE_ATTEMPTS) throw error;
          await pause(Math.min(wait * 2 ** (attempt - 1), 5000));
        }
      }
    })();
    pending.catch(() => one.ready.delete(number)); // asked for anew if ffmpeg comes for it
    one.ready.set(number, pending);
    return pending;
  }

  /** Ask for the pieces after the one ffmpeg is at, and let go of those before it. */
  function prepare(one) {
    if (one.at === null || one.taken < READ_ON) return;
    const ahead = Math.min(MAX_AHEAD, Math.max(2, Math.ceil(AHEAD_SECONDS / (pieceAt(one, one.at)?.seconds || 1))));
    for (let number = one.at + 1; number <= one.at + ahead && pieceAt(one, number); number++) piece(one, number);
    for (const number of one.ready.keys()) if (number < one.at) one.ready.delete(number);
  }

  async function serve(req, res) {
    const path = req.url ?? '';
    const playlist = (text) => res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(text) }).end(text);
    if (req.method !== 'GET') return res.writeHead(404).end();
    if (path === '/live.m3u8') return playlist(rewritten);
    const [, place, number] = /^\/(\d+)(?:\/(\d+)\.ts|\.m3u8)$/.exec(path) ?? [];
    const one = place === undefined ? undefined : versions[Number(place)];
    if (!one) return res.writeHead(404).end();

    if (number === undefined) {
      one.askedAt = Date.now();
      if (!one.list) await read(one);
      if (one.failures >= PLAYLIST_FAILURES) return res.writeHead(502).end();
      if (!one.list.ended) keepLooking(one);
      const { target, first, ended, pieces } = one.list;
      return playlist([
        '#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${target}`, `#EXT-X-MEDIA-SEQUENCE:${first}`,
        ...pieces.map((each, i) => `${each.jump ? '#EXT-X-DISCONTINUITY\n' : ''}#EXTINF:${each.seconds},\n/${place}/${first + i}.ts`),
        ...(ended ? ['#EXT-X-ENDLIST'] : []), '',
      ].join('\n'));
    }

    const wanted = Number(number);
    one.askedAt = Date.now();
    one.at = wanted;
    one.taken++;
    const body = piece(one, wanted);
    prepare(one);
    const bytes = await body;
    res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': bytes.length }).end(bytes);
  }

  const server = http.createServer((req, res) => {
    serve(req, res).catch(() => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
  });
  server.keepAliveTimeout = 60_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  return {
    url: `http://127.0.0.1:${port}/live.m3u8`,
    /** Forget how far the stream was read: after ffprobe has looked at it, and before ffmpeg begins. */
    begin() {
      begun = true;
      for (const one of versions) Object.assign(one, { at: null, taken: 0, ready: new Map() });
    },
    /**
     * Where to begin to have the last `seconds` of the stream, as a number of pieces before its
     * end, and how many seconds that really is: no further back than the playlist goes.
     *
     * @param {number} seconds
     * @returns {{ pieces: number, seconds: number }}
     */
    back(seconds) {
      const list = versions.find((one) => one.list)?.list;
      let held = 0;
      let count = 0;
      while (list && count < list.pieces.length && held < seconds) held += list.pieces[list.pieces.length - 1 - count++].seconds;
      return { pieces: count, seconds: held };
    },
    close: () => new Promise((resolve) => {
      closing.abort();
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
