// Reading and writing the owner's own lists: the channels, the leagues and clubs, and the
// channels' subscriber counts. Each is one file that is written whole on every change.
//
// Three things went wrong with plain reads and writes (found on 2026-12-22):
//   - a list read while it was being written came back cut short, and a sync sent it on like that
//   - two changes made within the same moment each read the list first, so the second one written
//     took the first one back; at worst the file was left as text no list can be read from
//   - a list that could not be read for any reason was taken for one that was not there yet
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The text of a list, or null when it has not been made yet. Anything else that keeps it from
 * being read is an error: an unreadable list is not an empty one, and must never be written over
 * as if it were.
 *
 * @param {string} file
 * @returns {Promise<string | null>}
 */
export async function readList(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${path.basename(file)} could not be read (${error.code ?? 'unknown reason'}). Nothing was changed.`);
  }
}

let written = 0;

/**
 * Write a list whole: into a file beside it first, which then takes its place. Whoever reads the
 * list meanwhile gets the old one or the new one, never a part, and a full disk leaves the old one.
 *
 * @param {string} file
 * @param {string} text
 */
export async function writeList(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}-${++written}.partial`;
  try {
    await writeFile(partial, text);
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => {});
    throw error;
  }
}

/** The last piece of work on each list, by its path. */
const turns = new Map();

/**
 * Do a piece of work on a list once the work already begun on it is done, so a change is always
 * made to the list as the change before it left it. The work must not ask for another turn on the
 * same list: it would wait for itself.
 *
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export function inTurn(file, work) {
  const key = path.resolve(file);
  const turn = (turns.get(key) ?? Promise.resolve()).then(work);
  const settled = turn.then(() => {}, () => {});
  turns.set(key, settled);
  settled.then(() => {
    if (turns.get(key) === settled) turns.delete(key);
  });
  return turn;
}

/** What a write made only if the list is still as it was fails with when it is not. */
export const LIST_CHANGED = 'The list changed meanwhile.';
