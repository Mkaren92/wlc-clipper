// The cards of a planned match, made from what was entered on the phone (asked for on 2026-12-31):
// one match on the Cards page for each plan, and making it again replaces that one and no other.
//
// The pictures are not drawn here: only a browser can, and it needs the clubs' logos, which the
// phone's page does not get. The dashboard's page draws them (web/src/plannedCards.js).
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readLibrary } from '../cards/clubs.js';
import { hasMatch, newMatchId, readMatch, removeCardPictures, saveMatch } from '../cards/match.js';
import { matchFromActions } from '../compilation/draft.js';
import { inTurn } from '../listFile.js';
import { changePlan, readPlans } from './plans.js';

/** A short mark of a plan's actions: another one says that something was entered or changed since. */
export const markOf = (actions) => createHash('sha256').update(JSON.stringify(actions)).digest('hex').slice(0, 16);

/** Make a plan's cards, or make them again. One at a time: a button pressed twice must not make two matches. */
export const makeCards = (dataDir, planId) => inTurn(path.join(dataDir, 'matches'), async () => {
  const plan = (await readPlans(dataDir)).find((one) => one.id === planId);
  if (!plan) throw new Error('No such planned match.');
  // Deleted on the Cards page since: a new one is made.
  const before = plan.cards ? await readMatch(dataDir, plan.cards.match).catch(() => null) : null;
  const made = matchFromActions({ home: plan.home, away: plan.away, actions: plan.actions, library: await readLibrary(dataDir), before });
  const saved = await saveMatch(dataDir, { ...made, id: before?.id ?? await newMatchId(dataDir, plan.home, plan.away) });
  // A compilation shows a card's picture and not its text: an old one must not stay under a new card.
  await removeCardPictures(dataDir, saved.id);
  await changePlan(dataDir, planId, () => ({ cards: { match: saved.id, at: Date.now(), count: saved.cards.length, of: markOf(plan.actions), drawn: false } }));
});

/** What the page says of a plan's cards, or null when there are none. `changed`: something was entered since. */
export async function cardsOf(dataDir, { cards, actions }) {
  if (!cards || !(await hasMatch(dataDir, cards.match))) return null;
  const { of, ...about } = cards;
  return { ...about, changed: of !== markOf(actions) };
}

/** The matches made here whose pictures are not drawn yet. */
export async function undrawnMatches(dataDir) {
  const waiting = (await readPlans(dataDir)).filter((plan) => plan.cards && !plan.cards.drawn);
  const all = await Promise.all(waiting.map(async ({ cards }) => ({ at: cards.at, match: await readMatch(dataDir, cards.match).catch(() => null) })));
  return all.filter((one) => one.match);
}

/** Its pictures are drawn, unless it was made again since `at`. */
export async function cardsDrawn(dataDir, matchId, at) {
  const plan = (await readPlans(dataDir)).find((one) => one.cards?.match === matchId);
  if (!plan) throw new Error('No such match made on the Match day page.');
  await changePlan(dataDir, plan.id, ({ cards }) => (cards?.at === at ? { cards: { ...cards, drawn: true } } : {}));
}
