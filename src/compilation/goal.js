// A goal's own video beside every reaction to it (asked for on 2026-12-09).
//
// The owner sets it once, on the card in the timeline: the goal's video, the second of the
// goal in it, and how long after the goal it is shown. Every video under that card, up to the
// next card, then gets the goal's video beside it, lined up so the goal comes at the same
// moment in both. Nothing is looked up: the owner gives the second by hand.
//
// Nothing here touches a file or a program, so the engine (build.js) and the Compilations page
// both use it, and the page does none of this arithmetic itself.
import { afterGoal } from '../marks/sums.js';

/** How long after the goal its video stays beside a reaction, until the owner says otherwise. */
export const GOAL_SHOWN_AFTER = 10;

/**
 * How much of the split screen the streamer has while the goal's video is beside it (asked for on
 * 2026-12-19: "2/3, 1/2, 3/4 of screen and remaining for goal video"). Set on the card, for every
 * video under it. Half is how it was before, and a card saved before has it.
 */
export const GOAL_SHARES = { '1/2': 1 / 2, '2/3': 2 / 3, '3/4': 3 / 4 };

/**
 * The two parts of the frame while a goal's video is beside a reaction. In a wide frame the
 * streamer is on the left and the goal on the right; in a tall one the goal is on top and the
 * streamer below. Both are a whole, even number of pixels and together fill the frame.
 *
 * @param {{ width: number, height: number }} size
 * @param {keyof typeof GOAL_SHARES} [share]   the streamer's part
 * @returns {{ wide: boolean, main: { width: number, height: number }, second: { width: number, height: number } }}
 */
export function goalSplit({ width, height }, share = '1/2') {
  const wide = width >= height;
  const whole = wide ? width : height;
  const mainPart = Math.round((whole * (GOAL_SHARES[share] ?? 1 / 2)) / 2) * 2;
  return wide
    ? { wide, main: { width: mainPart, height }, second: { width: width - mainPart, height } }
    : { wide, main: { width, height: mainPart }, second: { width, height: height - mainPart } };
}

const milli = (seconds) => Math.round(seconds * 1000) / 1000;

/**
 * Where the goal is in a reaction clip's file, in seconds: the moment the owner marked, where the
 * streamer sees the goal. Without a mark it is only a guess from the streamer's on-screen timer,
 * a second or three off: the timer shows whole seconds, and a streamer's scoreboard is not in
 * step with the picture he watches (measured on nine of the owner's clips on 2026-12-09: the
 * shout came from 1 s before to 2 s after the timer's moment). The guess is worked out from the file's length: a clip is
 * cut to end a set time after the goal but begins a little before the time asked for, on a
 * keyframe, so the end is the side to count from. That time is 20 seconds for a clip made from
 * the owner's mark (its name says so, `afterGoal`) and 25 for the clips found by the match timer
 * before 2026-12-13. For a clip made from a mark the guess is the mark itself.
 *
 * Since 2026-12-13 a clip made from a mark also carries the mark in the file (`goalMark`, read by
 * `probe` from its tag; asked for so the mark made in "Mark goals by hand" is used as it is, and
 * only the goal's own video is marked in the compilation). That comes after a mark made on the
 * Compilations page and before counting back from the end.
 *
 * @param {{ goalAt?: number | null, name?: string }} clip
 * @param {number} clipSeconds   the file's length
 * @param {number | null} [fileMark]   the mark kept in the clip's file, if it has one
 */
export function goalInClip(clip, clipSeconds, fileMark = null) {
  if (typeof clip.goalAt === 'number') return clip.goalAt;
  if (typeof fileMark === 'number' && Number.isFinite(fileMark) && fileMark >= 0 && fileMark <= clipSeconds) return milli(fileMark);
  return milli(Math.max(0, clipSeconds - afterGoal(clip.name)));
}

/**
 * Where the goal's moment in a clip comes from, for the page to say: the owner's mark on the
 * Compilations page, the mark kept in the clip, or the usual place counted back from its end.
 *
 * @returns {'marked' | 'file' | 'usual'}
 */
export function goalSourceOf(clip, clipSeconds, fileMark = null) {
  if (typeof clip.goalAt === 'number') return 'marked';
  return typeof fileMark === 'number' && Number.isFinite(fileMark) && fileMark >= 0 && fileMark <= clipSeconds ? 'file' : 'usual';
}

/**
 * Line a reaction clip up with the goal's video.
 *
 * Both start together at the beginning of the segment, as a second video always does. A clip
 * plays from its first second, however long its file is (30 to 35 seconds for a fetched part:
 * for an hour on 2026-12-09 every clip was begun 5 s before its goal, and the owner had that
 * taken out again). Only when the goal's video has less before the goal than the clip has does
 * the clip begin later, with the goal video's first frame, instead of the goal's video coming in late.
 *
 * @param {object} given
 * @param {{ at: number, after: number }} given.goal   the goal's second in its video, and how long after it the video is shown
 * @param {number} given.goalSeconds                   the goal video's length
 * @param {{ start?: number | null, end?: number | null, goalAt?: number | null }} given.clip
 * @param {number} given.clipSeconds                   the clip's length
 * @param {number | null} [given.clipMark]              the mark kept in the clip's file, if any (`goalInClip`)
 * @returns {{ problem: string } | { start: number, later: number, from: number, to: number, seconds: number, meet: number }}
 *   `start`: where the clip begins, in its own seconds; `later`: how much later that is than
 *   was asked; `from`, `to`: the part of the goal's video shown; `seconds`: how long the screen
 *   is split (0: this clip begins after the goal's video is over, and is shown alone);
 *   `meet`: the moment of the segment where the goal is
 */
export function lineUpGoal({ goal, goalSeconds, clip, clipSeconds, clipMark = null }) {
  if (typeof goal?.at !== 'number') return { problem: 'the goal\'s second in its video is not set yet' };
  if (goal.at > goalSeconds + 0.05) return { problem: `the goal's second (${goal.at}) is after the end of its video, which is ${milli(goalSeconds)} s long` };
  const inClip = goalInClip(clip, clipSeconds, clipMark);
  const asked = clip.start ?? 0;
  const end = Math.min(clip.end ?? clipSeconds, clipSeconds);
  // The clip may begin no earlier than the goal video's first frame would be.
  const start = milli(Math.max(asked, inClip - goal.at));
  if (start >= end - 0.05) return { problem: 'the clip ends before the goal\'s video would begin. Check the goal\'s second in this clip, or show this clip without the goal\'s video' };
  const meet = milli(inClip - start);
  const from = milli(Math.max(0, goal.at - meet));
  const to = milli(Math.min(goal.at + goal.after, goalSeconds));
  return { start, later: milli(start - asked), from, to, seconds: milli(Math.max(0, Math.min(to - from, end - start))), meet };
}
