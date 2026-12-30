// The matches of the Download page, shared by "Record live streams" and "Mark goals by hand":
// each match's streams (a link each) and actions (the time on the match clock, its half, the
// owner's text for the files' names, and where the goal was marked in each stream).
//
// Kept in this browser as it is typed, until it is cleared: a match's links and goals are minutes
// of work done while the match is on, and a reload must not lose them (the lesson of 2026-11-20).
// Nothing of it is saved on the server or travels.
import { GOAL_TYPES, RED_TYPES } from '../../src/cards/config.js';
import { ACTION_KINDS } from '../../src/matchDay/actions.js';

/**
 * Matches at once: two from 2026-12-10 (games played at the same time), three from 2026-12-13, at
 * the owner's word. A draft kept with fewer opens with the others empty.
 */
export const MATCHES = 3;
/** The draft's name in the browser: the one "Clips at a match time" used, so a draft typed then still opens. */
export const DRAFT = 'clipper.timerClips';

let next = 1;
/** A key that stays with an action across reloads, so its marks stay with it when another action is removed. */
const newKey = () => `a${Date.now().toString(36)}${(next++).toString(36)}`;

export const newStream = (url = '') => ({ id: next++, url: String(url) });

/**
 * An action. `marks` holds, by stream link, where its goal was marked: `src` is `rec:<recording id>`
 * for a recording (`at` in seconds of that recording) or `yt` for the finished stream (`at` in its
 * own seconds); `job` is the job cutting its clip, until it ends; `clip` is the file made from the mark, once it is made.

 * `kind`, `team`, `who` and `type` are for the draft of the video (src/compilation/draft.js); not set
 * until the owner says them, and until then taken from the Match day page or the action's name.
 */
export const newAction = ({ key, time = '', half = 'auto', label = '', marks = {}, kind = '', team = null, who = null, type = '' } = {}) => ({ id: next++, key: key ?? newKey(), time, half, label, marks, kind, team, who, type });

export const newForm = () => ({ streams: [newStream()], actions: [newAction()], home: null, away: null });

/** Put links into a match's rows: into its empty rows first, then as new rows. */
export function addStreams(form, urls) {
  for (const url of urls) {
    const empty = form.streams.find((stream) => !stream.url.trim());
    if (empty) empty.url = url;
    else form.streams.push(newStream(url));
  }
}

/**
 * Put actions entered for a planned match into a match's rows. Each keeps its id as the row's key, so
 * putting them in again adds only the new ones, and a row the owner has changed since stays as it is.
 */
export function addActions(form, actions) {
  for (const { id, time, label, kind, team, who } of actions) {
    if (form.actions.some((action) => action.key === id)) continue;
    const empty = form.actions.findIndex((action) => !action.time.trim() && !action.label.trim() && Object.keys(action.marks).length === 0);
    if (empty >= 0) form.actions.splice(empty, 1, newAction({ key: id, time, label, kind, team, who }));
    else form.actions.push(newAction({ key: id, time, label, kind, team, who }));
  }
}

/** A mark as kept, or null when it is not one this page wrote. */
function readMark(mark) {
  if (!mark || typeof mark !== 'object' || typeof mark.src !== 'string' || !Number.isFinite(mark.at) || mark.at < 0) return null;
  if (!/^(?:rec:[^/\\]{1,200}|yt)$/u.test(mark.src)) return null;
  return { src: mark.src, at: mark.at, ...(typeof mark.clip === 'string' ? { clip: mark.clip } : {}), ...(typeof mark.job?.id === 'string' && Number.isFinite(mark.job.at) ? { job: { id: mark.job.id, at: mark.job.at } } : {}) };
}

/**
 * The matches as kept in this browser. A draft from before there were several matches is the first
 * match's; one with the links as one box of text (`links`) gets a row for each; the seconds each
 * streamer's timer was late by, and their own times, from before marking by hand, are left out.
 *
 * @param {string | null} text   what the browser kept
 * @param {{ streams: number, actions: number }} limits
 * @returns {{ forms: ReturnType<typeof newForm>[], match: number, boxes: string[] }}
 *   `boxes`: the links typed to be recorded and not started yet, a box for each match
 */
export function readDraft(text, limits) {
  const forms = Array.from({ length: MATCHES }, newForm);
  const boxes = Array.from({ length: MATCHES }, () => '');
  let match = 0;
  try {
    const kept = JSON.parse(text ?? 'null');
    if (!kept || typeof kept !== 'object') return { forms, match, boxes };
    const several = Array.isArray(kept.matches) ? kept.matches : [kept];
    several.slice(0, MATCHES).forEach((one, index) => {
      const urls = Array.isArray(one?.streams) ? one.streams.map((stream) => String(stream?.url ?? ''))
        : typeof one?.links === 'string' ? one.links.split(/\s+/).filter(Boolean) : [];
      for (const side of ['home', 'away']) forms[index][side] = typeof one?.[side] === 'string' ? one[side].slice(0, 80) : null;
      if (urls.length > 0) forms[index].streams = urls.slice(0, limits.streams * 2).map((url) => newStream(url));
      if (Array.isArray(one?.actions) && one.actions.length > 0) {
        forms[index].actions = one.actions.slice(0, limits.actions).map((action) => newAction({
          key: typeof action?.key === 'string' && /^[\w-]{1,40}$/.test(action.key) ? action.key : undefined,
          time: String(action?.time ?? ''),
          half: ['first', 'second'].includes(action?.half) ? action.half : 'auto',
          label: String(action?.label ?? ''),
          kind: ACTION_KINDS.some((kind) => kind.id === action?.kind) ? action.kind : '',
          team: ['home', 'away'].includes(action?.team) ? action.team : null,
          who: typeof action?.who === 'string' ? action.who.slice(0, 80) : null,
          type: [...GOAL_TYPES, ...RED_TYPES].some((type) => type.id === action?.type) ? action.type : '',
          marks: Object.fromEntries(Object.entries(action?.marks && typeof action.marks === 'object' ? action.marks : {})
            .map(([url, mark]) => [url, readMark(mark)]).filter(([, mark]) => mark)),
        }));
      }
    });
    if (Array.isArray(kept.boxes)) kept.boxes.slice(0, MATCHES).forEach((text, index) => (boxes[index] = String(text ?? '')));
    if (Number.isInteger(kept.match) && kept.match >= 0 && kept.match < MATCHES) match = kept.match;
  } catch {
    // Not what this page wrote: the form starts empty.
  }
  return { forms, match, boxes };
}

/** The matches as the browser keeps them. */
export function draftText(forms, match, boxes = []) {
  return JSON.stringify({
    matches: forms.map((form) => ({
      streams: form.streams.map(({ url }) => ({ url })),
      actions: form.actions.map(({ key, time, half, label, marks, kind, team, who, type }) => ({ key, time, half, label, marks, kind, team, who, type })),
      home: form.home,
      away: form.away,
    })),
    match,
    boxes,
  });
}
