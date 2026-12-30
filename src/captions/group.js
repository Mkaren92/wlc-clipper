/** @typedef {import('../types.js').Word} Word */

export const MAX_WORDS = 3;
export const MAX_CHARS = 18;
// A silence longer than this starts a new group.
const PAUSE_SECONDS = 0.4;
// A group stays on screen this long after its last word, unless the next
// group starts sooner.
const LINGER_SECONDS = 0.15;
// How long a line is shown at least when the next one begins at the same instant.
const SHARED_SECONDS = 0.3;

/**
 * Turn timed words into short caption groups.
 *
 * @param {Word[]} words          times in seconds from the start of the clip
 * @param {number} clipSeconds    groups never run past the end of the clip
 * @returns {{ text: string, start: number, end: number }[]}
 */
export function groupWords(words, clipSeconds) {
  const groups = [];
  let current = [];
  let previous = null;

  for (const word of words) {
    const text = displayText(word.text);
    if (!text || word.start >= clipSeconds) continue;

    const startsNewGroup =
      current.length > 0 &&
      (current.length >= MAX_WORDS ||
        joined(current).length + 1 + text.length > MAX_CHARS ||
        word.start - previous.end > PAUSE_SECONDS ||
        endsSentence(previous.text));

    if (startsNewGroup) {
      groups.push(current);
      current = [];
    }
    current.push({ text, start: word.start, end: word.end });
    previous = word;
  }
  if (current.length > 0) groups.push(current);

  const lines = groups.map((group) => ({ text: joined(group), start: Math.max(0, group[0].start), last: group.at(-1).end }));
  lines.forEach((line, index) => {
    // Two lines that begin at the same instant (the recogniser sometimes gives several words one
    // time) share the time there is: before, the first of them was never shown.
    const next = lines[index + 1];
    if (!next || next.start > line.start) return;
    next.start = line.start + Math.min(SHARED_SECONDS, Math.max(next.last - line.start, LINGER_SECONDS) / 2);
    line.last = next.start;
  });
  return lines
    .map(({ text, start, last }, index) => ({ text, start, end: Math.min(Math.max(last, start) + LINGER_SECONDS, lines[index + 1]?.start ?? Infinity, clipSeconds) }))
    .filter((line) => line.end > line.start);
}

/**
 * Upper case, with punctuation and subtitle control characters removed.
 * Apostrophes and hyphens inside a word stay ("DON'T", "CO-OP"), and so does what belongs to a
 * number: "2.5" was drawn as 25 and "1,000" as 1000 (found on 2026-12-22). A long dash between
 * two words or numbers becomes a hyphen, so a score of 2–1 is not drawn as 21.
 *
 * @param {string} text
 * @returns {string}
 */
export function displayText(text) {
  return text
    .replace(/(?<=[\p{L}\p{N}])[–—](?=[\p{L}\p{N}])/gu, '-')
    .replace(/(?<!\d)[.,:]|[.,:](?!\d)|[{}\\!?;"“”()[\]…–—]/g, '')
    .replace(/^['’\-\s]+|['’\-\s]+$/g, '')
    .toUpperCase();
}

function joined(group) {
  return group.map((word) => word.text).join(' ');
}

function endsSentence(text) {
  return /[.!?]["'”’)\]]*$/.test(text.trim());
}
