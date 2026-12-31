// Goal clips marked by hand (asked for on 2026-12-12, in place of reading the match timer off the
// picture, which misread half-time lines and the halves): the owner looks through a stream, finds
// the goal, and marks it; the clip is cut from MARK_BEFORE before the mark to MARK_AFTER after it.
//
// What is looked through is a file on this computer, a "source":
// - a recording of a live stream (src/record.js), by its id: places are seconds of the recording;
// - a stretch of a finished stream (a "window"), downloaded by the ordinary fetch with every one of
//   its rules (option (a), the owner's choice on 2026-12-12): places are seconds of that file, and
//   `offset` says where it begins in the stream.
//
// The pictures of the strip and the pieces shown in the player are temporary files, made on request
// into a folder of their own outside the project and emptied when the dashboard starts. The clip
// goes into the videos folder, named by the time on the match clock the owner typed for the action.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchVideo, filePrefix } from '../fetch.js';
import { fileLabel, videoLink } from '../fetchLink.js';
import { probe } from '../probe.js';
import { cutRecording, recordedSeconds } from '../record.js';
import { run, STOPPED } from '../run.js';
import { clipAround, goalTag, LAST_PICTURE, MARK_AFTER, MARK_BEFORE, pieceAround, WINDOW_SECONDS } from './sums.js';

/** How many pieces and stretches are kept at once; the oldest goes when another is made. */
const KEEP_PIECES = 8;
const KEEP_WINDOWS = 4;
/** The last half second of a file still being written may not be whole yet, so it is not shown. */
const GROWING_MARGIN = 0.5;
/** How long a recording's length is taken as known before it is measured again. */
const LENGTH_FOR = 5000;
/** A window's id, made here: the browser names a window by it. */
const WINDOW_ID = /^w[0-9a-f]{12}$/;
/** A piece's or a picture's file name, made here. */
const TEMP_NAME = /^(?:piece-[0-9a-f]{16}\.mp4|frame-[0-9a-f]{16}-\d{1,6}\.jpg)$/;

/**
 * The name of a clip made from a mark: the owner's text, the channel, the video's id, and the
 * half and time on the match clock typed for the action. The same action of the same stream
 * always gets the same name, so marking it again replaces the clip made before.
 *
 * @param {{ label?: string, channel: string, fileId: string, seconds: number, half: 'first' | 'second' }} given
 */
export function markName({ label = '', channel, fileId, seconds, half }) {
  const own = fileLabel(label);
  const whole = Math.max(0, Math.round(seconds));
  const clock = `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
  return `${own ? `${own} ` : ''}${filePrefix(channel)}_${fileId}_mark-${half === 'second' ? 'h2' : 'h1'}-${clock}.mp4`;
}

/**
 * The marking desk: the sources it knows, and the temporary files it makes for the page.
 *
 * @param {object} options
 * @param {ReturnType<import('../record.js').createRecorder>} options.recorder
 * @param {string} options.outDir   the videos folder, where clips go
 * @param {string} [options.tempDir]   where pictures, pieces and stretches are kept for now
 * @param {(file: string) => Promise<number>} [options.measure]   how long a file is so far; replaced in tests
 */
export function createMarkDesk({ recorder, outDir, tempDir = path.join(os.tmpdir(), 'clipper-marks'), measure = recordedSeconds }) {
  /** @type {Map<string, { id: string, url: string, file: string, offset: number, seconds: number, channel: string, fileId: string, title: string }>} */
  const windows = new Map();
  /** @type {Map<string, { seconds: number, at: number, growing: boolean }>} */
  const lengths = new Map();
  const pieces = [];
  let ready = null;

  /** The temporary folder, emptied once: what a dashboard left behind is of no use to the next. */
  const folder = () => {
    ready ??= (async () => {
      await rm(tempDir, { recursive: true, force: true });
      await mkdir(path.join(tempDir, 'windows'), { recursive: true });
      return tempDir;
    })();
    return ready;
  };

  /**
   * How long a file is so far, measured at most every few seconds while it grows. A length taken
   * while it grew is not the length of the finished file, so it is measured once more at the end:
   * on 2026-12-16 a recording of 45 minutes stayed at the 17 it had when it was last looked at.
   */
  async function lengthOf(file, growing) {
    const known = lengths.get(file);
    if (known && (growing ? Date.now() - known.at < LENGTH_FOR : !known.growing)) return known.seconds;
    const seconds = await measure(file);
    lengths.set(file, { seconds, at: Date.now(), growing });
    return seconds;
  }

  /**
   * A source by the page's name for it: `rec` and a recording's id, or `win` and a window's id.
   *
   * @param {string} kind
   * @param {string} id
   * @returns {Promise<{ kind: 'rec' | 'win', id: string, file: string, seconds: number, offset: number, running: boolean, channel: string, fileId: string, url: string, title: string }>}
   */
  async function source(kind, id) {
    if (kind === 'rec') {
      const one = await recorder.withFile(String(id ?? ''));
      if (!one) throw Object.assign(new Error('No such recording.'), { status: 404 });
      const running = one.running();
      const seconds = await lengthOf(one.file, running).catch(() => {
        throw new Error('This recording cannot be read yet. Try again in a few seconds.');
      });
      return { kind, id: one.id, file: one.file, seconds, offset: 0, running, channel: one.channel, fileId: one.videoId, url: one.url, title: one.title };
    }
    if (kind === 'win' && WINDOW_ID.test(String(id ?? '')) && windows.has(id)) {
      const one = windows.get(id);
      return { kind, ...one, running: false };
    }
    throw Object.assign(new Error('That stretch of the stream is no longer here: the dashboard was restarted, or newer ones took its place. Download it again.'), { status: 404 });
  }

  /**
   * A small picture of a source at a second, for the strip. Made once and kept until the
   * dashboard closes. A second the recording has not reached yet is refused.
   *
   * @param {string} kind
   * @param {string} id
   * @param {number} at   whole seconds into the source's file
   * @returns {Promise<string>} the picture's file
   */
  async function frame(kind, id, at) {
    const one = await source(kind, id);
    if (!Number.isInteger(at) || at < 0 || at > one.seconds - LAST_PICTURE) {
      throw Object.assign(new Error('That moment is not recorded yet.'), { status: 416 });
    }
    const dir = await folder();
    // Named by a hash of the source: a recording's id can hold any letters (a channel named in Korean).
    const out = path.join(dir, `frame-${createHash('sha256').update(`${kind}/${one.id}`).digest('hex').slice(0, 16)}-${at}.jpg`);
    if (await stat(out).catch(() => null)) return out;
    const partial = `${out}.${randomBytes(4).toString('hex')}.part`;
    try {
      // -ss before -i, as everywhere: a seek in the file, not a read through it.
      await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(at), '-i', one.file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '6', '-f', 'image2', partial], { timeout: 30_000 });
      await rename(partial, out);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    return out;
  }

  /**
   * The piece of a source around a place, for the player: from PIECE_BEFORE before it to
   * PIECE_AFTER after, copied (never encoded again) into an MP4 the browser plays. Only the
   * newest few are kept.
   *
   * @param {string} kind
   * @param {string} id
   * @param {number} at   seconds into the source's file
   * @returns {Promise<{ name: string, start: number, end: number, zero: number }>}
   *   `zero`: the second of the source where the piece's file begins (a cut begins on a keyframe, a little early)
   */
  async function piece(kind, id, at) {
    const one = await source(kind, id);
    if (!Number.isFinite(at) || at < 0 || at > one.seconds) throw Object.assign(new Error('That moment is not recorded yet.'), { status: 416 });
    const { start, end } = pieceAround(at, Math.max(0, one.seconds - (one.running ? GROWING_MARGIN : 0)));
    if (end - start < 1) throw Object.assign(new Error('Too little of it is recorded yet to show.'), { status: 416 });
    const dir = await folder();
    const name = `piece-${randomBytes(8).toString('hex')}.mp4`;
    const cut = await cutRecording({ file: one.file, start, end, out: path.join(dir, name) });
    pieces.push(name);
    while (pieces.length > KEEP_PIECES) await rm(path.join(dir, pieces.shift()), { force: true });
    return { name, start, end, zero: Math.max(0, start - cut.early) };
  }

  /**
   * A stretch of a finished stream around a place in it, downloaded by the ordinary fetch, so the
   * agreed channel, the finished stream and every other rule of `fetchVideo` hold.
   *
   * @param {object} given
   * @param {string} given.url
   * @param {number} given.at   seconds into the stream
   * @param {import('../types.js').Source[]} given.sources
   * @param {import('../fetch.js').Downloader} [given.downloader]
   * @param {(step: string) => void} [given.onStep]
   * @returns {Promise<object>} with `at`, the place asked for, where the page opens the stretch
   */
  async function window({ url, at, sources, downloader, onStep }) {
    const link = videoLink(url);
    const start = Math.max(0, Math.round(at - WINDOW_SECONDS / 2));
    const dir = path.join(await folder(), 'windows', randomBytes(6).toString('hex'));
    await mkdir(dir, { recursive: true });
    let fetched;
    try {
      fetched = await fetchVideo({ url: link.url, start, end: start + WINDOW_SECONDS, upToEnd: true, sources, outDir: dir, ...(downloader ? { downloader } : {}), onStep });
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    const id = `w${randomBytes(6).toString('hex')}`;
    windows.set(id, { id, url: link.url, file: fetched.file, offset: Math.max(0, start - fetched.early), seconds: fetched.seconds, channel: fetched.source.name, fileId: link.fileId, title: fetched.title });
    while (windows.size > KEEP_WINDOWS) {
      const [oldest] = windows.values();
      windows.delete(oldest.id);
      await rm(path.dirname(oldest.file), { recursive: true, force: true });
    }
    return { window: id, url: link.url, at, offset: windows.get(id).offset, seconds: fetched.seconds, channel: fetched.source.name, title: fetched.title, slow: fetched.slow };
  }

  /**
   * Cut the clip around a mark into the videos folder: MARK_BEFORE before it to MARK_AFTER after.
   * A clip whose last second is not recorded yet is refused, never cut short. The same action of
   * the same stream marked again replaces its clip.
   *
   * @param {object} given
   * @param {string} given.kind
   * @param {string} given.id
   * @param {number} given.at   the mark, in seconds of the source's file
   * @param {number} given.time   the action's time on the match clock, for the name
   * @param {'first' | 'second'} given.half
   * @param {string} [given.label]   the owner's text for the start of the name
   * @param {boolean} [given.found]   the place was found by the tool (find.js) and not marked by the owner: the
   *   clip is not tagged with it, and a clip that carries the owner's own mark is left as it is (`kept`)
   * @returns {Promise<{ name: string, seconds: number, goalAt: number, tagged: boolean, start: number, place: number, replaced: boolean, kept?: boolean }>}
   *   `goalAt`: where the mark is in the clip; `tagged`: whether it was kept in the clip (`tagGoal`);
   *   `place`: where it is in the stream or recording
   */
  async function clip({ kind, id, at, time, half, label = '', found = false }) {
    if (!Number.isFinite(at) || at < 0) throw new Error('Mark where the goal is first.');
    const one = await source(kind, id);
    const { start, end } = clipAround(at);
    if (end > one.seconds) {
      const missing = Math.ceil(end - one.seconds);
      throw new Error(one.running
        ? `The recording does not reach ${MARK_AFTER} s after the goal yet: wait ${missing} s and press again.`
        : `This ${kind === 'rec' ? 'recording' : 'stretch'} ends ${missing} s too soon for a clip ${MARK_AFTER} s past the goal.`);
    }
    const name = markName({ label, channel: one.channel, fileId: one.fileId, seconds: time, half });
    await mkdir(outDir, { recursive: true });
    const out = path.join(outDir, name);
    const replaced = Boolean(await stat(out).catch(() => null));
    // One that cannot be read may be the owner's too, so it is not written over either.
    if (found && replaced && (await probe(out).catch(() => ({ goalMark: 0 }))).goalMark !== undefined) return { name, kept: true };
    const cut = await cutRecording({ file: one.file, start, end, out });
    const goalAt = Math.round((at - start + cut.early) * 100) / 100;
    const tagged = !found && await tagGoal(out, goalAt);
    return { name, seconds: cut.seconds, goalAt, tagged, start, place: one.offset + at, replaced };
  }

  /**
   * Keep the mark inside the clip (`goalTag`), where a compilation reads it. Written once the clip
   * is finished, because only then is it known where the mark landed. The picture and the sound
   * are copied as they are. If it cannot be written the clip stays as it was, untagged, and a
   * compilation finds its goal by counting back from its end, as before.
   *
   * @returns {Promise<boolean>} whether the tag was written
   */
  async function tagGoal(file, goalAt) {
    const partial = `${file}.tag`;
    try {
      await run('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error', '-i', file,
        '-map', '0', '-c', 'copy', '-metadata', `comment=${goalTag(goalAt)}`, '-movflags', '+faststart', '-f', 'mp4', partial,
      ], { timeout: 2 * 60 * 1000 });
      await rename(partial, file);
      return true;
    } catch (error) {
      await rm(partial, { force: true });
      if (error?.message === STOPPED) throw error; // a stopped job still stops
      return false;
    }
  }

  /**
   * A temporary file made here, by its name (a picture or a piece), or null.
   *
   * @param {string} name
   */
  async function tempFile(name) {
    if (!TEMP_NAME.test(String(name ?? ''))) return null;
    const file = path.join(await folder(), name);
    return (await stat(file).catch(() => null)) ? file : null;
  }

  /** What is in the temporary folder, for tests. */
  const temporary = async () => readdir(await folder());

  return { source, frame, piece, window, clip, tempFile, temporary, before: MARK_BEFORE, after: MARK_AFTER };
}
