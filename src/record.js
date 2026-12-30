// Recording a live stream as it happens (asked for on 2026-11-30: the owner wants each
// streamer's clip of a goal minutes after it, not hours after the stream has ended).
//
// A part of a live stream cannot be fetched: YouTube refuses a time range on a stream that is
// still going (see docs/decisions.md). What can be done is to take the stream from now on, as
// it plays, into a file, and cut the clips out of that file while it grows. So `fetch` keeps
// refusing a live stream, and this is its own, equally narrow door:
//
//   - a YouTube link to one video that is live right now,
//   - from a channel marked as agreed in the sources list, read from the stream's own data,
//   - at most MAX_RECORDINGS at once, each ending by itself: when the stream ends, after
//     MAX_RECORD_SECONDS, or when the disk is nearly full.
//
// A recording is not a job: it runs for hours beside the queue, so cuts and clips go on while
// it does. Its file is an MPEG transport stream, the one kind that can be read while it is
// still being written, in a folder of its own.
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { filePrefix, removeHiddenLeadIn, ytDlp } from './fetch.js';
import { videoLink } from './fetchLink.js';
import { startLiveRelay } from './liveRelay.js';
import { probe } from './probe.js';
import { isStopped, run, withStop } from './run.js';
import { agreedSourceOf } from './sources.js';

/** @typedef {import('./sources.js').Source} Source */

/** A recording ends by itself after this long, whatever the stream does. */
export const MAX_RECORD_SECONDS = 3 * 3600;
/**
 * How many streams are recorded at once, at most. Eight until 2026-12-09, when the owner, who had
 * tried ten the evening before, asked for 15, and 20 the day after, for two matches played at the
 * same time; 30 on 2026-12-13, for three matches, once each recording downloaded about what it
 * keeps (pickLiveStreams). Each is about 20 MB a minute, so 30 for two hours is about 72 GB of
 * disk, and each ffmpeg holds about 140 MB of memory (about 4 GB for 30, of the 7.7 GB WSL has on
 * the home PC). Thirty at once have not been tried: the "behind" mark on each recording shows
 * whether the internet line keeps up.
 */
export const MAX_RECORDINGS = 30;
// A recording is not started with less free disk than this, and one that is running is ended
// when less than STOP_FREE is left: 1080p came to about 21 MB a minute on 2026-11-30.
const START_FREE = 4_000_000_000;
const STOP_FREE = 1_500_000_000;
// A recording whose file has not grown for this long has lost its stream.
const STALLED = 120_000;
// A recording with the wrong picture is thrown away and started again this many times.
const MAX_RESTARTS = 3;
// A recording that ended while its stream is still live goes on in a new file, this many times
// for one stream. ffmpeg ends at once, and without complaint, when the connection drops for a
// second (measured on 2026-12-09), so over a two-hour match this happens more than once.
const MAX_RESUMES = 30;
// Three recordings in a row that each lasted less than this are not a dropped connection:
// something else is wrong, and the stream is given up.
const QUICK = 30_000;
// When YouTube cannot be asked whether the stream is still live (the connection is still down),
// it is asked again after these waits, in seconds, before the stream is given up.
const RETRY_WAITS = [5, 15, 30, 60, 60, 120, 120];
// A recording that goes on starts this many seconds of the stream back at most, to cover what
// was lost while nothing was recorded. How far the old file was behind its stream comes on top.
const MAX_BACK = 600;
// How far the times in a stream may jump ahead and still be kept as they are, in seconds. ffmpeg's
// own limit is 10: when only the picture jumps further than that (a streamer whose picture stops for
// a while and whose sound goes on), it closes the gap for the picture alone, and picture and sound
// are apart from there to the end of the file. That is what was seen on 2026-12-02 and 2026-12-10,
// and it was made again on 2026-12-22 with a generated stream (docs/decisions.md). A real break
// longer than this never gets here: the file would have stood still, and the recording was ended.
const KEEP_JUMPS = 600;
// A recording further behind its stream than SLOW_BEHIND seconds that has not caught up by
// SLOW_GAIN seconds within SLOW_FOR is started again from a fresh lookup, where its file ends
// (the owner's word on 2026-12-16, after Papillon's fell 20 minutes behind during a match). So
// many times for one stream at most.
const SLOW_BEHIND = 60;
const SLOW_GAIN = 10;
const SLOW_FOR = 120_000;
const MAX_SLOW = 6;
// Once a recording's file is this large, its picture is checked against the one that was asked for.
const CHECK_FROM = 500_000;

/**
 * @typedef {object} Recording
 * @property {string} id          the file's name without its ending; what the page names it by
 * @property {string} name        the file's name
 * @property {string} url         the stream's link, rebuilt from its checked id
 * @property {string} videoId
 * @property {string} channel     the channel's name in the sources list
 * @property {string} title
 * @property {number} startedAt   milliseconds
 * @property {number | null} endedAt
 * @property {'recording' | 'ended'} status
 * @property {string | null} why  'stream-ended', 'stopped', 'cap', 'disk', 'failed', 'slow', 'retrying', 'restarted', 'reconnected' or 'closed'
 * @property {number} bytes
 * @property {number} late        how many seconds before the stream's live end its file begins (0 in a note from before 2026-12-20)
 * @property {number | null} behind  while recording: how many seconds behind the stream it has fallen, as last measured
 */

// The channel's part is what `filePrefix` makes of its name: letters of any alphabet in lower case,
// digits and dashes. Until 2026-12-13 only a to z were taken, and "yummy_2 야미" was recorded into a
// file this check refused: the recording ran for hours unlisted, and could not be stopped or cut from.
// A letter is never a slash or a dot, so a name still cannot reach outside the folder.
const LETTER = String.raw`(?![\p{Lu}\p{Lt}])[\p{L}\p{N}]`;
const NAME = new RegExp(String.raw`^${LETTER}(?:${LETTER}|-){0,79}_[\w-]{11}_rec-\d{8}-\d{6}(?:_\d+)?$`, 'u');

/** Whether `id` is a recording's name without its ending, as this tool makes it. */
export const isRecordingId = (id) => typeof id === 'string' && NAME.test(id);

// Where YouTube serves a live stream's playlist from. Anywhere else is refused.
const MANIFEST_HOSTS = /^([a-z0-9-]+\.)+googlevideo\.com$/;

/**
 * Check a live stream's playlist address before ffmpeg is given it: it comes from outside.
 *
 * @param {unknown} address
 * @returns {string}
 */
export function checkLiveManifest(address) {
  let url;
  try {
    url = new URL(String(address));
  } catch {
    throw new Error('YouTube gave no live playlist for this stream.');
  }
  if (url.protocol !== 'https:' || !MANIFEST_HOSTS.test(url.hostname) || url.username || url.port) {
    throw new Error('YouTube gave a live playlist at an address this tool does not take video from.');
  }
  return url.href;
}

/**
 * Which picture and which sound to take from a live playlist, from ffprobe's list of its
 * streams: the largest picture up to 1080p (the one with the most data when two are as large)
 * and the sound of the same version of the stream.
 *
 * In YouTube's live playlists every version (240p, 1080p, 4K) carries its own copy of the sound,
 * and ffprobe labels that sound with the whole version's data rate. Until 2026-12-13 the sound
 * with the most data was taken, which is the one inside the largest version, and ffmpeg then
 * downloaded that whole version for its sound alone: on 2026-12-12 one recording took in 41
 * Mbit/s to save 1, nineteen filled the line together, and six fell 20 to 35 minutes behind the
 * stream. Taken from the picture's own version, nothing else is downloaded after the first look
 * (measured on a playlist served on this computer: docs/decisions.md). Only a playlist whose
 * picture's version has no sound of its own falls back to the fullest sound.
 *
 * @param {Array<{ index: number, codec_type: string, height?: number, tags?: Record<string, string> }>} streams
 * @returns {{ video: string, audio: string | null, height: number }}
 *   `video` and `audio` are what ffmpeg is told to take (`-map`); see below for why they are not places in the list
 */
export function pickLiveStreams(streams) {
  const rate = (stream) => Number(stream.tags?.variant_bitrate) || Number(stream.bit_rate) || 0;
  const pictures = (streams ?? []).filter((stream) => stream.codec_type === 'video' && Number(stream.height) > 0 && Number(stream.height) <= 1080);
  if (pictures.length === 0) throw new Error('This stream offers no picture this tool can record.');
  const video = pictures.reduce((best, one) => (one.height > best.height || (one.height === best.height && rate(one) > rate(best)) ? one : best));
  const sounds = (streams ?? []).filter((stream) => stream.codec_type === 'audio');
  const version = video.tags?.variant_bitrate;
  const own = /^\d+$/.test(version ?? '') ? sounds.find((sound) => sound.tags?.variant_bitrate === version) : undefined;
  const audio = own ?? (sounds.length === 0 ? null : sounds.reduce((best, one) => (rate(one) > rate(best) ? one : best)));
  // A stream is named to ffmpeg by the data rate its playlist states, not by its place in the
  // list: on 2026-11-30 the 1080p picture was third in ffprobe's list and a 240p one stood there
  // when ffmpeg read the same address a moment later, and 240p was recorded. A rate that is not
  // in ffmpeg's list matches nothing, and the recording fails instead of taking another picture.
  const named = (stream, kind) => (/^\d+$/.test(stream.tags?.variant_bitrate ?? '') ? `0:${kind}:m:variant_bitrate:${stream.tags.variant_bitrate}` : `0:${stream.index}`);
  return { video: named(video, 'v'), audio: audio ? named(audio, 'a') : null, height: video.height };
}

/**
 * Record a live playlist into `file` with ffmpeg, until the stream ends or `seconds` have been
 * recorded. Picture and sound are copied as they are.
 *
 * The picture and the sound are taken from the one playlist that names them both, as one
 * input, so their times stay together. Given as two inputs (which is how the downloader does
 * it) each starts from its own zero, and a sound that began one piece later than the picture
 * would stay that much out for the whole recording.
 *
 * @param {{ manifest: string, agent?: string, file: string, seconds: number, back?: number, onPicked?: (chosen: { height: number }) => void }} job
 *   `onPicked` is told the height of the picture that was asked for, so the recording can be checked against it,
 *   and how many seconds before the stream's end it begins (`late`);
 *   `back`: how many seconds before the stream's end to begin at, for a recording that goes on after a break
 *   (ffmpeg begins three pieces back by itself, and at the oldest piece there is when asked for more than there are)
 *
 * The stream is read through the relay (liveRelay.js), which has the next pieces ready before
 * ffmpeg asks for them. If the relay cannot read the stream, ffmpeg reads it from YouTube itself,
 * as it did until 2026-12-16: slower, but a recording all the same.
 */
export async function recordLive({ manifest, agent, file, seconds, back = 0, onPicked = () => {}, openRelay = startLiveRelay }) {
  const look = async (input) => pickLiveStreams(JSON.parse((await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', ...input], { timeout: 3 * 60 * 1000 })).stdout).streams);
  let relay = null;
  try {
    let input = null;
    let chosen;
    try {
      relay = await openRelay(manifest, { agent });
      input = relayInput(relay.url);
      chosen = await look(input);
    } catch (error) {
      await relay?.close();
      relay = null;
      if (isStopped()) throw error;
      input = liveInput(manifest, agent);
      chosen = await look(input);
    }
    relay?.begin();
    // A piece is a second or more, so without the relay to count them this many is at least that long.
    const start = back <= 3 ? { pieces: 0, seconds: 0 } : (relay?.back(back) ?? { pieces: Math.round(back), seconds: back });
    onPicked({ height: chosen.height, late: start.seconds });
    await run('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error', '-dts_delta_threshold', String(KEEP_JUMPS), ...(start.pieces > 3 ? ['-live_start_index', String(-start.pieces)] : []), ...input,
      '-map', chosen.video, ...(chosen.audio === null ? [] : ['-map', chosen.audio]),
      '-c', 'copy', '-t', String(seconds), '-f', 'mpegts', file,
    ]);
  } finally {
    await relay?.close();
  }
}

/** How ffprobe and ffmpeg are pointed at the relay: a plain address on this machine, and nothing else may be opened. */
export const relayInput = (url) => ['-protocol_whitelist', 'http,tcp', '-i', url];

/**
 * How ffprobe and ffmpeg are pointed at a live playlist on YouTube itself, when the relay cannot be used.
 *
 * Only https, so a playlist cannot point ffmpeg at a file on this computer.
 *
 * Answers are asked for compressed (2026-12-13). A stream set to YouTube's low latency is cut
 * into 1-second pieces and its playlist names the last hour of them, 4 to 5 MB of text, which
 * ffmpeg reads again for about every piece. Measured that evening on eight recordings: the four
 * with 1-second pieces took 29 to 55 Mbit/s each to save 1 to 2, the PC took in 211 Mbit/s in
 * all, and two of them fell 14 and 16 minutes behind and kept falling. Asked for gzip, YouTube
 * sent the same 5 MB playlist as 69 KB, and ffmpeg 4.4.2 read it unpacked and recorded 40 s of
 * one of those streams whole. The header goes with every request, the pieces' too, which YouTube
 * sends as they are.
 *
 * @param {string} manifest
 * @param {string} [agent]
 */
export function liveInput(manifest, agent) {
  return [
    '-protocol_whitelist', 'https,tls,tcp,crypto',
    ...(agent ? ['-user_agent', agent] : []),
    '-headers', 'Accept-Encoding: gzip\r\n',
    '-i', manifest,
  ];
}

/** Free bytes on the disk that holds `dir`, or null when it cannot be told. */
const diskFree = (dir) => statfs(dir).then((disk) => disk.bavail * disk.bsize, () => null);

const two = (n) => String(n).padStart(2, '0');
/** `20261130-174656`, in this computer's own time: when a recording began, for its file's name. */
const stamp = (at) => {
  const d = new Date(at);
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

/**
 * The recordings of one dashboard: starting, stopping, listing and removing them.
 *
 * @param {object} options
 * @param {string} options.dir                       the recordings folder
 * @param {() => Promise<Source[]>} options.sources   the saved sources list, read when it is needed
 * @param {import('./fetch.js').Downloader} [options.downloader]
 * @param {typeof recordLive} [options.record]       replaced in tests
 * @param {(dir: string) => Promise<number | null>} [options.freeSpace]   replaced in tests
 * @param {number} [options.every]                   how often the running recordings are looked at, in milliseconds
 * @param {number} [options.stalled]                 how long a file may stand still before its recording is taken as lost, in milliseconds
 * @param {number[]} [options.retryWaits]            the waits before YouTube is asked again about a stream that broke off, in seconds
 * @param {() => number} [options.now]               the clock, in milliseconds; replaced in tests, to make a PC that slept
 * @param {(file: string) => Promise<number>} [options.measure]   how many seconds of the stream a file holds; replaced in tests
 */
export function createRecorder({ dir, sources, downloader = ytDlp(), record = recordLive, freeSpace = diskFree, every = 30_000, stalled = STALLED, retryWaits = RETRY_WAITS, now = Date.now, measure = recordedSeconds }) {
  /** What is being recorded now: id -> its state and how to stop it. */
  const live = new Map();
  // One stream is asked about at a time, so twenty started together do not all ask YouTube at once.
  let asking = Promise.resolve();
  let watcher = null;
  // When the watch last looked at the recordings, to tell when the PC was asleep (see `watch`).
  let lookedAt = 0;
  // Set when the dashboard is closing: nothing is started again after that.
  let closing = false;
  const pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000).unref?.());
  /**
   * The recordings that broke off and are waiting to go on in a new file, by id: `url` is the
   * stream, `lost` where the old file ends (see `start`), `goesOn` what its row says once the new
   * recording runs, and `end(why)` ends the waiting.
   */
  const waiting = new Map();

  const fileOf = (id) => path.join(dir, `${id}.ts`);
  const noteOf = (id) => path.join(dir, `${id}.json`);
  // Written under another name first and then renamed, so the list never reads half a note, and one
  // after another, so two notes of one recording are never written at once.
  const note = (entry) => (entry.noted = (entry.noted ?? Promise.resolve()).then(() => writeNote(entry)));
  const writeNote = async (entry) => {
    const partial = `${noteOf(entry.id)}.writing`;
    try {
      await writeFile(partial, `${JSON.stringify(entry.facts, null, 2)}\n`);
      await rename(partial, noteOf(entry.id));
    } catch {
      await rm(partial, { force: true }).catch(() => {});
    }
  };
  /**
   * The facts of recordings that ended while this dashboard ran, by id. The list reads them
   * from here and not from the note: between a recording's end and its note being written the
   * note still says "recording", and the list would call it left behind by a closed dashboard
   * (seen on 2026-12-01, with the PC busy).
   */
  const ended = new Map();

  /** End a running recording for a reason of the tool's own. */
  function end(entry, why) {
    if (entry.why) return;
    entry.why = why;
    entry.stopper.abort();
  }

  /**
   * Whether most recordings are behind, which is the internet line and not one stream's
   * connection: starting one again would only download its missing part on top of the rest.
   */
  const lineIsFull = () => [...live.values()].filter((entry) => entry.behind > SLOW_BEHIND).length > Math.max(1, live.size / 2);

  /** Whether a recording is far behind its stream and has not been catching up for a while. */
  function isStuck(entry) {
    if (!(entry.behind > SLOW_BEHIND)) {
      entry.slow = null;
      return false;
    }
    if (!entry.slow || entry.behind <= entry.slow.behind - SLOW_GAIN) entry.slow = { at: now(), behind: entry.behind };
    return now() - entry.slow.at >= SLOW_FOR && entry.slows < MAX_SLOW;
  }

  async function watch() {
    // A watch that has not looked for longer than a file may stand still was frozen with everything
    // else: the PC was asleep (34 minutes on 2026-12-08, with eight streams recording). On waking,
    // every file has stood still that long, and without this each one would be ended at the first
    // look. But four of the eight that night went on by themselves and read the minutes they had
    // missed from YouTube, further back than a new recording goes (MAX_BACK). So each recording is
    // given `stalled` again from now to go on by itself. `grewAt` is left alone: one that does not go
    // on is started again as far back as before.
    const at = now();
    if (lookedAt && at - lookedAt > stalled) for (const entry of live.values()) entry.wokeAt = at;
    lookedAt = at;
    const full = lineIsFull();
    for (const entry of live.values()) {
      const size = await stat(fileOf(entry.id)).then((file) => file.size, () => 0);
      if (size > entry.size) {
        entry.size = size;
        entry.grewAt = now();
        // How far the recording has fallen behind the stream: the time it has been writing against
        // the stream it holds. A recording that cannot download as fast as the stream plays falls
        // further behind by the minute (Papillon on 2026-12-12: 19 minutes, and nothing on the page
        // said so), and the owner can then stop a less important one to give it room. Counted from
        // the recording's start: ffmpeg's few seconds of starting are about the few seconds of the
        // stream it begins with, and a recording that goes on further back only shows as on time.
        // The time is read when the file has been measured, not when the look began: the files are
        // measured one after another (ffprobe each), so with many recordings the look's own time was
        // older than the length it was compared with, and "behind" came out short (a test caught it
        // giving 0 for 480 on a busy PC, 2026-12-13).
        const held = await measure(fileOf(entry.id)).catch(() => null);
        if (held !== null) entry.behind = Math.max(0, Math.round(entry.late + (now() - entry.facts.startedAt) / 1000 - held));
        if (isStuck(entry) && !full) {
          end(entry, 'slow');
          continue;
        }
        // The picture that was asked for is the picture that is being recorded, or the recording
        // is thrown away and started again: a small picture must never pass for the stream.
        if (size >= CHECK_FROM && entry.height && !entry.checked) {
          entry.checked = true;
          const made = await probe(fileOf(entry.id)).catch(() => null);
          if (made && made.height !== entry.height) {
            end(entry, 'wrong-picture');
            continue;
          }
        }
      // Measured from when this look began, not from the clock now: a look that the PC fell
      // asleep in the middle of goes on after waking, and by the clock every file it has not
      // come to yet has stood still for the whole sleep. The next look sees the sleep and gives
      // them their time (found on 2026-12-10: the sleep test failed on a busy PC for this).
      } else if (at - Math.max(entry.grewAt, entry.wokeAt) > stalled) {
        end(entry, 'failed');
        continue;
      }
      const free = await freeSpace(dir);
      if (free !== null && free < STOP_FREE) end(entry, 'disk');
    }
  }

  /**
   * Start recording a live stream.
   *
   * @param {{ url: string, restarts?: number, resumes?: number, quick?: number, slows?: number, after?: string }} ask
   *   all but `url` are the recorder's own, for a recording that goes on after a break; `after` is
   *   the old recording's id
   * @returns {Promise<Recording>}
   */
  async function start({ url, restarts = 0, resumes = 0, quick = 0, slows = 0, after = '' }) {
    /** Where the file this one goes on from ends: `behind` seconds behind its stream at the moment `at`. */
    let lost = null;
    const checked = videoLink(url);
    if (checked.site !== 'youtube') throw new Error('Only a YouTube stream can be recorded.');
    const taken = () => {
      if ([...live.values()].some((entry) => entry.facts.videoId === checked.fileId)) throw new Error('This stream is already being recorded.');
      if (live.size >= MAX_RECORDINGS) throw new Error(`At most ${MAX_RECORDINGS} streams are recorded at once. Stop one first.`);
    };
    taken();
    if (!(await downloader.isInstalled())) throw new Error('The downloader is not installed. Run "npm run setup" to install it.');

    const turn = asking.then(() => downloader.liveStream(checked.url));
    asking = turn.catch(() => {});
    // A lookup that fails is the one thing worth trying again: the connection may still be down.
    const stream = await turn.catch((error) => {
      throw Object.assign(error, { lookup: true });
    });
    // The channel is read from the stream itself, so a link cannot claim to be someone else's.
    const source = agreedSourceOf(await sources(), stream);
    if (!source) {
      throw new Error(`This stream is from "${stream.channel}", which is not in your sources list. Only a channel that has agreed, and that you have added there, can be recorded.`);
    }
    if (stream.live === 'is_upcoming') throw new Error('This stream has not started yet. Record it once it is live.');
    if (stream.live !== 'is_live') {
      throw Object.assign(new Error('This stream is not live, so there is nothing to record. A finished stream\'s parts are fetched the ordinary way.'), { notLive: true });
    }
    const manifest = checkLiveManifest(stream.manifest);
    await mkdir(dir, { recursive: true });
    const free = await freeSpace(dir);
    if (free !== null && free < START_FREE) {
      throw new Error(`There is too little free disk space to record: at least ${(START_FREE / 1e9).toFixed(0)} GB is needed.`);
    }

    const startedAt = Date.now();
    const base = `${filePrefix(source.name)}_${checked.fileId}_rec-${stamp(startedAt)}`;
    const names = await readdir(dir);
    let id = base;
    for (let n = 2; names.includes(`${id}.ts`) || names.includes(`${id}.json`); n++) id = `${base}_${n}`;
    // Asked again, with no wait between here and the new recording being listed as running: another
    // request may have started the same stream, the dashboard may have begun to close, or Stop may
    // have been pressed, while the stream was looked up.
    taken();
    if (closing) throw new Error('The dashboard is closing.');
    // What this recording goes on from. Record pressed for a stream that is waiting to go on is
    // how it goes on, so that one is covered from the old file's end too.
    const before = after ? waiting.get(after) : [...waiting.values()].find((one) => one.url === checked.url);
    if (after && !before) throw new Error('This recording was stopped.');
    if (before) {
      lost = before.lost;
      before.end(before.goesOn);
    }
    const entry = {
      id, stopper: new AbortController(), why: null, size: 0, grewAt: now(), wokeAt: 0, restarts, resumes, quick, slows, lost, late: 0, slow: null, height: 0, checked: false,
      facts: { url: checked.url, videoId: checked.fileId, channel: source.name, title: String(stream.title ?? '').slice(0, 200), startedAt, late: 0, endedAt: null, status: 'recording', why: null },
    };
    live.set(id, entry);
    await note(entry);
    if (!watcher) {
      lookedAt = 0; // a watch that begins now has not been asleep
      watcher = setInterval(() => watch().catch(() => {}), every);
      watcher.unref?.();
    }

    // Kept in the note too: with the time it was started, it says which moment the file begins at,
    // which is how a goal marked in one recording is looked for in the others (src/marks/sums.js).
    const onPicked = ({ height, late = 0 }) => {
      entry.height = height;
      entry.late = late;
      entry.facts = { ...entry.facts, late };
      note(entry);
    };
    // Far enough back, in seconds, to reach the old file's end, and the half minute a new recording
    // takes to begin (measured: started 10 pieces back, it began 5 s after the old one's end). What
    // the two files both hold does no harm. Counted here, where the recording begins, and not when
    // the old one broke off: until 2026-12-22 it was, so every second spent waiting for YouTube's
    // answer, and every second the old file was behind, was a hole between the two.
    const back = lost ? Math.min(MAX_BACK, 30 + Math.ceil((now() - lost.at) / 1000)) + lost.behind : 0;
    withStop(entry.stopper.signal, () => record({ manifest, agent: stream.agent, file: fileOf(id), seconds: MAX_RECORD_SECONDS, back, onPicked }))
      // ffmpeg ended by itself and without complaint: the longest length was reached, the stream
      // ended, or the connection dropped. It ends the same way for the last two (measured on
      // 2026-12-09: a connection cut for a moment, and ffmpeg was gone a second later with nothing
      // wrong to report), so only asking YouTube tells them apart.
      .then(() => (Date.now() - startedAt >= (MAX_RECORD_SECONDS - 30) * 1000 ? 'cap' : 'ended'), () => 'failed')
      .then(async (how) => {
        const why = entry.why ?? how;
        // Ended by the owner, the limit, the disk or the closing dashboard: that is the end of it.
        // Anything else may be a break in a stream that is still live.
        const broke = why === 'ended' || why === 'failed' || why === 'wrong-picture' || why === 'slow';
        const lasted = Date.now() - startedAt;
        const again = {
          url: checked.url,
          restarts: entry.restarts + (why === 'wrong-picture' ? 1 : 0),
          resumes: entry.resumes + (why === 'wrong-picture' ? 0 : 1),
          quick: lasted < QUICK ? entry.quick + 1 : 0,
          slows: entry.slows + (why === 'slow' ? 1 : 0),
          after: id,
        };
        // Where this file ends. One that broke off before anything was seen in it ends where the
        // one before it did, and one that was never measured is as far behind as it began.
        const endsAt = why === 'wrong-picture' || (entry.size === 0 && entry.lost) ? entry.lost : { at: entry.grewAt, behind: entry.behind ?? Math.ceil(entry.late) };
        const allowed = broke && !closing && (why === 'wrong-picture' ? entry.restarts < MAX_RESTARTS : entry.resumes < MAX_RESUMES && again.quick < 3);
        const say = async (reason) => {
          entry.facts = { ...entry.facts, why: reason };
          waiting.delete(id);
          if (!ended.has(id)) return; // removed meanwhile: its note is not written again
          ended.set(id, entry.facts);
          await note(entry);
        };
        entry.facts = { ...entry.facts, endedAt: Date.now(), status: 'ended', why: broke ? (allowed && why !== 'wrong-picture' ? 'retrying' : 'failed') : why };
        ended.set(id, entry.facts);
        if (allowed) waiting.set(id, { url: checked.url, lost: endsAt, goesOn: why === 'slow' ? 'reconnected' : 'restarted', end: say });
        live.delete(id);
        if (live.size === 0 && watcher) {
          clearInterval(watcher);
          watcher = null;
        }
        await note(entry);
        if (why === 'wrong-picture') {
          // The tool's own file, begun a moment ago with the wrong picture: not kept, so no clip is ever cut from it.
          await rm(fileOf(id), { force: true });
          await rm(noteOf(id), { force: true });
          ended.delete(id);
        }
        if (!allowed) return;
        // The stream is asked about again. Still live: the recording goes on in a new file. Not
        // live: it simply ended with the stream. No answer: asked again after a wait, since the
        // connection that broke the recording may still be down. After a recording that ended at
        // once it is given a moment first: three of those in a row give the stream up, and without
        // the wait a connection that came and went for a few seconds used up all three.
        const first = again.quick === 0 || why === 'wrong-picture' ? 0 : (retryWaits[again.quick] ?? 0);
        for (const wait of [first, ...retryWaits]) {
          if (wait > 0) await pause(wait);
          if (closing || !waiting.has(id)) return; // stopped, or started by hand, while it waited
          const problem = await start(again).then(() => null, (error) => error);
          // Gone from the list of those waiting: it goes on (`start` said so), or it was stopped.
          if (problem === null || !waiting.has(id)) return;
          if (problem.lookup) continue;
          await say(problem.notLive ? 'stream-ended' : 'failed');
          return;
        }
        await say('failed');
      });
    return (await list()).find((one) => one.id === id);
  }

  /**
   * Stop a recording that is running, or one that broke off and is waiting to go on. What was
   * recorded is kept.
   *
   * @param {string} id
   * @returns {boolean} false when no such recording is running
   */
  function stop(id) {
    const entry = live.get(id);
    if (!entry && waiting.has(id)) {
      waiting.get(id).end('stopped').catch(() => {});
      return true;
    }
    if (!entry) return false;
    end(entry, 'stopped');
    return true;
  }

  /** Every recording in the folder, the newest first. */
  async function list() {
    const names = await readdir(dir).catch(() => []);
    const all = [];
    for (const name of names) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!isRecordingId(id)) continue;
      const file = await stat(fileOf(id)).catch(() => null);
      // Whether it runs here and what is known of it are read together, with no wait between
      // the two: read before the look at the file, a recording that ended during that look was
      // still "recording" in its facts and no longer running, and was called "closed".
      const running = live.has(id);
      // Seconds behind the stream, as the last look measured it; only for one that is recording.
      const behind = running ? (live.get(id).behind ?? null) : null;
      const facts = live.get(id)?.facts ?? ended.get(id) ?? await readFile(noteOf(id), 'utf8').then(JSON.parse).catch(() => null);
      if (!facts || typeof facts.videoId !== 'string') continue;
      // Marked as recording but not running here: the dashboard was closed while it ran.
      // The same for one that was waiting to go on.
      const closed = (facts.status === 'recording' && !running) || (facts.why === 'retrying' && !waiting.has(id));
      all.push({
        id, name: `${id}.ts`, url: String(facts.url ?? ''), videoId: facts.videoId, channel: String(facts.channel ?? ''), title: String(facts.title ?? ''),
        startedAt: Number(facts.startedAt) || 0, late: Number(facts.late) || 0, endedAt: closed ? (file ? Math.round(file.mtimeMs) : null) : (facts.endedAt ?? null),
        status: running ? 'recording' : 'ended', why: closed ? 'closed' : (facts.why ?? null), bytes: file?.size ?? 0, behind,
      });
    }
    return all.sort((a, b) => b.startedAt - a.startedAt);
  }

  /**
   * Remove a recording that is not running: its file and the note beside it.
   *
   * @param {string} id
   */
  async function remove(id) {
    if (!isRecordingId(id)) throw new Error('No such recording.');
    if (live.has(id)) throw new Error('This stream is still being recorded. Stop it first.');
    if (!(await stat(noteOf(id)).catch(() => null))) throw new Error('No such recording.');
    await rm(fileOf(id), { force: true });
    await rm(noteOf(id), { force: true });
    ended.delete(id);
  }

  /**
   * One recording that has a file, by its id, for marking a goal in it (src/marks/): what the
   * list says of it, where its file is, and whether it is still being recorded.
   *
   * @param {string} id
   * @returns {Promise<(Recording & { file: string, running: () => boolean }) | null>}
   */
  async function withFile(id) {
    if (!isRecordingId(id)) return null;
    const one = (await list()).find((entry) => entry.id === id && entry.bytes > 0);
    return one ? { ...one, file: fileOf(id), running: () => live.has(id) } : null;
  }

  /** End every running recording, when the dashboard is closing. Resolves once they have gone. */
  async function stopAll() {
    closing = true;
    for (const entry of live.values()) end(entry, 'closed');
    for (let waited = 0; live.size > 0 && waited < 6000; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return { start, stop, list, remove, withFile, stopAll, count: () => live.size };
}

/**
 * How long a recording is so far, in seconds. The file may still be growing.
 *
 * @param {string} file
 */
export async function recordedSeconds(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 60_000 });
  const seconds = Number(stdout.trim().split('\n')[0]);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('The recording could not be read yet.');
  return seconds;
}

// How far before the asked start a keyframe is looked for: live streams have one every 2 s.
const KEYFRAME_REACH = 10;

/**
 * Cut `start` to `end` (seconds into the recording) out of a recording, into an MP4. Picture
 * and sound are copied, never encoded again.
 *
 * A cut that copies can only begin on a keyframe, and from a transport stream ffmpeg begins on
 * the first one *after* the asked second: the sound then starts up to two seconds before the
 * picture (measured on 2026-11-30: asked for second 21, the first picture was second 22). So
 * the last keyframe at or before the start is found first and the cut is made from exactly
 * there, which gives a file whose picture and sound begin together, a little early.
 *
 * @param {{ file: string, start: number, end: number, out: string }} job
 * @returns {Promise<{ file: string, seconds: number, early: number }>}
 *   `early`: how many seconds before the asked start the file begins
 */
export async function cutRecording({ file, start, end, out }) {
  const { stdout: head } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'csv=p=0', file], { timeout: 60_000 });
  // A transport stream's own clock does not begin at zero; ffprobe's intervals are on that clock.
  const zero = Number(head.trim().split('\n')[0]) || 0;
  const from = Math.max(0, start - KEYFRAME_REACH);
  const { stdout } = await run('ffprobe', [
    // From the file's first packet when the reach goes back to it: asked to go to its very first instant, ffprobe gave nothing.
    '-v', 'error', '-select_streams', 'v:0', '-read_intervals', `${from > 0 ? (zero + from).toFixed(3) : ''}%+${(start - from + 0.5).toFixed(3)}`,
    '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', file,
  ], { timeout: 60_000 });
  const keyframes = stdout.split('\n').map((line) => line.split(',')).filter(([time, flags]) => flags?.includes('K') && Number.isFinite(Number(time)))
    .map(([time]) => Number(time) - zero);
  // The last keyframe that is not after the start; with none in reach, the cut begins where ffmpeg puts it.
  // (A picture's time is a frame or two after the sound's zero, so a keyframe "at" the start is a little past it.)
  const at = keyframes.filter((time) => time <= start + 0.05).at(-1) ?? null;
  const begin = at === null ? start : Math.max(0, at - 0.005);
  const partial = `${out}.part`;
  try {
    await run('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      // Before the input, as everywhere; the length is given again on the output, because on the
      // input it let through up to a keyframe's worth more (8.5 s for 7 asked).
      '-ss', begin.toFixed(3), '-t', (end - begin + 2).toFixed(3), '-i', file,
      '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-t', (end - begin).toFixed(3), '-movflags', '+faststart', '-f', 'mp4', partial,
    ], { timeout: 10 * 60 * 1000 });
    await rename(partial, out);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  // Nothing should be hidden at the start of a cut made on a keyframe; if something is, it is put right as for a fetch.
  const hidden = await removeHiddenLeadIn(out).catch(async () => {
    await rm(out, { force: true });
    throw new Error('The clip could not be prepared, so it was not kept. Try again.');
  });
  const made = await probe(out);
  return { file: out, seconds: made.duration, early: Math.max(0, start - begin) + hidden };
}
