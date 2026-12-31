// A match's marked clips as a draft of its video (asked for on 2026-12-30): a card for each action
// in the order of the match, every streamer's clip under it, and the full-time card at the end.
//
// It takes what happened as a plain list, wherever it came from: typed in "Mark goals by hand",
// entered on the Match day page, or, later, found by the tool. Nothing is saved here and no Node
// module is imported: the page uses it, because only the page can draw the cards' pictures.
import { goalCounts, goalsScore, goalType, redType, scorersFromGoals } from '../cards/config.js';
import { HALF_TIME, halfOf, parseTypedTime } from '../marks/sums.js';
import { actionName } from '../matchDay/actions.js';

/** The kinds that have a card. "other" has none, so its clips are left out and named. */
export const CARD_KINDS = ['goal', 'red', 'penalty', 'var'];
/** The kinds that belong to a team: their card cannot be drawn without one. */
export const needsTeam = (kind) => ['goal', 'red', 'penalty'].includes(kind);
/** As many items as a timeline holds (timeline.js). */
export const MAX_ITEMS = 200;
/** A team that is not in the clubs list, as on the Cards page. */
const COLOURS = { home: '#a50044', away: '#1d4ed8' };

/**
 * An action's minute as football writes it: a goal at 21:08 on the clock is in the 22nd minute, and
 * one at 46:40 of the first half is 45+2. A time given without seconds ("67", "45+2") is taken as
 * the minute itself.
 *
 * @param {string} time   as typed, one parseTypedTime reads
 * @param {'first' | 'second'} [half]   when the time does not say it
 * @returns {{ minute: number, added: number | null }}
 */
export function minuteOf(time, half) {
  const { seconds, half: said } = parseTypedTime(time);
  const inHalf = said ?? half ?? halfOf(seconds);
  const minutes = Math.ceil(seconds / 60);
  const end = inHalf === 'first' ? HALF_TIME / 60 : 2 * (HALF_TIME / 60);
  return minutes > end ? { minute: end, added: minutes - end } : { minute: minutes, added: null };
}

/** The score a name such as "10", "2-1" or "2:1" gives, or null for any other text. */
export function readScore(label) {
  const found = /^(\d)\s*[-–:]?\s*(\d)$/.exec(String(label ?? '').trim());
  return found ? { home: Number(found[1]), away: Number(found[2]) } : null;
}

/** The score after an action: the one given with it, else a goal more for its team when it was one. */
function scoreAfter(before, { kind, team, type, score }) {
  if (score) return { ...score };
  return kind === 'goal' && team && goalCounts(type) ? { ...before, [team]: before[team] + 1 } : before;
}

/** An action's card. `minute` is as `minuteOf` gives it, and null while its time is not known. */
function cardOf({ kind, team, who = '', type, assist = '', showScore = false }, { id, minute = null, added = null, score }) {
  const base = { id, type: kind, minute, added, homeScore: score.home, awayScore: score.away };
  const name = who.trim();
  const goal = goalType(type);
  return {
    goal: () => ({ ...base, team, scorer: name, assist: goal.assist ? assist.trim() : '', goalType: goal.id }),
    red: () => ({ ...base, team, player: name, redType: redType(type).id, showScore }),
    penalty: () => ({ ...base, team, player: name }),
    var: () => ({ ...base, decision: name }),
  }[kind]();
}

/**
 * What the full-time card says when the owner has not said it: the score and the scorers of the goal
 * cards. A goal with no scorer is left out of the lines, which would say "Unknown".
 */
function fullTimeOf(cards) {
  const lines = scorersFromGoals({ cards: cards.filter((card) => card.type !== 'goal' || card.scorer) });
  return { score: goalsScore({ cards }) ?? { home: 0, away: 0 }, scorers: { home: lines.homeScorers.slice(0, 12), away: lines.awayScorers.slice(0, 12) } };
}

/** A plan's actions in the order of the match, each with its half. Those with no time yet come last, as they were pressed. */
function placed(actions) {
  const read = actions.filter((one) => one.kind !== 'fulltime').map((one) => {
    try {
      const { seconds, half } = parseTypedTime(one.time);
      return { one, seconds, half: half ?? halfOf(seconds) };
    } catch {
      return { one, half: null }; // no time yet, or one half typed
    }
  });
  return [...inOrder(read.filter((each) => each.half)), ...read.filter((each) => !each.half).sort((a, b) => a.one.at - b.one.at)];
}

/**
 * How a match stands by the actions entered so far, for the form they are entered in: what a card
 * will say where the owner leaves it empty. Those with no time yet come last, as they were pressed.
 *
 * @param {{ id: string, kind: string, team: string | null, time: string, note: string, type?: string, assist?: string, score?: { home: number, away: number } | null, at: number }[]} actions
 *   as the plan keeps them (src/matchDay/plans.js)
 * @returns {{ after: Map<string, { home: number, away: number }>, score: { home: number, away: number }, scorers: { home: string[], away: string[] } }}
 *   `after`: the score after each action, by its id; the others are the full-time card's
 */
export function standingsOf(actions) {
  const after = new Map();
  const cards = [];
  let score = { home: 0, away: 0 };
  for (const { one, half } of placed(actions)) {
    score = scoreAfter(score, one);
    after.set(one.id, score);
    if (one.kind === 'goal' && one.team) cards.push(cardOf({ ...one, who: one.note }, { id: one.id, ...(half ? minuteOf(one.time, half) : {}), score }));
  }
  return { after, ...fullTimeOf(cards) };
}

/** By half, then by the clock: 47:00 of the first half comes before 46:10 of the second. */
export const inOrder = (actions) => [...actions].sort((a, b) => (a.half === b.half ? a.seconds - b.seconds : a.half === 'first' ? -1 : 1));

/**
 * What an action is where nobody has said it: the owner names a goal's clips by the score after it
 * ("10", then "11"), so a name one goal further than the score before is a goal of that side. Any
 * other name says nothing. What was said is never changed.
 *
 * @template {{ kind: string, team: string | null, label: string, type?: string, seconds: number, half: string }} A
 * @param {A[]} actions
 * @returns {A[]} in the order of the match
 */
export function fillFromNames(actions) {
  let score = { home: 0, away: 0 };
  return inOrder(actions).map((action) => {
    const named = readScore(action.label);
    const side = !named ? null
      : named.home === score.home + 1 && named.away === score.away ? 'home'
        : named.away === score.away + 1 && named.home === score.home ? 'away' : null;
    const filled = { ...action };
    if (side && !action.kind) filled.kind = 'goal';
    if (side && filled.kind === 'goal' && !action.team) filled.team = side;
    score = scoreAfter(score, filled);
    return filled;
  });
}

/**
 * The streamers of one action, in the order their clips go: the action's own team's list on the
 * Teams page first, then the other team's; then, of those in neither, the ones who support the
 * action's team, then the other's; then the rest as they came. With no team, home comes first.
 */
function streamersInOrder(clips, team, { home, away, teams, sources }) {
  const sides = team === 'away' ? [away, home] : [home, away];
  const listed = sides.flatMap((club) => teams.find((one) => one.club === club)?.streamers ?? []);
  const place = ({ source }) => {
    const at = listed.indexOf(source);
    if (at !== -1) return at;
    const clubs = sources.find((one) => one.id === source)?.clubs ?? [];
    const fan = sides.findIndex((club) => clubs.includes(club));
    return listed.length + (fan === -1 ? sides.length : fan);
  };
  return [...clips].sort((a, b) => place(a) - place(b));
}

/** A side of the match from the clubs list: its colour and logo, from an entry with a logo if there is one. */
function clubOf(name, clubs) {
  const same = clubs.filter((club) => club.name === name);
  return { entries: same, best: same.find((club) => club.icon) ?? same[0] ?? null };
}

/** A match with its clubs filled in from the list, and no cards yet. `known`: which sides are in the list. */
function matchOf(home, away, library) {
  const clubs = { home: clubOf(home, library.clubs), away: clubOf(away, library.clubs) };
  // The competition only when there is no doubt: two clubs of one league may also meet in Europe.
  const shared = library.leagues.filter((league) => ['home', 'away'].every((side) => clubs[side].entries.some((club) => club.league === league.id)));
  return {
    known: { home: Boolean(clubs.home.best), away: Boolean(clubs.away.best) },
    match: {
      home, away, competition: shared.length === 1 ? shared[0].name : '', date: '',
      colours: { home: clubs.home.best?.colour ?? COLOURS.home, away: clubs.away.best?.colour ?? COLOURS.away },
      short: { home: '', away: '' },
      icons: { home: clubs.home.best?.icon ?? '', away: clubs.away.best?.icon ?? '' },
      cards: [],
    },
  };
}

/** What to call an action of a plan in a message: "Goal 67:20". */
export const called = (one) => `${actionName(one)}${one.time ? ` ${one.time}` : ' with no match time'}`;
const hasCard = (one) => CARD_KINDS.includes(one.kind);
/** The full-time card's id in a match made from a plan: the card is there whether or not the owner entered full time. */
export const FULL_TIME_CARD = 'fulltime';

/** Why no cards can be made of a plan's actions, in words for the owner, or ''. */
export function cardsProblem(actions) {
  if (!actions.some((one) => hasCard(one) || one.kind === 'fulltime')) return 'Nothing entered here has a card yet.';
  const noTeam = actions.filter((one) => needsTeam(one.kind) && !one.team);
  return noTeam.length > 0 ? `Choose the team first: ${noTeam.map(called).join(', ')}.` : '';
}

/** What is still empty on those cards. They can be made all the same. */
export function cardsGaps(actions) {
  const noTime = actions.filter((one) => hasCard(one) && !one.time);
  const noName = actions.filter((one) => needsTeam(one.kind) && !one.note.trim());
  return [
    noTime.length > 0 && `No minute on the card: ${noTime.map(actionName).join(', ')}.`,
    noName.length > 0 && `No player on the card: ${noName.map(called).join(', ')}.`,
    actions.some((one) => one.kind === 'other') && '“Other” has no card.',
  ].filter(Boolean);
}

/**
 * A planned match's actions as a match with its cards, full time included (asked for on 2026-12-31).
 * A card has its action's id, so when it is made again a compilation's timeline still finds its cards.
 *
 * @param {object} given
 * @param {string} given.home
 * @param {string} given.away
 * @param {object[]} given.actions   as the plan keeps them (src/matchDay/plans.js)
 * @param {object} [given.library]   as for `draftOf`
 * @param {import('../cards/match.js').Match | null} [given.before]   the match made from this plan before: its
 *   cards are replaced, and what was set for its teams on the Cards page stays
 */
export function matchFromActions({ home, away, actions, library = { leagues: [], clubs: [] }, before = null }) {
  const problem = cardsProblem(actions);
  if (problem) throw new Error(problem);
  const { match } = matchOf(home, away, library);
  if (before) {
    Object.assign(match, { home: before.home, away: before.away, competition: before.competition || match.competition, date: before.date, short: before.short });
    for (const side of /** @type {const} */ (['home', 'away'])) {
      // A logo put into the clubs list since fills in a side that had none.
      if (match.icons[side] && !before.icons[side]) continue;
      match.colours[side] = before.colours[side];
      match.icons[side] = before.icons[side];
    }
  }
  let score = { home: 0, away: 0 };
  for (const { one, half } of placed(actions)) {
    score = scoreAfter(score, one);
    if (hasCard(one)) match.cards.push(cardOf({ ...one, who: one.note }, { id: one.id, ...(half ? minuteOf(one.time, half) : {}), score }));
  }
  const said = actions.findLast((one) => one.kind === 'fulltime');
  match.cards.push(fullTimeCard(FULL_TIME_CARD, said, fullTimeOf(match.cards)));
  return match;
}

/**
 * The timeline of a planned match's video ("Make the videos", asked for on 2026-12-31): the cards of
 * the match made from its actions, in their order, each with the clips of its action under it. A goal
 * keeps its card without a clip, and so does full time; another card with nothing after it is left out.
 *
 * @param {object} given
 * @param {{ id: string, cards: object[] }} given.match   as it is saved
 * @param {string} given.home   the clubs as they are planned, which the Teams page's lists go by
 * @param {string} given.away
 * @param {{ action: string, file: string, source: string | null, credit: string }[]} given.clips   `action`: its card's id
 * @param {{ club: string, streamers: string[] }[]} [given.teams]
 * @param {{ id: string, clubs?: string[] }[]} [given.sources]
 */
export function videoItems({ match, home, away, clips, teams = [], sources = [] }) {
  const items = [];
  const id = () => `i${items.length + 1}`;
  for (const card of match.cards) {
    const own = clips.filter((clip) => clip.action === card.id);
    if (own.length === 0 && !['goal', 'fulltime'].includes(card.type)) continue;
    items.push({ ...cardItem(id(), card.id), matchId: match.id });
    for (const clip of streamersInOrder(own, card.team ?? null, { home, away, teams, sources })) {
      items.push({ id: id(), kind: 'video', library: 'in', name: clip.file, credit: clip.credit });
    }
  }
  if (items.length > MAX_ITEMS) throw new Error(`This makes ${items.length} cards and clips, and a compilation holds ${MAX_ITEMS}.`);
  return items;
}

/** The full-time card: as the owner said it, else as counted. */
function fullTimeCard(id, said, counted) {
  const score = said?.score ?? counted.score;
  const scorers = said?.scorers ?? counted.scorers;
  return { id, type: 'fulltime', homeScore: score.home, awayScore: score.away, homeScorers: scorers.home, awayScorers: scorers.away };
}

/**
 * Why no draft can be made of these actions, in words for the owner, or ''.
 *
 * @param {{ home: string, away: string, actions: { kind: string, team: string | null, name: string }[] }} given
 */
export function draftProblem({ home, away, actions }) {
  if (!home.trim() || !away.trim()) return 'Enter both teams.';
  if (home.trim().toLowerCase() === away.trim().toLowerCase()) return 'The two teams are the same.';
  if (actions.length === 0) return 'Give the time of at least one action above.';
  const unsaid = actions.filter((one) => !one.kind);
  if (unsaid.length > 0) return `Say what happened at ${unsaid.map((one) => one.name).join(', ')}.`;
  const noTeam = actions.filter((one) => needsTeam(one.kind) && !one.team);
  if (noTeam.length > 0) return `Choose the team at ${noTeam.map((one) => one.name).join(', ')}.`;
  if (!actions.some((one) => CARD_KINDS.includes(one.kind))) return 'None of the actions has a card.';
  return '';
}

/**
 * The match with its cards, the timeline's items, and what the owner should look at.
 *
 * @param {object} given
 * @param {string} given.home
 * @param {string} given.away
 * @param {Array<{ name: string, kind: string, team: 'home' | 'away' | null, who?: string, type?: string, assist?: string, showScore?: boolean, score?: { home: number, away: number }, time: string, seconds: number, half: 'first' | 'second', label?: string,
 *   clips: { file: string, source: string | null, credit: string }[], missing: string[] }>} given.actions
 *   `name`: what to call it in a message; `who`: the scorer, the player or what VAR decided;
 *   `type`: the kind of goal or of red card, as on the Cards page; `assist`, `showScore` and `score` (else
 *   the goals are counted) are the rest of its card;
 *   `clips`: the videos made from its marks; `missing`: the streamers with no clip of it
 * @param {{ score?: { home: number, away: number }, scorers?: { home: string[], away: string[] } } | null} [given.fullTime]   what the owner said of the full-time card
 * @param {{ club: string, streamers: string[] }[]} [given.teams]
 * @param {{ id: string, clubs?: string[] }[]} [given.sources]
 * @param {{ leagues: { id: string, name: string }[], clubs: { name: string, league: string, colour: string, icon: string }[] }} [given.library]
 */
export function draftOf({ home: typedHome, away: typedAway, actions, fullTime = null, teams = [], sources = [], library = { leagues: [], clubs: [] } }) {
  const [home, away] = [typedHome.trim(), typedAway.trim()];
  const problem = draftProblem({ home, away, actions });
  if (problem) throw new Error(problem);
  const notes = [];
  const { match, known } = matchOf(home, away, library);
  for (const side of /** @type {const} */ (['home', 'away'])) {
    if (!known[side]) notes.push(`${match[side]} is not in your clubs list: choose its colour and logo on the Cards page.`);
    else if (!match.icons[side]) notes.push(`${match[side]} has no logo in your clubs list.`);
  }
  if (!match.competition) notes.push('The competition is empty.');

  const items = [];
  let score = { home: 0, away: 0 };
  let made = 0;
  const id = (kind) => `${kind}${++made}`;
  const nameless = [];
  for (const action of inOrder(actions)) {
    if (!CARD_KINDS.includes(action.kind)) {
      if (action.clips.length > 0) notes.push(`${action.name}: there is no card for “Other”, so its ${action.clips.length} ${action.clips.length === 1 ? 'clip is' : 'clips are'} left out.`);
      continue;
    }
    score = scoreAfter(score, action);
    const said = action.kind === 'goal' && goalCounts(action.type) ? readScore(action.label) : null;
    if (said && (said.home !== score.home || said.away !== score.away)) {
      notes.push(`${action.name}: its clips are named ${said.home}–${said.away}, and the goals here make it ${score.home}–${score.away}. Is a goal missing, or on the wrong side?`);
    }
    const card = cardOf(action, { id: id('c'), ...minuteOf(action.time, action.half), score });
    match.cards.push(card);
    if (!(action.who ?? '').trim()) nameless.push(action.name);
    items.push(cardItem(id('i'), card.id));
    for (const clip of streamersInOrder(action.clips, action.team, { home, away, teams, sources })) {
      items.push({ id: id('i'), kind: 'video', library: 'in', name: clip.file, credit: clip.credit });
      if (!clip.credit) notes.push(`${clip.file} has no credit: its channel is not in your sources list.`);
    }
    if (action.clips.length === 0) notes.push(`${action.name}: no clips yet, only its card.`);
    else if (action.missing.length > 0) notes.push(`${action.name}: no clip from ${action.missing.join(', ')}.`);
  }
  if (nameless.length > 0) notes.push(`No name on the card at ${nameless.join(', ')}.`);

  const last = fullTimeCard(id('c'), fullTime, fullTimeOf(match.cards));
  const end = { home: last.homeScore, away: last.awayScore };
  if (end.home !== score.home || end.away !== score.away) {
    notes.push(`The full-time card says ${end.home}–${end.away}, and the last action leaves the match at ${score.home}–${score.away}. Is that right?`);
  }
  match.cards.push(last);
  items.push(cardItem(id('i'), last.id));
  if (items.length > MAX_ITEMS) throw new Error(`This makes ${items.length} cards and clips, and a compilation holds ${MAX_ITEMS}.`);
  return { match, items, notes, score: end, clips: items.filter((item) => item.kind === 'video').length };
}

/** A card in the timeline; `matchId` is filled in once the match has been saved (`forMatch`). */
const cardItem = (id, cardId) => ({ id, kind: 'card', matchId: '', cardId });
export const forMatch = (items, matchId) => items.map((item) => (item.kind === 'card' ? { ...item, matchId } : item));
