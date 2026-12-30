// The matches of the Download page (web/src/marksDraft.js) and the streams being started for them,
// kept outside the page: starting ten recordings takes a minute or two, and until 2026-12-22 going
// to another page meanwhile lost which streams could not be started, and the links of those that
// started never reached the match's form.
import { reactive, watch } from 'vue';
import { videoLink } from '../../src/fetchLink.js';
import { MAX_MARK_ACTIONS, MAX_MARK_STREAMS } from '../../src/marks/sums.js';
import { api } from './api.js';
import { addStreams, draftText, DRAFT, newForm, readDraft } from './marksDraft.js';

const empty = readDraft(null, { streams: MAX_MARK_STREAMS, actions: MAX_MARK_ACTIONS });
export const matches = reactive({
  /** Each match's streams and actions. */
  forms: empty.forms,
  /** Which match is on the screen, in both panels. */
  match: empty.match,
  /** The links typed to be recorded, a box of text for each match. */
  boxes: empty.boxes,
  /** Whether recordings are being started, and what could not be started. */
  starting: false,
  errors: /** @type {string[]} */ ([]),
});

/** What the browser holds, read when the page is opened: another tab may have changed it since. */
export function loadMatches() {
  if (matches.starting) return;
  let kept = null;
  try {
    kept = localStorage.getItem(DRAFT);
  } catch {
    return; // No storage here: what is typed is kept while the dashboard is open.
  }
  if (kept !== null) Object.assign(matches, readDraft(kept, { streams: MAX_MARK_STREAMS, actions: MAX_MARK_ACTIONS }));
}
watch(() => [matches.forms, matches.match, matches.boxes], () => {
  try {
    localStorage.setItem(DRAFT, draftText(matches.forms, matches.match, matches.boxes));
  } catch {
    // Not kept; it still applies while the page is open.
  }
}, { deep: true });

/** The streams a match's rows name, each once; a link that cannot be read is left out. */
export const urlsIn = (form) => [...new Set(form.streams.flatMap((stream) => {
  try {
    return stream.url.trim() ? [videoLink(stream.url.trim()).url] : [];
  } catch {
    return [];
  }
}))];
/** Which match a stream belongs to, by its link (0 for match 1), or -1 when it is in no match's links. */
export const matchOf = (url) => matches.forms.findIndex((form) => urlsIn(form).includes(url));

export function clearMatch(index) {
  matches.forms[index] = newForm();
}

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
