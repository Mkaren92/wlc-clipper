// The time on a match's clock, as a streamer's own match timer shows it ("21:08", "68:55"),
// and how readings of that timer are put together. Asked for on 2026-11-29: the owner gives the
// exact second of a goal on the match clock, and the tool finds that second in every stream by
// reading the timer on the streamer's screen.
//
// No Node imports: the Download page checks a time with the same functions as the engine.

/** The timer starts the second half at 45:00, whatever was added to the first. */
export const HALF_TIME = 45 * 60;
/** A timer showing 60:00 or more is in the second half for certain: no first half is given 15 minutes more. */
export const SURELY_SECOND = 60 * 60;
/** The longest time a match timer can show here: extra time and what is added to it. */
export const MAX_MATCH_SECONDS = 150 * 60;
/** How many streams and how many actions one request may hold. */
export const MAX_TIMER_STREAMS = 20;
export const MAX_TIMER_ACTIONS = 20;
/** A clip starts this long before the action's time and ends this long after (the owner's choice, 2026-11-29). */
export const TIMER_BEFORE = 5;
export const TIMER_AFTER = 25;

/**
 * Read a time on the match clock: minutes and seconds, "21:08" or "107:00".
 *
 * @param {unknown} text
 * @returns {number} seconds since the timer's 00:00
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
 * (asked for on 2026-12-10: "45+2 ... if I paste 47:00 it will move to second half"). Added time
 * says which half it is in; a plain time does not. 45+1:40 is 46:40 on a clock that runs on.
 * Any other minute can have time added to it the same way ("77+2:31" is 79:31; the owner typed
 * that the same day), and says nothing about the half.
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
 * second half; a goal in the first half's added time (45:00 to about 50:00) has to be said.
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

/**
 * Where a running timer stands, from several looks at it.
 *
 * Each look is one moment, `t` seconds on some clock (a file's, or the stream's), with what the
 * timer was read as there. A look can hold several readings, because the picture is read in
 * several ways and they do not always agree. A timer that runs shows `t - offset` at every
 * moment, for one `offset`. So each look votes once for every offset its readings give, and the
 * offset most looks vote for wins.
 *
 * Votes are counted across moments, not across ways of reading: on 2026-11-29 sixteen ways read
 * one frame's 52:40 as 52:00, all wrong together, while no misreading repeats from one second to
 * the next with the same offset. A timer that stands still (00:00 before kickoff) gives a
 * different offset at every look and so never agrees, which is what tells it from a running one.
 *
 * @param {{ t: number, readings: number[] }[]} looks
 * @param {{ atLeast?: number }} [options]   how many looks must agree
 * @returns {{ offset: number, looks: number, of: number } | null} null when the looks do not agree
 */
export function agreedOffset(looks, { atLeast = 3 } = {}) {
  /** @type {Map<number, number>} offset in hundredths -> looks that gave it */
  const votes = new Map();
  for (const look of looks) {
    const given = new Set(look.readings.map((reading) => Math.round((look.t - reading) * 100)));
    for (const key of given) votes.set(key, (votes.get(key) ?? 0) + 1);
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0 || ranked[0][1] < atLeast) return null;
  // Two offsets with the same support: the looks do not say which.
  if (ranked.length > 1 && ranked[1][1] === ranked[0][1]) return null;
  return { offset: ranked[0][0] / 100, looks: ranked[0][1], of: looks.length };
}
