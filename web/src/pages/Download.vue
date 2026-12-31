<script setup>
// Bringing part of a YouTube or Twitch video, or a whole one up to three hours, into the videos
// folder (`in/`), from a channel in the sources list. The engine does every check that counts (src/fetch.js);
// this page runs the same link and range checks first (src/fetchLink.js), so a
// mistake shows while typing instead of after the job starts.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { checkFetchRange, fileLabel, MAX_FETCH_SECONDS, MAX_FILE_LABEL, MAX_WHOLE_SECONDS, videoLink } from '../../../src/fetchLink.js';
import { formatClock, parseTime } from '../../../src/time.js';
import { api } from '../api.js';
import Icon from '../components/Icon.vue';
import MarkGoals from '../components/MarkGoals.vue';
import { describe, isActive, jobs, refresh as refreshJobs, track } from '../jobs.js';
import { live } from '../live.js';
import { sortRecorded, urlsIn } from '../marksDraft.js';
import { clearMatch, loadMatches, matches, matchesWith, startRecordings } from '../matches.js';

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
// A stream that is live is recorded as it plays (src/record.js), so "Mark goals by hand"
// below can cut a goal out of the recording minutes after it. A recording is not a job: it
// runs beside the queue, and the server holds its state, which is asked for while this page
// is on screen.
// One box of links for each match (see `match` below): what is recorded under a match goes into
// that match's form below by itself, so the two panels stay on the same match.
const recordLinks = computed({ get: () => matches.boxes[matches.match] ?? '', set: (text) => { matches.boxes[matches.match] = text; } });
const recordings = ref([]);
const recordLimits = ref({ max: 8, maxSeconds: 3 * 3600 });
// Why a recording could not be deleted. What could not be started is kept in matches.js.
const recordErrors = ref([]);
const recordNow = ref(Date.now());
// The recording the page is asking about before deleting it, by its id.
const confirmingRecording = ref('');
const recordingBusy = ref('');
// Recordings ticked to be deleted together (2026-12-31), by id. One that is being recorded, or is
// about to go on, cannot be ticked.
const pickedRecordings = ref(/** @type {string[]} */ ([]));
const confirmingPicked = ref(false);
const deletingPicked = ref(false);
const WHY = {
  'stream-ended': 'the stream ended', stopped: 'stopped by you', cap: 'the longest length was reached', disk: 'the disk was nearly full',
  failed: 'it broke off and could not be started again', retrying: 'the connection was lost: trying to go on', restarted: 'the connection was lost: it goes on in a new recording', reconnected: 'it fell behind the stream: it goes on in a new recording, from where this one ends', closed: 'the dashboard was closed',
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
// One that broke off and is about to go on in a new file: it is asked about again, and can be stopped.
const goingOn = (one) => one.status !== 'recording' && one.why === 'retrying';
// The channels of the list that are live on YouTube now, as the live store already knows them.
const liveNow = computed(() => Object.entries(live.channels)
  .filter(([, stream]) => stream?.live && stream.videoId && /youtube\.com/.test(stream.url ?? ''))
  .map(([id, stream]) => ({ name: channels.value.find((source) => source.id === id)?.name ?? 'A channel', url: stream.url }))
  .filter((one) => !recordingNow.value.some((recording) => recording.url === one.url)));
const deletable = computed(() => recordings.value.filter((one) => one.status !== 'recording' && !goingOn(one)));
const pickedOnes = computed(() => deletable.value.filter((one) => pickedRecordings.value.includes(one.id)));
const pickedText = computed(() => `${pickedOnes.value.length} ${pickedOnes.value.length === 1 ? 'recording' : 'recordings'} (${sizeOf(pickedOnes.value.reduce((sum, one) => sum + one.bytes, 0))})`);
function addLiveNow() {
  const have = new Set(recordUrls.value);
  const more = liveNow.value.map((one) => one.url).filter((url) => !have.has(url));
  recordLinks.value = [recordLinks.value.trim(), ...more].filter(Boolean).join('\n');
}
async function loadRecordings() {
  try {
    const answer = await api.recordings();
    recordings.value = answer.recordings;
    // A ticked one that is gone is unticked.
    pickedRecordings.value = pickedOnes.value.map((one) => one.id);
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
    if (!document.hidden && (recordingNow.value.length > 0 || recordings.value.some(goingOn) || matches.starting)) loadRecordings();
  }, 5000);
});
onBeforeUnmount(() => clearInterval(recordTimer));
async function record() {
  recordErrors.value = [];
  // The match these streams are recorded for: the one on the screen when Record was pressed,
  // whatever the owner looks at while they start.
  await startRecordings(recordUrls.value, matches.match, loadRecordings);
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
/** One call for each, one after another, so the server's checks hold for each. What could not be deleted stays ticked. */
async function deletePickedRecordings() {
  const ids = pickedOnes.value.map((one) => one.id);
  let done = 0;
  deletingPicked.value = true;
  recordErrors.value = [];
  try {
    for (const id of ids) {
      await api.deleteRecording(id);
      done += 1;
      pickedRecordings.value = pickedRecordings.value.filter((other) => other !== id);
    }
  } catch (e) {
    recordErrors.value = [done > 0 ? `${done} of ${ids.length} recordings were deleted, then it stopped: ${e.message}` : e.message];
  }
  await loadRecordings();
  confirmingPicked.value = false;
  deletingPicked.value = false;
}
const recordedFor = (one) => formatClock(Math.max(0, Math.round(((one.endedAt ?? recordNow.value) - one.startedAt) / 1000))).replace(/\.\d+$/, '');
const sizeOf = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
// A recording that has fallen behind its stream (the engine measures it, src/record.js): yellow from
// a minute, red from five, which is where a goal's clip starts to come late (Papillon, 2026-12-12).
const BEHIND_WARN = 60;
const BEHIND_BAD = 300;
const BEHIND_HINT = 'This recording downloads slower than the stream plays. Stopping a less important recording gives it room.';
const behindText = (seconds) => (seconds >= 120 ? `${Math.round(seconds / 60)} min` : `${seconds} s`);
/**
 * Put the streams that are recorded into the forms below: those recording now, or else every one in
 * the list. Those of a planned match go into that match's own form (sortRecorded).
 */
async function useRecorded() {
  recordErrors.value = [];
  try {
    const { plans } = await api.matchDay();
    const from = recordingNow.value.length > 0 ? recordingNow.value : recordings.value;
    const noRoom = sortRecorded(matches.forms, matches.match, plans, from.map((one) => one.url));
    recordErrors.value = noRoom.map((name) => `There is no empty match for ${name}: clear one first.`);
  } catch (e) {
    recordErrors.value = [e.message];
  }
}

// --- The matches -------------------------------------------------------------------
// Each match's streams and goals, for "Mark goals by hand" (web/src/components/MarkGoals.vue) and
// for the recording panel above, kept in this browser as they are typed (web/src/matches.js):
// a reload must not lose a match's links and marks.
loadMatches();
/** How many streams each match has, for its button. */
const matchStreams = computed(() => matches.forms.map((form) => urlsIn(form).length));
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
        <p v-if="last.result.holes" class="notice">
          Twitch did not give every piece of it, twice, so the picture stops for a moment somewhere in this video.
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
        have passed. While they record, “Mark goals by hand” below finds each goal in the recordings and cuts its clip, minutes
        after it happened. A recording takes about 2.5 GB for two hours, and at most {{ recordLimits.max }} run at once. Start them before
        kickoff: a recording holds only what was shown after it began. Do not close or restart the dashboard while they record.
      </p>
      <p class="hint">
        The recordings are files in the folder <code>recordings</code> of the project, not among your videos: a recording is
        in a format that can be read while it is still being written, which the browser does not play. The clips cut from
        them do go into your videos.
      </p>
      <!-- The same matches as in "Mark goals by hand" below: one switch, shown in both panels. -->
      <div class="row middle matches" role="tablist" aria-label="Which match">
        <button
          v-for="(count, index) in matchStreams" :key="index" class="fixed" :class="{ primary: matches.match === index }"
          role="tab" :aria-selected="matches.match === index" @click="matches.match = index"
        >
          Match {{ index + 1 }}{{ count ? ` · ${count} ${count === 1 ? 'stream' : 'streams'}` : '' }}
        </button>
        <span class="muted">For matches at the same time: what you record here for a match goes into that match's streams below by itself.</span>
      </div>

      <label for="rec-links">Links to the live streams of match {{ matches.match + 1 }}, one on each line</label>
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
        <button class="fixed primary" :disabled="!installed || recordUrls.length === 0 || recordStreams.some((stream) => stream.error) || matches.starting" @click="record">
          <Icon name="video" /> {{ matches.starting ? 'Starting…' : recordUrls.length > 1 ? `Record ${recordUrls.length} streams` : 'Record' }}
        </button>
      </div>
      <p v-if="liveNow.length" class="muted length">Live now: {{ liveNow.map((one) => one.name).join(', ') }}</p>
      <p v-for="name in matches.noRoom" :key="name" class="error" role="alert">{{ name }} is planned and recorded, and all {{ matches.forms.length }} matches here are in use. Clear one, and it goes in by itself.</p>
      <p v-for="problem in [...matches.errors, ...recordErrors]" :key="problem" class="error" role="alert">{{ problem }}</p>

      <div v-if="deletable.length" class="row middle bulk">
        <label class="check fixed">
          <input
            type="checkbox" :checked="pickedOnes.length === deletable.length" :disabled="deletingPicked"
            @change="pickedRecordings = $event.target.checked ? deletable.map((one) => one.id) : []"
          /> All
        </label>
        <button v-if="pickedOnes.length" class="fixed small danger" :disabled="deletingPicked" @click="confirmingPicked = true">Delete {{ pickedText }}</button>
      </div>
      <div v-if="confirmingPicked && pickedOnes.length" class="confirm" role="alertdialog" :aria-label="`Delete ${pickedText}?`">
        <span>Delete the {{ pickedText }} you ticked? This cannot be undone. No more goals can be marked in them. Clips already cut from them stay in your videos.</span>
        <button class="small danger" :disabled="deletingPicked" @click="deletePickedRecordings">{{ deletingPicked ? 'Deleting…' : 'Delete' }}</button>
        <button class="small" :disabled="deletingPicked" @click="confirmingPicked = false">Keep</button>
      </div>
      <ol v-if="recordings.length" class="clips recordings" aria-live="polite">
        <li v-for="one in recordings" :key="one.id">
          <div class="row middle">
            <input
              v-model="pickedRecordings" type="checkbox" class="fixed" :value="one.id" :disabled="deletingPicked || !deletable.includes(one)"
              :aria-label="`Tick the recording of ${one.channel}`"
            />
            <span v-if="one.status === 'recording'" class="chip good fixed"><span class="spinner" aria-hidden="true" /> recording</span>
            <span v-else-if="goingOn(one)" class="chip warn fixed"><span class="spinner" aria-hidden="true" /> {{ WHY.retrying }}</span>
            <span v-else class="chip fixed" :class="one.why === 'failed' || one.why === 'disk' || one.why === 'closed' ? 'warn' : ''">ended: {{ WHY[one.why] ?? 'it ended' }}</span>
            <span v-if="matchesWith(one.url)" class="chip fixed">Match {{ matchesWith(one.url) }}</span>
            <strong class="fixed">{{ one.channel }}</strong>
            <span class="muted title">{{ one.title }}</span>
            <span class="muted fixed numbers">{{ recordedFor(one) }} · {{ sizeOf(one.bytes) }}</span>
            <span v-if="one.status === 'recording' && one.behind >= BEHIND_WARN" class="chip fixed numbers" :class="one.behind >= BEHIND_BAD ? 'bad' : 'warn'" :title="BEHIND_HINT">{{ behindText(one.behind) }} behind</span>
            <button v-if="one.status === 'recording' || goingOn(one)" class="fixed small" :disabled="recordingBusy === one.id" @click="stopRecording(one.id)"><Icon name="stop" /> Stop</button>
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

    <MarkGoals
      :form="matches.forms[matches.match]" :match="matches.match" :match-streams="matchStreams" :recordings="recordings" :installed="installed"
      @match="matches.match = $event" @use-recorded="useRecorded" @clear="clearMatch(matches.match)" @open="emit('open', $event)"
    />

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
/* The matches' switch, in the recording panel. */
.matches { gap: 8px; margin-bottom: 12px; }
.actions-end { margin-top: 12px; }
/* Live recordings: one row each. */
.bulk { gap: 10px; min-height: 32px; margin-top: 12px; }
.recordings .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.recordings .chip { display: inline-flex; align-items: center; gap: 6px; }
</style>
