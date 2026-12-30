// What happened in a match, as the owner enters it, mostly from the phone (asked for on
// 2026-12-30: no paid football data). An action is a kind, a team, its time on the match clock,
// and the moment it was pressed. They are kept inside the match's plan (plans.js).
//
// No Node imports: the page uses the kinds.

/** The kinds, by the names the cards have for them (src/cards/config.js), and one for everything else. */
export const ACTION_KINDS = [
  { id: 'goal', label: 'Goal' },
  { id: 'red', label: 'Red card' },
  { id: 'penalty', label: 'Penalty' },
  { id: 'var', label: 'VAR' },
  { id: 'other', label: 'Other' },
];
export const MAX_ACTIONS = 60;

export const kindLabel = (id) => ACTION_KINDS.find((kind) => kind.id === id)?.label ?? 'Other';

/** An action in words, for the names of its clips: "Red card Barcelona". */
export const actionText = (action, match) => [kindLabel(action.kind), action.team === 'home' ? match.home : action.team === 'away' ? match.away : '', action.note].filter(Boolean).join(' ');
