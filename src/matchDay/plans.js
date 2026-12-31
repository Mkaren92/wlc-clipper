// The matches the owner planned to record, kept in data/match-plans.json. ("matches" is taken: those
// are the cards' matches, src/cards/match.js.)
//
// They stay on the PC they were made on: two PCs holding one plan would both record the match.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { videoLink } from '../fetchLink.js';
import { inTurn, readList, writeList } from '../listFile.js';
import { parseTypedTime } from '../marks/sums.js';
import { ACTION_KINDS, CARD_FIELDS, MAX_ACTIONS, typesOf } from './actions.js';
import { MATCH_DAY_MAX, USUAL_COUNT } from './choose.js';
import { clubNamed } from './titles.js';

const club = z.string().trim().min(1).max(80);
const sourceId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const videoId = z.string().regex(/^[\w-]{11}$/);
const goals = z.number().int().min(0).max(99);
const scorers = z.array(z.string().trim().min(1).max(80)).max(12);
const actionSchema = z.strictObject({
  id: z.string().regex(/^x[a-z0-9]{6,38}$/), // made by the device it was entered on
  kind: z.enum(ACTION_KINDS.map((kind) => kind.id)),
  team: z.enum(['home', 'away']).nullable().default(null),
  time: z.string().max(12).default(''), // on the match clock as the owner writes it: "67:20", "45+2:10"
  note: z.string().trim().max(80).default(''),
  type: z.enum([...typesOf('goal'), ...typesOf('red')].map((type) => type.id)).optional(), // the kind of goal or of red card, once it is said
  // The rest of what its card can say (CARD_FIELDS), each only once it is said.
  assist: z.string().trim().max(80).optional(),
  showScore: z.boolean().optional(),
  score: z.strictObject({ home: goals, away: goals }).optional(),
  scorers: z.strictObject({ home: scorers, away: scorers }).optional(),
  at: z.number().int().positive(), // when it was pressed, by this computer's clock
});
const planSchema = z.strictObject({
  id: z.string().regex(/^p[a-z0-9]{6,30}$/),
  home: club,
  away: club,
  kickoff: z.number().int().positive(), // milliseconds since 1970
  count: z.number().int().min(1).max(MATCH_DAY_MAX).default(USUAL_COUNT),
  // Added to this match by hand, on top of the teams' lists.
  streamers: z.array(sourceId).max(60).default([]),
  // What the owner said of a streamer: the id of the very stream that was ticked, or 'no'. A tick
  // is for that stream and not for whatever the channel shows next.
  picks: z.record(sourceId, z.union([videoId, z.literal('no')])).default({}),
  // Streams given by their link: recorded whatever their title says.
  links: z.array(videoId).max(MATCH_DAY_MAX).default([]),
  // What was started for this match, by the stream's id: a recording that goes on in a new file has
  // a new name but the same stream. `own` is false for one that was running already.
  recorded: z.array(z.strictObject({ videoId, source: sourceId.nullable().default(null), own: z.boolean().default(true) })).max(100).default([]),
  // What happened in the match (actions.js).
  actions: z.array(actionSchema).max(MAX_ACTIONS).default([]),
  // The match on the Cards page that was made from the actions (cards.js), so that making it again
  // replaces that one. `at`: when it was last made; `of`: the actions it was made from, as a short
  // mark; `drawn`: whether a dashboard page has drawn its pictures since.
  cards: z.strictObject({ match: sourceId, at: z.number().int().positive(), count: z.number().int().min(0), of: z.string().max(64), drawn: z.boolean() }).optional(),
  // The videos made of it last (video.js): `which` says whether every clip in it is sure, `checks` where
  // the almost sure ones begin, `missing` what has no clip, in words, and `of` is as in `cards`.
  videos: z.strictObject({
    at: z.number().int().positive(),
    of: z.string().max(64),
    made: z.array(z.strictObject({
      which: z.enum(['all', 'sure']), compilation: sourceId, seconds: z.number().min(0), clips: z.number().int().min(0),
      checks: z.array(z.strictObject({ at: z.number().int().min(0), action: z.string().max(120), who: z.string().max(80) })).max(200),
    })).min(1).max(2),
    missing: z.array(z.string().max(2000)).max(MAX_ACTIONS),
  }).optional(),
  // When the owner said the match had ended, or null.
  endedAt: z.number().int().positive().nullable().default(null),
});
const plansSchema = z.array(planSchema).max(200);

/** @typedef {z.infer<typeof planSchema>} Plan */

/** How many plans are kept: the oldest matches go first. */
const KEEP = 100;

function parse(data) {
  const result = plansSchema.safeParse(data);
  if (!result.success) throw new Error(`The planned matches are not valid:\n${z.prettifyError(result.error)}`);
  return result.data;
}
const file = (dataDir) => path.join(dataDir, 'match-plans.json');

/** @returns {Promise<Plan[]>} */
export async function readPlans(dataDir) {
  const text = await readList(file(dataDir));
  return text === null ? [] : parse(JSON.parse(text));
}

function changePlans(dataDir, change) {
  return inTurn(file(dataDir), async () => {
    const plans = parse(change(await readPlans(dataDir)));
    await writeList(file(dataDir), `${JSON.stringify(plans.sort((a, b) => a.kickoff - b.kickoff).slice(-KEEP), null, 2)}\n`);
    return plans;
  });
}

/** Change one plan as it is on disk. */
export async function changePlan(dataDir, id, change) {
  const plans = await changePlans(dataDir, (all) => {
    if (!all.some((plan) => plan.id === id)) throw new Error('No such planned match.');
    return all.map((plan) => (plan.id === id ? { ...plan, ...change(plan) } : plan));
  });
  return plans.find((plan) => plan.id === id);
}

/**
 * Plan a match. A team is saved under its name in `clubs` however it was typed: its streamers are
 * found by that name on the Teams page.
 */
export async function addPlan(dataDir, { home, away, kickoff }, clubs = []) {
  const [first, second] = [clubNamed(home, clubs), clubNamed(away, clubs)];
  if (!first || !second) throw new Error('Name both teams.');
  if (first.toLowerCase() === second.toLowerCase()) throw new Error('The two teams are the same.');
  if (!Number.isInteger(kickoff)) throw new Error('Give the day and the time of the kick-off.');
  const id = `p${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  await changePlans(dataDir, (all) => {
    if (all.some((plan) => plan.home === first && plan.away === second && Math.abs(plan.kickoff - kickoff) < 12 * 3600_000)) throw new Error('This match is planned already.');
    return [...all, { id, home: first, away: second, kickoff }];
  });
  return id;
}

export const removePlan = (dataDir, id) => changePlans(dataDir, (all) => {
  if (!all.some((plan) => plan.id === id)) throw new Error('No such planned match.');
  return all.filter((plan) => plan.id !== id);
});

/**
 * Enter an action of a match, or change it: the same id is the same action, so a phone that heard no
 * answer can send it again. The moment is reckoned from how long ago it was pressed, because the
 * phone's clock may not agree with this one; a change keeps the moment there is.
 */
export function putAction(dataDir, planId, id, { kind, team = null, time = '', note = '', type, ago = 0, ...more }, now = Date.now()) {
  if (!Number.isFinite(ago) || ago < 0) throw new Error('Say how long ago it was pressed.');
  const typed = String(time ?? '').replace(/\s+/g, '');
  if (typed) parseTypedTime(typed);
  return changePlan(dataDir, planId, (plan) => {
    const known = plan.actions.find((one) => one.id === id);
    if (!known && plan.actions.length >= MAX_ACTIONS) throw new Error(`A match can have at most ${MAX_ACTIONS} actions.`);
    // A page from before types sends none, and what is known stays; one of another kind goes.
    const said = typesOf(kind).find((one) => one.id === (type ?? known?.type));
    // The same for the rest of the card. Null, or nothing in it, takes it out again.
    const card = Object.entries(CARD_FIELDS).filter(([, kinds]) => kinds.includes(kind))
      .map(([name]) => [name, more[name] === undefined ? known?.[name] : more[name]])
      .filter(([, value]) => value !== undefined && value !== null && value !== '' && value !== false);
    const action = { id, kind, team, time: typed, note, ...(said ? { type: said.id } : {}), ...Object.fromEntries(card), at: known?.at ?? Math.round(now - ago) };
    const read = actionSchema.safeParse(action);
    if (!read.success) throw new Error('That is not an action of a match.');
    return { actions: [...plan.actions.filter((one) => one.id !== id), read.data].sort((a, b) => a.at - b.at) };
  });
}
export const removeAction = (dataDir, planId, id) => changePlan(dataDir, planId, (plan) => ({ actions: plan.actions.filter((one) => one.id !== id) }));

/** The id of a YouTube stream given by its link. */
export function streamIdOf(url) {
  const link = videoLink(url);
  if (link.site !== 'youtube') throw new Error('Only a YouTube stream can be recorded.');
  return link.fileId;
}
