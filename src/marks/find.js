// "Find the reactions" (asked for on 2026-12-31): finds each streamer's reaction to each action of a
// match in the recordings, and cuts the clip where it is sure. Where it is not, it only says where to
// look first, and the owner marks it by hand. A clip made here is a proposal: it carries no mark of
// the owner's, and the page keeps it out of a video until the owner has looked at it.
//
// Only recordings can be searched: a finished stream that was not recorded is not on this computer.
import { fileURLToPath } from 'node:url';
import { run, STOPPED } from '../run.js';
import { readLoudness } from './loudness.js';
import { kickoffs, STEP } from './react.js';
import { beganAt, clipAround } from './sums.js';

const NO_TIME = 'Nothing here says when this match was played: it is not on the Match day page, and no goal is marked yet. Mark one goal by hand first, in any recorded stream, and press this again.';

const PROCESS = fileURLToPath(new URL('./reactProcess.js', import.meta.url));
/** Recordings listened to at once: each keeps one processor busy for some seconds. */
const LISTEN_AT_ONCE = 4;
/** Recordings whose loudness is kept, so that asking again after a mark is quick. */
const KEEP_HEARD = 60;

/** The sums, in a program of their own. */
async function workOut(asked) {
  const { stdout } = await run(process.execPath, [PROCESS], { input: JSON.stringify(asked), timeout: 10 * 60 * 1000 });
  const { found, problem } = JSON.parse(stdout);
  if (problem) throw new Error(problem);
  return found;
}

/**
 * @param {object} options
 * @param {ReturnType<import('./marks.js').createMarkDesk>} options.desk
 * @param {ReturnType<import('../record.js').createRecorder>} options.recorder
 * @param {(file: string) => Promise<number[]>} [options.listen]   replaced in tests
 */
export function createFinder({ desk, recorder, listen = readLoudness }) {
  /** @type {Map<string, { bytes: number, levels: number[] }>} */
  const heard = new Map();

  async function loudnessOf(recording) {
    const known = heard.get(recording.id);
    if (known?.bytes === recording.bytes) return known.levels;
    const levels = await listen(recording.file);
    heard.delete(recording.id);
    heard.set(recording.id, { bytes: recording.bytes, levels });
    while (heard.size > KEEP_HEARD) heard.delete(heard.keys().next().value);
    return levels;
  }

  /**
   * @param {object} given
   * @param {string[]} given.streams   the match's streams, by their links
   * @param {{ key: string, time: number, half: 'first' | 'second', label: string, tap: number | null, marks: { url: string, src: string, at: number }[], done?: string[] }[]} given.actions
   *   `tap`: when it was entered on the Match day page, in milliseconds; `marks`: the owner's own; `done`: the
   *   streams that need no clip of it, because there is one already
   * @param {number | null} given.kickoff   the planned kick-off, in milliseconds
   * @param {boolean} [given.almost]   cut the clips it is almost sure of too (ENOUGH_ALMOST in react.js); such a cell says `almost`
   * @param {(step: string, detail?: object) => void} [given.onStep]
   * @returns {Promise<{ cells: object[], silent: string[] }>}
   *   a cell is `{ key, url, src, at, sure, clip?, kept?, problem? }`, `at` in seconds of the recording; `silent`: the
   *   channels of recordings that could not be listened to
   */
  async function find({ streams, actions, kickoff, almost = false, onStep = () => {} }) {
    const listed = await recorder.list();
    const recordings = (await Promise.all(listed.filter((one) => streams.includes(one.url)).map((one) => recorder.withFile(one.id)))).filter(Boolean);
    if (recordings.length === 0) throw new Error('None of these streams is recorded here. Only recordings can be searched; mark a finished stream by hand.');

    // In the order they happened, which is the order a stream's delay is followed in.
    const asked = [...actions].sort((a, b) => (a.half === b.half ? a.time - b.time : a.half === 'first' ? -1 : 1))
      .map((action) => ({ ...action, seconds: action.time, tap: action.tap === null ? null : action.tap / 1000 }));
    const began = (src) => recordings.filter((one) => `rec:${one.id}` === src).map(beganAt)[0] ?? null;
    const marked = asked.flatMap((action, i) => action.marks.filter((mark) => began(mark.src) !== null).map((mark) => ({ action: i, url: mark.url, at: began(mark.src) + mark.at })));
    const planned = kickoff === null ? null : kickoff / 1000;
    // Said before the minute of listening, not after it.
    const known = kickoffs({ actions: asked, marks: marked, kickoff: planned });
    if (asked.some((action) => known[action.half] === null)) throw new Error(NO_TIME);

    const total = recordings.length;
    let done = 0;
    onStep('listening', { done, total });
    const levels = new Map();
    const silent = [];
    const waiting = [...recordings];
    await Promise.all(Array.from({ length: LISTEN_AT_ONCE }, async () => {
      for (let one = waiting.shift(); one; one = waiting.shift()) {
        try {
          levels.set(one.id, await loudnessOf(one));
        } catch (error) {
          if (error?.message === STOPPED) throw error;
          silent.push(one.channel || one.id);
        }
        done += 1;
        onStep('listening', { done, total });
      }
    }));

    const heardOf = (url) => recordings.filter((one) => one.url === url && levels.has(one.id));
    const urls = streams.filter((url) => heardOf(url).length > 0);
    if (urls.length < 2) throw new Error('The reactions are found by comparing the streams, so at least two of them have to be recorded here.');

    onStep('comparing');
    const found = await workOut({
      streams: urls.map((url) => ({ parts: heardOf(url).map((one) => ({ began: beganAt(one), levels: levels.get(one.id) })) })),
      actions: asked.map(({ seconds, half, tap }) => ({ seconds, half, tap })),
      marks: marked.filter((mark) => urls.includes(mark.url)).map(({ url, ...mark }) => ({ ...mark, stream: urls.indexOf(url) })),
      kickoff: planned,
    });

    const cells = asked.flatMap((action, i) => urls.flatMap((url, s) => {
      if (action.marks.some((mark) => mark.url === url) || action.done?.includes(url)) return []; // the owner's own mark stands
      const { at, sure, almost: nearly } = found[i][s];
      // The recording that holds the whole clip, or else the moment.
      const holds = (one, from, to) => from >= beganAt(one) && to <= beganAt(one) + levels.get(one.id).length * STEP;
      const { start, end } = clipAround(at);
      const recording = heardOf(url).find((one) => holds(one, start, end)) ?? heardOf(url).find((one) => holds(one, at, at));
      return recording ? [{ key: action.key, url, src: `rec:${recording.id}`, at: Math.round((at - beganAt(recording)) * 100) / 100, sure, ...(almost && nearly ? { almost: true } : {}), action, recording }] : [];
    }));

    const wanted = cells.filter((cell) => cell.sure || cell.almost);
    for (const [index, cell] of wanted.entries()) {
      onStep('clips', { done: index, total: wanted.length });
      try {
        const { name, kept } = await desk.clip({ kind: 'rec', id: cell.recording.id, at: cell.at, time: cell.action.time, half: cell.action.half, label: cell.action.label, found: true });
        Object.assign(cell, kept ? { kept: name } : { clip: name });
      } catch (error) {
        if (error?.message === STOPPED) throw error;
        cell.problem = error.message; // one that cannot be cut does not stop the others
      }
    }
    return { cells: cells.map(({ action, recording, ...cell }) => cell), silent };
  }

  return { find };
}
