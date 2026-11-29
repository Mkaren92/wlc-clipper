// Reading the match timer a streamer shows on screen, off a video file: where it is in the
// picture, and what it says second by second. ffmpeg cuts the pictures and Tesseract reads them
// (`sudo apt install tesseract-ocr`); both are started through run(), so Stop works.
//
// Measured on 2026-11-29 on three streams of one match, whose timers were black on red, black
// on white and white on grey. See docs/decisions.md, "Clips at a match time".
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { probe } from '../probe.js';
import { isStopped, run } from '../run.js';
import { MAX_MATCH_SECONDS } from './matchTime.js';

/**
 * Where the timer is in the picture, in the video's own pixels.
 *
 * @typedef {{ x: number, y: number, w: number, h: number }} TimerBox
 */

/**
 * What stands in for the reader in tests.
 *
 * @typedef {object} TimerReader
 * @property {() => Promise<boolean>} isInstalled
 * @property {(file: string, options: { at: number, seconds: number, near?: TimerBox | null }) => AsyncIterable<TimerBox>} places
 *   places in the picture where something that looks like a timer stands, one after another as
 *   they are found; the caller stops asking once one of them turns out to be a running timer.
 *   With `near`, only around that place, which is quick
 * @property {(file: string, options: { from: number, count: number, box: TimerBox }) => Promise<TimerBox[]>} [fit]
 *   boxes fitted to the timer inside `box`, from what changes there second by second: the
 *   timer's own rows, in several widths from the narrowest; none when nothing was found
 * @property {(file: string, options: { from: number, count: number, box: TimerBox }) => Promise<{ t: number, readings: number[] }[]>} read
 *   one look a second from `from`: what the box was read as, in seconds on the match clock, by
 *   each way of reading that gave a time (see agreedOffset in matchTime.js)
 */

// One picture a second: the first frame, then the first frame a full second after the one taken
// before, so the look at `from + k` is the picture shown at that moment. (ffmpeg's `fps=1` was
// tried first and took the picture up to a second later, or not, depending on whether a frame
// stood exactly at `from`; a timer read that way is a second out half the time.) The pictures
// are then numbered one after another, so none is written twice to fill the gap between them.
const EACH_SECOND = "select='isnan(prev_selected_t)+gte(t-prev_selected_t,1)',setpts=N/FRAME_RATE/TB";
const QUIET = ['-hide_banner', '-loglevel', 'error', '-y'];
// A picture the reader cannot read counts as nothing read; a stop is still a stop.
const nothingRead = (error) => {
  if (isStopped()) throw error;
  return { stdout: '' };
};

// The ways a box is prepared before it is read. Light text on dark is turned over, because the
// reader does better with dark text; three times the size helps thin and narrow digits. Which way
// reads best differs from one streamer's timer to the next, so all are tried and the looks vote.
const WAYS = [
  ['plain', 'format=gray'],
  ['turned', 'format=gray,negate'],
  ['large', 'scale=iw*3:ih*3:flags=lanczos,format=gray'],
  ['large-turned', 'scale=iw*3:ih*3:flags=lanczos,format=gray,negate'],
];
// Tesseract's "one line of text" and "one line, as it is": each read some timers the other did not.
const LINE_MODES = ['7', '13'];
// Only what a timer can hold.
const TIMER_LETTERS = ['-c', 'tessedit_char_whitelist=0123456789:'];
// "Scattered text": a few digits somewhere in a picture full of other things.
const SCATTERED = ['--psm', '11', 'tsv'];
const ONE_LINE = ['--psm', '7', 'tsv'];

// How a picture is looked through for the timer: the whole of it, and bands a third of its height
// (the top and the bottom first, where a scoreboard usually is), each at more than one size. No
// one way finds every timer: on 2026-11-29 a white timer on a see-through grey plate was found in
// the top band in 4 frames of 4 and in the whole picture in none, a black one on white in the
// whole picture at twice its size in 4 of 4 and in the top band at its own size in none. The
// cheap ways come first; `top` and `height` are parts of the picture's height.
const WHOLE = { top: 0, height: 1 };
const BANDS = [0, 2 / 3, 1 / 6, 1 / 2, 1 / 3].map((top) => ({ top, height: 1 / 3 }));
const LOOKS = [
  { ...WHOLE, scale: 1 },
  ...BANDS.map((band) => ({ ...band, scale: 1 })),
  { ...WHOLE, scale: 2 },
  ...BANDS.map((band) => ({ ...band, scale: 2 })),
  ...BANDS.map((band) => ({ ...band, scale: 3 })),
];
// How many seconds of a probe are looked through for the timer. Each takes 15 to 20 s when
// nothing is there to find (measured: 30 to 40 s for the two), which is what a probe during
// half-time costs.
const FIND_SECONDS = 2;
// A timer is two to five times as wide as it is high (21:08 to 107:00). What the reader found
// taller than that has taken in something above or below the timer.
const isTimerShaped = (box) => box.w / box.h >= 1.6 && box.w / box.h <= 5.5;
// How far the box reaches beyond the digits that were found, in parts of their height: room on
// the left for a third minute digit (100:00), and a little all round so no digit touches the edge.
const ROOM = { left: 0.6, right: 0.45, above: 0.3, below: 0.3 };

const TIMER = /^(\d{1,3}):([0-5]\d)$/;

/** A reading as seconds on the match clock, or null when it is not a time. */
export function timerValue(text) {
  const found = TIMER.exec(String(text).replace(/\s+/g, ''));
  if (!found) return null;
  const seconds = Number(found[1]) * 60 + Number(found[2]);
  return seconds <= MAX_MATCH_SECONDS ? seconds : null;
}

/**
 * The box to cut out for a timer whose digits were found at `word`, kept inside the picture.
 *
 * @param {TimerBox} word   the digits themselves
 * @param {{ width: number, height: number }} picture
 * @returns {TimerBox}
 */
export function boxAround(word, picture) {
  const x = Math.max(0, Math.floor(word.x - word.h * ROOM.left));
  const y = Math.max(0, Math.floor(word.y - word.h * ROOM.above));
  const right = Math.min(picture.width, Math.ceil(word.x + word.w + word.h * ROOM.right));
  const bottom = Math.min(picture.height, Math.ceil(word.y + word.h + word.h * ROOM.below));
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * Words that look like a timer in Tesseract's table of what it found on a picture.
 *
 * @param {string} table   Tesseract's TSV output
 * @param {{ scale?: number, left?: number, top?: number }} [piece]
 *   how much the piece was enlarged before it was read, and where it sits in the whole picture
 * @returns {TimerBox[]} in the whole picture's own pixels
 */
export function timerWords(table, { scale = 1, left = 0, top = 0 } = {}) {
  const words = [];
  for (const line of table.split('\n').slice(1)) {
    const cells = line.split('\t');
    // A colon is sometimes read as a full stop.
    if (cells.length < 12 || timerValue(cells[11].trim().replace('.', ':')) === null) continue;
    const [x, y, w, h] = cells.slice(6, 10).map((cell) => Number(cell) / scale);
    if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) words.push({ x: x + left, y: y + top, w, h });
  }
  return words;
}

// How much a pixel must change between looks to count as changed, of 255. The noise of a
// compressed stream stays well under it; a digit turning into another is black against white.
const CHANGED = 48;

/**
 * The digit-shaped spots that changed between pictures of the same region: small, higher than
 * wide, and on a plate that stands still around them.
 *
 * @param {Uint8Array[]} frames   one byte a pixel, row by row
 * @returns {(TimerBox & { pixels: number })[]}
 */
function digitSpots(frames, width, height) {
  const changed = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    let low = 255;
    let high = 0;
    for (const frame of frames) {
      if (frame[i] < low) low = frame[i];
      if (frame[i] > high) high = frame[i];
    }
    if (high - low >= CHANGED) changed[i] = 1;
  }
  // Spots of changed pixels that touch, with each one's box and size.
  const seen = new Uint8Array(width * height);
  const spots = [];
  for (let start = 0; start < width * height; start++) {
    if (!changed[start] || seen[start]) continue;
    const spot = { left: width, right: 0, top: height, bottom: 0, pixels: 0 };
    const waiting = [start];
    seen[start] = 1;
    while (waiting.length > 0) {
      const at = waiting.pop();
      const x = at % width;
      const y = (at - x) / width;
      spot.pixels += 1;
      if (x < spot.left) spot.left = x;
      if (x > spot.right) spot.right = x;
      if (y < spot.top) spot.top = y;
      if (y > spot.bottom) spot.bottom = y;
      // Strokes of one digit that changed apart from each other still count as one spot.
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (changed[next] && !seen[next]) {
            seen[next] = 1;
            waiting.push(next);
          }
        }
      }
    }
    spots.push(spot);
  }
  // How much of a rectangle changed, as a part of it.
  const changedIn = (left, top, right, bottom) => {
    let count = 0;
    let all = 0;
    for (let y = Math.max(0, top); y <= Math.min(height - 1, bottom); y++) {
      for (let x = Math.max(0, left); x <= Math.min(width - 1, right); x++) {
        all += 1;
        count += changed[y * width + x];
      }
    }
    return all === 0 ? 0 : count / all;
  };
  return spots.map((spot) => ({ x: spot.left, y: spot.top, w: spot.right - spot.left + 1, h: spot.bottom - spot.top + 1, pixels: spot.pixels })).filter((cell) => {
    // Digit-shaped: big enough to be read, higher than wide, and filled by the strokes that changed.
    if (cell.h < MIN_DIGIT || cell.h > height * 0.9 || cell.w < cell.h * 0.2 || cell.w > cell.h * 0.95) return false;
    if (cell.pixels < cell.w * cell.h * 0.2) return false;
    // On a plate that stands still: little changes just above, below and to the right of it.
    // (To the left stands the next digit, which may have changed too.)
    const edge = Math.max(2, Math.round(cell.h / 4));
    const around = [
      changedIn(cell.x, cell.y - edge, cell.x + cell.w - 1, cell.y - 2),
      changedIn(cell.x, cell.y + cell.h + 1, cell.x + cell.w - 1, cell.y + cell.h + edge - 1),
      changedIn(cell.x + cell.w + 1, cell.y, cell.x + cell.w + edge - 1, cell.y + cell.h - 1),
    ];
    return around.every((part) => part < 0.15);
  });
}

/**
 * The last digit of a running timer, found by what changes: from each second to the next it is
 * the one small spot that is different, every time in the same place, on a plate that stands
 * still. It gives what the reader's own word boxes do not, the digits' true height and their
 * right end (on a busy scoreboard a 46-pixel timer came back 104 to 117 pixels high, with the
 * flag beside it taken in, and a box like that stopped reading when the score changed).
 *
 * Each second is compared with the next by itself. Over several seconds at once the digit
 * before it changes too whenever a ten is passed (21:09 to 21:10), and the two run together
 * into one spot twice as wide.
 *
 * @param {Uint8Array[]} frames   the same region a second apart, one byte a pixel, row by row
 * @param {number} width
 * @param {number} height
 * @returns {TimerBox | null} the digit's cell inside the region, or null when nothing like it is there
 */
export function changingDigit(frames, width, height) {
  if (frames.length < 3 || frames.some((frame) => frame.length < width * height)) return null;
  /** Spots in the same place from one pair of seconds to the next: the same right end and the same rows. */
  const places = [];
  for (let k = 0; k + 1 < frames.length; k++) {
    for (const spot of digitSpots([frames[k], frames[k + 1]], width, height)) {
      const place = places.find(({ spots: [first] }) => Math.abs(first.x + first.w - (spot.x + spot.w)) <= 3 && Math.abs(first.y - spot.y) <= 3 && Math.abs(first.h - spot.h) <= 4);
      if (place) place.spots.push(spot);
      else places.push({ spots: [spot] });
    }
  }
  // The last digit changes every second, so its place is found in most pairs; anything found in
  // one pair only (the digit before it, a light that blinked) is not it. Of two places found as
  // often, the one further right is the last digit.
  const often = places.filter((place) => place.spots.length >= Math.max(2, (frames.length - 1) / 2));
  if (often.length === 0) return null;
  const { spots } = often.reduce((a, b) => (b.spots.length > a.spots.length || (b.spots.length === a.spots.length && b.spots[0].x > a.spots[0].x) ? b : a));
  // A digit's own shape changes with the digit, so the cell is everything its spots covered.
  const left = Math.min(...spots.map((spot) => spot.x));
  const top = Math.min(...spots.map((spot) => spot.y));
  const right = Math.max(...spots.map((spot) => spot.x + spot.w));
  const bottom = Math.max(...spots.map((spot) => spot.y + spot.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// A digit lower than this many pixels is too small to be read; a smaller spot is something else.
const MIN_DIGIT = 14;
// How wide a timer's digits are, in their own heights, from narrow lettering to wide: the three
// timers of 2026-11-29 were 2.1 to 2.3 (82 to 92 by 40), 2.6 (118 by 46) and 3.5 (120 by 34).
const TIMER_WIDTHS = [2.2, 2.55, 2.9, 3.25, 3.6, 3.95, 4.3];

/** Whether two boxes are the same finding: the same place and the same size, give or take a quarter of the height. */
function sameBox(a, b) {
  const slack = Math.min(a.h, b.h) / 4;
  return Math.abs(a.x - b.x) < slack && Math.abs(a.y - b.y) < slack && Math.abs(a.w - b.w) < slack && Math.abs(a.h - b.h) < slack;
}

/** The picture of `name` at the `k`-th second (from 0), as ffmpeg numbered it. */
const pictureName = (name, k) => `${name}-${String(k + 1).padStart(3, '0')}.png`;

/** Tesseract's table of the words on one picture in `dir`, or nothing when it could not read it. */
async function wordsTable(dir, picture, mode = SCATTERED) {
  const { stdout } = await run('tesseract', [picture, 'stdout', ...mode], { cwd: dir, timeout: 2 * 60 * 1000 }).catch(nothingRead);
  return stdout;
}

/** Cut a piece out of a picture in `dir` and enlarge it. The names are bare: ffmpeg runs in the folder. */
async function cutPiece(dir, picture, { x, y, w, h, scale }, name) {
  await run('ffmpeg', [...QUIET, '-i', picture, '-vf', `crop=${w}:${h}:${x}:${y},scale=iw*${scale}:ih*${scale}:flags=lanczos`, '-frames:v', '1', name], { cwd: dir, timeout: 60 * 1000 });
  return name;
}

/**
 * The digits of a timer, as tightly as they can be found. Looking through a whole picture often
 * gives a box that has taken in what stands above or below (a 46-pixel timer came back 108 high),
 * and a box like that cannot be read. So the place is looked at again by itself, enlarged, where
 * there is little else to take in: as one line of text, which gave the timer's own 118 by 46
 * where "scattered text" found nothing at all, and as scattered text too, for a place that has
 * other lines close above and below.
 *
 * @returns {Promise<TimerBox | null>} null when nothing timer-shaped is there
 */
async function tighten(dir, picture, word, size, { orItself = true } = {}) {
  const room = Math.max(12, Math.round(word.h / 2));
  const x = Math.max(0, Math.floor(word.x - room));
  const y = Math.max(0, Math.floor(word.y - room));
  const region = { x, y, w: Math.min(size.width, Math.ceil(word.x + word.w + room)) - x, h: Math.min(size.height, Math.ceil(word.y + word.h + room)) - y };
  let best = orItself && isTimerShaped(word) ? word : null;
  for (const scale of [2, 3]) {
    const piece = await cutPiece(dir, picture, { ...region, scale }, 'near.png');
    for (const mode of [ONE_LINE, SCATTERED]) {
      for (const found of timerWords(await wordsTable(dir, piece, mode), { scale, left: region.x, top: region.y })) {
        if (isTimerShaped(found) && (!best || found.h < best.h)) best = found;
      }
    }
  }
  return best;
}

/**
 * The real reader: ffmpeg and Tesseract.
 *
 * @returns {TimerReader}
 */
export function timerReader() {
  return {
    async isInstalled() {
      return run('tesseract', ['--version']).then(() => true, () => false);
    },

    async* places(file, { at, seconds, near = null }) {
      const size = await probe(file);
      const dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-'));
      try {
        const count = Math.max(1, Math.min(FIND_SECONDS, Math.floor(seconds)));
        await run('ffmpeg', [...QUIET, '-ss', String(at), '-t', String(count), '-i', file, '-vf', `${EACH_SECOND},format=gray`, '-frames:v', String(count), 'whole-%03d.png'], { cwd: dir, timeout: 5 * 60 * 1000 });
        const made = new Set(await readdir(dir));
        /** @type {TimerBox[]} */
        const given = [];
        for (let k = 0; k < count; k++) {
          const whole = pictureName('whole', k);
          if (!made.has(whole)) continue;
          if (near) {
            // Only around a place the timer stood in before: under a second, where looking
            // through the whole picture takes ten. It gives the box again, fitted to this picture.
            const digits = await tighten(dir, whole, near, size, { orItself: false });
            const box = digits && boxAround(digits, size);
            if (box && !sameBox(box, near) && !given.some((other) => sameBox(other, box))) {
              given.push(box);
              yield box;
            }
            continue;
          }
          for (const look of LOOKS) {
            const top = Math.round(size.height * look.top);
            const height = Math.min(size.height - top, Math.round(size.height * look.height));
            const piece = look.height === 1 && look.scale === 1 ? whole : await cutPiece(dir, whole, { x: 0, y: top, w: size.width, h: height, scale: look.scale }, 'piece.png');
            for (const word of timerWords(await wordsTable(dir, piece), { scale: look.scale, top })) {
              const digits = await tighten(dir, whole, word, size);
              if (!digits) continue;
              const box = boxAround(digits, size);
              if (given.some((other) => sameBox(other, box))) continue;
              given.push(box);
              yield box;
            }
          }
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    async fit(file, { from, count, box }) {
      const size = await probe(file);
      const dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-'));
      try {
        // The box a second apart, as plain grey bytes. ffmpeg runs in the folder; the name is bare.
        await run('ffmpeg', [...QUIET, '-ss', String(from), '-t', String(count), '-i', file, '-vf', `${EACH_SECOND},crop=${box.w}:${box.h}:${box.x}:${box.y},format=gray`, '-frames:v', String(count), '-f', 'rawvideo', 'box.gray'], { cwd: dir, timeout: 5 * 60 * 1000 });
        const bytes = await readFile(path.join(dir, 'box.gray'));
        const each = box.w * box.h;
        const frames = Array.from({ length: Math.floor(bytes.length / each) }, (_, k) => bytes.subarray(k * each, (k + 1) * each));
        const digit = changingDigit(frames, box.w, box.h);
        if (!digit) return [];
        // The timer's rows are the digit's rows and it ends at the digit's right. How far it
        // reaches to the left depends on the lettering, so several widths are given, the
        // narrowest first, and the caller keeps one that reads the time the loose box read.
        const right = box.x + digit.x + digit.w;
        return TIMER_WIDTHS.map((wide) => Math.min(right, digit.h * wide))
          .map((wide) => boxAround({ x: right - wide, y: box.y + digit.y, w: wide, h: digit.h }, size));
      } catch (error) {
        if (isStopped()) throw error;
        return [];
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    async read(file, { from, count, box }) {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-'));
      try {
        // One ffmpeg run cuts the box out of every second, prepared in every way.
        const graph = [
          `[0:v]${EACH_SECOND},crop=${box.w}:${box.h}:${box.x}:${box.y},split=${WAYS.length}${WAYS.map((way, n) => `[in${n}]`).join('')}`,
          ...WAYS.map(([, chain], n) => `[in${n}]${chain}[out${n}]`),
        ].join(';');
        const outputs = WAYS.flatMap(([name], n) => ['-map', `[out${n}]`, '-frames:v', String(count), `${name}-%03d.png`]);
        await run('ffmpeg', [...QUIET, '-ss', String(from), '-t', String(count), '-i', file, '-filter_complex', graph, ...outputs], { cwd: dir, timeout: 5 * 60 * 1000 });
        const made = new Set(await readdir(dir));
        // Every picture of every way in one list, so the reader starts once for each mode.
        const pictures = [];
        for (let k = 0; k < count; k++) {
          for (const [name] of WAYS) if (made.has(pictureName(name, k))) pictures.push({ k, name: pictureName(name, k) });
        }
        const looks = Array.from({ length: count }, (_, k) => ({ t: from + k, readings: /** @type {number[]} */ ([]) }));
        if (pictures.length === 0) return looks;
        await writeFile(path.join(dir, 'pictures.txt'), pictures.map((picture) => picture.name).join('\n'));
        for (const mode of LINE_MODES) {
          const { stdout } = await run('tesseract', ['pictures.txt', 'stdout', '--psm', mode, ...TIMER_LETTERS], { cwd: dir, timeout: 2 * 60 * 1000 }).catch(nothingRead);
          // One page for each picture, in the list's order, each ended by a form feed.
          const pages = stdout.split('\f');
          for (const [index, picture] of pictures.entries()) {
            const value = timerValue(pages[index] ?? '');
            if (value !== null && !looks[picture.k].readings.includes(value)) looks[picture.k].readings.push(value);
          }
        }
        return looks;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
