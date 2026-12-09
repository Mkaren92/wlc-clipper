// Clips at a match time (asked for on 2026-11-29): the owner gives the streams that watched a
// match and the exact time of each action on the match clock (a goal, a penalty, a red card),
// and every stream gives one short part around each action. The moment is found by reading the
// match timer the streamer shows on screen, which runs in step with what the streamer sees, so
// it also finds the streamer who goes quiet at a goal.
//
// How a moment is found:
//   1. Small pieces of the stream are fetched until one shows a running timer ("probes"). A
//      timer that runs shows `stream second - offset` at every moment, so one reading gives the
//      whole half. Each half has its own offset: the timer starts the second half at 45:00,
//      however long the first half and the break were.
//   2. The part is downloaded where the offset says the action is.
//   3. The timer is read again inside the downloaded part. If it does not show the action's time
//      where it should (a streamer's timer lost 31 s late in a half on 2026-11-29), the part is
//      fetched once more, corrected.
//
// Every piece and every part goes through fetchVideo, so the rules of `fetch` hold for each:
// a channel in the sources list, a finished stream, a file named by the tool.
//
// A stream that is being recorded, or was (record.js, 2026-11-30), is not asked for at all: its
// pieces and parts are cut out of the recording on this computer, by the same steps. Seconds
// are then seconds into the recording, and a part whose last second is not recorded yet waits.
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchVideo, filePrefix, ytDlp } from '../fetch.js';
import { fileLabel, videoLink } from '../fetchLink.js';
import { cutRecording, recordedSeconds } from '../record.js';
import { isStopped } from '../run.js';
import { agreedSourceOf } from '../sources.js';
import { agreedOffset, formatMatchTime, HALF_TIME, halfProblem, MAX_MATCH_SECONDS, MAX_TIMER_ACTIONS, MAX_TIMER_STREAMS, SURELY_SECOND, TIMER_AFTER, TIMER_BEFORE } from './matchTime.js';
import { timerReader } from './read.js';

/** @typedef {import('../sources.js').Source} Source */
/** @typedef {{ time: number, half: 'first' | 'second', label?: string, own?: Record<string, number>, matchTime?: number }} Action   `time` in seconds on the match clock; `own`: a stream's own time for it, by the stream's link */

// A probe is this many seconds of the stream: one look a second, and three must agree.
const PROBE_SECONDS = 5;
// Where a running timer is looked for first, as parts of the stream's length. A match fills more
// than half of a watchalong, so the middle is tried first and the edges last.
const FIRST_LOOKS = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9];
// From the end of one half's 45 minutes to the start of the next, with what was added: about
// 17 minutes. Only a first guess; the timer found there says what it really is.
const USUAL_BREAK = 17 * 60;
// Probes of one stream, at most. Each is a small download; a stream usually needs three or four.
const MAX_PROBES = 24;
// The downloaded part is read for this many seconds, from a few seconds before the action.
const CHECK_SECONDS = 12;
const CHECK_LEAD = 4;
// A timer changes once a second and nobody says when in the second, so within this it is right.
const CLOSE_ENOUGH = 1.5;
// In a recording that is still running the match is at its end, so the timer is looked for there
// first: this many seconds back from what is recorded, then at parts of its length.
const RECORDING_LOOKS = [8, 60, 180, 420, 900];
// How long a part waits for its last second to be recorded, beyond the seconds still missing.
const WAIT_FOR_RECORDING = 120;
const WAIT_STEP = 2000;

/**
 * Check a request before any stream is asked about: the links, the actions and the seconds.
 * The Download page runs the same link check while the owner types.
 *
 * @param {{ urls: unknown, actions: unknown, before?: unknown, after?: unknown }} request
 * @returns {{ links: { url: string, id: string, site: string }[], actions: Action[], before: number, after: number }}
 */
export function checkTimerRequest({ urls, actions, before = TIMER_BEFORE, after = TIMER_AFTER }) {
  if (!Array.isArray(urls) || urls.length === 0) throw new Error('Give at least one stream.');
  if (urls.length > MAX_TIMER_STREAMS) throw new Error(`At most ${MAX_TIMER_STREAMS} streams at a time.`);
  const links = [];
  for (const [index, url] of urls.entries()) {
    let checked;
    try {
      checked = videoLink(url);
    } catch (error) {
      throw new Error(`Stream ${index + 1}: ${error.message}`);
    }
    // The same stream given twice is fetched once.
    if (!links.some((link) => link.url === checked.url)) links.push({ url: checked.url, id: checked.fileId, site: checked.site });
  }
  if (!Array.isArray(actions) || actions.length === 0) throw new Error('Give at least one action: its time on the match clock.');
  if (actions.length > MAX_TIMER_ACTIONS) throw new Error(`At most ${MAX_TIMER_ACTIONS} actions at a time.`);
  const checkedActions = actions.map((action, index) => {
    const time = Number(action?.time);
    if (!Number.isFinite(time) || time < 0 || time > MAX_MATCH_SECONDS) throw new Error(`Action ${index + 1}: give its time on the match clock, such as 21:08.`);
    if (action.half !== 'first' && action.half !== 'second') throw new Error(`Action ${index + 1}: say which half it is in.`);
    const problem = halfProblem(time, action.half);
    if (problem) throw new Error(`Action ${index + 1}: ${problem}`);
    const checkedAction = { time: Math.round(time), half: action.half, label: typeof action.label === 'string' ? action.label : '' };
    // A streamer's own time for this action (asked for on 2026-12-10): some streamers' timers are
    // not in step with what they watch, so the goal at 11:15 is reacted to at 11:45 on their timer.
    // The owner gives the time on that streamer's timer, by the link as typed; it stands for the
    // action's time on that stream alone. A link that is not one of the streams is refused.
    if (action?.own !== undefined && action.own !== null) {
      if (typeof action.own !== 'object' || Array.isArray(action.own)) throw new Error(`Action ${index + 1}: the streamers' own times are not readable.`);
      const own = {};
      for (const [typed, value] of Object.entries(action.own)) {
        let url;
        try {
          url = videoLink(typed).url;
        } catch {
          throw new Error(`Action ${index + 1}: a streamer's own time is for a link that is not a stream's.`);
        }
        if (!links.some((link) => link.url === url)) throw new Error(`Action ${index + 1}: a streamer's own time is for a stream that is not in the list.`);
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_MATCH_SECONDS) throw new Error(`Action ${index + 1}: give each streamer's own time as a time on the match clock, such as 21:38.`);
        const ownProblem = halfProblem(seconds, action.half);
        if (ownProblem) throw new Error(`Action ${index + 1}, a streamer's own time: ${ownProblem}`);
        own[url] = Math.round(seconds);
      }
      if (Object.keys(own).length > 0) checkedAction.own = own;
    }
    return checkedAction;
  });
  const seconds = { before: Number(before), after: Number(after) };
  if (!(seconds.before >= 0 && seconds.before <= 120) || !(seconds.after >= 1 && seconds.after <= 120)) {
    throw new Error('The seconds before must be between 0 and 120, and the seconds after between 1 and 120.');
  }
  return { links, actions: checkedActions, ...seconds };
}

/**
 * Download a part around each action from each stream.
 *
 * @param {object} options
 * @param {string[]} options.urls          the streams: links to finished streams of channels in the list
 * @param {Action[]} options.actions
 * @param {number} [options.before]        seconds before each action's time
 * @param {number} [options.after]         seconds after it
 * @param {Source[]} options.sources
 * @param {string} options.outDir          the videos folder
 * @param {import('../fetch.js').Downloader} [options.downloader]
 * @param {import('./read.js').TimerReader} [options.reader]
 * @param {(videoId: string) => Promise<Array<{ id: string, file: string, channel: string, title: string, running: () => boolean }>>} [options.recordings]
 *   the recordings of a stream on this computer, the newest first; a stream that has any is cut from them and not asked for
 * @param {(step: string, detail?: unknown) => void} [options.onStep]
 * @returns {Promise<{ asked: number, made: number, streams: object[] }>}
 */
export async function clipsAtMatchTimes({ urls, actions: asked, before: askedBefore, after: askedAfter, sources, outDir, downloader = ytDlp(), reader = timerReader(), recordings = async () => [], onStep = () => {} }) {
  const { links, actions, before, after } = checkTimerRequest({ urls, actions: asked, before: askedBefore, after: askedAfter });
  if (!(await downloader.isInstalled())) throw new Error('The downloader is not installed. Run "npm run setup" to install it.');
  if (!(await reader.isInstalled())) {
    throw new Error('The program that reads the match timer (Tesseract) is not installed. Install it with "sudo apt install tesseract-ocr", then try again.');
  }

  const total = links.length * actions.length;
  const streams = [];
  let done = 0;
  // Probes are kept out of the videos folder, and removed whatever happens.
  const work = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-probes-'));
  try {
    for (const [index, link] of links.entries()) {
      const place = { stream: index + 1, streams: links.length };
      try {
        const recorded = await recordings(link.id);
        // This stream's own time for an action stands in for the action's time, everywhere: where
        // the part is cut, how its timer is checked and how its file is named (so a part made again
        // with a corrected time is a new file, and the one made before is not taken for it).
        const theirs = actions.map(({ own, ...action }) => (own?.[link.url] === undefined ? action : { ...action, time: own[link.url], matchTime: action.time }));
        streams.push(await (recorded.length > 0 ? clipsOfRecordings : clipsOfStream)({
          link, recorded, actions: theirs, before, after, sources, outDir, downloader, reader, work,
          onStep: (step) => onStep(step, step === 'fetching' ? { ...place, done, total } : place),
          onClip: () => {
            done += 1;
          },
        }));
      } catch (error) {
        // One stream that fails does not cost the others; a stop ends them all.
        if (isStopped()) throw error;
        // `waiting` says why a stream that is not ready yet was skipped ('live', 'upcoming', 'preparing').
        streams.push({ url: link.url, videoId: link.id, title: error.title ?? '', channel: error.channel ?? '', error: error.message, waiting: error.waiting ?? null, clips: [] });
      }
      // Counted as done whether they were made or not, so the count on the page keeps moving.
      done = (index + 1) * actions.length;
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  // The checked actions and seconds go back too, so the page can ask again for the skipped streams alone.
  return {
    asked: total, made: streams.reduce((sum, stream) => sum + stream.clips.filter((clip) => clip.name).length, 0),
    skipped: streams.filter((stream) => stream.waiting).length, streams, actions, before, after,
  };
}

/**
 * Where a stream's pieces come from: YouTube or Twitch, through `fetchVideo`, or a recording
 * on this computer. Seconds are seconds into the stream, or into the recording.
 *
 * @typedef {object} Pieces
 * @property {string} what             'stream' or 'recording', for messages
 * @property {number} duration         how much there is, in seconds, when the work begins
 * @property {number[]} looks          where a running timer is looked for first
 * @property {string} noTimer          what to do when no timer is found, for the message
 * @property {(second: number) => Promise<number>} until
 *   how much there is once `second` is there, or once waiting for it is given up
 * @property {(job: { start: number, end: number, dir: string, action?: Action }) => Promise<{ file: string, name: string, seconds: number, early: number, slow?: string | null }>} piece
 *   a probe (no `action`) or an action's part, as a file in `dir`
 * @property {(action: Action, dir: string) => Promise<string | null>} [made]
 *   the name of this action's part when it is already in `dir`
 */

/** One stream: look it up, find its timer's offset in each half that is needed, and download each action's part. */
async function clipsOfStream({ link, actions, before, after, sources, outDir, downloader, reader, work, onStep, onClip }) {
  const site = link.site === 'twitch' ? 'Twitch' : 'YouTube';
  onStep('looking');
  const info = await downloader.info(link.url);
  const source = agreedSourceOf(sources, info);
  if (!source) {
    throw new Error(`This video is from "${info.channel}", which is not in your sources list. Only a channel you added there can be fetched from.`);
  }
  // A stream that is not ready yet is skipped, not failed: the owner asks again for it later
  // (the page offers a button for exactly those). The other streams go on either way.
  const notYet = (message, waiting) => Object.assign(new Error(message), { waiting, channel: source.name, title: info.title });
  if (info.live === 'is_live') throw notYet('This stream is still live. Its clips can be fetched once it has ended, or now if it is being recorded.', 'live');
  if (info.live === 'is_upcoming') throw notYet('This stream has not started yet.', 'upcoming');
  if (info.live === 'post_live') throw notYet(`This stream has ended, but ${site} is still preparing the video. Ask again for it in a while.`, 'preparing');
  if (!(info.duration > PROBE_SECONDS * 2)) throw new Error(`${site} did not say how long this stream is.`);
  // The stream is looked up once for all its probes and parts.
  const once = { ...downloader, info: async () => info };
  /** @type {Pieces} */
  const pieces = {
    what: 'stream', duration: info.duration, looks: FIRST_LOOKS.map((part) => info.duration * part),
    noTimer: 'Download these parts by their times in the stream instead.',
    until: async () => info.duration,
    piece: ({ start, end, dir, action }) => fetchVideo({ url: link.url, start, end, label: action?.label ?? '', sources, outDir: dir, downloader: once }),
  };
  const clips = await clipsFrom({ pieces, actions, before, after, outDir, reader, work, onStep, onClip });
  return { url: link.url, videoId: link.id, title: info.title, channel: source.name, error: null, waiting: null, clips };
}

/**
 * One stream that was recorded on this computer: each action's part is cut out of the
 * recording that holds it. A recording that broke off and was started again is several files,
 * so each is tried, the newest first, for the actions the ones before it did not give.
 */
async function clipsOfRecordings({ link, recorded, actions, before, after, outDir, reader, work, onStep, onClip }) {
  /** Each action's part, or why it was not made; by the action's place in the list. */
  const clips = actions.map(() => null);
  for (const recording of recorded) {
    const left = actions.map((action, index) => ({ action, index })).filter(({ index }) => !clips[index]?.name);
    if (left.length === 0) break;
    let made;
    try {
      made = await clipsFrom({ pieces: await piecesOfRecording(recording, link, work), actions: left.map(({ action }) => action), before, after, outDir, reader, work, onStep, onClip: () => {} });
    } catch (error) {
      if (isStopped()) throw error;
      made = left.map(({ action }) => ({ label: action.label, time: action.time, half: action.half, error: error.message }));
    }
    // The newest recording's reason is kept for an action no recording gave.
    for (const [k, { index }] of left.entries()) if (made[k].name || !clips[index]) clips[index] = made[k];
  }
  for (let k = 0; k < actions.length; k++) onClip();
  return { url: link.url, videoId: link.id, title: recorded[0].title, channel: recorded[0].channel, error: null, waiting: null, recorded: true, clips };
}

/** @returns {Promise<Pieces>} */
async function piecesOfRecording(recording, link, work) {
  await access(recording.file).catch(() => {
    throw new Error('The recording\'s file is gone.');
  });
  const duration = await recordedSeconds(recording.file);
  // Named by the tool: the owner's text, the channel, the stream's id and the action's time on
  // the match clock. Not a range in the stream: a recording does not know where in the stream it began.
  const nameOf = (action) => {
    const own = fileLabel(action.label ?? '');
    // The time as the match clock shows it, minutes past 59 too: 71m10s, not 1h11m10s.
    const clock = `${Math.floor(action.time / 60)}m${String(action.time % 60).padStart(2, '0')}s`;
    return `${own ? `${own} ` : ''}${filePrefix(recording.channel)}_${link.id}_live-${action.half === 'first' ? 'h1' : 'h2'}-${clock}.mp4`;
  };
  let probes = 0;
  return {
    what: 'recording', duration,
    looks: [...RECORDING_LOOKS.map((back) => duration - back), ...FIRST_LOOKS.map((part) => duration * part)],
    noTimer: 'It may not have reached the match yet.',
    async until(second) {
      let have = await recordedSeconds(recording.file).catch(() => duration);
      const giveUp = Date.now() + (Math.max(0, second - have) + WAIT_FOR_RECORDING) * 1000;
      // The part's last second is not recorded yet: it is waited for, never cut short.
      while (have < second + 1 && recording.running() && Date.now() < giveUp && !isStopped()) {
        await new Promise((resolve) => setTimeout(resolve, WAIT_STEP));
        have = await recordedSeconds(recording.file).catch(() => have);
      }
      return have;
    },
    async piece({ start, end, dir, action }) {
      const name = action ? nameOf(action) : `probe-${++probes}.mp4`;
      const cut = await cutRecording({ file: recording.file, start, end, out: path.join(dir, name) });
      return { ...cut, name, slow: null };
    },
    made: async (action, dir) => access(path.join(dir, nameOf(action))).then(() => nameOf(action), () => null),
  };
}

/** Find the timer's offset in each half that is needed, and make each action's part. */
async function clipsFrom({ pieces, actions, before, after, outDir, reader, work, onStep, onClip }) {
  // `matchTime`: the action's time on the match clock, when this stream was given a time of its own.
  const said = (action) => ({ label: action.label, time: action.time, half: action.half, ...(action.matchTime === undefined ? {} : { matchTime: action.matchTime }) });
  // A part that is already there (cut from this recording at an earlier goal) is not made again,
  // and when every part is, the timer is not looked for at all.
  const kept = new Map();
  for (const action of actions) {
    const name = await pieces.made?.(action, outDir);
    if (name) kept.set(action, { ...said(action), name, already: true, check: 'kept', late: null, slow: null });
  }
  const todo = actions.filter((action) => !kept.has(action));
  if (todo.length === 0) {
    for (let k = 0; k < actions.length; k++) onClip();
    return actions.map((action) => kept.get(action));
  }

  /** Places in this stream's picture that have held a running timer, the latest first. */
  const boxes = [];
  /**
   * Where a running timer stands in a file, from `count` looks a second from `from`. It is read
   * in the places it stood in before, then looked for around them (a box found on one picture
   * can sit badly on another), and the whole picture is looked through only when no place is
   * known yet or `everywhere` says so: that takes ten seconds a picture when nothing is there.
   *
   * @returns {Promise<{ offset: number } | null>} file second minus timer second, or null
   */
  async function running(file, from, count, { everywhere = false } = {}) {
    const reads = async (box) => agreedOffset(await reader.read(file, { from, count, box }));
    for (const box of boxes) {
      const agreed = await reads(box);
      if (agreed) return agreed;
    }
    const searches = [...boxes.map((near) => ({ near })), ...(boxes.length === 0 || everywhere ? [{ near: null }] : [])];
    for (const { near } of searches) {
      for await (const place of reader.places(file, { at: from, seconds: count, near })) {
        const agreed = await reads(place);
        if (!agreed) continue;
        // The place as it was found is often loose, and a loose box stops reading when what stands
        // beside the timer changes (the score). A box fitted to the timer itself goes first: the
        // narrowest that reads the same time, and then one size wider if that reads it too, so
        // the first digit is not at the very edge. Reading the same time is the test, because a box
        // that cuts into the first digit can still agree with itself (it did, 12 seconds of 12).
        const fitted = (await reader.fit?.(file, { from, count, box: place })) ?? [];
        const same = async (box) => {
          const again = box ? await reads(box) : null;
          return again && Math.abs(again.offset - agreed.offset) < 0.01 ? again : null;
        };
        boxes.unshift(place);
        for (const [index, box] of fitted.entries()) {
          const narrow = await same(box);
          if (!narrow) continue;
          const wider = await same(fitted[index + 1]);
          boxes.unshift(wider ? fitted[index + 1] : box);
          return wider ?? narrow;
        }
        return agreed;
      }
    }
    return null;
  }

  const lastLook = pieces.duration - PROBE_SECONDS - 1;
  if (!(lastLook >= 0)) throw new Error(`This ${pieces.what} is too short to find a match timer in.`);
  let probes = 0;
  /**
   * What the timer says at a second of the stream.
   *
   * @param {number} second
   * @returns {Promise<{ offset: number, shows: number } | null>} null when no running timer is there
   */
  async function look(second, options) {
    if (probes >= MAX_PROBES) throw new Error(`The match timer could not be followed on this ${pieces.what}: it was looked for in too many places.`);
    probes += 1;
    const start = Math.round(Math.max(0, Math.min(second, lastLook)));
    const fetched = await pieces.piece({ start, end: start + PROBE_SECONDS, dir: work });
    try {
      const agreed = await running(fetched.file, fetched.early, PROBE_SECONDS, options);
      if (!agreed) return null;
      // The file begins `early` seconds before the asked start, so its second `early` is the stream's `start`.
      const offset = start - fetched.early + agreed.offset;
      return { offset, shows: start - offset };
    } finally {
      await rm(fetched.file, { force: true });
    }
  }
  /** The first of several seconds that shows a running timer which `fits`. */
  async function lookAmong(seconds, fits = () => true, options = undefined) {
    // A second before the stream's start or after its end is looked for at that end: a stream
    // that began during the first half still shows that half's timer in its first minutes.
    const inside = seconds.map((second) => Math.round(Math.max(0, Math.min(second, lastLook))));
    for (const second of new Set(inside)) {
      const found = await look(second, options);
      if (found && fits(found)) return found;
    }
    return null;
  }
  /** The same, and once more looking through the whole picture when the known places showed nothing. */
  const lookHarder = async (seconds, fits) => await lookAmong(seconds, fits) ?? (boxes.length > 0 ? await lookAmong(seconds, fits, { everywhere: true }) : null);

  onStep('timer');
  const needs = { first: todo.some((action) => action.half === 'first'), second: todo.some((action) => action.half === 'second') };
  const any = await lookAmong(pieces.looks);
  if (!any) {
    throw new Error(`No running match timer was found on this ${pieces.what}. It may not show one, or it may be too small or too faint to read. ${pieces.noTimer}`);
  }
  /** Stream second minus timer second, for each half; null until it is known. */
  const offset = { first: null, second: null };
  if (any.shows < HALF_TIME) offset.first = any.offset;
  else if (any.shows >= SURELY_SECOND) offset.second = any.offset;
  else {
    // 45:00 to 60:00 is the second half, or time added to the first. Five minutes after this
    // timer's 00:00 the first half is running either way, and its own timer tells which it was.
    const earlier = await lookHarder([any.offset + 300, any.offset + 420, any.offset + 180], (found) => found.shows < HALF_TIME);
    if (earlier) offset.first = earlier.offset;
    // More than five minutes apart: two halves. Otherwise the first reading was added time of the first half.
    if (!earlier || any.offset - earlier.offset > 300) offset.second = any.offset;
  }
  if (needs.first && offset.first === null) {
    // Twenty minutes into the first half, if the break was as long as usual; the first half runs
    // there for any break up to 40 minutes.
    const guess = offset.second - USUAL_BREAK + 1200;
    const found = await lookHarder([guess, guess - 240, guess + 240, guess - 600], (one) => one.shows < HALF_TIME);
    if (found) offset.first = found.offset;
  }
  if (needs.second && offset.second === null) {
    // Half an hour after the first half's 45:00 the second half is running, unless the break was
    // very long; then it is looked for further on.
    const guess = offset.first + HALF_TIME + 1800;
    const found = await lookHarder([guess, guess + 300, guess + 600, guess + 900], (one) => one.shows >= HALF_TIME);
    if (found) offset.second = found.offset;
  }

  const clips = [];
  for (const action of actions) {
    if (kept.has(action)) {
      clips.push(kept.get(action));
      onClip();
      continue;
    }
    onStep('fetching');
    try {
      if (offset[action.half] === null) throw new Error(`The timer of the ${action.half} half was not found on this ${pieces.what}.`);
      clips.push({ ...said(action), ...await clipOfAction({ pieces, action, offset, before, after, outDir, running }) });
    } catch (error) {
      if (isStopped()) throw error;
      clips.push({ ...said(action), error: error.message });
    }
    onClip();
  }
  return clips;
}

/**
 * Make one action's part and check the timer inside it. `offset` is corrected when the
 * timer turns out to have moved, so the half's later actions start from the right place.
 */
async function clipOfAction({ pieces, action, offset, before, after, outDir, running }) {
  let at = Math.round(offset[action.half] + action.time);
  // In a recording still running the part's last second may not be there yet: it is waited for.
  const duration = await pieces.until(at + after);
  const inside = (second) => second - before >= 0 && second + after <= duration;
  if (!inside(at)) throw new Error(`${formatMatchTime(action.time)} is outside this ${pieces.what}: it began after that moment or ended before it.`);
  // Where the half's offset put the action, and how far the timer in that part said to move.
  const first = at;
  let moved = 0;
  for (let attempt = 1; ; attempt++) {
    const fetched = await pieces.piece({ start: at - before, end: at + after, dir: outDir, action });
    // The action's moment in the file, which begins `early` seconds before the asked start.
    const moment = fetched.early + before;
    const from = Math.max(0, moment - CHECK_LEAD);
    const count = Math.max(1, Math.min(CHECK_SECONDS, Math.floor(fetched.seconds - from)));
    const agreed = await running(fetched.file, from, count);
    // The timer shows the action's time at file second `agreed.offset + time`; it should be `moment`.
    const late = agreed ? agreed.offset + action.time - moment : null;
    if (late !== null && Math.abs(late) > CLOSE_ENOUGH && attempt === 1 && inside(Math.round(at + late))) {
      // The timer has moved since it was read for this half: this part is not the action. It is
      // the tool's own file, made a moment ago, and is replaced by the right part.
      await rm(fetched.file, { force: true });
      moved = late;
      at = Math.round(at + late);
      offset[action.half] += late;
      continue;
    }
    if (attempt === 2 && late !== null && Math.abs(late + moved) <= CLOSE_ENOUGH) {
      // The timer in the corrected part points straight back to the first one: the timer had not
      // moved, the first part was read wrongly (2026-12-09: a 77:31 read as 71:31 on every look,
      // so the part six minutes later was kept, "360 s too late"). The first part is made again
      // and the correction taken back. Its timer is not read again, since the same reading would
      // come: it is where the half's offset says, and nobody checked.
      await rm(fetched.file, { force: true });
      at = first;
      offset[action.half] -= moved;
      const again = await pieces.piece({ start: at - before, end: at + after, dir: outDir, action });
      return { name: again.name, start: at - before, end: at + after, seconds: again.seconds, early: again.early, slow: again.slow ?? null, check: 'unread', late: null };
    }
    return {
      name: fetched.name, start: at - before, end: at + after, seconds: fetched.seconds, early: fetched.early, slow: fetched.slow ?? null,
      // 'right': the timer in the part shows the action's time where it should. 'unread': the timer
      // could not be read in the part, so it is where the half's offset says and nobody checked.
      // 'off': the timer was read and the part is `late` seconds away, even after correcting once.
      check: late === null ? 'unread' : Math.abs(late) <= CLOSE_ENOUGH ? 'right' : 'off',
      late: late === null ? null : Math.round(late * 10) / 10,
    };
  }
}
