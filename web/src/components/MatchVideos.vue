<script setup>
// A match's videos with only the phone at hand (asked for on 2026-12-31): made in one go on the PC
// (src/matchDay/video.js), then their text, then both uploaded as private. The dashboard shows the same.
import { computed, reactive, ref } from 'vue';
import { MAX_TITLE } from '../../../src/compilation/description.js';
import { waiting } from '../actions.js';
import { api } from '../api.js';
import { videoStep } from '../videoSteps.js';
import Icon from './Icon.vue';

const props = defineProps({
  match: { type: Object, required: true },
  /** Whether a dashboard page is open and which channel they go to, or null where they cannot be made. */
  all: { type: Object, default: null },
  phone: { type: Boolean, default: false },
});
const emit = defineEmits(['answer', 'open']);

const mine = computed(() => props.match.videos);
const going = (job) => job && !job.finishedAt;
const busy = ref(false);
const error = ref('');
async function act(work) {
  if (busy.value) return false;
  busy.value = true;
  error.value = '';
  let done = true;
  try {
    emit('answer', await work());
  } catch (e) {
    error.value = e.refused ? e.message : 'No answer from the dashboard. Press it again in a moment.';
    done = false;
  }
  busy.value = false;
  return done;
}

const making = computed(() => going(mine.value.job));
/** What went wrong the last time, until there are newer videos. */
const failed = computed(() => (mine.value.job?.error && mine.value.job.finishedAt > (mine.value.at ?? 0) ? mine.value.job.error : ''));
const wait = computed(() => (Object.values(waiting).some((one) => one.plan === props.match.id) ? 'Something you entered is not sent yet. It is sent as soon as there is a connection.' : mine.value.wait));

const NAMES = { all: 'Full video', sure: 'Safe video' };
const ABOUT = { all: 'the sure clips and the almost sure ones', sure: 'only the clips it is sure of' };
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const time = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const studio = (id) => `https://studio.youtube.com/video/${encodeURIComponent(id)}/edit`;
const place = (id, at) => `https://youtu.be/${encodeURIComponent(id)}?t=${at}`;

// What is typed stays in its box until the PC has it, whatever comes in meanwhile.
const typed = reactive({});
const same = computed(() => mine.value.made.every((one) => one.hashtags === mine.value.made[0].hashtags));
async function saveText(key, change) {
  const text = typed[key];
  if (text === undefined) return true;
  if (!await act(() => api.setVideoText(props.match.id, change(text)))) return false;
  if (typed[key] === text) delete typed[key];
  return true;
}
const saveTitle = (one) => saveText(one.id, (title) => ({ which: one.which, title }));
const saveHashtags = () => saveText('hashtags', (hashtags) => ({ hashtags }));

const left = computed(() => mine.value.made.filter((one) => !one.upload && !going(one.sending)));
const locked = (one) => Boolean(one.upload) || going(one.sending);
const uploading = computed(() => mine.value.made.some((one) => going(one.sending)));
async function upload() {
  for (const one of left.value) if (!await saveTitle(one)) return;
  if (!await saveHashtags()) return;
  await act(() => api.uploadVideos(props.match.id));
}
</script>

<template>
  <div class="videos">
    <h3>Videos</h3>
    <p v-if="!all" class="hint">To make and upload this match's videos from the phone, this page has to ask for a Google sign-in first: docs/phone.md on the PC says how.</p>
    <template v-else>
      <p v-if="making" class="now" role="status"><span class="spinner" aria-hidden="true" /> <span>{{ videoStep(mine.job) }}…</span> <button class="small" :disabled="busy" @click="act(() => api.stopVideos(match.id))">Stop</button></p>
      <p v-else-if="failed" class="error" role="alert">{{ failed }}</p>
      <p v-if="mine.changed && !making" class="again">Something was entered or changed since these were made. Make them again to have it in.</p>
      <template v-if="!making">
        <button :class="{ primary: mine.made.length === 0 || mine.changed }" :disabled="Boolean(wait) || busy || uploading" @click="act(() => api.makeVideos(match.id))">
          <Icon name="video" /> {{ mine.made.length ? 'Make the videos again' : 'Make the videos' }}
        </button>
        <p v-if="wait" class="hint">{{ wait }}</p>
        <p v-else class="hint">Finds the reactions, cuts the clips, makes the cards and two videos: one with every clip that is at least almost sure, and one with only the sure ones. It takes some minutes, and this page may be closed meanwhile.{{ mine.made.length ? ' The ones made before stay on the Compilations page.' : '' }}</p>
      </template>

      <template v-if="mine.made.length && !making">
        <section v-for="one in mine.made" :key="one.id" class="one" :aria-label="NAMES[one.which]">
          <h4>{{ NAMES[one.which] }} <small class="muted">{{ clock(one.seconds) }}, {{ one.clips }} {{ one.clips === 1 ? 'clip' : 'clips' }}: {{ ABOUT[one.which] }}</small></h4>
          <label>Title
            <textarea :value="typed[one.id] ?? one.title" rows="2" :maxlength="MAX_TITLE" :disabled="locked(one)" @input="typed[one.id] = $event.target.value.replace(/\n/g, ' ')" @change="saveTitle(one)" />
          </label>
          <template v-if="one.checks.length">
            <p class="look">Almost sure, so look at {{ one.checks.length === 1 ? 'this place' : 'these places' }}:</p>
            <ul>
              <li v-for="check in one.checks" :key="check.at">
                <a v-if="one.upload" :href="place(one.upload.videoId, check.at)" target="_blank" rel="noopener noreferrer">{{ clock(check.at) }}</a><strong v-else>{{ clock(check.at) }}</strong>
                {{ check.who }} <small class="muted">{{ check.action }}</small>
              </li>
            </ul>
          </template>
          <p v-if="going(one.sending)" class="now" role="status"><span class="spinner" aria-hidden="true" /> <span>Uploading: {{ videoStep(one.sending) }}</span> <button class="small" :disabled="busy" @click="act(() => api.stopVideos(match.id))">Stop</button></p>
          <p v-else-if="one.upload" class="done">Sent to {{ one.upload.channel }} at {{ time(one.upload.uploadedAt) }}, as private{{ one.upload.thumbnail === 'set' ? '' : ', without a thumbnail' }}. <a :href="studio(one.upload.videoId)" target="_blank" rel="noopener noreferrer">Open it in YouTube Studio</a></p>
          <p v-else-if="one.sending?.error" class="error" role="alert">{{ one.sending.error }}</p>
          <p v-else-if="!one.thumbnail" class="hint">It has no thumbnail yet: the dashboard's page draws it, once it is open in the PC's browser.</p>
          <button v-if="!phone" class="small" @click="emit('open', one.id)"><Icon name="layers" /> Open it on the Compilations page</button>
        </section>

        <label v-if="same">Hashtags, in both
          <textarea :value="typed.hashtags ?? mine.made[0].hashtags" rows="3" :disabled="mine.made.every(locked)" @input="typed.hashtags = $event.target.value" @change="saveHashtags()" />
        </label>
        <template v-if="left.length">
          <button class="primary" :disabled="busy || !all.channel" @click="upload"><Icon name="up" /> {{ mine.made.length === 1 || left.length === 1 ? 'Upload it as private' : 'Upload both as private' }}</button>
          <p class="hint">{{ all.channel ? `To ${all.channel}. Nobody else can see it until you publish it in YouTube Studio.` : 'No channel is chosen for this: choose it once on the Upload page of the dashboard.' }}</p>
        </template>
        <p v-else-if="mine.made.length > 1 && !uploading" class="hint">Publish the one you like in YouTube Studio and delete the other one there: this tool cannot delete a video on YouTube.</p>
        <template v-if="mine.missing.length">
          <h4>Without a clip</h4>
          <p v-for="line in mine.missing" :key="line" class="hint">{{ line }}</p>
        </template>
      </template>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<style scoped>
.videos { border-top: 1px solid var(--line); margin: 10px 0; padding-top: 10px; }
h3 { margin: 0 0 8px; font-size: 15px; }
h4 { margin: 0 0 6px; font-size: 14px; }
h4 small { font-weight: 400; }
.videos > button { min-height: 46px; }
.videos p { margin: 6px 0; }
.videos label { max-width: 620px; margin: 6px 0; }
.now { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.one { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 10px; }
.one ul { list-style: none; margin: 0 0 6px; padding: 0; }
.one li { padding: 5px 0; overflow-wrap: anywhere; }
.one li a, .one li strong { display: inline-block; min-width: 52px; }
.look, .again { color: var(--warn); }
.done { color: var(--good); }
</style>
