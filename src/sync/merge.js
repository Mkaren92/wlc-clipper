// Putting together a list that was changed on two machines since they last
// agreed.
//
// A list is a set of records with ids (channels, leagues, clubs). Each
// record is looked at by itself, against what it was when the machines last
// agreed:
//
//   changed on one machine only     that change is taken
//   added or removed on one only    it is added or removed
//   changed on both, differently    GitHub's is taken, and the record is
//                                   named as a clash so the owner is told
//
// Nothing is merged inside a record, and nothing is decided without being
// reported.
import { channelKey } from '../sources.js';

/**
 * @template T
 * @param {T[] | null} base     the list when the machines last agreed, or null when there was none
 * @param {T[]} here            the list on this machine
 * @param {T[]} there           the list on GitHub
 * @param {(record: T) => string} idOf
 * @returns {{ merged: T[], clashes: string[] }} `clashes` holds the ids that were changed on both
 */
export function mergeRecords(base, here, there, idOf) {
  const byId = (list) => new Map((list ?? []).map((record) => [idOf(record), JSON.stringify(record)]));
  const [was, mine, theirs] = [byId(base), byId(here), byId(there)];
  const merged = [];
  const clashes = [];
  // GitHub's order first, then what only this machine has.
  for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
    const [b, l, r] = [was.get(id), mine.get(id), theirs.get(id)];
    let kept;
    if (l === r) kept = l;
    else if (l === b) kept = r; // only GitHub changed it, or removed it
    else if (r === b) kept = l; // only this machine changed it, or removed it
    else {
      clashes.push(id);
      kept = r ?? l; // GitHub's; a record removed there but changed here is kept
    }
    if (kept !== undefined) merged.push(JSON.parse(kept));
  }
  return { merged, clashes };
}

/** The channels list. */
export function mergeSources(base, here, there) {
  const { merged, clashes } = mergeRecords(base, here, there, (source) => source.id);
  return { merged, clashes: clashes.map((id) => `channel ${id}`) };
}

/**
 * Channels that are in a list twice, in words: the same address added on both machines is two
 * records, and neither may be dropped without the owner saying which.
 */
export function twinsIn(sources) {
  const first = new Map();
  const twins = [];
  for (const source of sources) {
    const key = JSON.stringify(channelKey(source.url));
    if (key === 'null') continue;
    if (first.has(key)) twins.push(`${source.name || first.get(key)} (added on both PCs: it is in your list twice now, so remove one of them)`);
    else first.set(key, source.name);
  }
  return twins;
}

/**
 * The teams to record. Which streamers a team has, and their order, is one record. The order of the
 * teams themselves is a value of its own: `mergeRecords` alone would keep GitHub's and say nothing.
 */
export function mergeTeams(base, here, there) {
  const { merged, clashes } = mergeRecords(base, here, there, (team) => team.club);
  const names = (list) => (list ?? []).map((team) => team.club);
  /** The order of the teams both lists have, as each list has it, is the same. */
  const sameOrder = (a, b) => {
    const [first, second] = [names(a), names(b)];
    return JSON.stringify(first.filter((name) => second.includes(name))) === JSON.stringify(second.filter((name) => first.includes(name)));
  };
  const words = clashes.map((club) => `team ${club}`);
  let order = names(there);
  if (!sameOrder(here, there)) {
    if (base && sameOrder(base, there)) order = names(here); // only this machine moved a team
    else if (!base || !sameOrder(base, here)) words.push('the order of your teams (the other PC\'s was kept)');
  }
  // A team the chosen order does not have was added on the other side: it goes to the end.
  const place = (team) => (order.includes(team.club) ? order.indexOf(team.club) : order.length);
  return { merged: merged.sort((a, b) => place(a) - place(b)), clashes: words };
}

/** The leagues and clubs, as kept on GitHub (logos named, not written in). */
export function mergeLibrary(base, here, there) {
  const leagues = mergeRecords(base?.leagues ?? null, here.leagues ?? [], there.leagues ?? [], (league) => league.id);
  const clubs = mergeRecords(base?.clubs ?? null, here.clubs ?? [], there.clubs ?? [], (club) => club.id);
  // A club whose league went on the other machine goes with it.
  const known = new Set(leagues.merged.map((league) => league.id));
  return {
    merged: { leagues: leagues.merged, clubs: clubs.merged.filter((club) => known.has(club.league)).sort((a, b) => a.name.localeCompare(b.name)) },
    clashes: [...leagues.clashes.map((id) => `league ${id}`), ...clubs.clashes.map((id) => `club ${id}`)],
  };
}

/** Subscriber counts: for each channel, the count that was read last. */
export function mergeSubscribers(here, there) {
  const merged = { ...there };
  for (const [id, one] of Object.entries(here ?? {})) {
    if (!merged[id] || String(one?.checked) > String(merged[id]?.checked)) merged[id] = one;
  }
  return merged;
}
