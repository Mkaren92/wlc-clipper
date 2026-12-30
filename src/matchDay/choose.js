// Which streams of a match are recorded: the sums, shared by the desk that starts the recordings
// (desk.js) and nothing else. No Node imports, no clock and no files.

/** How many streamers of a match are recorded unless the owner says otherwise (their word, 2026-12-30). */
export const USUAL_COUNT = 8;
/** How many streams are recorded for planned matches at once: three matches of eight. */
export const MATCH_DAY_MAX = 24;

/**
 * The streamers of a match in order: the teams' lists, the more important team's first, then those
 * added to this match by hand. A streamer in two lists stands in both; `choose` takes them once.
 *
 * @param {{ home: string, away: string, streamers: string[] }} plan
 * @param {import('../teams.js').Team[]} teams   in the owner's order
 * @returns {{ team: string | null, ids: string[] }[]}
 */
export function listsOf(plan, teams) {
  const lists = teams.filter((team) => team.club === plan.home || team.club === plan.away).map((team) => ({ team: team.club, ids: team.streamers }));
  return plan.streamers.length > 0 ? [...lists, { team: null, ids: plan.streamers }] : lists;
}

/** How important a match is: the place of its most important team; one with no listed team comes last. */
export function importance(plan, teams) {
  const places = [plan.home, plan.away].map((club) => teams.findIndex((team) => team.club === club)).filter((at) => at >= 0);
  return places.length > 0 ? Math.min(...places) : teams.length;
}

/**
 * Choose the streamers to record.
 *
 * What the owner ticked is always in, whatever the number. The other places go to streams that are
 * surely this match: with two teams, half to each team's list (the odd one to the more important
 * team), a streamer in both lists counted for the first and the next one down taking the place in
 * the second; a place one list cannot fill goes to the other. Those added by hand fill what is left.
 *
 * @param {object} options
 * @param {{ team: string | null, ids: string[] }[]} options.lists
 * @param {number} options.count
 * @param {(id: string) => 'yes' | 'sure' | 'no' | 'waiting'} options.stateOf
 *   'yes': ticked by the owner and live; 'sure': live with this match; 'waiting': not live (yet); 'no': anything else
 * @param {boolean} [options.hold]   before kick-off: a place whose streamer is not live yet is kept for them
 * @returns {string[]}
 */
export function choose({ lists, count, stateOf, hold = false }) {
  const taken = new Set(lists.flatMap((list) => list.ids).filter((id) => stateOf(id) === 'yes'));
  const held = new Set();
  const full = () => taken.size + held.size >= count;
  const teams = lists.filter((list) => list.team !== null);
  const fill = (ids, places) => {
    for (const id of ids) {
      if (places <= 0 || full()) return;
      if (taken.has(id) || held.has(id)) continue;
      const state = stateOf(id);
      if (state === 'sure') taken.add(id);
      else if (state === 'waiting' && hold) held.add(id);
      else continue;
      places--;
    }
  };
  if (teams.length === 2) {
    const quota = [Math.ceil(count / 2), Math.floor(count / 2)];
    // What the owner ticked counts for the first list it stands in.
    const ticked = new Set(taken);
    teams.forEach((list, at) => {
      const own = list.ids.filter((id) => ticked.delete(id)).length;
      fill(list.ids, quota[at] - own);
    });
  }
  for (const list of lists) fill(list.ids, count);
  return [...taken];
}
