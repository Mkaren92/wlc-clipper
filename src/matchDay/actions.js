// What happened in a match, as the owner enters it, mostly from the phone (asked for on
// 2026-12-30: no paid football data). An action is a kind, a team, its time on the match clock,
// and the moment it was pressed. They are kept inside the match's plan (plans.js).
//
// No Node imports: the page uses the kinds.
import { GOAL_TYPES, goalCounts, goalType, RED_TYPES } from '../cards/config.js';

/** The kinds, by the names the cards have for them (src/cards/config.js), and one for everything else. `who`: what the note is, which goes on the card. */
export const ACTION_KINDS = [
  { id: 'goal', label: 'Goal', who: 'Scorer' },
  { id: 'red', label: 'Red card', who: 'Player sent off' },
  { id: 'penalty', label: 'Penalty won', who: 'Player who won it' },
  { id: 'var', label: 'VAR', who: 'What was decided' },
  { id: 'other', label: 'Other', who: 'Note' },
  { id: 'fulltime', label: 'Full time', who: 'Note' },
];
/** The kinds a clip is marked for. Full time is a card of its own at the end of the video, with no moment to look for. */
export const MARKED_KINDS = ACTION_KINDS.filter((kind) => kind.id !== 'fulltime');
export const MAX_ACTIONS = 60;

/** The kinds of goal or of red card, as on the Cards page; none for the others. The first is what a card has when nobody said. */
export const typesOf = (kind) => ({ goal: GOAL_TYPES, red: RED_TYPES })[kind] ?? [];
export const whoLabel = (kind, type) => (kind === 'goal' && goalType(type).missed ? 'Penalty taker' : ACTION_KINDS.find((one) => one.id === kind)?.who ?? 'Note');
/**
 * What else a card can say, as on the Cards page (asked for on 2026-12-31), and the kinds that have
 * it. Each is kept only once it is said: with no score the goals are counted, and with no scorers
 * the full-time card lists them from the goals (src/compilation/draft.js).
 */
export const CARD_FIELDS = {
  assist: ['goal'],
  showScore: ['red'],
  score: ['goal', 'red', 'penalty', 'var', 'fulltime'],
  scorers: ['fulltime'],
};

export const kindLabel = (id) => ACTION_KINDS.find((kind) => kind.id === id)?.label ?? 'Other';

/** What to call an action: its kind, or "Penalty missed" and "Goal disallowed" for a goal that was none. */
export const actionName = ({ kind, type }) => (kind === 'goal' && !goalCounts(type) ? goalType(type).label : kindLabel(kind));

/** An action in words, for the names of its clips: "Red card Barcelona". */
export const actionText = (action, match) => [actionName(action), action.team === 'home' ? match.home : action.team === 'away' ? match.away : '', action.note].filter(Boolean).join(' ');
