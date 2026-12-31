// The matches of the Download page, shared by "Record live streams" and "Mark goals by hand":
// each match's streams (a link each) and actions (the time on the match clock, its half, the
// owner's text for the files' names, and where the goal was marked in each stream).
//
// Kept in this browser as it is typed, until it is cleared: a match's links and goals are minutes
// of work done while the match is on, and a reload must not lose them (the lesson of 2026-11-20).
// Nothing of it is saved on the server or travels.
import { GOAL_TYPES, RED_TYPES } from '../../src/cards/config.js';
import { videoLink } from '../../src/fetchLink.js';
import { MARKED_KINDS } from '../../src/matchDay/actions.js';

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
 * `found` is on a mark the tool made (src/marks/find.js) that the owner has not looked at: marking there, or
 * saying it is right, makes it the owner's. `looks` holds, by stream link, where the tool would look when it was not sure.
 *
 * `kind`, `team`, `who` and `type` are for the draft of the video (src/compilation/draft.js); not set
 * until the owner says them, and until then taken from the Match day page or the action's name.
 */
export const newAction = ({ key, time = '', half = 'auto', label = '', marks = {}, looks = {}, kind = '', team = null, who = null, type = '' } = {}) => ({ id: next++, key: key ?? newKey(), time, half, label, marks, looks, kind, team, who, type });

/** `find`: the job finding this match's reactions, `{ id, at }`, until its answer has been put in (`takeFound`). */
export const newForm = () => ({ streams: [newStream()], actions: [newAction()], home: null, away: null, find: null });

/**
 * Put what "Find the reactions" found into a match: a clip it cut becomes a mark to look at, and a
 * place it was not sure of is where that stream is opened. The owner's own marks stand, also those
 * made while it was looking, and so does a clip found before where it is now less sure.
 *
 * @param {ReturnType<typeof newForm>} form
 * @param {{ key: string, url: string, src: string, at: number, clip?: string, kept?: string, problem?: string }[]} cells
 * @returns {{ key: string, url: string, text: string }[]}   what there is to say of a cell
 */
export function takeFound(form, cells) {
  const says = [];
  const urls = urlsIn(form);
  for (const { key, url, src, at, clip, kept, problem } of cells) {
    const action = form.actions.find((one) => one.key === key);
    if (!action || !urls.includes(url) || (action.marks[url] && !action.marks[url].found)) continue;
    if (clip) {
      action.marks[url] = { src, at, clip, found: true };
      delete action.looks[url];
    } else if (!action.marks[url]) action.looks[url] = { src, at };
    if (kept) says.push({ key, url, text: 'You marked this one before: its clip is in your videos and was left as it is.' });
    else if (problem) says.push({ key, url, text: problem });
  }
  return says;
}

/** The streams a match's rows name, each once; a link that cannot be read is left out. */
export const urlsIn = (form) => [...new Set(form.streams.flatMap((stream) => {
  try {
    return stream.url.trim() ? [videoLink(stream.url.trim()).url] : [];
  } catch {
    return [];
  }
}))];
const isEmptyAction = (action) => !action.time.trim() && !action.label.trim() && Object.keys(action.marks).length === 0;
const isEmptyForm = (form) => !form.home && !form.away && form.streams.every((stream) => !stream.url.trim()) && form.actions.every(isEmptyAction);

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
  for (const { id, time, label, kind, team, who, type } of actions) {
    if (form.actions.some((action) => action.key === id)) continue;
    const empty = form.actions.findIndex(isEmptyAction);
    if (empty >= 0) form.actions.splice(empty, 1, newAction({ key: id, time, label, kind, team, who, type }));
    else form.actions.push(newAction({ key: id, time, label, kind, team, who, type }));
  }
}

/**
 * Which of the matches here each planned match is, by the plan's id: the one with its two teams, else
 * the one with most of the streams that are its alone. A stream recorded for two planned matches says
 * nothing (2026-12-30: one streamer ticked for both sent all sixteen streams into match 1).
 *
 * @param {ReturnType<typeof newForm>[]} forms
 * @param {{ id: string, home: string, away: string, streams: string[], actions: { id: string }[] }[]} plans
 * @returns {Map<string, number>}   a plan that is in none is left out
 */
export function plannedForms(forms, plans) {
  const found = new Map();
  const free = (index) => ![...found.values()].includes(index);
  for (const plan of plans) {
    const index = forms.findIndex((form, at) => free(at) && form.home === plan.home && form.away === plan.away);
    if (index !== -1) found.set(plan.id, index);
  }
  for (const plan of plans.filter((one) => !found.has(one.id))) {
    const own = plan.streams.filter((url) => !plans.some((other) => other !== plan && other.streams.includes(url)));
    const counts = forms.map((form, at) => (free(at) ? urlsIn(form).filter((url) => own.includes(url)).length : 0));
    const most = Math.max(...counts);
    if (most > 0) found.set(plan.id, counts.indexOf(most));
  }
  return found;
}

/**
 * Put a planned match's streams into one of the matches, and take them, and its actions, out of a
 * match they do not belong to. What has a mark on it is never moved.
 */
export function placePlan(forms, index, plan, plans, urls = plan.streams) {
  const form = forms[index];
  if (form.home === null && form.away === null) Object.assign(form, { home: plan.home, away: plan.away });
  const there = urlsIn(form);
  addStreams(form, urls.filter((url) => !there.includes(url)));
  const now = urlsIn(form);
  const places = plannedForms(forms, plans);
  forms.forEach((other, at) => {
    if (at === index) return;
    const itsOwn = plans.filter((one) => places.get(one.id) === at).flatMap((one) => one.streams);
    const strays = (stream) => urlsIn({ streams: [stream] }).some((url) => plan.streams.includes(url) && now.includes(url) && !itsOwn.includes(url) && !other.actions.some((action) => action.marks[url]));
    if (other.streams.some(strays)) other.streams = other.streams.filter((stream) => !strays(stream));
    if (other.streams.length === 0) other.streams.push(newStream());
    const moved = other.actions.filter((action) => plan.actions.some((one) => one.id === action.key) && Object.keys(action.marks).length === 0);
    if (moved.length === 0) return;
    other.actions = other.actions.filter((action) => !moved.includes(action));
    if (other.actions.length === 0) other.actions.push(newAction());
    form.actions = [...form.actions.filter((action) => !isEmptyAction(action)), ...moved];
  });
}

/** Put some of a planned match's streams into its own match here, or the first empty one. False when there is none. */
function placeRecorded(forms, plan, plans, urls, boxes = []) {
  const places = plannedForms(forms, plans);
  const taken = [...places.values()];
  const index = places.get(plan.id) ?? forms.findIndex((form, at) => isEmptyForm(form) && !boxes[at]?.trim() && !taken.includes(at));
  if (index === -1) return false;
  placePlan(forms, index, plan, plans, urls);
  return true;
}

const isRecorded = (plan) => ['recording', 'ending', 'ended'].includes(plan.phase);
/** The streams of a planned match that were not put into a match here yet. */
const notAttached = (plan, attached) => (isRecorded(plan) ? plan.streams.filter((url) => !attached[plan.id]?.includes(url)) : []);
/**
 * What counts as attached in a browser that never attached anything: the matches that have ended.
 * Their streams were put in by hand, or are not wanted.
 */
const attachedBefore = (plans) => Object.fromEntries(plans.filter((plan) => plan.phase === 'ended').map((plan) => [plan.id, plan.streams]));

/** Whether `attachPlans` would have anything to do. */
export const plansWait = (attached, plans) => attached === null || plans.some((plan) => notAttached(plan, attached).length > 0);

/**
 * Put each planned match into the first empty match once its recording has started (asked for on
 * 2026-12-31), and the streams that are found later beside the others. Each stream is put in once:
 * a match that was cleared, or a stream that was taken out, does not come back by itself.
 *
 * @param {{ forms: ReturnType<typeof newForm>[], boxes?: string[], attached: Record<string, string[]> | null }} kept
 *   `boxes`: a match with links typed to be recorded is not an empty one; `attached`: what was put in before, by the plan's id
 * @param {object[]} plans   as the Match day page has them
 * @returns {{ attached: Record<string, string[]>, noRoom: string[] }}   `noRoom`: the matches that wait for an empty one
 */
export function attachPlans({ forms, boxes, attached }, plans) {
  const before = attached ?? attachedBefore(plans);
  // Only plans that are still there are remembered.
  const now = Object.fromEntries(plans.filter((plan) => before[plan.id]).map((plan) => [plan.id, before[plan.id]]));
  const noRoom = [];
  for (const plan of plans) {
    const fresh = notAttached(plan, now);
    if (fresh.length === 0) continue;
    if (placeRecorded(forms, plan, plans, fresh, boxes)) now[plan.id] = [...(now[plan.id] ?? []), ...fresh];
    else noRoom.push(`${plan.home} – ${plan.away}`);
  }
  return { attached: now, noRoom };
}

/**
 * Put recorded streams into the matches: those of a planned match into its own, or the first empty
 * one, and those of no plan into the match on the screen, unless a match has them already.
 *
 * @returns {string[]}   the planned matches there was no empty match for
 */
export function sortRecorded(forms, match, plans, urls) {
  const noRoom = [];
  for (const plan of plans) {
    const recorded = plan.streams.filter((url) => urls.includes(url));
    if (recorded.length === 0) continue;
    if (!placeRecorded(forms, plan, plans, recorded)) noRoom.push(`${plan.home} – ${plan.away}`);
  }
  const have = new Set([...forms.flatMap(urlsIn), ...plans.flatMap((plan) => plan.streams)]);
  addStreams(forms[match], [...new Set(urls)].filter((url) => !have.has(url)));
  return noRoom;
}

/** A mark as kept, or null when it is not one this page wrote. */
function readMark(mark) {
  if (!mark || typeof mark !== 'object' || typeof mark.src !== 'string' || !Number.isFinite(mark.at) || mark.at < 0) return null;
  if (!/^(?:rec:[^/\\]{1,200}|yt)$/u.test(mark.src)) return null;
  return { src: mark.src, at: mark.at, ...(typeof mark.clip === 'string' ? { clip: mark.clip, ...(mark.found === true ? { found: true } : {}) } : {}), ...(typeof mark.job?.id === 'string' && Number.isFinite(mark.job.at) ? { job: { id: mark.job.id, at: mark.job.at } } : {}) };
}

const readMarks = (kept) => Object.fromEntries(Object.entries(kept && typeof kept === 'object' ? kept : {}).map(([url, mark]) => [url, readMark(mark)]).filter(([, mark]) => mark));

/**
 * The matches as kept in this browser. A draft from before there were several matches is the first
 * match's; one with the links as one box of text (`links`) gets a row for each; the seconds each
 * streamer's timer was late by, and their own times, from before marking by hand, are left out.
 *
 * @param {string | null} text   what the browser kept
 * @param {{ streams: number, actions: number }} limits
 * @returns {{ forms: ReturnType<typeof newForm>[], match: number, boxes: string[], attached: Record<string, string[]> | null }}
 *   `boxes`: the links typed to be recorded and not started yet, a box for each match; `attached`: the
 *   planned matches put in by themselves (attachPlans), null in a draft from before that
 */
export function readDraft(text, limits) {
  const forms = Array.from({ length: MATCHES }, newForm);
  const boxes = Array.from({ length: MATCHES }, () => '');
  let match = 0;
  let attached = null;
  try {
    const kept = JSON.parse(text ?? 'null');
    if (!kept || typeof kept !== 'object') return { forms, match, boxes, attached };
    const several = Array.isArray(kept.matches) ? kept.matches : [kept];
    several.slice(0, MATCHES).forEach((one, index) => {
      const urls = Array.isArray(one?.streams) ? one.streams.map((stream) => String(stream?.url ?? ''))
        : typeof one?.links === 'string' ? one.links.split(/\s+/).filter(Boolean) : [];
      for (const side of ['home', 'away']) forms[index][side] = typeof one?.[side] === 'string' ? one[side].slice(0, 80) : null;
      if (typeof one?.find?.id === 'string' && Number.isFinite(one.find.at)) forms[index].find = { id: one.find.id, at: one.find.at };
      if (urls.length > 0) forms[index].streams = urls.slice(0, limits.streams * 2).map((url) => newStream(url));
      if (Array.isArray(one?.actions) && one.actions.length > 0) {
        forms[index].actions = one.actions.slice(0, limits.actions).map((action) => newAction({
          key: typeof action?.key === 'string' && /^[\w-]{1,40}$/.test(action.key) ? action.key : undefined,
          time: String(action?.time ?? ''),
          half: ['first', 'second'].includes(action?.half) ? action.half : 'auto',
          label: String(action?.label ?? ''),
          kind: MARKED_KINDS.some((kind) => kind.id === action?.kind) ? action.kind : '',
          team: ['home', 'away'].includes(action?.team) ? action.team : null,
          who: typeof action?.who === 'string' ? action.who.slice(0, 80) : null,
          type: [...GOAL_TYPES, ...RED_TYPES].some((type) => type.id === action?.type) ? action.type : '',
          marks: readMarks(action?.marks),
          looks: Object.fromEntries(Object.entries(readMarks(action?.looks)).map(([url, { src, at }]) => [url, { src, at }])),
        }));
      }
    });
    if (Array.isArray(kept.boxes)) kept.boxes.slice(0, MATCHES).forEach((text, index) => (boxes[index] = String(text ?? '')));
    if (Number.isInteger(kept.match) && kept.match >= 0 && kept.match < MATCHES) match = kept.match;
    if (kept.attached && typeof kept.attached === 'object') {
      attached = Object.fromEntries(Object.entries(kept.attached).filter(([, urls]) => Array.isArray(urls)).map(([id, urls]) => [id, urls.map(String)]));
    }
  } catch {
    // Not what this page wrote: the form starts empty.
  }
  return { forms, match, boxes, attached };
}

/** The matches as the browser keeps them. */
export function draftText(forms, match, boxes = [], attached = null) {
  return JSON.stringify({
    matches: forms.map((form) => ({
      streams: form.streams.map(({ url }) => ({ url })),
      actions: form.actions.map(({ key, time, half, label, marks, looks, kind, team, who, type }) => ({ key, time, half, label, marks, ...(Object.keys(looks ?? {}).length ? { looks } : {}), kind, team, who, type })),
      home: form.home,
      away: form.away,
      ...(form.find ? { find: form.find } : {}),
    })),
    match,
    boxes,
    ...(attached ? { attached } : {}),
  });
}
