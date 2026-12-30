// The clubs whose matches the owner records, most important first, and for each the streamers to
// record, most important first (asked for on 2026-12-30). Kept in data/teams.json.
//
// A streamer in a team's list is not necessarily a fan of it: a rival's fan can be worth recording
// too. So this says nothing about the club a channel supports (`clubs` in sources.js), and that
// says nothing about this.
//
// The order of the teams and of each team's streamers is the order in the file. Every change is one
// action on the list as it is on disk, saved the moment it is made.
import path from 'node:path';
import { z } from 'zod';
import { keepCopy } from './backup.js';
import { inTurn, LIST_CHANGED, readList, writeList } from './listFile.js';
import { readSources, siteOf } from './sources.js';

/** Which of a team's matches are recorded: every one, or only those in the Champions League. */
export const TEAM_MATCHES = ['all', 'champions-league'];

const teamSchema = z.strictObject({
  // By name, like the club a streamer supports: a club in two leagues is two entries with one name.
  club: z.string().trim().min(1).max(80),
  matches: z.enum(TEAM_MATCHES).default('all'),
  // Channels by their id in the sources list. One that is not in that list (removed, or not arrived
  // from the other PC yet) is not an error: the page shows it as gone.
  streamers: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)).max(60).default([])
    .refine((ids) => new Set(ids).size === ids.length, 'a streamer is in a team twice'),
});
const teamsSchema = z.array(teamSchema).max(60)
  .refine((teams) => new Set(teams.map((team) => team.club)).size === teams.length, 'a club is in the list twice');

/** @typedef {z.infer<typeof teamSchema>} Team */

/** @returns {Team[]} */
export function parseTeams(data) {
  const result = teamsSchema.safeParse(data);
  if (!result.success) throw new Error(`The teams list is not valid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

const teamsFile = (dataDir) => path.join(dataDir, 'teams.json');

/** @returns {Promise<Team[]>} an empty list when none was saved yet */
export async function readTeams(dataDir) {
  const text = await readList(teamsFile(dataDir));
  return text === null ? [] : parseTeams(JSON.parse(text));
}

/** Write the list. Only inside a turn on it (`inTurn`). */
async function write(dataDir, data) {
  const teams = parseTeams(data);
  const text = `${JSON.stringify(teams, null, 2)}\n`;
  await keepCopy(teamsFile(dataDir), text, { dataDir, name: 'teams', keep: 40 });
  await writeList(teamsFile(dataDir), text);
  return teams;
}

/**
 * Put a whole list in place of the saved one, as a sync does.
 *
 * @param {string} dataDir
 * @param {unknown} data
 * @param {{ still?: (text: string | null) => boolean }} [options]   as for `saveSources`
 */
export function replaceTeams(dataDir, data, { still } = {}) {
  return inTurn(teamsFile(dataDir), async () => {
    if (still && !still(await readList(teamsFile(dataDir)))) throw new Error(LIST_CHANGED);
    return write(dataDir, data);
  });
}

/** Change the saved list: `change` is given it as it is on disk, with nothing else written in between. */
const changeTeams = (dataDir, change) => inTurn(teamsFile(dataDir), async () => write(dataDir, change(await readTeams(dataDir))));

function changeTeam(dataDir, club, change) {
  return changeTeams(dataDir, (teams) => {
    if (!teams.some((team) => team.club === club)) throw new Error('No such team in the saved list.');
    return teams.map((team) => (team.club === club ? change(team) : team));
  });
}

/** Take `item` out of its place and put it before `before`, or at the end when that is null. */
function moved(list, item, before, same = (a, b) => a === b) {
  if (before !== null && same(item, before)) return list;
  const rest = list.filter((one) => !same(one, item));
  const at = before === null ? rest.length : rest.findIndex((one) => same(one, before));
  if (at < 0) throw new Error('No such place in the saved list. It changed meanwhile.');
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** Add a club at the end of the list, with no streamers yet. */
export function addTeam(dataDir, club) {
  const name = String(club ?? '').trim();
  return changeTeams(dataDir, (teams) => {
    if (teams.some((team) => team.club === name)) throw new Error(`${name} is already in the list.`);
    return [...teams, { club: name }];
  });
}

/** Take a club, and its order of streamers, out of the list. */
export function removeTeam(dataDir, club) {
  return changeTeams(dataDir, (teams) => {
    if (!teams.some((team) => team.club === club)) throw new Error('No such team in the saved list.');
    return teams.filter((team) => team.club !== club);
  });
}

/** Move a team before another one, or to the end when `before` is null. */
export function moveTeam(dataDir, club, before) {
  return changeTeams(dataDir, (teams) => {
    const team = teams.find((one) => one.club === club);
    if (!team) throw new Error('No such team in the saved list.');
    return moved(teams, team, before === null ? null : { club: before }, (a, b) => a.club === b.club);
  });
}

/** Say which of a team's matches are recorded. */
export const setTeamMatches = (dataDir, club, matches) => changeTeam(dataDir, club, (team) => ({ ...team, matches }));

/** Add a channel of the sources list at the end of a team's streamers. */
export async function addStreamer(dataDir, club, sourceId) {
  const source = (await readSources(dataDir)).find((one) => one.id === sourceId);
  if (!source || source.status !== 'agreed') throw new Error('No such channel in your sources list.');
  // Only YouTube streams are recorded (src/record.js).
  if (siteOf(source.url) !== 'youtube') throw new Error(`${source.name} is a Twitch channel, and only YouTube streams can be recorded.`);
  return changeTeam(dataDir, club, (team) => {
    if (team.streamers.includes(sourceId)) throw new Error(`${source.name} is already in this team's list.`);
    return { ...team, streamers: [...team.streamers, sourceId] };
  });
}

/** Take a streamer out of one team's list. The channel itself stays in the sources list. */
export const removeStreamer = (dataDir, club, sourceId) => changeTeam(dataDir, club, (team) => ({ ...team, streamers: team.streamers.filter((id) => id !== sourceId) }));

/** Move a streamer before another one of the same team, or to the end when `before` is null. */
export function moveStreamer(dataDir, club, sourceId, before) {
  return changeTeam(dataDir, club, (team) => {
    if (!team.streamers.includes(sourceId)) throw new Error('No such streamer in this team.');
    return { ...team, streamers: moved(team.streamers, sourceId, before) };
  });
}

/** Take a channel that was removed from the sources list out of every team. Writes nothing when it is in none. */
export async function forgetStreamer(dataDir, sourceId) {
  if (!(await readTeams(dataDir)).some((team) => team.streamers.includes(sourceId))) return;
  await changeTeams(dataDir, (teams) => teams.map((team) => ({ ...team, streamers: team.streamers.filter((id) => id !== sourceId) })));
}
