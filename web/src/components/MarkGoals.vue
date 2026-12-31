<script setup>
// "Mark goals by hand" on the Download page (asked for on 2026-12-12, in place of reading the match
// timer off the picture): for every action of a match and every stream that watched it, the owner
// finds the goal in the stream's recording, or in a stretch of the finished stream downloaded for
// it, and marks it; the clip is cut from MARK_BEFORE before the mark to MARK_AFTER after it
// (src/marks/). The sums are the engine's (src/marks/sums.js); this page only asks and shows.
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { fileLabel, MAX_FILE_LABEL, videoLink } from '../../../src/fetchLink.js';
import {
  beganAt, formatMatchTime, formatPlace, guessMoment, guessPlace, HALF_TIME, halfOf, halfProblem, LAST_PICTURE, MARK_AFTER, MARK_BEFORE, MAX_MARK_ACTIONS, MAX_MARK_STREAMS,
  parsePlace, parseTypedTime, STRIP_RECORDING, STRIP_WINDOW, stripPlaces, WINDOW_SECONDS,
} from '../../../src/marks/sums.js';
import { ENOUGH, ENOUGH_MARKED } from '../../../src/marks/react.js';
import { api } from '../api.js';
import { describe, isActive, jobs, track } from '../jobs.js';
import { addStreams, newAction, newStream, takeFound } from '../marksDraft.js';
import DraftVideo from './DraftVideo.vue';
import Icon from './Icon.vue';

const props = defineProps({
  /** The match on the screen, `{ streams, actions }`, kept in the page's draft: changed here in place. */
  form: { type: Object, required: true },
  match: { type: Number, required: true },
  /** How many streams each match has, for its button. */
  matchStreams: { type: Array, required: true },
  /** The recordings as "Record live streams" lists them, the newest first. */
  recordings: { type: Array, required: true },
  /** Whether the downloader is installed, for a stretch of a finished stream. */
  installed: { type: Boolean, default: true },
});
const emit = defineEmits(['match', 'use-recorded', 'clear', 'open']);

// --- The match: its streams and its actions -----------------------------------

/** Every stream row, checked as the engine will check it. */
const rows = computed(() => props.form.streams.map((row, index) => {
  const text = row.url.trim();
  if (!text) return { id: row.id, url: null, error: '' };
  try {
    return { id: row.id, url: videoLink(text).url, error: '' };
  } catch (e) {
    return { id: row.id, url: null, error: `Stream ${index + 1}: ${e.message}` };
  }
}));
/** The streams, each once. */
const urls = computed(() => [...new Set(rows.value.filter((row) => row.url).map((row) => row.url))]);
/** A stream's recordings that have something in them, the newest first. */
const recordingsOf = (url) => props.recordings.filter((one) => one.url === url && one.bytes > 0);
/** What to call a stream: its channel when it was recorded here or a stretch of it was downloaded, else its link. */
const nameOf = (url) => props.recordings.find((one) => one.url === url)?.channel || windows.value[url]?.[0]?.channel || url.replace('https://', '').replace('www.', '');

function addStreamRow() {
  props.form.streams.push(newStream());
}
function removeStreamRow(index) {
  props.form.streams.splice(index, 1);
  if (props.form.streams.length === 0) props.form.streams.push(newStream());
}
/** Several links pasted into one row go a row each. */
function pasteStreams(event, index) {
  const pasted = (event.clipboardData?.getData('text') ?? '').split(/\s+/).filter(Boolean);
  if (pasted.length < 2) return;
  event.preventDefault();
  if (!props.form.streams[index].url.trim()) props.form.streams[index].url = pasted.shift();
  addStreams(props.form, pasted);
}

/** Every action, with its time read and its half settled; `raw` is the action as kept, to change. */
const actions = computed(() => props.form.actions.map((raw) => {
  const empty = !raw.time.trim() && !raw.label.trim();
  if (!raw.time.trim()) return { raw, empty, seconds: null, settled: null, error: empty ? '' : 'Give the time of this action on the match clock, such as 21:08.' };
  try {
    const typed = parseTypedTime(raw.time);
    const settled = typed.half ?? (raw.half === 'auto' ? halfOf(typed.seconds) : raw.half);
    return { raw, empty, seconds: typed.seconds, settled, saidHalf: typed.half, error: halfProblem(typed.seconds, settled) };
  } catch (e) {
    return { raw, empty, seconds: null, settled: null, error: e.message };
  }
}));
/** The actions that can be marked: a time that reads, in a half it can be in. */
const ready = computed(() => actions.value.filter((one) => !one.empty && !one.error && one.seconds !== null));

function addAction() {
  if (props.form.actions.length < MAX_MARK_ACTIONS) props.form.actions.push(newAction());
}
/** What the page is asking about before it is thrown away: 'match', or an action's key. */
const asking = ref('');
const hasMarks = (action) => Object.keys(action.marks ?? {}).length > 0;
/** Whether clearing the match would lose anything typed or marked. */
const holdsWork = computed(() => props.form.streams.some((row) => row.url.trim()) || props.form.actions.some((action) => action.time.trim() || action.label.trim() || hasMarks(action)));
function clearAll() {
  asking.value = '';
  emit('clear');
}
function askRemoveAction(index) {
  if (hasMarks(props.form.actions[index])) asking.value = props.form.actions[index].key;
  else removeAction(index);
}
function removeAction(index) {
  asking.value = '';
  const [gone] = props.form.actions.splice(index, 1);
  if (desk.value?.key === gone?.key) closeDesk();
  if (props.form.actions.length === 0) props.form.actions.push(newAction());
}

// --- Clips being made, and what each cell of the table shows ------------------

// A mark keeps the job cutting its clip (its id and when it was made, since a restarted dashboard
// counts ids from 1 again) until the clip is made, so a clip finished after a reload, or while the
// owner was on another page, is still shown as made.
const cellErrors = reactive({});
const cellKey = (action, url) => `${action.raw.key}|${url}`;
const markOf = (action, url) => action.raw.marks?.[url] ?? null;
const jobOf = (mark) => (mark?.job ? jobs.list.find((job) => job.id === mark.job.id && job.createdAt === mark.job.at) : undefined);
const cellJob = (action, url) => jobOf(markOf(action, url));
// Each finished clip job is written into its mark: the file it made, or why it failed.
watch(() => jobs.list, () => {
  for (const action of props.form.actions) {
    for (const [url, mark] of Object.entries(action.marks ?? {})) {
      if (!mark.job) continue;
      const job = jobOf(mark);
      if (job && isActive(job)) continue;
      // Not in the list yet: a list asked for before the job was made. Gone from a list newer than
      // the job: the dashboard was restarted since, and the mark stays without a clip.
      if (!job && !jobs.list.some((one) => one.createdAt > mark.job.at)) continue;
      const { job: _done, ...kept } = mark;
      if (job?.status === 'done') action.marks[url] = { ...kept, clip: job.result.name };
      else {
        action.marks[url] = kept;
        if (job) cellErrors[`${action.key}|${url}`] = job.status === 'stopped' ? 'The clip was stopped before it was made.' : job.error;
      }
    }
  }
}, { immediate: true });
const markedCount = computed(() => ready.value.reduce((sum, action) => sum + urls.value.filter((url) => markOf(action, url)?.clip).length, 0));

// --- "Find the reactions" (src/marks/find.js) ----------------------------------

const recorded = computed(() => urls.value.filter((url) => recordingsOf(url).length > 0));
/** The clips the tool found that the owner has not looked at yet. */
const toCheck = computed(() => ready.value.reduce((sum, action) => sum + urls.value.filter((url) => markOf(action, url)?.found).length, 0));
const findErrors = reactive({});
const findJob = computed(() => jobOf({ job: props.form.find }));
const starting = ref(false); // asked for, and the server has not answered yet
const finding = computed(() => starting.value || Boolean(props.form.find) && (!findJob.value || isActive(findJob.value)));
/** Why there is nothing to find, or ''. */
const findProblem = computed(() => {
  if (recorded.value.length < 2) return 'At least two of the streams have to be recorded here.';
  if (urls.value.length > MAX_MARK_STREAMS) return `At most ${MAX_MARK_STREAMS} streams.`;
  if (ready.value.every((action) => recorded.value.every((url) => markOf(action, url) && !markOf(action, url).found))) return 'Every recorded stream is marked by you.';
  return '';
});
async function findAll() {
  const form = props.form;
  const { match } = props;
  delete findErrors[match];
  starting.value = true;
  try {
    const job = await api.markFind({
      streams: recorded.value,
      actions: ready.value.map((action) => ({
        key: action.raw.key, time: action.seconds, half: action.settled, label: fileLabel(action.raw.label),
        // Only what the owner marked: a mark the tool made says nothing it did not know.
        marks: recorded.value.flatMap((url) => {
          const mark = markOf(action, url);
          return mark && !mark.found && mark.src.startsWith('rec:') ? [{ url, src: mark.src, at: mark.at }] : [];
        }),
      })),
    });
    form.find = { id: job.id, at: job.createdAt };
    track(job).catch(() => {});
  } catch (e) {
    findErrors[match] = e.message;
  }
  starting.value = false;
}
// Its answer is put in once, also when the owner was on another page or reloaded meanwhile.
watch([() => jobs.list, () => props.form], () => {
  const { form, match } = props;
  if (!form.find) return;
  const job = jobOf({ job: form.find });
  if (job && isActive(job)) return;
  if (!job && !jobs.list.some((one) => one.createdAt > form.find.at)) return; // a list from before it was started
  form.find = null;
  if (job?.status === 'done') {
    for (const { key, url, text } of takeFound(form, job.result.cells)) cellErrors[`${key}|${url}`] = text;
    if (job.result.silent.length > 0) findErrors[match] = `Could not be listened to: ${job.result.silent.join(', ')}.`;
  } else findErrors[match] = job ? job.error : 'The dashboard was started again before this finished. Press it once more.';
}, { immediate: true });

const cutting = computed(() => finding.value || ready.value.some((action) => urls.value.some((url) => isActive(cellJob(action, url) ?? {}))));

// --- The desk: one action in one stream, looked through and marked -------------

const desk = ref(null); // { key, url }
const deskAction = computed(() => (desk.value ? ready.value.find((one) => one.raw.key === desk.value.key) ?? null : null));
const source = ref(null); // what the server says of the source looked through: { kind, id, seconds, offset, running, channel }
const piece = ref(null); // { name, start, end, zero, target }
const deskError = ref('');
const loadingPiece = ref(false);
const player = ref(null);
const strip = ref(null);
const now = ref(0); // the player's place, in seconds of the source
const placeText = ref(''); // the place in a finished stream to download a stretch around
/** Stretches of finished streams downloaded since the dashboard started, by stream link, from its list of jobs. */
const windows = computed(() => {
  const by = {};
  for (const job of jobs.list) if (job.kind === 'mark-window' && job.status === 'done' && job.result?.url) (by[job.result.url] ??= []).push(job.result);
  return by;
});
// Counted up whenever another goal, stream, recording or part is asked for. An answer that comes
// after that belongs to what was asked before, and is dropped: until 2026-12-22 a slow one was put
// under the stream on the screen, and "The goal is here" would have cut its clip from another stream.
let asked = 0;
let pieceAsked = 0;

/** The marks of the other actions of this stream in one source, for the guess. */
const marksIn = (url, src) => ready.value.flatMap((one) => {
  const mark = markOf(one, url);
  return mark && !mark.found && mark.src === src && one.raw.key !== desk.value?.key ? [{ seconds: one.seconds, half: one.settled, at: mark.at }] : [];
});
/** The goals marked in this match's recordings, of any stream, with the moment each recording begins at. */
const recordedMarks = computed(() => ready.value.flatMap((one) => urls.value.flatMap((url) => {
  const mark = markOf(one, url);
  const recording = mark?.src.startsWith('rec:') && !mark.found ? props.recordings.find((rec) => `rec:${rec.id}` === mark.src) : null;
  return recording ? [{ seconds: one.seconds, half: one.settled, at: mark.at, began: beganAt(recording) }] : [];
})));
/** The time of day this action probably happened at, from the marks in every recording, or null. */
const momentOf = (action) => guessMoment({ seconds: action.seconds, half: action.settled }, recordedMarks.value);
/**
 * Where this action probably is in a source, on that source's own clock (a recording's, or the
 * stream's), or null: from the goals marked in it, or, for the first goal of a recording, from
 * the goals marked in the match's other recordings. Between the two comes the place "Find the
 * reactions" would look when it was not sure.
 */
const guessIn = (action, url, src) => {
  const look = action.raw.looks?.[url];
  const own = guessPlace({ seconds: action.seconds, half: action.settled }, marksIn(url, src)) ?? (look?.src === src ? look.at : null);
  const recording = own === null && src.startsWith('rec:') ? props.recordings.find((one) => `rec:${one.id}` === src) : null;
  const moment = recording ? momentOf(action) : null;
  if (moment === null) return own;
  const at = moment - beganAt(recording);
  return at >= 0 ? at : null; // before this recording began
};

/** The source's name in a mark: a recording's, or the finished stream's. */
const srcOf = (one) => (one.kind === 'rec' ? `rec:${one.id}` : 'yt');
/** Where the goal is to be looked for first, on the source's own clock: the mark made before, or else the guess. */
const target = computed(() => {
  if (!deskAction.value || !source.value) return null;
  const mark = markOf(deskAction.value, desk.value.url);
  const src = srcOf(source.value);
  if (mark?.src === src) return mark.at;
  return guessIn(deskAction.value, desk.value.url, src);
});

/** The mark on the desk when the tool made it and the owner has not looked at it. */
const foundHere = computed(() => {
  const mark = deskAction.value ? markOf(deskAction.value, desk.value.url) : null;
  return mark?.found && source.value && srcOf(source.value) === mark.src ? mark : null;
});

const every = computed(() => (source.value?.kind === 'rec' ? STRIP_RECORDING : STRIP_WINDOW));
const places = computed(() => (source.value ? stripPlaces(source.value.seconds - LAST_PICTURE, every.value) : []));
/**
 * The picture of the moment the player is at (or was just chosen), which is the one lit in the
 * strip. Until 2026-12-13 the lit picture was the guess for the goal, so it stayed on one picture
 * whichever was chosen; the guess now has its own dashed edge (`near`).
 */
const litAt = computed(() => (piece.value || loadingPiece.value ? Math.floor(Math.max(0, now.value) / every.value) * every.value : null));
/** A place on the source's own clock, as the owner reads it: in a recording its own time, in a stretch the stream's. */
const shown = (at) => formatPlace((source.value?.offset ?? 0) + at);

let refreshing = null;
function stopRefreshing() {
  clearInterval(refreshing);
  refreshing = null;
}
onBeforeUnmount(stopRefreshing);

async function openDesk(action, url) {
  if (desk.value?.key === action.raw.key && desk.value?.url === url) return;
  closeDesk();
  desk.value = { key: action.raw.key, url };
  const mark = markOf(action, url);
  const recs = recordingsOf(url);
  if (recs.length > 0) {
    // The recording the goal was marked in before, or the one that was running when the goal probably
    // happened (after a recording broke off, that is not the one with the earlier marks), or the one
    // with other marks of this stream, or the newest.
    const marked = mark?.src.startsWith('rec:') ? recs.find((one) => `rec:${one.id}` === mark.src) : null;
    const withMarks = recs.find((one) => marksIn(url, `rec:${one.id}`).length > 0);
    const moment = momentOf(action);
    const running = moment === null ? null : recs.find((one) => beganAt(one) <= moment && (one.endedAt === null || one.endedAt / 1000 >= moment));
    const looked = recs.find((one) => `rec:${one.id}` === action.raw.looks?.[url]?.src);
    await useSource('rec', (marked ?? looked ?? running ?? withMarks ?? recs[0]).id);
    return;
  }
  // A finished stream: a stretch already here that holds the place, or else the place to download one around.
  const place = mark?.src === 'yt' ? mark.at : guessIn(action, url, 'yt');
  placeText.value = place === null ? '' : formatPlace(place);
  const held = (windows.value[url] ?? []).find((one) => place !== null && place >= one.offset && place <= one.offset + one.seconds) ?? (windows.value[url] ?? []).at(-1);
  // Nothing to guess from: the stretch opens where it was asked for.
  if (held) await useSource('win', held.window, place ?? held.at ?? null);
}

function closeDesk() {
  asked += 1;
  pieceAsked += 1;
  loadingPiece.value = false;
  stopRefreshing();
  desk.value = null;
  source.value = null;
  piece.value = null;
  deskError.value = '';
}

/**
 * Look through one source: how much of it there is, then the piece around the place asked for
 * (`typed`, on the stream's own clock: what the owner typed for a finished stream), or else
 * around where the goal probably is. Until 2026-12-20 the typed place was only downloaded around
 * and then forgotten, so a stream's first goal opened nowhere.
 */
async function useSource(kind, id, typed = null) {
  const mine = ++asked;
  pieceAsked += 1;
  loadingPiece.value = false;
  deskError.value = '';
  piece.value = null;
  source.value = null;
  stopRefreshing();
  try {
    const answer = await api.markSource(kind, id);
    if (mine !== asked) return;
    source.value = answer;
  } catch (e) {
    if (mine === asked) deskError.value = e.message;
    return;
  }
  // A recording still being written grows: asked again every ten seconds while the desk is open.
  if (source.value.running) {
    refreshing = setInterval(async () => {
      if (document.hidden || !source.value) return;
      const answer = await api.markSource(kind, id).catch(() => null);
      if (answer && mine === asked) source.value = answer;
    }, 10_000);
  }
  const place = typed ?? target.value;
  const at = place === null ? null : place - source.value.offset;
  if (at !== null && at >= 0 && at <= source.value.seconds) await showPiece(at);
  if (mine !== asked) return;
  await nextTick();
  scrollStripTo(at ?? source.value.seconds);
}

function scrollStripTo(at) {
  const near = strip.value?.querySelector(`[data-at="${Math.max(0, Math.floor(at / every.value) * every.value)}"]`);
  near?.scrollIntoView({ inline: 'center', block: 'nearest' });
}

/** The piece of the source around a place (seconds of the source's file), in the player. */
async function showPiece(at) {
  if (!source.value) return;
  const mine = ++pieceAsked;
  loadingPiece.value = true;
  deskError.value = '';
  now.value = at; // the chosen picture is lit at once, while its part is cut
  try {
    const made = await api.markPiece({ kind: source.value.kind, id: source.value.id, at });
    if (mine !== pieceAsked) return;
    piece.value = { ...made, target: at };
  } catch (e) {
    if (mine !== pieceAsked) return;
    deskError.value = e.message;
    heard(); // the part still in the player is lit again
  }
  loadingPiece.value = false;
}

function pieceReady() {
  if (!player.value || !piece.value) return;
  // What the tool found is looked at from where its clip begins.
  const early = foundHere.value && piece.value.target === foundHere.value.at ? MARK_BEFORE : 0;
  player.value.currentTime = Math.max(0, piece.value.target - piece.value.zero - early);
}
function step(seconds) {
  if (!player.value) return;
  player.value.currentTime = Math.max(0, Math.min(player.value.duration || 0, player.value.currentTime + seconds));
}
function heard() {
  if (player.value && piece.value) now.value = piece.value.zero + player.value.currentTime;
}

/** A stretch of the finished stream around the place typed, by the ordinary fetch. */
const placeRead = computed(() => {
  if (!placeText.value.trim()) return { seconds: null, error: '' };
  try {
    return { seconds: parsePlace(placeText.value), error: '' };
  } catch (e) {
    return { seconds: null, error: e.message };
  }
});
async function downloadWindow() {
  const { url, key } = desk.value ?? {};
  if (!url || placeRead.value.seconds === null) return;
  deskError.value = '';
  try {
    const job = await api.markWindow({ url, at: placeRead.value.seconds });
    const result = await track(job);
    // Another goal of the same stream may have been opened meanwhile: the typed place was not for that one.
    if (desk.value?.url === url) await useSource('win', result.window, desk.value.key === key ? result.at : target.value ?? result.at);
  } catch (e) {
    if (desk.value?.url === url) deskError.value = e.message;
  }
}
// From the list of jobs, so it is still shown after another page was on the screen.
const windowRunning = computed(() => jobs.list.find((job) => job.kind === 'mark-window' && isActive(job)));

/** "The goal is here": the mark is kept with the action at once, and the clip is cut around it. */
function markHere() {
  if (player.value && piece.value) return markAt(Math.round((piece.value.zero + player.value.currentTime) * 100) / 100);
}
/** The same at a second of the source: "It is right" makes the place the tool found the owner's own mark. */
async function markAt(at) {
  const action = deskAction.value;
  const url = desk.value?.url;
  if (!action || !url || !source.value) return;
  const key = cellKey(action, url);
  delete cellErrors[key];
  const mark = { src: srcOf(source.value), at: Math.round((source.value.offset + at) * 100) / 100 };
  action.raw.marks[url] = mark;
  try {
    const job = await api.markClip({ kind: source.value.kind, id: source.value.id, at, time: action.seconds, half: action.settled, label: fileLabel(action.raw.label) });
    action.raw.marks[url] = { ...mark, job: { id: job.id, at: job.createdAt } };
    // Followed like any job, so the side column says when it is ready; the mark is filled in from the job list above.
    track(job).catch(() => {});
  } catch (e) {
    cellErrors[key] = e.message;
  }
}

/** The next stream of this action that is not marked yet, or found and not looked at, then the next action's first. */
const nextCell = computed(() => {
  if (!desk.value) return null;
  const at = ready.value.findIndex((one) => one.raw.key === desk.value.key);
  const order = [...ready.value.slice(at), ...ready.value.slice(0, at)];
  for (const action of order) {
    for (const url of urls.value) {
      if (action.raw.key === desk.value.key && url === desk.value.url) continue;
      if (!markOf(action, url) || markOf(action, url).found) return { action, url };
    }
  }
  return null;
});

// A desk whose action or stream went away is closed.
watch([ready, urls], () => {
  if (desk.value && (!deskAction.value || !urls.value.includes(desk.value.url))) closeDesk();
});
watch(() => props.match, () => {
  closeDesk();
  asking.value = '';
});
</script>

<template>
  <section class="panel">
    <h2><Icon name="start" /> Mark goals by hand</h2>
    <p class="hint first">
      For each goal of a match and each streamer who watched it: find the goal in the stream, press <strong>The goal is here</strong>,
      and the clip is cut from {{ MARK_BEFORE }} s before that moment to {{ MARK_AFTER }} s after, into your videos. A stream you
      <strong>record</strong> above is looked through in its recording, minutes after the goal. A <strong>finished stream</strong>
      is looked through in {{ WINDOW_SECONDS / 60 }} minutes of it downloaded around the place you give. Once one goal is marked in
      a stream, its next goals open near where they should be, worked out from the times on the match clock; so does the first goal
      of a recording, once a goal is marked in another recording of the match.
    </p>

    <!-- The same matches as in "Record live streams" above: one switch, shown in both panels. -->
    <div class="row middle matches" role="tablist" aria-label="Which match">
      <button
        v-for="(count, index) in matchStreams" :key="index" class="fixed" :class="{ primary: match === index }"
        role="tab" :aria-selected="match === index" @click="emit('match', index)"
      >
        Match {{ index + 1 }}{{ count ? ` · ${count} ${count === 1 ? 'stream' : 'streams'}` : '' }}
      </button>
      <span class="muted">Each match has its own streams and goals. The same switch as in "Record live streams" above.</span>
    </div>

    <div v-for="(row, index) in form.streams" :key="row.id" class="stream-row">
      <div class="row">
        <div class="wide">
          <label :for="`mg-link-${row.id}`">
            Stream {{ index + 1 }} of match {{ match + 1 }}<template v-if="rows[index]?.url">: {{ nameOf(rows[index].url) }}
              <span class="muted">({{ recordingsOf(rows[index].url).length ? 'recorded here' : 'a finished stream' }})</span></template>
          </label>
          <input :id="`mg-link-${row.id}`" v-model="row.url" type="text" autocomplete="off" spellcheck="false" placeholder="https://www.youtube.com/watch?v=..." @paste="pasteStreams($event, index)" />
        </div>
        <button class="fixed small icon-only go" :aria-label="`Remove stream ${index + 1}`" title="Remove this stream" @click="removeStreamRow(index)"><Icon name="cross" /></button>
      </div>
      <p v-if="rows[index]?.error" class="error" role="alert">{{ rows[index].error }}</p>
    </div>
    <div class="row middle after">
      <button class="small fixed" :disabled="form.streams.length >= MAX_MARK_STREAMS * 2" @click="addStreamRow"><Icon name="plus" /> Add a stream</button>
      <button v-if="recordings.length" class="small fixed" @click="emit('use-recorded')"><Icon name="plus" /> Use the streams that are recorded</button>
      <span class="muted">Several links pasted at once go a row each.</span>
    </div>
    <p v-if="urls.length > MAX_MARK_STREAMS" class="error" role="alert">At most {{ MAX_MARK_STREAMS }} streams for one match; there are {{ urls.length }}.</p>

    <div v-for="(action, index) in actions" :key="action.raw.id" class="action">
      <div class="row">
        <div class="narrow">
          <label :for="`mg-time-${action.raw.id}`">Time on the match clock</label>
          <input :id="`mg-time-${action.raw.id}`" v-model="action.raw.time" type="text" placeholder="21:08 or 45+2:10" class="numbers" autocomplete="off" />
        </div>
        <div class="half">
          <label :for="`mg-half-${action.raw.id}`">Half</label>
          <select :id="`mg-half-${action.raw.id}`" v-model="action.raw.half">
            <option value="auto">By the time{{ action.raw.half === 'auto' && action.settled ? (action.settled === 'first' ? ': 1st half' : ': 2nd half') : '' }}</option>
            <option value="first">1st half</option>
            <option value="second">2nd half</option>
          </select>
        </div>
        <div class="wide">
          <label :for="`mg-name-${action.raw.id}`">Start of the files' names (the score after it, say)</label>
          <input :id="`mg-name-${action.raw.id}`" v-model="action.raw.label" type="text" :maxlength="MAX_FILE_LABEL * 2" placeholder="10" autocomplete="off" spellcheck="false" />
        </div>
        <button class="fixed small icon-only go" :aria-label="`Remove action ${index + 1}`" title="Remove this action" @click="askRemoveAction(index)"><Icon name="cross" /></button>
      </div>
      <div v-if="asking === action.raw.key" class="confirm" role="alertdialog" aria-label="Remove this action?">
        <span>Remove this action and where it was marked? Clips already made stay in your videos.</span>
        <button class="small danger" @click="removeAction(index)">Remove</button>
        <button class="small" @click="asking = ''">Keep</button>
      </div>
      <p v-if="action.error" class="error" role="alert">{{ action.error }}</p>
      <p v-else-if="action.saidHalf" class="hint">Added time of the {{ action.saidHalf === 'first' ? '1st' : '2nd' }} half: {{ formatMatchTime(action.seconds) }} on a clock that runs on.</p>
      <p v-else-if="action.raw.half === 'auto' && action.seconds !== null && action.seconds >= HALF_TIME && action.seconds < HALF_TIME + 600" class="hint">
        {{ formatMatchTime(action.seconds) }} is taken as the <strong>second half</strong>.
        <button class="small" @click="action.raw.half = 'first'">It was added time of the 1st half</button>
      </p>
      <p v-else-if="action.raw.half === 'first' && action.seconds !== null && action.seconds >= HALF_TIME" class="hint">
        {{ formatMatchTime(action.seconds) }} in the time added to the 1st half.
        <button class="small" @click="action.raw.half = 'auto'">No, it is the 2nd half</button>
      </p>
    </div>
    <div class="row middle actions-end">
      <button class="fixed" :disabled="form.actions.length >= MAX_MARK_ACTIONS" @click="addAction"><Icon name="plus" /> Add an action</button>
      <button class="fixed" @click="holdsWork ? (asking = 'match') : clearAll()">Clear match {{ match + 1 }}</button>
      <span />
      <span v-if="ready.length && urls.length" class="muted fixed">{{ markedCount }} of {{ ready.length * urls.length }} clips made<template v-if="toCheck">, {{ toCheck }} to check</template></span>
    </div>
    <div v-if="asking === 'match'" class="confirm" role="alertdialog" :aria-label="`Clear match ${match + 1}?`">
      <span>Clear the streams, the goals and the marks of match {{ match + 1 }}? Clips already made stay in your videos, and recordings go on.</span>
      <button class="small danger" @click="clearAll">Clear</button>
      <button class="small" @click="asking = ''">Keep</button>
    </div>
    <p class="hint">
      Your text goes in front of the name the tool gives each file, so all the clips of one goal start alike:
      <code>{{ fileLabel(ready[0]?.raw.label ?? '') || '10' }} channel_videoid_mark-h1-21m08s.mp4</code>. Marking a goal again makes its clip
      again, in place of the old one. What you type here, and where you marked, is kept in this browser until you clear it.
    </p>

    <div v-if="ready.length && urls.length" class="find">
      <div class="row middle">
        <button class="primary fixed" :disabled="finding || Boolean(findProblem)" @click="findAll">
          <span v-if="finding" class="spinner" aria-hidden="true" /><Icon v-else name="spark" /> Find the reactions
        </button>
        <span v-if="finding" class="muted numbers" role="status">{{ findJob ? describe(findJob) : 'Starting…' }}</span>
        <span v-else class="muted">{{ findProblem || 'Listens to the recordings and finds where each streamer reacts to each action.' }}</span>
      </div>
      <p class="hint">
        Where it is sure, the clip is cut and waits for you to <strong>check</strong>; the others open near the place it would look, for you to
        mark. It can be wrong, so no clip it found goes into the draft video before you have checked it. The times on the match clock have to be
        right to a few seconds. Every goal you mark helps it with the rest: press it again after a few.
      </p>
      <p v-if="!findProblem && recorded.length < ENOUGH" class="hint">
        {{ recorded.length }} of these streams {{ recorded.length === 1 ? 'is' : 'are' }} recorded. With fewer than {{ ENOUGH }} it only shows where to look<template v-if="recorded.length >= ENOUGH_MARKED">,
        except in a stream you have marked a goal in</template>.
      </p>
      <p v-if="findErrors[match]" class="error" role="alert">{{ findErrors[match] }}</p>
    </div>

    <!-- One row for each goal, one button for each stream: where it was marked, or "Mark". -->
    <div v-if="ready.length && urls.length" class="grid-wrap">
      <table class="grid">
        <thead>
          <tr>
            <th scope="col">Goal</th>
            <th v-for="url in urls" :key="url" scope="col" class="stream-head">{{ nameOf(url) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="action in ready" :key="action.raw.key">
            <th scope="row" class="numbers">
              <span v-if="action.raw.label" class="chip mark">{{ fileLabel(action.raw.label) }}</span>
              {{ formatMatchTime(action.seconds) }} <span class="muted">{{ action.settled === 'first' ? '1st' : '2nd' }}</span>
            </th>
            <td v-for="url in urls" :key="url">
              <button
                class="small cell" :class="{ check: markOf(action, url)?.found, primary: desk?.key === action.raw.key && desk?.url === url }"
                :title="markOf(action, url)?.found ? `Found by the tool at ${formatPlace(markOf(action, url).at)} of the recording: look at it` : markOf(action, url) ? `Marked at ${formatPlace(markOf(action, url).at)} of the ${markOf(action, url).src === 'yt' ? 'stream' : 'recording'}` : 'Find this goal in this stream'"
                @click="openDesk(action, url)"
              >
                <template v-if="cellJob(action, url) && isActive(cellJob(action, url))"><span class="spinner" aria-hidden="true" /> cutting</template>
                <template v-else-if="markOf(action, url)?.found">Check {{ formatPlace(markOf(action, url).at) }}</template>
                <template v-else-if="markOf(action, url)?.clip"><Icon name="check" /> {{ formatPlace(markOf(action, url).at) }}</template>
                <template v-else-if="markOf(action, url)">marked {{ formatPlace(markOf(action, url).at) }}</template>
                <template v-else>Mark</template>
              </button>
              <p v-if="cellErrors[`${action.raw.key}|${url}`]" class="error cell-error">{{ cellErrors[`${action.raw.key}|${url}`] }}</p>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="desk && deskAction" class="desk" aria-live="polite">
      <div class="row middle">
        <strong class="fixed">
          <span v-if="deskAction.raw.label" class="chip mark">{{ fileLabel(deskAction.raw.label) }}</span>
          {{ formatMatchTime(deskAction.seconds) }} ({{ deskAction.settled === 'first' ? '1st' : '2nd' }} half) · {{ nameOf(desk.url) }}
        </strong>
        <span />
        <button v-if="nextCell" class="small fixed" @click="openDesk(nextCell.action, nextCell.url)">Next: {{ formatMatchTime(nextCell.action.seconds) }} · {{ nameOf(nextCell.url) }} →</button>
        <button class="small fixed" @click="closeDesk"><Icon name="cross" /> Close</button>
      </div>

      <!-- Which recording of the stream, when it has several (a recording that broke off went on in a new file). -->
      <div v-if="recordingsOf(desk.url).length > 1" class="row middle sources">
        <span class="muted fixed">Recording:</span>
        <button
          v-for="one in recordingsOf(desk.url)" :key="one.id" class="small fixed" :class="{ primary: source?.kind === 'rec' && source.id === one.id }"
          @click="useSource('rec', one.id)"
        >
          from {{ new Date(one.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }}{{ one.status === 'recording' ? ' (recording)' : '' }}
        </button>
      </div>

      <!-- A finished stream: the place to download a stretch around. -->
      <template v-if="!recordingsOf(desk.url).length">
        <div class="row middle sources">
          <div class="narrow">
            <label for="mg-place">Place in the stream</label>
            <input id="mg-place" v-model="placeText" type="text" class="numbers" placeholder="1:02:30" autocomplete="off" />
          </div>
          <button class="fixed go" :disabled="!installed || placeRead.seconds === null || Boolean(windowRunning)" @click="downloadWindow">
            <Icon name="download" /> {{ windowRunning ? describe(windowRunning) : `Download ${WINDOW_SECONDS / 60} minutes around it` }}
          </button>
          <template v-if="(windows[desk.url] ?? []).length > (source ? 1 : 0)">
            <button
              v-for="one in windows[desk.url]" :key="one.window" class="small fixed go" :class="{ primary: source?.kind === 'win' && source.id === one.window }"
              @click="useSource('win', one.window, one.at)"
            >
              {{ formatPlace(one.offset) }}–{{ formatPlace(one.offset + one.seconds) }}
            </button>
          </template>
        </div>
        <p v-if="placeRead.error" class="error" role="alert">{{ placeRead.error }}</p>
        <p v-else-if="!source" class="hint">
          Where the goal is in the finished stream, roughly: open the stream on YouTube to find it, or give a place and look at the
          pictures. Only these {{ WINDOW_SECONDS / 60 }} minutes are downloaded, from a channel in your sources list, as any download.
        </p>
      </template>

      <template v-if="source">
        <p class="muted held numbers">
          <template v-if="source.kind === 'rec'">This recording holds {{ formatPlace(source.seconds) }}{{ source.running ? ' so far, and is still recording' : '' }}.</template>
          <template v-else>Downloaded: {{ formatPlace(source.offset) }} to {{ formatPlace(source.offset + source.seconds) }} of the stream.</template>
          <template v-if="target !== null && target - source.offset > source.seconds">
            Where this goal should be ({{ formatPlace(target) }}) {{ source.running ? 'is not recorded yet: wait, then press its place again.' : `is after the end of this ${source.kind === 'rec' ? 'recording' : 'stretch'}.` }}
          </template>
          <template v-if="target !== null && source.kind === 'win' && target < source.offset"> Where this goal should be ({{ formatPlace(target) }}) is before this stretch.</template>
          <template v-if="target === null && !piece && !loadingPiece"> No goal is marked yet to work this one's place out from: choose the picture nearest the goal.</template>
        </p>
        <!-- A picture every minute of a recording, every 10 s of a stretch: choose one to see that part in the player. -->
        <div ref="strip" class="strip" role="list" aria-label="Pictures of the stream">
          <button
            v-for="at in places" :key="at" :data-at="at" role="listitem" class="shot"
            :class="{ lit: litAt === at, near: target !== null && Math.abs(target - source.offset - at) < every / 2 }"
            :aria-current="litAt === at ? 'true' : undefined"
            :title="target !== null && Math.abs(target - source.offset - at) < every / 2 ? `Show ${shown(at)} (where the goal probably is)` : `Show ${shown(at)}`"
            @click="showPiece(at)"
          >
            <img :src="api.markFrameUrl(source.kind, source.id, at)" loading="lazy" alt="" width="160" height="90" />
            <span class="numbers">{{ shown(at) }}</span>
          </button>
        </div>
      </template>

      <p v-if="loadingPiece" class="running"><span class="spinner" aria-hidden="true" /> Cutting that part for the player…</p>
      <div v-if="piece && source" class="player">
        <video
          ref="player" :key="piece.name" :src="api.markPieceUrl(piece.name)" controls preload="auto"
          @loadedmetadata="pieceReady" @timeupdate="heard" @seeked="heard"
        />
        <div class="row middle controls">
          <button class="small fixed" @click="step(-5)">−5 s</button>
          <button class="small fixed" @click="step(-1)">−1 s</button>
          <button class="small fixed" @click="step(-0.2)">−0.2 s</button>
          <button class="small fixed" @click="step(0.2)">+0.2 s</button>
          <button class="small fixed" @click="step(1)">+1 s</button>
          <button class="small fixed" @click="step(5)">+5 s</button>
          <span class="muted numbers fixed">at {{ shown(now) }}</span>
          <span />
          <button v-if="foundHere" class="primary fixed" @click="markAt(foundHere.at)"><Icon name="check" /> It is right</button>
          <button class="fixed" :class="{ primary: !foundHere }" @click="markHere"><Icon name="scissors" /> The goal is here</button>
        </div>
        <p v-if="foundHere" class="hint">
          The tool found the goal at <strong class="numbers">{{ shown(foundHere.at) }}</strong>; the player starts {{ MARK_BEFORE }} s before it. If the
          streamer sees the goal there, press <strong>It is right</strong>. If not, stop the video on the right moment and press <strong>The goal is here</strong>.
        </p>
        <p v-else class="hint">
          Shown: {{ shown(piece.zero) }} to {{ shown(piece.end) }}. Stop the video on the moment the streamer sees the goal and press the
          button: the clip is cut from {{ MARK_BEFORE }} s before it to {{ MARK_AFTER }} s after. For another part, choose a picture above.
        </p>
      </div>
      <p v-if="markOf(deskAction, desk.url)" class="row middle marked-line">
        <Icon v-if="!markOf(deskAction, desk.url).found" name="check" class="fixed" />
        <span>{{ markOf(deskAction, desk.url).found ? 'Found by the tool, not checked yet, at' : 'Marked at' }} {{ formatPlace(markOf(deskAction, desk.url).at) }} of the {{ markOf(deskAction, desk.url).src === 'yt' ? 'stream' : 'recording' }}.</span>
        <template v-if="cellJob(deskAction, desk.url) && isActive(cellJob(deskAction, desk.url))"><span class="running fixed"><span class="spinner" aria-hidden="true" /> {{ describe(cellJob(deskAction, desk.url)) }}</span></template>
        <button v-else-if="markOf(deskAction, desk.url).clip" class="small fixed" @click="emit('open', markOf(deskAction, desk.url).clip)"><Icon name="scissors" /> Open the clip</button>
      </p>
      <p v-if="cellErrors[`${deskAction.raw.key}|${desk.url}`]" class="error" role="alert">{{ cellErrors[`${deskAction.raw.key}|${desk.url}`] }}</p>
      <p v-if="deskError" class="error" role="alert">{{ deskError }}</p>
    </div>

    <DraftVideo
      v-if="ready.length && urls.length" :key="match" :form="form" :match="match" :actions="ready" :cutting="cutting"
      :streams="urls.map((url) => ({ url, name: nameOf(url) }))" :unread="actions.some((one) => one.error)"
    />
  </section>
</template>

<style scoped>
.panel > h2 { display: flex; align-items: center; gap: 8px; margin: 0; }
.first { margin: 6px 0 12px; }
.wide { flex: 3 1 320px; }
.narrow { flex: 0 1 150px; }
.half { flex: 0 1 210px; }
.go { align-self: flex-end; }
.after { gap: 8px; margin-top: 10px; }
.error { margin-top: 8px; }
.matches { gap: 8px; margin-bottom: 12px; }
.stream-row { margin-top: 8px; }
.action { margin-top: 12px; }
.actions-end { margin-top: 12px; }
.running { display: inline-flex; align-items: center; gap: 8px; }
/* The table of goals and streams: scrolls sideways when there are many streams. */
.grid-wrap { overflow-x: auto; margin-top: 12px; border: 1px solid var(--line); border-radius: var(--radius); }
.grid { border-collapse: collapse; width: 100%; }
.grid th, .grid td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; white-space: nowrap; }
.grid .stream-head { font-size: 13px; color: var(--muted); font-weight: 550; max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
.grid .cell { display: inline-flex; align-items: center; gap: 6px; }
.grid .check:not(.primary) { border-color: var(--warn); color: var(--warn); }
.find { margin-top: 14px; }
.find .hint { margin: 8px 0 0; }
.cell-error { white-space: normal; max-width: 220px; font-size: 12px; }
/* The desk: one goal in one stream. */
.desk { margin-top: 14px; padding: 12px; border: 1px solid var(--accent); border-radius: var(--radius); }
.desk .row { gap: 8px; }
.sources { margin-top: 10px; flex-wrap: wrap; }
.held { margin: 10px 0 6px; }
.strip { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 6px; scroll-snap-type: x proximity; }
.shot { flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 3px; border: 2px solid transparent; background: none; scroll-snap-align: center; }
.shot img { width: 160px; height: 90px; object-fit: cover; background: var(--line); border-radius: 4px; display: block; }
.shot span { font-size: 12px; color: var(--muted); }
/* Lit: the picture of the part in the player. Dashed: where the goal probably is. */
.shot.near { border-color: var(--muted); border-style: dashed; border-radius: 6px; }
.shot.lit { border-color: var(--accent); border-style: solid; border-radius: 6px; }
.player { margin-top: 10px; }
/* A player's stage is black, as everywhere. */
.player video { width: 100%; max-height: 60vh; background: black; border-radius: var(--radius); display: block; }
.controls { margin-top: 8px; flex-wrap: wrap; }
.marked-line { gap: 8px; margin-top: 10px; }
.marked-line .icon { color: var(--good); }
</style>
