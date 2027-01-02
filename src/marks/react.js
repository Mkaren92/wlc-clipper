// "Find the reactions" (asked for on 2026-12-31): where each streamer reacts to each action of a
// match, worked out from how loud all the recorded streams are. The measurements behind every number
// here are in docs/decisions.md, "Finding each streamer's reaction".
//
// Streams of one match show the same goal at very different times of day (74 s apart in the match it
// was measured on), and one stream's loudest moment is often not the goal. So the question is put
// once for the whole match: which kick-off of each half, and which delay of each stream at each
// action, fit best together? A fit is good when every stream is loud at the typed times, when the
// streams are alike over the half once moved by their delays, and when a stream keeps its delay from
// one action to the next. The owner's marks fix the delay where they are, and the rest follow.
//
// Only sums: no file, no program and no Node import. It takes seconds of one processor, so the desk
// runs it in a program of its own (reactProcess.js) and never in the dashboard, which is reading live
// streams meanwhile.
import { HALF_TIME } from './sums.js';

/** Seconds of one step of loudness. */
export const STEP = 0.1;
const steps = (seconds) => Math.round(seconds / STEP);
/**
 * How far before and after the middle of the streams one stream may be, in steps. The widest seen was
 * 42 s before and 52 s after. Counted from the marks of only a few streams, which may be the first or
 * the last of them, both ways are further.
 */
const FROM_MIDDLE = { low: steps(-60), high: steps(80) };
const FROM_ONE = { low: steps(-110), high: steps(110) };
/** Two delays this close are the same delay: what a person marks is not finer than that. */
const SAME = steps(1.5);
/** A typed time may be this far off, tried in steps of half a second. */
const SLIP = steps(5);
const SLIP_STEP = steps(0.5);
/** Another place counts as another answer from here on. */
const ELSEWHERE = steps(6);
/** The first half kicks off this long after the planned time, and the second this long after that, in seconds. */
const FIRST_KICK = [-60, 6 * 60];
const SECOND_KICK = [61 * 60, 76 * 60];
/**
 * The second half never kicks off sooner than this after the first: 45 minutes, the break and a minute
 * added. With one goal in a half there is nothing else to tell it from a big chance two minutes later.
 */
const BETWEEN_KICKS = 61 * 60;
/**
 * An action is entered after it happened, never before, and often minutes after (2 to 5.5 on 2027-01-02, and
 * one 43 minutes): so when it was tapped only says when it was at the latest. This many seconds are
 * allowed for a time typed a little off. With no plan, it is looked for this far back.
 */
const TAP_EARLY = 15;
const TAP_BACK = 10 * 60;
/** The settings each question is asked with: an answer is sure only when all of them give it. */
const WAYS = [
  { smooth: 10, wide: 30 },
  { smooth: 20, wide: 30 },
  { smooth: 10, wide: 60 },
  { smooth: 20, wide: 60 },
];
/** How much the likeness of the streams counts beside their loudness, and what a jump from one action to the next costs. */
const LIKENESS = 2;
const JUMP = 6;
/**
 * What a jump over half time costs in the second look. A streamer who pauses the match at half time goes on
 * with another delay (the owner's case: 15 s behind, then 35), and with JUMP there the second half was
 * looked for at the first half's delay, now and then surely and wrongly. So an answer is sure only when
 * it stays the same with the delay free to change there.
 */
const JUMP_AT_HALF_TIME = 0;
/**
 * How many beginnings the search is made from. With 30 the answer moved a little with the order of the
 * streams; from 100 on it stood still. A large match gets fewer, or it would take minutes.
 */
const startsFor = (streams, actions) => Math.min(100, Math.max(30, Math.round(3600 / (streams * actions))));
/** Room kept at both ends of the match for places outside it, in steps. */
const ROOM = steps(600);
/**
 * An answer is sure when it is this much better than the next best place, and every way of asking,
 * and the second look over half time, gives it within AGREE seconds. With fewer streams that was wrong too often (one in eight of the
 * sure ones with 6 streams, one in six with 4 or 5), so it then takes a mark of the owner's in the
 * same stream, and with fewer than ENOUGH_MARKED nothing is sure.
 */
const SURE = 3;
const AGREE = 3;
export const ENOUGH = 7;
export const ENOUGH_MARKED = 5;
/**
 * An answer that is not sure is almost sure when it is this much better than the next best place and
 * three of the four ways give it within AGREE seconds. The owner asked for clips that are right in more
 * than three of four cases (2026-12-31): measured, these were in 95 of 100 with 8 streams, 90 with 7 and
 * about 80 with 5 or 6, and in 72 with 4, which is why fewer than ENOUGH_ALMOST streams give none. The
 * second look over half time is not asked for here: asking for it threw away half of the right ones.
 */
const ALMOST = 1;
const ALMOST_WAYS = 3;
export const ENOUGH_ALMOST = 5;

/** Always the same numbers for the same match, so asking again gives the same answer. */
function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (value, low, high) => (value < low ? low : value > high ? high : value);
const median = (values) => {
  const sorted = Float64Array.from(values).sort();
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** The mean of the `n` steps around each step. */
function smoothed(x, n) {
  const before = n >> 1;
  const out = new Float64Array(x.length);
  let sum = 0;
  for (let i = 0; i < Math.min(x.length, n - before - 1); i++) sum += x[i];
  for (let i = 0; i < x.length; i++) {
    const enters = i + n - before - 1;
    if (enters < x.length) sum += x[enters];
    if (i - before - 1 >= 0) sum -= x[i - before - 1];
    out[i] = sum / n;
  }
  return out;
}

/**
 * How unusual the loudness of each step is for this recording: 0 for its quietest, 1 for the loudest
 * tenth, 2 for the loudest hundredth, at most 3. By rank, so a microphone that is silent between
 * sentences and one with music under it can be compared.
 *
 * @param {ArrayLike<number>} levels   decibels, one for each step
 * @param {number} smooth
 */
export function surprise(levels, smooth) {
  const power = smoothed(Float64Array.from(levels, (db) => 10 ** (db / 10)), smooth);
  const order = Uint32Array.from(power, (_, i) => i).sort((a, b) => power[a] - power[b]);
  const out = new Float64Array(power.length);
  order.forEach((at, rank) => (out[at] = Math.min(3, -Math.log10(1 - (rank / order.length) * 0.9999))));
  return out;
}

const turns = new Map();
/** The turns of a Fourier transform of `n` numbers, worked out once. */
function turnsOf(n) {
  if (!turns.has(n)) turns.set(n, { cos: Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((2 * Math.PI * k) / n)), sin: Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((2 * Math.PI * k) / n)) });
  return turns.get(n);
}

/** An in-place Fourier transform of 2^k numbers. */
function fourier(re, im, back = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  const { cos, sin } = turnsOf(n);
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const every = n / size;
    for (let from = 0; from < n; from += size) {
      for (let k = 0; k < half; k++) {
        const a = from + k;
        const b = a + half;
        const c = cos[k * every];
        const q = back ? sin[k * every] : -sin[k * every];
        const r = re[b] * c - im[b] * q;
        const i = re[b] * q + im[b] * c;
        re[b] = re[a] - r;
        im[b] = im[a] - i;
        re[a] += r;
        im[a] += i;
      }
    }
  }
}

/**
 * How alike each two streams are when the second is a number of steps behind the first, for every
 * number up to `most`: 0 for no more than chance, more the further it stands out.
 *
 * @returns {Float32Array[][]}   `[a][b][lag + most]`
 */
function likeness(features, from, to, most) {
  const length = Math.max(0, to - from);
  const size = 2 ** Math.ceil(Math.log2(Math.max(2, 2 * length, 4 * most)));
  const waves = features.map((feature) => {
    const re = new Float64Array(size);
    let mean = 0;
    for (let i = 0; i < length; i++) mean += feature[from + i] / length;
    for (let i = 0; i < length; i++) re[i] = feature[from + i] - mean;
    const im = new Float64Array(size);
    fourier(re, im);
    return { re, im };
  });
  const out = features.map(() => features.map(() => null));
  for (let a = 0; a < features.length; a++) {
    for (let b = a + 1; b < features.length; b++) {
      const re = new Float64Array(size);
      const im = new Float64Array(size);
      for (let i = 0; i < size; i++) {
        re[i] = waves[a].re[i] * waves[b].re[i] + waves[a].im[i] * waves[b].im[i];
        im[i] = waves[a].re[i] * waves[b].im[i] - waves[a].im[i] * waves[b].re[i];
      }
      fourier(re, im, true);
      const near = smoothed(Float64Array.from({ length: 2 * most + 1 }, (_, i) => re[(i - most + size) % size]), 15);
      const middle = median(near);
      const usual = 1.48 * median(near.map((value) => Math.abs(value - middle)));
      const ahead = Float32Array.from(near, (value) => (usual > 1e-9 ? clamp((value - middle) / usual, 0, 8) ** 2 / 2 : 0));
      out[a][b] = ahead;
      out[b][a] = ahead.slice().reverse();
    }
  }
  return out;
}

/** The best value within SAME of each place. */
function spread(x) {
  const out = Float32Array.from(x);
  for (let away = 3; away <= SAME; away += 3) {
    for (let i = 0; i + away < x.length; i++) {
      if (x[i + away] > out[i]) out[i] = x[i + away];
      if (x[i] > out[i + away]) out[i + away] = x[i];
    }
  }
  return out;
}
const highest = (x, from = 0, to = x.length) => {
  let at = from;
  for (let i = from + 1; i < to; i++) if (x[i] > x[at]) at = i;
  return at;
};

/**
 * When each half may have kicked off, in seconds of the day's clock, from what is known: when its
 * actions were tapped, the planned kick-off, or the other half. Null when nothing says it.
 *
 * @param {{ actions: { seconds: number, half: 'first' | 'second', tap?: number | null }[], kickoff: number | null, marks: { action: number, at: number }[] }} given
 * @returns {{ first: [number, number] | null, second: [number, number] | null }}
 */
export function kickoffs({ actions, kickoff, marks }) {
  const clock = (action) => action.seconds - (action.half === 'second' ? HALF_TIME : 0);
  const planned = { first: kickoff === null ? null : FIRST_KICK.map((s) => kickoff + s), second: kickoff === null ? null : SECOND_KICK.map((s) => kickoff + s) };
  const out = { first: planned.first, second: planned.second };
  for (const half of ['first', 'second']) {
    const marked = marks.filter((mark) => actions[mark.action].half === half).map((mark) => mark.at - clock(actions[mark.action]));
    const tapped = actions.filter((action) => action.half === half && Number.isFinite(action.tap)).map((action) => action.tap - clock(action))
      .filter((at) => planned[half] === null || (at > planned[half][0] && at < planned[half][1]));
    if (marked.length > 0) out[half] = [median(marked), median(marked)];
    else if (tapped.length > 0) {
      const latest = Math.min(...tapped) + TAP_EARLY;
      out[half] = planned[half] === null ? [latest - TAP_BACK, latest] : [planned[half][0], Math.min(planned[half][1], latest)];
    }
  }
  // One half known by a mark says more of the other than the plan does.
  const between = [BETWEEN_KICKS, SECOND_KICK[1] - 60];
  const known = (half) => out[half] && (out[half][0] === out[half][1] || planned[half] === null);
  const tappedOrMarked = (half) => out[half] !== null && out[half] !== planned[half];
  if (known('first') && !tappedOrMarked('second')) out.second = [out.first[0] + between[0], out.first[1] + between[1]];
  else if (known('second') && !tappedOrMarked('first')) out.first = [out.second[0] - between[1], out.second[1] - between[0]];
  return out;
}

/** Ask the question in one way: the best delay of every stream at every action, and how much better it is than the next best. */
function fit({ loud, alike, actions, ranges, pins, length, reach, seed, halfTime = JUMP }) {
  const { low: LOW, high: HIGH } = reach;
  const MOST = HIGH - LOW;
  const GRID = MOST + 1;
  const K = loud.length;
  const A = actions.length;
  const random = randomFrom(seed);
  const halves = [...new Set(actions.map((action) => action.half))];
  const inHalf = Object.fromEntries(halves.map((half) => [half, actions.flatMap((action, i) => (action.half === half ? [i] : []))]));
  const pairWeight = (LIKENESS * 2) / K;
  /** What another delay at this action than at the one before costs. */
  const jump = (i) => (actions[i].half === actions[i - 1].half ? JUMP : halfTime);
  const at = (s, place) => (place >= 0 && place < length ? loud[s][place] : 0);
  const pinned = (i, s) => pins[i][s] !== null;

  // A half with a mark in it is counted from its marks: from the action with the most of them, and
  // the slip of another marked action from the streams marked at both.
  const fixedKick = {};
  const fixedSlip = actions.map(() => null);
  for (const half of halves) {
    const marksOf = (i) => pins[i].flatMap((place, s) => (place === null ? [] : [s]));
    const most = inHalf[half].reduce((best, i) => (marksOf(i).length > marksOf(best).length ? i : best));
    if (marksOf(most).length === 0) continue;
    fixedKick[half] = Math.round(median(marksOf(most).map((s) => pins[most][s] - actions[most].clock)));
    fixedSlip[most] = 0;
    for (const i of inHalf[half]) {
      const both = i === most ? [] : marksOf(i).filter((s) => pinned(most, s));
      if (both.length > 0) fixedSlip[i] = clamp(Math.round(median(both.map((s) => pins[i][s] - actions[i].clock - (pins[most][s] - actions[most].clock)))), -SLIP, SLIP);
    }
  }

  const loudness = loud.map((one) => {
    // With room at both ends, so a place outside the match needs no check: it is not loud there.
    const padded = new Float32Array(length + 2 * ROOM);
    padded.set(one, ROOM);
    return padded;
  });
  const evidence = (s, i, kick, slip, d) => {
    const E = new Float32Array(GRID);
    if (pinned(i, s)) return E.fill(-1e6).fill(0, d[i][s] - LOW, d[i][s] - LOW + 1);
    const { half, clock } = actions[i];
    const weight = pairWeight / inHalf[half].length;
    for (let o = 0; o < K; o++) {
      if (o === s) continue;
      const curve = alike[half][o][s];
      const shift = LOW - d[i][o] + MOST;
      for (let g = 0; g < GRID; g++) E[g] += curve[g + shift];
    }
    const own = loudness[s];
    const from = clamp(kick[half] + clock + slip[i] + LOW + ROOM, 0, own.length - GRID);
    for (let g = 0; g < GRID; g++) E[g] = E[g] * weight + own[from + g];
    return E;
  };
  const forward = (E) => {
    const V = [E[0]];
    for (let i = 1; i < A; i++) {
      const last = V[i - 1];
      const free = last[highest(last)] - jump(i);
      const next = spread(last);
      for (let g = 0; g < GRID; g++) next[g] = E[i][g] + (next[g] > free ? next[g] : free);
      V.push(next);
    }
    return V;
  };
  const pinDelays = (d, kick, slip) => {
    for (let i = 0; i < A; i++) for (let s = 0; s < K; s++) if (pinned(i, s)) d[i][s] = clamp(pins[i][s] - kick[actions[i].half] - actions[i].clock - slip[i], LOW, HIGH);
  };

  let best = null;
  for (let start = 0, starts = startsFor(K, A); start < starts; start++) {
    const base = Int32Array.from({ length: K }, () => Math.round(-250 + random() * 750));
    const kick = Object.fromEntries(halves.map((half) => [half, fixedKick[half] ?? Math.round((ranges[half][0] + ranges[half][1]) / 2)]));
    const slip = actions.map((_, i) => fixedSlip[i] ?? 0);
    // A stream that is marked begins at its mark's delay everywhere, not only where it is marked.
    for (let s = 0; s < K; s++) {
      const i = pins.findIndex((row) => row[s] !== null);
      if (i !== -1) base[s] = clamp(pins[i][s] - kick[actions[i].half] - actions[i].clock - slip[i], LOW, HIGH);
    }
    const d = actions.map(() => Int32Array.from(base));
    let before = '';
    for (let round = 0; round < 30; round++) {
      for (const half of halves) {
        if (fixedKick[half] === undefined) {
          let [from, to] = ranges[half];
          if (halves.length > 1) {
            if (half === 'first') to = Math.max(from, Math.min(to, kick.second - steps(BETWEEN_KICKS)));
            else from = Math.min(to, Math.max(from, kick.first + steps(BETWEEN_KICKS)));
          }
          const sums = new Float32Array(to - from + 1);
          for (const i of inHalf[half]) {
            for (let s = 0; s < K; s++) {
              const shift = from + actions[i].clock + slip[i] + d[i][s];
              const last = Math.min(sums.length, length - shift);
              for (let k = Math.max(0, -shift); k < last; k++) sums[k] += loud[s][k + shift];
            }
          }
          kick[half] = from + highest(sums);
        }
        if (inHalf[half].length > 1) {
          for (const i of inHalf[half]) {
            if (fixedSlip[i] !== null) continue;
            let top = -Infinity;
            for (let one = -SLIP; one <= SLIP; one += SLIP_STEP) {
              let sum = -Math.abs(one) * 0.02 * K;
              for (let s = 0; s < K; s++) if (!pinned(i, s)) sum += at(s, kick[half] + actions[i].clock + one + d[i][s]);
              if (sum > top) [top, slip[i]] = [sum, one];
            }
          }
        }
      }
      pinDelays(d, kick, slip);
      const order = Array.from({ length: K }, (_, s) => s);
      for (let i = K - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      for (const s of order) {
        const V = forward(actions.map((_, i) => evidence(s, i, kick, slip, d)));
        let g = highest(V[A - 1]);
        d[A - 1][s] = g + LOW;
        for (let i = A - 2; i >= 0; i--) {
          const near = highest(V[i], Math.max(0, g - SAME), Math.min(GRID, g + SAME + 1));
          const any = highest(V[i]);
          g = V[i][any] - jump(i + 1) > V[i][near] ? any : near;
          d[i][s] = g + LOW;
        }
      }
      const now = [...d.map((row) => row.join()), ...Object.values(kick), ...slip].join('|');
      if (now === before) break;
      before = now;
    }
    let total = 0;
    for (let i = 0; i < A; i++) {
      const { half, clock } = actions[i];
      const weight = pairWeight / inHalf[half].length;
      for (let s = 0; s < K; s++) {
        if (!pinned(i, s)) total += at(s, kick[half] + clock + slip[i] + d[i][s]);
        for (let o = s + 1; o < K; o++) total += weight * alike[half][s][o][d[i][o] - d[i][s] + MOST];
        if (i > 0 && Math.abs(d[i][s] - d[i - 1][s]) > SAME) total -= jump(i);
      }
    }
    if (best === null || total > best.total) best = { total, d: d.map((row) => Int32Array.from(row)), kick: { ...kick }, slip: [...slip] };
  }

  const { d, kick, slip } = best;
  return actions.map((_, i) => loud.map((__, s) => {
    const E = actions.map((_, j) => evidence(s, j, kick, slip, d));
    const V = forward(E)[i];
    let after = new Float32Array(GRID);
    for (let j = A - 2; j >= i; j--) {
      const next = E[j + 1].map((value, g) => value + after[g]);
      const free = next[highest(next)] - jump(j + 1);
      after = spread(next).map((value) => Math.max(value, free));
    }
    const here = d[i][s] - LOW;
    let mine = -Infinity;
    let other = -Infinity;
    for (let g = 0; g < GRID; g++) {
      const value = V[g] + after[g];
      if (Math.abs(g - here) <= SAME) mine = Math.max(mine, value);
      else if (Math.abs(g - here) > ELSEWHERE) other = Math.max(other, value);
    }
    return { place: kick[actions[i].half] + actions[i].clock + slip[i] + d[i][s], margin: mine - other };
  }));
}

/**
 * Where each streamer reacts to each action.
 *
 * @param {object} given
 * @param {{ parts: { began: number, levels: ArrayLike<number> }[] }[]} given.streams
 *   each stream's recordings: the moment the file begins at, in seconds since 1970, and its loudness for each step
 * @param {{ seconds: number, half: 'first' | 'second', tap?: number | null }[]} given.actions
 *   in the order they happened; `tap` is when it was entered on the Match day page, in seconds since 1970
 * @param {{ action: number, stream: number, at: number }[]} [given.marks]   the owner's own marks, `at` in seconds since 1970
 * @param {number | null} [given.kickoff]   the planned kick-off, in seconds since 1970
 * @returns {{ at: number, sure: boolean, margin: number, apart: number }[][]}
 *   for each action, each stream's moment in seconds since 1970; `margin` is how much better it is than
 *   the next best place, `apart` how far the ways of asking, and the second look over half time, are
 *   from each other in seconds
 */
export function findReactions({ streams, actions, marks = [], kickoff = null }) {
  const zero = Math.min(...streams.flatMap((stream) => stream.parts.map((part) => part.began)));
  const place = (seconds) => steps(seconds - zero);
  const length = Math.max(...streams.flatMap((stream) => stream.parts.map((part) => place(part.began) + part.levels.length)));
  const kicks = kickoffs({ actions, kickoff, marks });
  const halves = [...new Set(actions.map((action) => action.half))];
  if (halves.some((half) => kicks[half] === null)) throw new Error('Nothing says when this match was played.');
  const ranges = Object.fromEntries(halves.map((half) => [half, kicks[half].map(place)]));
  const asked = actions.map((action) => ({ half: action.half, clock: steps(action.seconds - (action.half === 'second' ? HALF_TIME : 0)) }));
  const pins = actions.map(() => streams.map(() => null));
  for (const mark of marks) pins[mark.action][mark.stream] = place(mark.at);

  // A half is counted from its marks where there are any; from those of a few streams, the others may be far off.
  const mostMarked = (half) => Math.max(...asked.map((action, i) => (action.half === half ? pins[i].filter((pin) => pin !== null).length : 0)));
  const reach = halves.some((half) => mostMarked(half) > 0 && mostMarked(half) < streams.length / 2) ? FROM_ONE : FROM_MIDDLE;

  const heard = new Map();
  /** The streams as one way hears them, and how alike they are: the same for the ways with the same `smooth`. */
  const hear = (smooth) => {
    if (!heard.has(smooth)) {
      const features = streams.map((stream) => {
        const all = new Float64Array(length);
        // Recordings of one stream overlap where one broke off and the next went on: the later one is taken from where it begins.
        for (const part of [...stream.parts].sort((a, b) => a.began - b.began)) all.set(surprise(part.levels, smooth), place(part.began));
        return all;
      });
      const alike = Object.fromEntries(halves.map((half) => {
        const middle = (ranges[half][0] + ranges[half][1]) / 2;
        const [from, to] = half === 'first' ? [middle - steps(270), middle + steps(2850)] : [middle - steps(360), middle + steps(2880)];
        return [half, likeness(features, clamp(Math.round(from), 0, length), clamp(Math.round(to), 0, length), reach.high - reach.low)];
      }));
      heard.set(smooth, { features, alike });
    }
    return heard.get(smooth);
  };
  const ask = ({ smooth, wide }, halfTime) => {
    const { features, alike } = hear(smooth);
    const loud = features.map((feature) => Float32Array.from(smoothed(feature, wide), (value) => value * Math.LN10));
    return fit({ loud, alike, actions: asked, ranges, pins, length, reach, seed: 1, halfTime });
  };
  const answers = WAYS.map((way) => ask(way, JUMP));
  // Actions of one half have no half time between them, and the second look would be the first again.
  const again = halves.length > 1 ? ask(WAYS[0], JUMP_AT_HALF_TIME) : answers[0];
  const enough = streams.map((_, s) => streams.length >= (marks.some((mark) => mark.stream === s) ? ENOUGH_MARKED : ENOUGH));

  return actions.map((_, i) => streams.map((_, s) => {
    const all = answers.map((answer) => answer[i][s]);
    const between = (Math.max(...all.map((one) => one.place)) - Math.min(...all.map((one) => one.place))) * STEP;
    const apart = Math.max(between, Math.abs(again[i][s].place - all[0].place) * STEP);
    const { margin } = all[0];
    // The first way is the one that did best where it was measured; the others say whether it can be believed.
    const sure = margin >= SURE && apart <= AGREE && enough[s];
    const alike = all.filter((one) => Math.abs(one.place - all[0].place) * STEP <= AGREE).length;
    const almost = !sure && margin >= ALMOST && alike >= ALMOST_WAYS && streams.length >= ENOUGH_ALMOST;
    return { at: zero + all[0].place * STEP, sure, almost, margin, apart };
  }));
}
