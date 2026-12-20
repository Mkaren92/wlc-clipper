// Goal clips marked by hand (asked for on 2026-12-12, in place of reading the match timer off
// the picture): the owner finds the goal in a stream with a strip of pictures and a short piece of
// it in the player, presses "The goal is here", and the clip is cut around that moment.
//
// The times here: the time on the match clock the owner types for each action ("21:08", "45+2"),
// which names the clip and helps find the next goal, and the sums the page shows. No Node imports:
// the Download page uses these same functions, and does none of this arithmetic itself.

/** The second half starts at 45:00 on the match clock, whatever was added to the first. */
export const HALF_TIME = 45 * 60;
/** 60:00 or more is in the second half for certain: no first half is given 15 minutes more. */
export const SURELY_SECOND = 60 * 60;
/** The longest time on the match clock taken here: extra time and what is added to it. */
export const MAX_MATCH_SECONDS = 150 * 60;
/** How many streams and how many actions a match's form holds. */
export const MAX_MARK_STREAMS = 20;
export const MAX_MARK_ACTIONS = 20;
/**
 * A clip begins this long before the marked moment and ends this long after it (the owner's choice
 * on 2026-12-12; 5 and 25 for the clips found by the timer before).
 */
export const MARK_BEFORE = 5;
export const MARK_AFTER = 20;
/** The piece of a stream shown in the player around a place the owner picked, before and after it. */
export const PIECE_BEFORE = 60;
export const PIECE_AFTER = 60;
/**
 * A finished stream that was not recorded here (option (a), the owner's choice on 2026-12-12) is
 * looked at through a stretch of it downloaded by the ordinary fetch, WINDOW_SECONDS long and
 * centred on the place asked for: the strip and the player then work on that file as on a
 * recording, and the clip is cut out of it. Ten minutes came in about 8 s on the first PC's line
 * through the relay (20 minutes in 16 s, `src/rangeRelay.js`) and take about 450 MB at 1080p.
 */
export const WINDOW_SECONDS = 600;
/** Seconds between the pictures of the strip: one a minute of a recording, one every 10 s of a stretch. */
export const STRIP_RECORDING = 60;
export const STRIP_WINDOW = 10;
/** No picture is taken in the last second of what there is: ffmpeg found no frame there (a 6:00 recording at 6:00). */
export const LAST_PICTURE = 1;
/**
 * Seconds after the goal at which the clips found by the match timer ended (2026-11-29 to
 * 2026-12-12). Kept so a compilation still finds the goal in those clips (src/compilation/goal.js).
 */
export const TIMER_AFTER = 25;
/**
 * From a time in one half to the same time in the other, in a stream, more than the match clock
 * says: the break and what was added to the first half. Only for the first guess; the owner
 * moves the mark to where the goal really is.
 */
export const USUAL_BREAK = 17 * 60;

/** The end of a marked clip's name: `<channel>_<video id>_mark-h1-21m08s.mp4`, by the half and the time typed for its action. */
const MARKED = /_(?:tw\d{1,15}|[\w-]{11})_mark-h[12]-\d{1,3}m[0-5]\ds\.mp4$/;

/** Whether a video's file name is a clip made from a mark, which ends MARK_AFTER after its goal. */
export const isMarkedName = (name) => MARKED.test(String(name ?? ''));

/**
 * Where the goal is in a reaction clip, counted back from its end: MARK_AFTER for a clip made
 * from a mark, TIMER_AFTER for any other (the clips found by the match timer, and before).
 *
 * @param {string | undefined} name   the clip's file name
 */
export const afterGoal = (name) => (isMarkedName(name) ? MARK_AFTER : TIMER_AFTER);

/**
 * The owner's mark, kept inside the clip made from it (asked for on 2026-12-13: "remember the
 * point of action that I mark, and later use it with the real goal time I mark during the
 * compilation"). It is the file's `comment` tag, written once the clip is finished, so it holds
 * where the mark landed after the cut began on a keyframe; a compilation takes it as the moment
 * the streamer sees the goal. A clip without it (made before, or whose tag could not be written)
 * is still found by counting back from its end (`afterGoal`).
 */
const GOAL_TAG = /^wlc-clipper goal (\d{1,5}(?:\.\d{1,3})?)$/;

/** The tag's text for a mark this many seconds into its clip. */
export const goalTag = (seconds) => `wlc-clipper goal ${(Math.round(Math.max(0, seconds) * 100) / 100).toFixed(2)}`;

/** The mark a tag holds, in seconds into the clip, or null for any other text (or none). */
export function readGoalTag(text) {
  const found = GOAL_TAG.exec(String(text ?? '').trim());
  return found ? Number(found[1]) : null;
}

/**
 * Read a time on the match clock: minutes and seconds, "21:08" or "107:00".
 *
 * @param {unknown} text
 * @returns {number} seconds since 00:00
 */
export function parseMatchTime(text) {
  const found = /^(\d{1,3}):([0-5]\d)$/.exec(String(text ?? '').trim());
  const seconds = found ? Number(found[1]) * 60 + Number(found[2]) : NaN;
  if (!found || seconds > MAX_MATCH_SECONDS) {
    throw new Error(`"${String(text ?? '').trim()}" is not a time on the match clock. Write minutes and seconds, such as 21:08 or 68:55.`);
  }
  return seconds;
}

/**
 * Read a time as the owner types it: a time on the match clock, or added time the way football
 * writes it, "45+2" or "45+1:40" for the first half and "90+3" or "90+2:15" for the second
 * (asked for on 2026-12-10). Added time says which half it is in; a plain time does not.
 * 45+1:40 is 46:40. Any other minute can have time added to it the same way ("77+2:31" is 79:31),
 * and says nothing about the half.
 *
 * @param {unknown} text
 * @returns {{ seconds: number, half: 'first' | 'second' | null }} `half` is null when the text does not say
 */
export function parseTypedTime(text) {
  const typed = String(text ?? '').trim().replace(/\s+/g, '');
  if (!typed.includes('+')) return { seconds: parseMatchTime(text), half: null };
  const added = /^(\d{1,3})\+(\d{1,2})(?::([0-5]\d))?$/.exec(typed);
  const seconds = added ? Number(added[1]) * 60 + Number(added[2]) * 60 + Number(added[3] ?? 0) : NaN;
  if (!added || Number(added[2]) > 20 || seconds > MAX_MATCH_SECONDS) {
    throw new Error(`"${typed}" is not a time on the match clock. Added time is written as 45+2 or 45+1:40: a minute, a plus, and up to 20 minutes more.`);
  }
  return { seconds, half: added[1] === '45' ? 'first' : added[1] === '90' ? 'second' : null };
}

/** @param {number} seconds @returns {string} "21:08" */
export function formatMatchTime(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * The half a time belongs to when nothing else is said. A time from 45:00 on is taken as the
 * second half; a goal in the first half's added time has to be said ("45+2", or the list).
 *
 * @param {number} seconds
 * @returns {'first' | 'second'}
 */
export function halfOf(seconds) {
  return seconds < HALF_TIME ? 'first' : 'second';
}

/**
 * Why a time cannot be in a half, in words for the owner, or '' when it can.
 *
 * @param {number} seconds
 * @param {'first' | 'second'} half
 * @returns {string}
 */
export function halfProblem(seconds, half) {
  if (half === 'first' && seconds >= SURELY_SECOND) return `${formatMatchTime(seconds)} cannot be in the first half.`;
  if (half === 'second' && seconds < HALF_TIME) return `${formatMatchTime(seconds)} cannot be in the second half, which starts at 45:00.`;
  return '';
}

/** A place in a stream or a recording, for the owner: "1:23:45" or "23:45". */
export function formatPlace(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60];
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Read a place in a stream as the owner types it: "1:23:45", "23:45" or seconds.
 *
 * @param {unknown} text
 * @returns {number} seconds
 */
export function parsePlace(text) {
  const typed = String(text ?? '').trim();
  const parts = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/.exec(typed);
  if (parts) return Number(parts[1] ?? 0) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
  if (/^\d{1,5}$/.test(typed)) return Number(typed);
  throw new Error(`"${typed}" is not a place in the stream. Write it as 1:23:45, 23:45 or a number of seconds.`);
}

/**
 * Where the pictures of a stream's strip are taken, in its own seconds: every `every` seconds
 * from the start, up to `length`.
 *
 * @param {number} length   how much of the stream there is, in seconds
 * @param {number} every
 * @returns {number[]}
 */
export function stripPlaces(length, every) {
  if (!(length > 0) || !(every > 0)) return [];
  return Array.from({ length: Math.floor(length / every) + 1 }, (_, k) => k * every).filter((at) => at < length);
}

/**
 * Where the piece shown in the player begins and ends, around a place the owner picked, kept
 * inside the stream.
 *
 * @param {number} at
 * @param {number} length   how much of the stream there is
 * @returns {{ start: number, end: number }}
 */
export function pieceAround(at, length) {
  const end = Math.min(length, Math.max(at, 0) + PIECE_AFTER);
  const start = Math.max(0, Math.min(at, end) - PIECE_BEFORE);
  return { start, end: Math.max(end, Math.min(length, start + 1)) };
}

/**
 * Where an action probably is in one stream, from the goals already marked in it: the nearest
 * marked action in the same half, moved by the difference on the match clock. From the other
 * half, the break is added (or taken off) as well. Only a first guess, to open the strip and the
 * player near it: the owner marks where the goal really is.
 *
 * @param {{ seconds: number, half: 'first' | 'second' }} action
 * @param {Array<{ seconds: number, half: 'first' | 'second', at: number }>} marked   this stream's marked actions; `at` is the mark, in the stream's seconds
 * @returns {number | null} seconds in the stream, or null when nothing is marked in it yet
 */
export function guessPlace(action, marked) {
  const usable = (marked ?? []).filter((one) => Number.isFinite(one?.at) && Number.isFinite(one?.seconds));
  if (usable.length === 0 || !Number.isFinite(action?.seconds)) return null;
  const nearest = (list) => list.reduce((best, one) => (Math.abs(one.seconds - action.seconds) < Math.abs(best.seconds - action.seconds) ? one : best));
  const same = usable.filter((one) => one.half === action.half);
  const from = nearest(same.length > 0 ? same : usable);
  const across = from.half === action.half ? 0 : action.half === 'second' ? USUAL_BREAK : -USUAL_BREAK;
  return Math.max(0, Math.round(from.at + (action.seconds - from.seconds) + across));
}

/**
 * The moment a recording's file begins at, in seconds of the day's clock (since 1970): when it was
 * started, less how far back in the stream it began.
 *
 * @param {{ startedAt: number, late?: number }} recording   `startedAt` in milliseconds
 */
export const beganAt = ({ startedAt, late = 0 }) => startedAt / 1000 - late;

/**
 * Where an action probably is in a recording of a stream that has no goal marked in it yet, from
 * the goals marked in other recordings of the same match (asked for on 2026-12-20: the first goal
 * of each stream opened nowhere). Recordings are made as the streams play, so the same goal is in
 * all of them at about the same time of day, give or take each stream's own delay. The moment is
 * guessed on that clock as `guessPlace` does on a stream's.
 *
 * @param {{ seconds: number, half: 'first' | 'second' }} action
 * @param {Array<{ seconds: number, half: 'first' | 'second', at: number, began: number }>} marked   marks in recordings; `began` is `beganAt` of the recording
 * @returns {number | null} seconds since 1970, or null when nothing is marked in any recording
 */
export function guessMoment(action, marked) {
  return guessPlace(action, (marked ?? []).filter((one) => Number.isFinite(one?.began)).map((one) => ({ ...one, at: one.began + one.at })));
}

/**
 * Where a clip around a mark begins and ends in its stream, and how long it is: MARK_BEFORE before
 * the mark to MARK_AFTER after it, begun no earlier than the stream's start.
 *
 * @param {number} at   the mark, in the stream's seconds
 * @returns {{ start: number, end: number }}
 */
export function clipAround(at) {
  return { start: Math.max(0, at - MARK_BEFORE), end: at + MARK_AFTER };
}
