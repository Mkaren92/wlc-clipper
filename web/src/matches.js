// The matches of the Download page (web/src/marksDraft.js) and the streams being started for them,
// kept outside the page: starting ten recordings takes a minute or two, and until 2026-12-22 going
// to another page meanwhile lost which streams could not be started, and the links of those that
// started never reached the match's form.
import { reactive, watch } from 'vue';
import { videoLink } from '../../src/fetchLink.js';
import { MAX_MARK_ACTIONS, MAX_MARK_STREAMS } from '../../src/marks/sums.js';
import { api } from './api.js';
import { addStreams, attachPlans, draftText, DRAFT, newForm, plansWait, readDraft, urlsIn } from './marksDraft.js';

const empty = readDraft(null, { streams: MAX_MARK_STREAMS, actions: MAX_MARK_ACTIONS });
export const matches = reactive({
  /** Each match's streams and actions. */
  forms: empty.forms,
  /** Which match is on the screen, in both panels. */
  match: empty.match,
  /** The links typed to be recorded, a box of text for each match. */
  boxes: empty.boxes,
  /** The planned matches put in by themselves, by the plan's id (attachPlans). Kept with the forms, so the two always agree. */
  attached: empty.attached,
  /** The planned matches that wait for an empty match. */
  noRoom: /** @type {string[]} */ ([]),
  /** Whether recordings are being started, and what could not be started. */
  starting: false,
  errors: /** @type {string[]} */ ([]),
});

const sameForm = (a, b) => draftText([a], 0) === draftText([b], 0);
/**
 * What the browser holds, read when the page is opened: another tab may have changed it since. A
 * match that is the same there stays the very object it was, so nothing being typed or marked in it is disturbed.
 *
 * @param {{ show?: boolean }} [options]   `show: false` leaves the match on the screen as it is
 */
export function loadMatches({ show = true } = {}) {
  if (matches.starting) return;
  let kept = null;
  try {
    kept = localStorage.getItem(DRAFT);
  } catch {
    return; // No storage here: what is typed is kept while the dashboard is open.
  }
  if (kept === null) return;
  const { forms, match, boxes, attached } = readDraft(kept, { streams: MAX_MARK_STREAMS, actions: MAX_MARK_ACTIONS });
  forms.forEach((form, index) => {
    if (!sameForm(matches.forms[index], form)) matches.forms[index] = form;
  });
  Object.assign(matches, { boxes, attached }, show ? { match } : {});
}
watch(() => [matches.forms, matches.match, matches.boxes, matches.attached], () => {
  try {
    localStorage.setItem(DRAFT, draftText(matches.forms, matches.match, matches.boxes, matches.attached));
  } catch {
    // Not kept; it still applies while the page is open.
  }
}, { deep: true });

/** Which match a stream belongs to, by its link (0 for match 1), or -1 when it is in no match's links. */
export const matchOf = (url) => matches.forms.findIndex((form) => urlsIn(form).includes(url));
/** Every match a stream is in, as shown: one streamer may be recorded for two ("1", "1 and 2"). */
export const matchesWith = (url) => matches.forms.flatMap((form, index) => (urlsIn(form).includes(url) ? [index + 1] : [])).join(' and ');

export function clearMatch(index) {
  matches.forms[index] = newForm();
  if (matches.noRoom.length > 0) attachPlanned(); // one was waiting for this
}

/**
 * Put the planned matches that are being recorded into the matches here. The forms are this
 * browser's, so the server cannot do it; one recorded while no page was open is put in at the next look.
 */
export async function attachPlanned() {
  let plans;
  try {
    ({ plans } = await api.matchDay());
  } catch {
    return; // the dashboard is restarting; the next look will do
  }
  if (plansWait(matches.attached, plans)) loadMatches({ show: false }); // another tab may have done it, or marked goals since
  if (!plansWait(matches.attached, plans)) {
    matches.noRoom = [];
    return;
  }
  const { attached, noRoom } = attachPlans(matches, plans);
  Object.assign(matches, { attached, noRoom });
}

let timer = null;
/** Look every quarter of a minute, on whatever page is open. Call once, when the dashboard starts. */
export function watchPlanned() {
  attachPlanned();
  timer = setInterval(attachPlanned, 15_000);
}
export const stopWatchingPlanned = () => clearInterval(timer);

/**
 * Start recording streams, one after another, since each is looked up before its recording starts.
 * It goes on whatever page is on the screen.
 *
 * @param {string[]} urls
 * @param {number} forMatch   the match they are recorded for
 * @param {() => void} [onStarted]   called after each one
 */
export async function startRecordings(urls, forMatch, onStarted = () => {}) {
  if (matches.starting) return;
  matches.starting = true;
  matches.errors = [];
  for (const url of urls) {
    try {
      await api.startRecording(url);
      // It goes into that match's streams by itself (asked for on 2026-12-10), unless a match has it already.
      if (matchOf(url) === -1) addStreams(matches.forms[forMatch], [url]);
      // What has started leaves the box at once; what could not be started stays, to try again.
      matches.boxes[forMatch] = matches.boxes[forMatch].split(/\s+/).filter((text) => text && !sameLink(text, url)).join('\n');
    } catch (e) {
      matches.errors.push(`${url}: ${e.message}`);
    }
    onStarted();
  }
  matches.starting = false;
}
function sameLink(text, url) {
  try {
    return videoLink(text).url === url;
  } catch {
    return false;
  }
}
