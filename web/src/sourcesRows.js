// The rows of the Sources page against the channels list the server holds.

/**
 * Bring the page's rows up to date with the list as it is saved now, without touching anything
 * typed and not saved yet. In a row, each thing the owner changed on the page stays, and each
 * thing they did not is the saved one. A channel that came from elsewhere (a sync, another tab) is
 * added, and one that went is taken off the page unless something was typed in it.
 *
 * Without this the page took the mark of the server's new list (`version`) while still showing the
 * old one, and its next "Save the list" wrote the old one back over a club and a channel that had
 * just come from the other PC (2026-12-22).
 *
 * @param {object[]} rows     the page's rows; changed in place, so a box being typed in keeps its place
 * @param {object[]} before   the list as the page last knew it to be saved
 * @param {object[]} fresh    the list as it is saved now
 * @returns {object[]} the rows to show: the saved ones in their order, then the page's own new ones
 */
export function takeList(rows, before, fresh) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const mine = new Map(rows.map((row) => [row.id, row]));
  const known = new Map(before.map((source) => [source.id, source]));
  const shown = fresh.map((source) => {
    const row = mine.get(source.id);
    if (!row) return { ...source };
    const was = known.get(source.id);
    const typed = was ? Object.fromEntries(Object.entries(row).filter(([key, value]) => !same(value, was[key]))) : {};
    const next = { ...source, ...typed };
    for (const key of Object.keys(row)) delete row[key]; // the keys in the saved list's order, so "changed" is told by comparing text
    return Object.assign(row, next);
  });
  const saved = new Set(fresh.map((source) => source.id));
  return [...shown, ...rows.filter((row) => !saved.has(row.id) && !same(row, known.get(row.id)))];
}
