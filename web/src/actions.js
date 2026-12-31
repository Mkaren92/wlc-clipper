// The actions the owner enters for a match (server/matchDay.js), kept in this browser until the
// server has each one: a phone at a match loses its connection, and a goal must not go with it.
// An action has its own id from the first tap, so one sent twice is still one.
import { reactive } from 'vue';
import { api } from './api.js';

const KEPT = 'clipper.actions';
/** id -> { plan, id, kind, team, time, note, type, assist, showScore, score, scorers, pressed, error, removed }; `pressed` is by this device's clock. */
export const waiting = reactive(read());

function read() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT) ?? '{}');
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  } catch {
    return {};
  }
}
function keep() {
  try {
    localStorage.setItem(KEPT, JSON.stringify(waiting));
  } catch {
    // Not kept over a reload; it is still sent while the page is open.
  }
}

const newId = () => `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Enter or change an action: kept at once, and sent as soon as it can be. */
export function put(plan, action, onAnswer) {
  const id = action.id ?? newId();
  waiting[id] = { kind: 'goal', team: null, time: '', note: '', pressed: Date.now(), ...action, id, plan, error: '' };
  keep();
  send(onAnswer);
  return id;
}
/** Take an action out, here and on the server. */
export function take(plan, id, onAnswer) {
  waiting[id] = { plan, id, removed: true, error: '' };
  keep();
  send(onAnswer);
}
/** Give up on one the server refuses. */
export function drop(id) {
  delete waiting[id];
  keep();
}

let sending = false;
/** Send what is waiting, one after another. One without a connection stays for the next time. */
export async function send(onAnswer = () => {}) {
  if (sending) return;
  sending = true;
  let answer = null;
  try {
    const tried = new Set();
    for (let one; (one = Object.values(waiting).find((entry) => !entry.error && !tried.has(entry))); ) {
      tried.add(one);
      try {
        const { plan, id, kind, team, time, note, type, assist, showScore, score, scorers } = one;
        answer = one.removed ? await api.removeAction(plan, id) : await api.putAction(plan, id, { kind, team, time, note, type, assist, showScore, score, scorers, ago: Math.max(0, Date.now() - one.pressed) });
        // Changed again while it was on its way: that change goes next.
        if (waiting[id] === one) delete waiting[id];
      } catch (error) {
        if (!error.refused) break; // no connection, or signed out: all of them wait
        if (waiting[one.id] === one) one.error = error.message;
      }
      keep();
    }
  } finally {
    sending = false;
  }
  if (answer) onAnswer(answer);
}
