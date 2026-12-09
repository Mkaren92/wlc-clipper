<script setup>
// Bringing part of a YouTube or Twitch video, or a whole one up to three hours, into the videos
// folder (`in/`), from a channel in the sources list. The engine does every check that counts (src/fetch.js);
// this page runs the same link and range checks first (src/fetchLink.js), so a
// mistake shows while typing instead of after the job starts.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { checkFetchRange, fileLabel, MAX_FETCH_SECONDS, MAX_FILE_LABEL, MAX_WHOLE_SECONDS, videoLink } from '../../../src/fetchLink.js';
import { formatClock, parseTime } from '../../../src/time.js';
import { formatMatchTime, HALF_TIME, halfOf, halfProblem, MAX_TIMER_ACTIONS, MAX_TIMER_STREAMS, parseMatchTime, TIMER_AFTER, TIMER_BEFORE } from '../../../src/timer/matchTime.js';
import { api } from '../api.js';
import Icon from '../components/Icon.vue';
import { describe, isActive, jobs, refresh as refreshJobs, track } from '../jobs.js';
import { live } from '../live.js';

const emit = defineEmits(['open']);

const installed = ref(true);
const loaded = ref(false);
const loadError = ref('');
const channels = ref([]); // the saved channels that may be fetched from
const link = ref('');
// The owner's own name for the file, put in front of the name the tool gives it.
const label = ref('');
const ownName = computed(() => fileLabel(label.value));
const start = ref('');
const end = ref('');
// The whole video instead of a part. Its length is known only once the site is asked, so the engine checks it.
const whole = ref(false);
const startError = ref('');
const stopping = ref(false);
// Transcribe the video for "Suggest moments" straight after downloading it. Remembered in this
// browser only, as a convenience; on by default.
const transcribeAfter = ref(true);
try {
  transcribeAfter.value = localStorage.getItem('clipper.transcribeAfter') !== 'no';
} catch {
  // No storage here: on, as by default.
}
function rememberTranscribe() {
  try {
    localStorage.setItem('clipper.transcribeAfter', transcribeAfter.value ? 'yes' : 'no');
  } catch {
    // Not remembered; it still applies to this download.
  }
}

onMounted(async () => {
  try {
    const answer = await api.sources();
    channels.value = answer.sources.filter((source) => source.status === 'agreed');
    installed.value = answer.downloaderInstalled;
    readerInstalled.value = answer.timerReaderInstalled !== false;
  } catch (e) {
    loadError.value = e.message;
  }
  loaded.value = true;
});

// The link, checked as the engine will check it. Nothing is said while the box is empty.
const checkedLink = computed(() => {
  if (!link.value.trim()) return { url: null, error: '' };
  try {
    const checked = videoLink(link.value);
    return { url: checked.url, site: checked.site, id: checked.id, error: '' };
  } catch (e) {
    return { url: null, error: e.message };
  }
});

// A link to a stream that a channel in the list is broadcasting right now: the engine refuses it,
// so the page says so before anything is asked. Only what the live store already knows is used.
const liveChannel = computed(() => {
  // Only a YouTube stream is known by its video's id; a Twitch broadcast still going is refused by the engine.
  if (!checkedLink.value.url || checkedLink.value.site !== 'youtube') return null;
  const id = checkedLink.value.id;
  const entry = Object.entries(live.channels).find(([, stream]) => stream?.live && stream.videoId === id);
  return entry ? (channels.value.find((source) => source.id === entry[0])?.name ?? 'This channel') : null;
});

// The range, checked as the engine will check it.
function seconds(text) {
  try {
    return { value: parseTime(text), error: '' };
  } catch (e) {
    return { value: null, error: e.message };
  }
}
const range = computed(() => {
  if (!start.value.trim() || !end.value.trim()) return { length: null, error: '' };
  const from = seconds(start.value);
  const to = seconds(end.value);
  if (from.error || to.error) return { length: null, error: from.error || to.error };
  try {
    return { length: checkFetchRange(from.value, to.value), error: '', from: from.value, to: to.value };
  } catch (e) {
    return { length: null, error: e.message };
  }
});

// The fetch that is running, or else the last one, read from the server's list of jobs,
// so it is still shown after moving to another page or reloading.
const fetches = computed(() => jobs.list.filter((job) => job.kind === 'fetch'));
const running = computed(() => fetches.value.find(isActive));
const last = computed(() => running.value ?? fetches.value.at(-1));
const busy = computed(() => jobs.list.some(isActive));

const ready = computed(() => installed.value && channels.value.length > 0 && checkedLink.value.url && (whole.value || range.value.length) && !liveChannel.value && !running.value);

async function download() {
  startError.value = '';
  try {
    const where = whole.value ? { whole: true } : { start: range.value.from, end: range.value.to };
    const job = await api.fetchVideo({ url: checkedLink.value.url, ...where, transcribe: transcribeAfter.value, ...(ownName.value ? { label: ownName.value } : {}) });
    // The link and the name stay in their boxes, like the start and the end, so the next part of
    // the same video needs only new times (asked for on 2026-11-25). They go when the page is left.
    // The side column announces it too, so it is not missed after moving to another page.
    // How it ended is shown below from the job itself, so the promise's own error is not needed here.
    await track(job).catch(() => {});
  } catch (e) {
    startError.value = e.message;
  }
}

async function stop() {
  stopping.value = true;
  try {
    await api.stopJob(running.value.id);
  } catch {
    // It finished by itself in the meantime; the list will say so.
  }
  await refreshJobs();
  stopping.value = false;
}

// --- Clips from a finished stream's chat ---------------------------------------
// The chat is read, and only the parts where it exploded are downloaded. The
// choosing is the engine's (src/chat/pick.js); this only asks and shows.
const streamLink = ref('');
const words = ref('');
const clipCount = ref(6);
const before = ref(30);
const after = ref(30);
// Leave out the parts of this stream given before (the engine keeps the list, and
// counts parts of it already in the videos folder).
const skipSuggested = ref(false);
const clipsError = ref('');
// A Twitch stream's chat, saved by the owner with TwitchDownloader: Twitch does not let the tool read it.
const chatFile = ref(null);
const chatFileInput = ref(null);
const sendingChat = ref(false);
const checkedStream = computed(() => {
  if (!streamLink.value.trim()) return { url: null, error: '' };
  try {
    const checked = videoLink(streamLink.value);
    return { url: checked.url, site: checked.site, error: '' };
  } catch (e) {
    return { url: null, error: e.message };
  }
});
const clipJobs = computed(() => jobs.list.filter((job) => job.kind === 'chat-clips'));
const clipsRunning = computed(() => clipJobs.value.find(isActive));
const lastClips = computed(() => clipsRunning.value ?? clipJobs.value.at(-1));
const countOk = computed(() => Number.isInteger(clipCount.value) && clipCount.value >= 1 && clipCount.value <= 20);
const secondsOk = computed(() => [before.value, after.value].every((n) => Number.isFinite(n) && n >= 1 && n <= 120));
const clipsReady = computed(() => installed.value && channels.value.length > 0 && checkedStream.value.url && countOk.value && secondsOk.value && !clipsRunning.value && !sendingChat.value);

function chooseChatFile(event) {
  chatFile.value = event.target.files?.[0] ?? null;
  event.target.value = '';
}

async function getClips() {
  clipsError.value = '';
  try {
    // A Twitch stream's chat file goes first; without one, a chat imported for this stream before is used.
    if (checkedStream.value.site === 'twitch' && chatFile.value) {
      sendingChat.value = true;
      try {
        await api.importStreamChat(checkedStream.value.url, chatFile.value.name, chatFile.value);
      } finally {
        sendingChat.value = false;
      }
      chatFile.value = null;
    }
    const job = await api.clipsFromChat({ url: checkedStream.value.url, words: words.value, count: clipCount.value, before: before.value, after: after.value, skipSuggested: skipSuggested.value });
    await track(job).catch(() => {});
  } catch (e) {
    clipsError.value = e.message;
  }
}
async function stopClips() {
  stopping.value = true;
  try {
    await api.stopJob(clipsRunning.value.id);
  } catch {
    // It finished by itself in the meantime.
  }
  await refreshJobs();
  stopping.value = false;
}

// --- Recording live streams ----------------------------------------------------
// A stream that is live is recorded as it plays (src/record.js), so "Clips at a match time"
// below can cut a goal out of the recording minutes after it. A recording is not a job: it
// runs beside the queue, and the server holds its state, which is asked for while this page
// is on screen.
const recordLinks = ref('');
const recordings = ref([]);
const recordLimits = ref({ max: 8, maxSeconds: 3 * 3600 });
const recordErrors = ref([]);
const recordStarting = ref(false);
const recordNow = ref(Date.now());
// The recording the page is asking about before deleting it, by its id.
const confirmingRecording = ref('');
const recordingBusy = ref('');
const WHY = {
  'stream-ended': 'the stream ended', stopped: 'stopped by you', cap: 'the longest length was reached', disk: 'the disk was nearly full',
  failed: 'it broke off and could not be started again', retrying: 'the connection was lost: trying to go on', restarted: 'the connection was lost: it goes on in a new recording', closed: 'the dashboard was closed',
};
const recordStreams = computed(() => recordLinks.value.split(/\s+/).filter(Boolean).map((text, index) => {
  try {
    const checked = videoLink(text);
    if (checked.site !== 'youtube') return { url: null, error: `Stream ${index + 1}: only a YouTube stream can be recorded.` };
    return { url: checked.url, error: '' };
  } catch (e) {
    return { url: null, error: `Stream ${index + 1}: ${e.message}` };
  }
}));
const recordUrls = computed(() => [...new Set(recordStreams.value.filter((stream) => stream.url).map((stream) => stream.url))]);
const recordingNow = computed(() => recordings.value.filter((one) => one.status === 'recording'));
// The channels of the list that are live on YouTube now, as the live store already knows them.
const liveNow = computed(() => Object.entries(live.channels)
  .filter(([, stream]) => stream?.live && stream.videoId && /youtube\.com/.test(stream.url ?? ''))
  .map(([id, stream]) => ({ name: channels.value.find((source) => source.id === id)?.name ?? 'A channel', url: stream.url }))
  .filter((one) => !recordingNow.value.some((recording) => recording.url === one.url)));
function addLiveNow() {
  const have = new Set(recordUrls.value);
  const more = liveNow.value.map((one) => one.url).filter((url) => !have.has(url));
  recordLinks.value = [recordLinks.value.trim(), ...more].filter(Boolean).join('\n');
}
async function loadRecordings() {
  try {
    const answer = await api.recordings();
    recordings.value = answer.recordings;
    recordLimits.value = { max: answer.max, maxSeconds: answer.maxSeconds };
  } catch {
    // The server may be restarting; the next look will say.
  }
  recordNow.value = Date.now();
}
// Asked again every few seconds while something is being recorded and this tab is on screen.
let recordTimer = null;
onMounted(() => {
  loadRecordings();
  recordTimer = setInterval(() => {
    if (!document.hidden && (recordingNow.value.length > 0 || recordStarting.value)) loadRecordings();
  }, 5000);
});
onBeforeUnmount(() => clearInterval(recordTimer));
async function record() {
  recordErrors.value = [];
  recordStarting.value = true;
  const left = [];
  // One after another: each stream is looked up before its recording starts.
  for (const url of recordUrls.value) {
    try {
      await api.startRecording(url);
    } catch (e) {
      recordErrors.value.push(`${url}: ${e.message}`);
      left.push(url);
    }
    await loadRecordings();
  }
  // What could not be started stays in the box, to try again.
  recordLinks.value = left.join('\n');
  recordStarting.value = false;
}
async function stopRecording(id) {
  recordingBusy.value = id;
  try {
    await api.stopRecording(id);
  } catch {
    // It ended by itself in the meantime; the list will say so.
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  await loadRecordings();
  recordingBusy.value = '';
}
async function deleteRecording(id) {
  recordingBusy.value = id;
  recordErrors.value = [];
  try {
    await api.deleteRecording(id);
  } catch (e) {
    recordErrors.value = [e.message];
  }
  confirmingRecording.value = '';
  await loadRecordings();
  recordingBusy.value = '';
}
const recordedFor = (one) => formatClock(Math.max(0, Math.round(((one.endedAt ?? recordNow.value) - one.startedAt) / 1000))).replace(/\.\d+$/, '');
const sizeOf = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
/** Put the streams that are recorded into the clips form below: those recording now, or else every one in the list. */
function useRecorded() {
  const from = recordingNow.value.length > 0 ? recordingNow.value : recordings.value;
  const have = new Set(timerUrls.value);
  const more = [...new Set(from.map((one) => one.url))].filter((url) => !have.has(url));
  timerLinks.value = [timerLinks.value.trim(), ...more].filter(Boolean).join('\n');
}

// --- Clips at a match time -------------------------------------------------------
// The streams that watched one match, and each action's time on the match clock. The engine
// finds that moment in every stream by reading the match timer on the streamer's screen
// (src/timer/timerClips.js); this only asks and shows.
//
// What is typed here is kept in this browser as it is typed. A list of links and times is
// minutes of work during a match, and a reload must not lose it.
const TIMER_DRAFT = 'clipper.timerClips';
let nextAction = 1;
// `own`: a streamer's own time for the action, as typed, by the stream's link (2026-12-10: some
// streamers' timers are behind what they watch, so they react at 11:45 on their timer to a goal at 11:15).
const newAction = () => ({ id: nextAction++, time: '', half: 'auto', label: '', own: {} });
const timerLinks = ref('');
const timerActions = ref([newAction()]);
const timerBefore = ref(TIMER_BEFORE);
const timerAfter = ref(TIMER_AFTER);
const timerError = ref('');
// Whether the program that reads the timer off the picture (Tesseract) is installed.
const readerInstalled = ref(true);
try {
  const kept = JSON.parse(localStorage.getItem(TIMER_DRAFT) ?? 'null');
  if (kept && typeof kept === 'object') {
    if (typeof kept.links === 'string') timerLinks.value = kept.links;
    if (Array.isArray(kept.actions) && kept.actions.length > 0) {
      timerActions.value = kept.actions.slice(0, MAX_TIMER_ACTIONS).map((action) => ({
        id: nextAction++, time: String(action?.time ?? ''), half: ['first', 'second'].includes(action?.half) ? action.half : 'auto', label: String(action?.label ?? ''),
        own: Object.fromEntries(Object.entries(action?.own && typeof action.own === 'object' ? action.own : {}).map(([url, text]) => [url, String(text ?? '')])),
      }));
    }
    if (Number.isFinite(kept.before)) timerBefore.value = kept.before;
    if (Number.isFinite(kept.after)) timerAfter.value = kept.after;
  }
} catch {
  // No storage here, or not what this page wrote: the form starts empty.
}
watch([timerLinks, timerActions, timerBefore, timerAfter], () => {
  try {
    localStorage.setItem(TIMER_DRAFT, JSON.stringify({
      links: timerLinks.value, actions: timerActions.value.map(({ time, half, label, own }) => ({ time, half, label, own })), before: timerBefore.value, after: timerAfter.value,
    }));
  } catch {
    // Not kept; it still applies to this request.
  }
}, { deep: true });

// Every link, checked as the engine will check it. Links may stand one on a line or with spaces between.
const timerStreams = computed(() => timerLinks.value.split(/\s+/).filter(Boolean).map((text, index) => {
  try {
    return { url: videoLink(text).url, error: '' };
  } catch (e) {
    return { url: null, error: `Link ${index + 1}: ${e.message}` };
  }
}));
// The same stream pasted twice is fetched once.
const timerUrls = computed(() => [...new Set(timerStreams.value.filter((stream) => stream.url).map((stream) => stream.url))]);
// Every action, with its time read and its half settled. A row left empty is not an action.
const timerRows = computed(() => timerActions.value.map((action) => {
  const empty = !action.time.trim() && !action.label.trim();
  if (!action.time.trim()) return { ...action, empty, seconds: null, settled: null, error: empty ? '' : 'Give the time of this action on the match clock, such as 21:08.' };
  try {
    const seconds = parseMatchTime(action.time);
    const settled = action.half === 'auto' ? halfOf(seconds) : action.half;
    return { ...action, empty, seconds, settled, error: halfProblem(seconds, settled) };
  } catch (e) {
    return { ...action, empty, seconds: null, settled: null, error: e.message };
  }
}));
// Each stream's own time for each action, read; empty means the action's own time.
const timerOwn = computed(() => timerRows.value.map((row) => timerUrls.value.map((url) => {
  const text = (row.own?.[url] ?? '').trim();
  if (!text) return { url, text, seconds: null, error: '' };
  try {
    const seconds = parseMatchTime(text);
    return { url, text, seconds, error: row.settled ? halfProblem(seconds, row.settled) : '' };
  } catch (e) {
    return { url, text, seconds: null, error: e.message };
  }
})));
/** What to call a stream in the boxes for its own time: its channel when it is being recorded, else its link. */
const streamName = (url) => recordings.value.find((one) => one.url === url)?.channel ?? url.replace('https://', '').replace('www.', '');
const ownCount = (index) => timerOwn.value[index]?.filter((one) => one.seconds !== null).length ?? 0;
const timerAsked = computed(() => timerRows.value.filter((row) => !row.empty));
// One clip for each action from each stream.
const timerCount = computed(() => timerUrls.value.length * timerAsked.value.length);
const timerSecondsOk = computed(() => Number.isFinite(timerBefore.value) && timerBefore.value >= 0 && timerBefore.value <= 120 && Number.isFinite(timerAfter.value) && timerAfter.value >= 1 && timerAfter.value <= 120);
const timerJobs = computed(() => jobs.list.filter((job) => job.kind === 'timer-clips'));
const timerRunning = computed(() => timerJobs.value.find(isActive));
const lastTimer = computed(() => timerRunning.value ?? timerJobs.value.at(-1));
const timerReady = computed(() => installed.value && readerInstalled.value && channels.value.length > 0
  && timerUrls.value.length > 0 && timerUrls.value.length <= MAX_TIMER_STREAMS && timerStreams.value.every((stream) => !stream.error)
  && timerAsked.value.length > 0 && timerAsked.value.every((row) => !row.error)
  && timerOwn.value.every((streams) => streams.every((one) => !one.error))
  && timerSecondsOk.value && !timerRunning.value);

function addAction() {
  if (timerActions.value.length < MAX_TIMER_ACTIONS) timerActions.value.push(newAction());
}
function removeAction(index) {
  timerActions.value.splice(index, 1);
  if (timerActions.value.length === 0) timerActions.value.push(newAction());
}
function clearTimerForm() {
  timerLinks.value = '';
  timerActions.value = [newAction()];
  timerError.value = '';
}
async function getTimerClips() {
  timerError.value = '';
  try {
    const job = await api.clipsAtMatchTimes({
      urls: timerUrls.value,
      actions: timerAsked.value.map((row) => {
        const own = Object.fromEntries((timerOwn.value[timerRows.value.indexOf(row)] ?? []).filter((one) => one.seconds !== null).map((one) => [one.url, one.seconds]));
        return { time: row.seconds, half: row.settled, label: row.label, ...(Object.keys(own).length ? { own } : {}) };
      }),
      before: timerBefore.value, after: timerAfter.value,
    });
    await track(job).catch(() => {});
  } catch (e) {
    timerError.value = e.message;
  }
}
// Streams of the last request that were skipped because they were not ready (still live, or ended
// and still being prepared by YouTube), and asking again for those alone, with the same actions.
const WAITING = { live: 'still live', upcoming: 'not started yet', preparing: 'still being prepared' };
const skippedStreams = computed(() => (lastTimer.value?.status === 'done' ? lastTimer.value.result.streams.filter((stream) => stream.waiting) : []));
async function askSkippedAgain() {
  timerError.value = '';
  const { actions, before, after } = lastTimer.value.result;
  try {
    const job = await api.clipsAtMatchTimes({ urls: skippedStreams.value.map((stream) => stream.url), actions, before, after });
    await track(job).catch(() => {});
  } catch (e) {
    timerError.value = e.message;
  }
}
async function stopTimerClips() {
  stopping.value = true;
  try {
    await api.stopJob(timerRunning.value.id);
  } catch {
    // It finished by itself in the meantime.
  }
  await refreshJobs();
  stopping.value = false;
}
</script>

<template>
  <div class="stack download">
    <section class="panel">
      <h2><Icon name="download" /> Download a video</h2>
      <p class="hint first">
        Paste the link to a YouTube video, or a Twitch past broadcast (<code>twitch.tv/videos/…</code>), from one of your
        channels, and give the part you want, up to
        {{ MAX_FETCH_SECONDS / 3600 }} hours, or tick "Whole video" for all of it, up to {{ MAX_WHOLE_SECONDS / 3600 }} hours.
        It is saved in your videos (the <code>in</code> folder), named after the channel, ready to cut. The picture is kept
        exactly as the site sends it, so a part may start a few seconds before the time you give; set the exact start when you cut.
      </p>

      <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
      <p v-else-if="!installed" class="notice">
        The downloader is not installed yet. Run <code>npm run setup</code> in the project folder, then restart the dashboard.
      </p>
      <p v-else-if="loaded && channels.length === 0" class="notice">
        There are no channels to download from yet. Add the channels that have agreed on the Sources page first.
      </p>

      <div class="row">
        <div class="wide">
          <label for="dl-link">Link to the video</label>
          <input id="dl-link" v-model="link" type="text" placeholder="https://www.youtube.com/watch?v=... or https://www.twitch.tv/videos/..." autocomplete="off" spellcheck="false" />
        </div>
        <template v-if="!whole">
          <div class="narrow">
            <label for="dl-start">From</label>
            <input id="dl-start" v-model="start" type="text" placeholder="1:02:00" class="numbers" autocomplete="off" />
          </div>
          <div class="narrow">
            <label for="dl-end">To</label>
            <input id="dl-end" v-model="end" type="text" placeholder="1:04:30" class="numbers" autocomplete="off" />
          </div>
        </template>
        <label class="check fixed whole"><input v-model="whole" type="checkbox" /> Whole video</label>
        <button class="fixed primary go" :disabled="!ready" @click="download">
          <Icon name="download" /> Download
        </button>
      </div>

      <div class="row own-name">
        <div class="wide">
          <label for="dl-name">Your own name for the file (optional)</label>
          <input id="dl-name" v-model="label" type="text" :maxlength="MAX_FILE_LABEL * 2" placeholder="for example: barca first goal" autocomplete="off" spellcheck="false" />
        </div>
      </div>
      <p class="hint">
        It goes in front of the name the tool gives the file, so you can tell your downloads apart wherever videos are listed:
        <code>{{ ownName || 'barca-first-goal' }} channel_videoid_0m48s-1m17s.mp4</code>. Letters and digits are kept, anything else becomes a dash.
      </p>

      <p v-if="checkedLink.error" class="error" role="alert">{{ checkedLink.error }}</p>
      <p v-else-if="liveChannel" class="notice">
        {{ liveChannel }} is live on this stream right now. It can be downloaded once the stream has ended and
        YouTube shows it as an ordinary video.
      </p>
      <p v-if="whole" class="muted length">
        All of it, up to {{ MAX_WHOLE_SECONDS / 3600 }} hours; a longer video is refused before anything is downloaded.
        Suggestions work on videos up to 3 hours.
      </p>
      <template v-else>
        <p v-if="range.error" class="error" role="alert">{{ range.error }}</p>
        <p v-else-if="range.length" class="muted length">{{ formatClock(range.length) }} long</p>
      </template>
      <label class="check after">
        <input v-model="transcribeAfter" type="checkbox" @change="rememberTranscribe" />
        Transcribe it for “Suggest moments” straight after
      </label>
      <p class="hint">
        So the suggestions start at once when you open the video. It runs after the download, in Activity, and can be stopped there;
        other work waits for it. Videos over 3 hours are skipped, since suggestions do not take them.
      </p>
      <p v-if="busy && !running" class="muted">Another job is running; this download will wait for it.</p>
      <p v-if="startError" class="error" role="alert">{{ startError }}</p>
    </section>

    <section v-if="last" class="panel result" :class="last.status" aria-live="polite">
      <div v-if="isActive(last)" class="row middle">
        <span class="fixed running"><span class="spinner" aria-hidden="true" /> {{ describe(last) }}</span>
        <span />
        <button class="fixed small" :disabled="stopping" @click="stop"><Icon name="stop" /> {{ stopping ? 'Stopping…' : 'Stop' }}</button>
      </div>
      <template v-else-if="last.status === 'done'">
        <p class="row middle done-line">
          <Icon name="check" class="fixed" />
          <span><strong>{{ last.result.name }}</strong> is in your videos.</span>
        </p>
        <p class="muted">
          {{ last.result.source }}: {{ last.result.title }}. {{ formatClock(last.result.seconds) }} long{{ last.result.early > 0.05 ? `, starting ${last.result.early.toFixed(1)} s before the time asked` : '' }}.
        </p>
        <p v-if="last.result.slow" class="notice">
          This one came the slow way, because the fast way did not work: {{ last.result.slow }}
        </p>
        <button class="primary" @click="emit('open', last.result.name)"><Icon name="scissors" /> Open it to cut</button>
      </template>
      <p v-else-if="last.status === 'stopped'" class="row middle"><Icon name="stop" class="fixed" /> {{ describe(last) }} Nothing was kept.</p>
      <p v-else class="error" role="alert">{{ describe(last) }}</p>
    </section>

    <section class="panel">
      <h2><Icon name="video" /> Record live streams</h2>
      <p class="hint first">
        For a match that is on <strong>now</strong>. Paste the links of the streams that are live and press Record: each is
        recorded as it plays, onto this computer, until the stream ends, you stop it, or {{ Math.round(recordLimits.maxSeconds / 3600) }} hours
        have passed. While they record, “Clips at a match time” below cuts each goal out of the recordings, half a minute after it
        happened. A recording takes about 2.5 GB for two hours, and at most {{ recordLimits.max }} run at once. Start them before
        kickoff: a recording holds only what was shown after it began. Do not close or restart the dashboard while they record.
      </p>
      <p class="hint">
        The recordings are files in the folder <code>recordings</code> of the project, not among your videos: a recording is
        in a format that can be read while it is still being written, which the browser does not play. The clips cut from
        them do go into your videos.
      </p>
      <label for="rec-links">Links to the live streams, one on each line</label>
      <textarea
        id="rec-links" v-model="recordLinks" rows="3" autocomplete="off" spellcheck="false"
        placeholder="https://www.youtube.com/watch?v=...&#10;https://www.youtube.com/watch?v=..."
      />
      <p v-for="stream in recordStreams.filter((one) => one.error)" :key="stream.error" class="error" role="alert">{{ stream.error }}</p>
      <div class="row middle actions-end">
        <button v-if="liveNow.length" class="fixed" @click="addLiveNow">
          <Icon name="plus" /> Add the {{ liveNow.length }} of your channels live now
        </button>
        <span />
        <button class="fixed primary" :disabled="!installed || recordUrls.length === 0 || recordStreams.some((stream) => stream.error) || recordStarting" @click="record">
          <Icon name="video" /> {{ recordStarting ? 'Starting…' : recordUrls.length > 1 ? `Record ${recordUrls.length} streams` : 'Record' }}
        </button>
      </div>
      <p v-if="liveNow.length" class="muted length">Live now: {{ liveNow.map((one) => one.name).join(', ') }}</p>
      <p v-for="problem in recordErrors" :key="problem" class="error" role="alert">{{ problem }}</p>

      <ol v-if="recordings.length" class="clips recordings" aria-live="polite">
        <li v-for="one in recordings" :key="one.id">
          <div class="row middle">
            <span v-if="one.status === 'recording'" class="chip good fixed"><span class="spinner" aria-hidden="true" /> recording</span>
            <span v-else class="chip fixed" :class="one.why === 'failed' || one.why === 'disk' || one.why === 'closed' ? 'warn' : ''">ended: {{ WHY[one.why] ?? 'it ended' }}</span>
            <strong class="fixed">{{ one.channel }}</strong>
            <span class="muted title">{{ one.title }}</span>
            <span class="muted fixed numbers">{{ recordedFor(one) }} · {{ sizeOf(one.bytes) }}</span>
            <button v-if="one.status === 'recording'" class="fixed small" :disabled="recordingBusy === one.id" @click="stopRecording(one.id)"><Icon name="stop" /> Stop</button>
            <button v-else-if="confirmingRecording !== one.id" class="fixed small" @click="confirmingRecording = one.id"><Icon name="cross" /> Delete</button>
          </div>
          <div v-if="confirmingRecording === one.id" class="confirm" role="alertdialog" :aria-label="`Delete the recording of ${one.channel}?`">
            <span>Delete this recording of {{ one.channel }}? This cannot be undone. Clips already cut from it stay in your videos.</span>
            <button class="small danger" :disabled="recordingBusy === one.id" @click="deleteRecording(one.id)">Delete</button>
            <button class="small" @click="confirmingRecording = ''">Keep</button>
          </div>
        </li>
      </ol>
    </section>

    <section class="panel">
      <h2><Icon name="start" /> Clips at a match time</h2>
      <p class="hint first">
        For a match that several of your channels watched. Paste the links of their <strong>finished streams</strong>, or of
        streams you are <strong>recording</strong> above, and give
        each action (a goal, a penalty, a red card, a second yellow) by its exact time on the match clock. The tool reads the
        match timer each streamer shows on screen, finds that moment in every stream, and downloads from {{ timerBefore }} s
        before it to {{ timerAfter }} s after into your videos: one clip for each action from each stream. It works for a
        streamer who goes quiet at a goal too, because nothing is listened to. A stream with a recording on this computer is
        cut from the recording: add each goal as it happens and press the button again, and only the new clips are made.
      </p>
      <p v-if="loaded && !readerInstalled" class="notice">
        The program that reads the timer is not installed yet. In Ubuntu, run <code>sudo apt install tesseract-ocr</code>, then
        open this page again.
      </p>

      <label for="tc-links">Links to the streams, one on each line</label>
      <textarea
        id="tc-links" v-model="timerLinks" rows="4" autocomplete="off" spellcheck="false"
        placeholder="https://www.youtube.com/watch?v=...&#10;https://www.youtube.com/watch?v=..."
      />
      <p v-for="stream in timerStreams.filter((one) => one.error)" :key="stream.error" class="error" role="alert">{{ stream.error }}</p>
      <p v-if="timerUrls.length > MAX_TIMER_STREAMS" class="error" role="alert">At most {{ MAX_TIMER_STREAMS }} streams at a time; there are {{ timerUrls.length }}.</p>
      <p v-else-if="timerUrls.length" class="muted length">{{ timerUrls.length }} {{ timerUrls.length === 1 ? 'stream' : 'streams' }}</p>
      <p v-if="recordings.length" class="after"><button class="small" @click="useRecorded"><Icon name="plus" /> Use the streams {{ recordingNow.length ? 'being recorded' : 'that were recorded' }}</button></p>

      <div v-for="(action, index) in timerRows" :key="action.id" class="action">
        <div class="row">
          <div class="narrow">
            <label :for="`tc-time-${action.id}`">Time on the match clock</label>
            <input :id="`tc-time-${action.id}`" v-model="timerActions[index].time" type="text" placeholder="21:08" class="numbers" autocomplete="off" />
          </div>
          <div class="half">
            <label :for="`tc-half-${action.id}`">Half</label>
            <select :id="`tc-half-${action.id}`" v-model="timerActions[index].half">
              <option value="auto">By the time{{ action.half === 'auto' && action.settled ? (action.settled === 'first' ? ': 1st half' : ': 2nd half') : '' }}</option>
              <option value="first">1st half</option>
              <option value="second">2nd half</option>
            </select>
          </div>
          <div class="wide">
            <label :for="`tc-name-${action.id}`">Start of the files' names (the score after it, say)</label>
            <input :id="`tc-name-${action.id}`" v-model="timerActions[index].label" type="text" :maxlength="MAX_FILE_LABEL * 2" placeholder="10" autocomplete="off" spellcheck="false" />
          </div>
          <button class="fixed small icon-only go" :aria-label="`Remove action ${index + 1}`" title="Remove this action" @click="removeAction(index)"><Icon name="cross" /></button>
        </div>
        <p v-if="action.error" class="error" role="alert">{{ action.error }}</p>
        <p v-else-if="action.half === 'auto' && action.seconds !== null && action.seconds >= HALF_TIME && action.seconds < HALF_TIME + 600" class="hint">
          {{ formatMatchTime(action.seconds) }} is taken as the second half. If it was in the time added to the first half, choose “1st half”.
        </p>
        <details v-if="timerUrls.length" class="own" :open="ownCount(index) > 0">
          <summary>Each streamer's own time{{ ownCount(index) ? ` (${ownCount(index)} set)` : '' }}</summary>
          <p class="hint">
            For a streamer whose timer is not in step with what they watch: the time on <strong>their</strong> timer when the
            action happens for them (they react at 11:45 to a goal at 11:15: type 11:45). Empty: {{ action.seconds !== null ? formatMatchTime(action.seconds) : 'the time above' }}.
          </p>
          <div v-for="one in timerOwn[index]" :key="one.url" class="own-row">
            <label :for="`tc-own-${action.id}-${one.url}`" class="own-name">{{ streamName(one.url) }}</label>
            <input :id="`tc-own-${action.id}-${one.url}`" v-model="timerActions[index].own[one.url]" type="text" :placeholder="action.seconds !== null ? formatMatchTime(action.seconds) : '21:08'" class="numbers" autocomplete="off" />
            <span v-if="one.error" class="error">{{ one.error }}</span>
          </div>
        </details>
      </div>
      <div class="row middle actions-end">
        <button class="fixed" :disabled="timerActions.length >= MAX_TIMER_ACTIONS" @click="addAction"><Icon name="plus" /> Add an action</button>
        <button class="fixed" :disabled="!timerLinks && timerRows.every((row) => row.empty)" @click="clearTimerForm">Clear the form</button>
        <span />
        <button class="fixed primary" :disabled="!timerReady" @click="getTimerClips">
          <Icon name="download" /> {{ timerCount ? `Get ${timerCount} ${timerCount === 1 ? 'clip' : 'clips'}` : 'Get the clips' }}
        </button>
      </div>
      <p class="hint">
        Your text goes in front of the name the tool gives each file, so all the clips of one action start alike:
        <code>{{ fileLabel(timerAsked[0]?.label ?? '') || '10' }} channel_videoid_45m33s-46m03s.mp4</code>. Letters and digits are kept, anything else becomes a dash.
        What you type here is kept in this browser until you clear it, so a reload does not lose it.
      </p>
      <details class="more">
        <summary>Seconds before and after</summary>
        <div class="row">
          <div class="tiny"><label for="tc-before">Before</label><input id="tc-before" v-model.number="timerBefore" type="number" min="0" max="120" class="numbers" /></div>
          <div class="tiny"><label for="tc-after">After</label><input id="tc-after" v-model.number="timerAfter" type="number" min="1" max="120" class="numbers" /></div>
        </div>
      </details>
      <p v-if="!timerSecondsOk" class="error" role="alert">The seconds before must be between 0 and 120, and the seconds after between 1 and 120.</p>
      <p v-if="busy && !timerRunning && timerReady" class="muted">Another job is running; these clips will wait for it.</p>
      <p v-if="timerError" class="error" role="alert">{{ timerError }}</p>

      <div v-if="lastTimer" class="result" :class="lastTimer.status" aria-live="polite">
        <div v-if="isActive(lastTimer)" class="row middle">
          <span class="fixed running"><span class="spinner" aria-hidden="true" /> {{ describe(lastTimer) }}</span>
          <span />
          <button class="fixed small" :disabled="stopping" @click="stopTimerClips"><Icon name="stop" /> {{ stopping ? 'Stopping…' : 'Stop' }}</button>
        </div>
        <template v-else-if="lastTimer.status === 'done'">
          <p class="row middle done-line">
            <Icon name="check" class="fixed" />
            <span>{{ lastTimer.result.made }} of {{ lastTimer.result.asked }} clips are in your videos.</span>
          </p>
          <div v-if="skippedStreams.length" class="notice">
            <p class="skipped-line">
              {{ skippedStreams.length }} {{ skippedStreams.length === 1 ? 'stream was' : 'streams were' }} skipped because
              {{ skippedStreams.length === 1 ? 'it is' : 'they are' }} not ready yet; the other streams went ahead. Ask again for
              {{ skippedStreams.length === 1 ? 'it' : 'them' }} in a while: only {{ skippedStreams.length === 1 ? 'that stream' : 'those streams' }}, with the same actions.
            </p>
            <button class="small" :disabled="Boolean(timerRunning)" @click="askSkippedAgain"><Icon name="refresh" /> Ask again for the skipped {{ skippedStreams.length === 1 ? 'stream' : 'streams' }}</button>
          </div>
          <div v-for="stream in lastTimer.result.streams" :key="stream.url" class="stream">
            <p class="stream-name">
              <strong>{{ stream.channel || stream.url }}</strong><template v-if="stream.title">: {{ stream.title }}</template>
              <span v-if="stream.waiting" class="chip warn">skipped: {{ WAITING[stream.waiting] ?? 'not ready yet' }}</span>
              <span v-if="stream.recorded" class="chip">from the recording</span>
            </p>
            <p v-if="stream.waiting" class="muted">{{ stream.error }}</p>
            <p v-else-if="stream.error" class="error">Nothing from this stream: {{ stream.error }}</p>
            <ol class="clips">
              <li v-for="(clip, n) in stream.clips" :key="n">
                <div class="row middle">
                  <span v-if="clip.label" class="chip mark fixed">{{ clip.label }}</span>
                  <strong class="fixed numbers">{{ formatMatchTime(clip.time) }}</strong>
                  <span v-if="clip.matchTime !== undefined" class="chip fixed">their own time (match {{ formatMatchTime(clip.matchTime) }})</span>
                  <span class="muted fixed">{{ clip.half === 'first' ? '1st half' : '2nd half' }}</span>
                  <template v-if="clip.name">
                    <span v-if="clip.already" class="chip fixed">already in your videos</span>
                    <span v-else class="muted fixed numbers">at {{ formatClock(clip.start).replace(/\.\d+$/, '') }} of the {{ stream.recorded ? 'recording' : 'stream' }}</span>
                    <span v-if="clip.already" />
                    <span v-else-if="clip.check === 'right'" class="chip good fixed">timer checked</span>
                    <span v-else-if="clip.check === 'unread'" class="chip warn fixed">timer not read in the clip: look at it</span>
                    <span v-else class="chip bad fixed">starts {{ Math.abs(clip.late) }} s too {{ clip.late > 0 ? 'early' : 'late' }}: look at it</span>
                    <span />
                    <button class="fixed small" @click="emit('open', clip.name)"><Icon name="scissors" /> Open</button>
                  </template>
                </div>
                <p v-if="clip.error" class="error">Not downloaded: {{ clip.error }}</p>
              </li>
            </ol>
          </div>
        </template>
        <p v-else-if="lastTimer.status === 'stopped'" class="row middle"><Icon name="stop" class="fixed" /> {{ describe(lastTimer) }} The clips already downloaded are kept.</p>
        <p v-else class="error" role="alert">{{ describe(lastTimer) }}</p>
      </div>
    </section>

    <section class="panel">
      <h2><Icon name="spark" /> Clips from a stream's chat</h2>
      <p class="hint first">
        Paste the link of a <strong>finished live stream</strong> from one of your channels. Its chat and top comments are read
        (not the video), and only the best moments are downloaded into your videos, from {{ before }} s before to {{ after }} s
        after each one. A moment is where chat <em>reacted</em> (laughing, “W”, “L”, “no way”, “clip it”; commands, poll votes and
        pasted messages do not count) or where viewers pointed in the comments (“3:45:40 the jump scare”). With words, moments
        where they were written come first. An uploaded video has comments but no chat, so it cannot be used here.
        For a <strong>Twitch</strong> past broadcast, Twitch does not let this tool read the chat: save it with TwitchDownloader as
        JSON and choose the file here. Twitch has no comments, so the moments come from chat alone.
      </p>
      <div class="row">
        <div class="wide">
          <label for="cc-link">Link to the finished stream</label>
          <input id="cc-link" v-model="streamLink" type="text" placeholder="https://www.youtube.com/watch?v=... or https://www.twitch.tv/videos/..." autocomplete="off" spellcheck="false" />
        </div>
        <div v-if="checkedStream.site === 'twitch'" class="fixed chat-file">
          <span class="label-like">Chat file</span>
          <button type="button" @click="chatFileInput.click()"><Icon name="plus" /> {{ chatFile ? chatFile.name : 'Choose…' }}</button>
          <input ref="chatFileInput" type="file" accept=".json,application/json" hidden @change="chooseChatFile" />
        </div>
        <div class="wide">
          <label for="cc-words">Words (optional)</label>
          <input id="cc-words" v-model="words" type="text" placeholder="goal, penalty" autocomplete="off" />
        </div>
        <div class="tiny">
          <label for="cc-count">Clips</label>
          <input id="cc-count" v-model.number="clipCount" type="number" min="1" max="20" class="numbers" />
        </div>
        <button class="fixed primary go" :disabled="!clipsReady" @click="getClips"><Icon name="download" /> Get the clips</button>
      </div>
      <label class="check"><input v-model="skipSuggested" type="checkbox" /> Skip parts already suggested for this stream</label>
      <p class="hint">For new moments when you did not like the last ones: every part of this stream given to you before, and every part of it already in your videos, is left out.</p>
      <details class="more">
        <summary>Seconds before and after</summary>
        <div class="row">
          <div class="tiny"><label for="cc-before">Before</label><input id="cc-before" v-model.number="before" type="number" min="1" max="120" class="numbers" /></div>
          <div class="tiny"><label for="cc-after">After</label><input id="cc-after" v-model.number="after" type="number" min="1" max="120" class="numbers" /></div>
        </div>
      </details>
      <p class="hint">A word from the Football or Gaming words brings its whole group: “goal” also counts gol, golazo and GOOOOL. Separate words with commas.</p>
      <p v-if="checkedStream.site === 'twitch' && !chatFile" class="hint">
        No file chosen: a chat imported for this stream before is used, if there is one.
      </p>
      <p v-if="sendingChat" class="running" role="status"><span class="spinner" aria-hidden="true" /> Reading the chat file…</p>
      <p v-if="checkedStream.error" class="error" role="alert">{{ checkedStream.error }}</p>
      <p v-if="!countOk" class="error" role="alert">Ask for 1 to 20 clips.</p>
      <p v-if="!secondsOk" class="error" role="alert">The seconds before and after must each be between 1 and 120.</p>
      <p v-if="clipsError" class="error" role="alert">{{ clipsError }}</p>

      <div v-if="lastClips" class="result" :class="lastClips.status">
        <div v-if="isActive(lastClips)" class="row middle">
          <span class="fixed running"><span class="spinner" aria-hidden="true" /> {{ describe(lastClips) }}</span>
          <span />
          <button class="fixed small" :disabled="stopping" @click="stopClips"><Icon name="stop" /> {{ stopping ? 'Stopping…' : 'Stop' }}</button>
        </div>
        <template v-else-if="lastClips.status === 'done'">
          <p class="row middle done-line">
            <Icon name="check" class="fixed" />
            <span>
              {{ lastClips.result.clips.filter((clip) => clip.name).length }} clips from <strong>{{ lastClips.result.title }}</strong>
              ({{ lastClips.result.messages }} chat messages<template v-if="!/^tw\d+$/.test(lastClips.result.videoId ?? '')"> and {{ lastClips.result.comments ?? 0 }} comments</template> read)<template v-if="lastClips.result.words.length">;
                {{ lastClips.result.matched }} of them with {{ lastClips.result.words.join(' or ') }}</template>.
              <template v-if="lastClips.result.skipped">{{ lastClips.result.skipped }} {{ lastClips.result.skipped === 1 ? 'part' : 'parts' }} suggested before {{ lastClips.result.skipped === 1 ? 'was' : 'were' }} left out.</template>
            </span>
          </p>
          <p v-if="lastClips.result.words.length && lastClips.result.matched < lastClips.result.asked" class="muted">
            Only {{ lastClips.result.matched }} {{ lastClips.result.matched === 1 ? 'explosion was' : 'explosions were' }} with your words, so the rest are the biggest other explosions.
          </p>
          <p v-if="lastClips.result.clips.length < lastClips.result.asked && lastClips.result.skipped" class="notice">
            You asked for {{ lastClips.result.asked }}, but only {{ lastClips.result.clips.length }} new
            {{ lastClips.result.clips.length === 1 ? 'moment is' : 'moments are' }} left once the {{ lastClips.result.skipped }} parts suggested before are left out.
          </p>
          <p v-else-if="lastClips.result.clips.length < lastClips.result.asked" class="notice">
            You asked for {{ lastClips.result.asked }}, but only {{ lastClips.result.clips.length }}
            {{ lastClips.result.clips.length === 1 ? 'moment stood' : 'moments stood' }} out. Even with the loosest settings, a moment needs
            at least two people reacting at once, and this stream's chat has only {{ lastClips.result.messages }} messages<template v-if="(lastClips.result.comments ?? 0) < 10">
            and {{ lastClips.result.comments ?? 0 }} comments</template>. That is common when a streamer's main chat is on another site.
            For more clips from it, use "Suggested moments" on the cutting screen, which reads what is said in the video.
          </p>
          <ol class="clips">
            <li v-for="clip in lastClips.result.clips" :key="clip.start">
              <div class="row middle">
                <strong class="fixed numbers">{{ formatClock(clip.start) }}–{{ formatClock(clip.end) }}</strong>
                <span v-if="clip.label" class="chip mark fixed">{{ clip.label }}</span>
                <span v-for="where in clip.sources ?? ['chat']" :key="where" class="chip fixed">{{ where === 'comments' ? 'viewers pointed here' : 'chat reacted' }}</span>
                <span class="muted">
                  <template v-if="clip.reactions?.length">{{ clip.people }} people: {{ clip.reactions.map((one) => `${one.label} ${one.count}`).join(', ') }}</template>
                  <template v-if="clip.topWords?.length"> · “{{ clip.topWords.slice(0, 4).map((word) => word.word).join('”, “') }}”</template>
                </span>
                <button v-if="clip.name" class="fixed small" @click="emit('open', clip.name)"><Icon name="scissors" /> Open</button>
              </div>
              <p v-if="clip.comments" class="muted">Viewers: {{ clip.comments.texts.map((text) => `“${text}”`).join(' ') }}</p>
              <p v-if="clip.error" class="error">Not downloaded: {{ clip.error }}</p>
            </li>
          </ol>
        </template>
        <p v-else-if="lastClips.status === 'stopped'" class="row middle"><Icon name="stop" class="fixed" /> {{ describe(lastClips) }} The clips already downloaded are kept.</p>
        <p v-else class="error" role="alert">{{ describe(lastClips) }}</p>
      </div>
    </section>

    <section v-if="channels.length > 0" class="panel">
      <details>
        <summary>You can download from {{ channels.length }} {{ channels.length === 1 ? 'channel' : 'channels' }}</summary>
        <p class="hint">
          The channel is read from the video itself, so a video from any other channel is refused. To add one, use the Sources page.
        </p>
        <ul class="names">
          <li v-for="source in channels" :key="source.id" class="chip">{{ source.name }}</li>
        </ul>
      </details>
    </section>
  </div>
</template>

<style scoped>
.panel > h2 { display: flex; align-items: center; gap: 8px; margin: 0; }
.first { margin: 6px 0 12px; }
.wide { flex: 3 1 320px; }
.narrow { flex: 0 1 150px; }
.go { align-self: flex-end; }
.own-name { margin-top: 12px; }
.whole { align-self: flex-end; min-height: 36px; }
.length { margin: 8px 0 0; }
.after { margin-top: 10px; }
.error, .notice { margin-top: 10px; }
.running { display: inline-flex; align-items: center; gap: 8px; }
.result.done { border-color: var(--good); }
.panel .result { margin-top: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--radius); }
.tiny { flex: 0 1 90px; }
.chat-file { display: flex; flex-direction: column; gap: 4px; align-self: flex-end; }
.label-like { font-size: 13px; font-weight: 550; color: var(--muted); }
.more { margin-top: 8px; }
.more summary { cursor: pointer; font-size: 13px; color: var(--muted); }
.clips { list-style: none; padding: 0; margin: 8px 0 0; }
.clips li { padding: 6px 0; border-top: 1px solid var(--line); }
.clips li p { margin: 4px 0 0; }
.result.done .done-line .icon { color: var(--good); }
.result.failed { border-color: var(--bad); }
.done-line { gap: 8px; margin: 0 0 4px; }
.result .muted { margin: 0 0 12px; word-break: break-word; }
summary { cursor: pointer; font-weight: 600; }
.names { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
/* Clips at a match time: one row for each action, and the result stream by stream. */
.action { margin-top: 12px; }
.own { margin-top: 6px; }
.own-row { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
.own-name { flex: 0 1 260px; margin: 0; word-break: break-word; }
.own-row input { flex: 0 0 110px; }
.half { flex: 0 1 210px; }
.actions-end { margin-top: 12px; }
.stream { margin-top: 10px; }
.stream-name { margin: 0; word-break: break-word; }
.stream-name .chip { margin-left: 8px; }
.skipped-line { margin: 0 0 8px; }
/* Live recordings: one row each. */
.recordings .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.recordings .chip { display: inline-flex; align-items: center; gap: 6px; }
</style>
