<script>
// Text typed for a video and saved nowhere, kept while another page is looked at.
let left = null;
</script>

<script setup>
// Uploading a finished clip or a generated compilation to one of the owner's own YouTube
// channels (server/youtube.js). A channel is connected once by signing in on Google's page;
// an upload is a job, so it shows under Activity and can be stopped there.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { parsePostText } from '../../../src/brief/postText.js';
import { THUMBNAIL_SIZE } from '../../../src/cards/config.js';
import { MAX_DESCRIPTION_BYTES, MAX_TITLE } from '../../../src/compilation/description.js';
import { api } from '../api.js';
import { cardPng, loadCardFont } from '../cardPng.js';
import Icon from '../components/Icon.vue';
import { isActive, jobs, track } from '../jobs.js';
import { thumbnailOf } from '../thumbnail.js';

const info = ref({ configured: false, redirect: '', channels: [], uploads: [] });
const loaded = ref(false);
const error = ref('');
const clips = ref([]);
const compilations = ref([]);
// What a compilation's thumbnail is drawn from.
const drawing = { matches: [], sources: [], pictures: {} };

// The channel, the category and the language last chosen are remembered in this browser. Who can see the
// video is not: it starts as private every time, so a public upload is always chosen on purpose.
const KEPT = 'clipper.upload';
const kept = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEPT)) ?? {};
  } catch {
    return {};
  }
})();
const form = reactive({
  channel: typeof kept.channel === 'string' ? kept.channel : '',
  privacy: 'private',
  categoryId: typeof kept.categoryId === 'string' ? kept.categoryId : '',
  // English unless another was chosen (the owner's word, 2026-12-01); '' sends none.
  language: typeof kept.language === 'string' ? kept.language : 'en',
  madeForKids: false,
  timed: false,
  publishLocal: '',
  thumbnail: true,
  again: false,
  // The title and description typed here: for a compilation (they start as its own), and for a clip that has no post.txt.
  title: '',
  description: '',
});
watch(() => [form.channel, form.categoryId, form.language], ([channel, categoryId, language]) => {
  try {
    localStorage.setItem(KEPT, JSON.stringify({ channel, categoryId, language }));
  } catch {
    // Not remembered, then.
  }
  keepUsual();
});
/** The same three for what the phone uploads, which has no such choice (server/matchVideos.js). */
function keepUsual() {
  if (form.channel) api.youtubeUsual({ channel: form.channel, categoryId: form.categoryId || null, language: form.language || null }).catch(() => {});
}

async function loadInfo() {
  try {
    info.value = await api.youtube();
    if (!info.value.channels.some((channel) => channel.id === form.channel)) form.channel = info.value.channels[0]?.id ?? '';
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
async function loadVideos() {
  try {
    const [allClips, allCompilations] = await Promise.all([api.clips(), api.compilations()]);
    clips.value = allClips.filter((clip) => clip.rendered);
    compilations.value = allCompilations;
  } catch (e) {
    error.value = e.message;
  }
}
// A channel is connected in another tab; coming back to this one shows it.
const onFocus = () => loadInfo();
// Text typed here and not yet saved would be lost by a reload, so the browser asks first.
const warnBeforeLeaving = (event) => {
  if (!postChanged.value && !typedChanged.value) return;
  event.preventDefault();
  event.returnValue = '';
};
// The time now, for the soonest publish time. It moves on while the page is open.
const now = ref(Date.now());
let clock = null;
onMounted(async () => {
  clock = setInterval(() => (now.value = Date.now()), 20_000);
  window.addEventListener('focus', onFocus);
  window.addEventListener('beforeunload', warnBeforeLeaving);
  await Promise.all([loadInfo(), loadVideos(), loadCardFont().catch(() => {})]);
  loaded.value = true;
  if (info.value.channels.length > 0) keepUsual();
  await putBackTyped();
  try {
    const [matches, sourceList] = await Promise.all([api.matches(), api.sources()]);
    Object.assign(drawing, { matches, sources: sourceList.sources, pictures: sourceList.pictures ?? {} });
  } catch {
    // Without them a compilation goes up without a thumbnail, and the page says so.
  }
});
onBeforeUnmount(() => {
  left = unsaved.value ? { kind: picked.value.kind, name: picked.value.name, clipText: clipText.value, postText: postText.value, title: form.title, description: form.description } : null;
  clearInterval(clock);
  window.removeEventListener('focus', onFocus);
  window.removeEventListener('beforeunload', warnBeforeLeaving);
});

// --- Channels ---------------------------------------------------------------------

const confirmingChannel = ref('');
const copiedRedirect = ref(false);
async function copyRedirect() {
  try {
    await navigator.clipboard.writeText(info.value.redirect);
    copiedRedirect.value = true;
    setTimeout(() => (copiedRedirect.value = false), 2000);
  } catch {
    // The address is on the page to be copied by hand.
  }
}
async function disconnect(id) {
  try {
    info.value.channels = (await api.youtubeDisconnect(id)).channels;
    if (form.channel === id) form.channel = info.value.channels[0]?.id ?? '';
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
  confirmingChannel.value = '';
}

// YouTube's own categories, asked once a channel is connected.
const categories = ref([]);
watch(() => form.channel, async (channel) => {
  if (!channel || categories.value.length > 0) return;
  try {
    categories.value = await api.youtubeCategories(channel);
  } catch {
    // No list: the video then gets the category YouTube gives by itself.
  }
  if (form.categoryId && !categories.value.some((category) => category.id === form.categoryId)) form.categoryId = '';
}, { immediate: true });

// YouTube's own list of languages. Until it has come, or if it does not, English can still be chosen.
const languages = ref([{ id: 'en', name: 'English' }]);
let languagesAsked = false;
watch(() => form.channel, async (channel) => {
  if (!channel || languagesAsked) return;
  languagesAsked = true;
  try {
    const list = await api.youtubeLanguages(channel);
    if (list.length > 0) languages.value = list;
  } catch {
    languagesAsked = false; // asked again with the next channel chosen
  }
  // A language remembered from before that YouTube does not list stays in the box, so it is not changed silently.
  if (form.language && !languages.value.some((language) => language.id === form.language)) languages.value = [{ id: form.language, name: form.language }, ...languages.value];
}, { immediate: true });

// --- What to upload -----------------------------------------------------------------

const kind = ref('clip');
/** The chosen video: { kind, name } with what is known about it. */
const picked = ref(null);
const clipText = ref(null); // the chosen clip's post.txt as saved, null when it has none
const postText = ref('');
const thumb = ref('');
const done = ref(null);
const postChanged = computed(() => picked.value?.kind === 'clip' && clipText.value !== null && postText.value !== clipText.value);
// Text typed into the title and description boxes that is not saved anywhere: it goes with the upload only.
const typedChanged = computed(() => {
  if (!picked.value || (picked.value.kind === 'clip' && clipText.value !== null)) return false;
  return form.title !== (picked.value.title ?? '') || form.description !== (picked.value.description ?? '');
});
/** Text that choosing another video would lose. */
const unsaved = computed(() => postChanged.value || typedChanged.value);
function putBack() {
  form.title = picked.value.title ?? '';
  form.description = picked.value.description ?? '';
}

/** What was chosen for the video before is not carried to the next one: each starts private, with no publish time. */
function startAfresh() {
  done.value = null;
  form.again = false;
  form.timed = false;
  form.publishLocal = '';
  form.privacy = 'private';
  form.madeForKids = false;
}
async function pickClip(clip) {
  if (unsaved.value || uploading.value) return;
  startAfresh();
  form.title = '';
  form.description = '';
  try {
    const whole = await api.clip(clip.name);
    clipText.value = whole.postText;
    postText.value = whole.postText ?? '';
    picked.value = { kind: 'clip', name: clip.name, label: clip.name, version: whole.version, url: api.clipUrl(clip.name, whole.version), tall: true, title: '', description: '' };
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
}
async function pickCompilation(compilation) {
  if (unsaved.value || uploading.value || !compilation.final) return;
  startAfresh();
  clipText.value = null;
  picked.value = {
    kind: 'compilation', name: compilation.id, label: compilation.name, version: compilation.final.version,
    url: api.finalUrl(compilation.id, compilation.final.version), tall: compilation.preset !== 'landscape',
    title: compilation.post.title, description: (compilation.description ?? '').trim(),
  };
  putBack();
  thumb.value = '';
  const svg = await thumbnailOf(compilation, drawing).catch(() => '');
  // Another video may have been chosen while the pictures were read.
  if (picked.value?.name === compilation.id) thumb.value = svg;
}

/** Open the video whose text was being typed when this page was left, with that text, unless what it was typed over has changed. */
async function putBackTyped() {
  const typed = left;
  left = null;
  if (!typed || picked.value) return;
  kind.value = typed.kind;
  if (typed.kind === 'clip') await pickClip({ name: typed.name });
  else await pickCompilation(compilations.value.find((one) => one.id === typed.name) ?? {});
  if (picked.value?.name !== typed.name || clipText.value !== typed.clipText) return;
  if (typed.clipText !== null) postText.value = typed.postText;
  else Object.assign(form, { title: typed.title, description: typed.description });
}

async function savePost() {
  try {
    await api.savePost(picked.value.name, postText.value);
    clipText.value = postText.value;
    error.value = '';
    return true;
  } catch (e) {
    error.value = e.message;
    return false;
  }
}

/** The title and description that will go to YouTube, as the server will read them. */
const text = computed(() => {
  if (!picked.value) return { title: '', description: '' };
  if (picked.value.kind === 'compilation' || clipText.value === null) return { title: form.title.trim(), description: form.description.trim() };
  const post = parsePostText(postText.value);
  return { title: post.title, description: [post.description, post.hashtags.join(' ')].filter(Boolean).join('\n\n') };
});
const bytes = (value) => new TextEncoder().encode(value).length;

// --- When and for whom ----------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const localStamp = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
const soonest = computed(() => localStamp(new Date(now.value + 10 * 60_000)));
const publishAt = computed(() => {
  if (!form.timed || !form.publishLocal) return null;
  const time = new Date(form.publishLocal);
  return Number.isNaN(time.getTime()) ? null : time;
});
watch(() => form.timed, (timed) => {
  // YouTube sets a publish time only on a private video.
  if (timed) form.privacy = 'private';
  if (timed && !form.publishLocal) {
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    tomorrow.setMinutes(0, 0, 0);
    form.publishLocal = localStamp(tomorrow);
  }
});
const when = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

const channelTitle = computed(() => info.value.channels.find((channel) => channel.id === form.channel)?.title ?? '');
const uploading = computed(() => jobs.list.some((job) => job.kind === 'upload' && isActive(job)));
const starting = ref(false);
const already = computed(() => (picked.value ? info.value.uploads.find((upload) => (
  upload.kind === picked.value.kind && upload.name === picked.value.name && upload.version === picked.value.version && upload.channelId === form.channel
)) : null));

/** Why Upload cannot be pressed yet, or ''. */
const problem = computed(() => {
  if (!picked.value) return 'Choose a video.';
  if (!form.channel) return 'Connect a channel first.';
  const { title, description } = text.value;
  if (!title) return picked.value.kind === 'compilation' ? 'This compilation has no title yet. Give it one on the Compilations page.' : 'The video needs a title: the first line of the text.';
  if (title.length > MAX_TITLE) return `The title is ${title.length} characters long. YouTube takes at most ${MAX_TITLE}.`;
  if (/[<>]/.test(title) || /[<>]/.test(description)) return 'YouTube does not accept < or > in a title or a description.';
  if (bytes(description) > MAX_DESCRIPTION_BYTES) return `The description is ${bytes(description)} bytes long. YouTube takes at most ${MAX_DESCRIPTION_BYTES}.`;
  if (form.timed && !publishAt.value) return 'Give the publish time.';
  if (publishAt.value && publishAt.value.getTime() < now.value + 5 * 60_000) return 'The publish time must be at least 5 minutes from now.';
  if (already.value && !form.again) return 'This video is already on that channel. Tick “Upload it again” for a second copy.';
  return '';
});

async function blobBase64(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function upload() {
  if (problem.value || starting.value || uploading.value) return;
  starting.value = true;
  done.value = null;
  error.value = '';
  let started = '';
  try {
    const video = picked.value;
    // The server uploads a clip with what its post.txt says, so an edit is saved first.
    if (postChanged.value && !(await savePost())) return;
    let thumbnail = null;
    if (video.kind === 'compilation' && form.thumbnail && thumb.value) {
      const { width, height } = THUMBNAIL_SIZE;
      thumbnail = await blobBase64(await cardPng(thumb.value, width, height, 'image/jpeg'));
    }
    const job = await api.youtubeUpload({
      kind: video.kind, name: video.name, channel: form.channel,
      privacy: form.timed ? 'private' : form.privacy,
      publishAt: publishAt.value ? publishAt.value.toISOString() : null,
      madeForKids: form.madeForKids,
      categoryId: form.categoryId || null,
      language: form.language || null,
      thumbnail,
      again: form.again,
      // A clip with a post.txt goes up with that file's text; anything else with what is in the boxes.
      ...(video.kind === 'compilation' || clipText.value === null ? { title: form.title, description: form.description } : {}),
    });
    starting.value = false;
    started = job.id;
    const result = await track(job);
    done.value = result;
    form.again = false;
    // The text stays in the boxes, so the same video can go to a second channel with it.
    await loadInfo();
  } catch (e) {
    // A stopped upload says so in Activity; what matters here is whether the video may be there.
    error.value = jobs.list.find((job) => job.id === started)?.note ?? e.message;
  } finally {
    starting.value = false;
  }
}

// --- What was uploaded ------------------------------------------------------------------

const states = reactive({});
const UPLOAD_STATES = { uploaded: 'arrived, YouTube is still preparing it', processed: 'ready on YouTube', rejected: 'turned down by YouTube', failed: 'YouTube could not prepare it', deleted: 'deleted on YouTube' };
async function check(upload) {
  states[upload.videoId] = 'asking YouTube…';
  try {
    const state = await api.youtubeCheck(upload.videoId);
    const reason = state.rejected ?? state.failed;
    const seen = state.publishAt && state.privacy === 'private' ? `private until ${when(state.publishAt)}` : state.privacy;
    states[upload.videoId] = `${UPLOAD_STATES[state.upload] ?? state.upload ?? 'unknown'}${reason ? ` (${reason})` : ''}${seen ? `, ${seen}` : ''}`;
  } catch (e) {
    states[upload.videoId] = e.message;
  }
}
const watchUrl = (id) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
const studioUrl = (id) => `https://studio.youtube.com/video/${encodeURIComponent(id)}/edit`;
// Taking an upload off this list (asked for on 2026-12-13). Asked in the page first; the video
// stays on YouTube, and the same file can then go up again without the warning.
const confirmingUpload = ref('');
const forgetError = ref('');
async function forgetUpload(videoId) {
  try {
    info.value.uploads = (await api.youtubeForgetUpload(videoId)).uploads;
    delete states[videoId];
    forgetError.value = '';
  } catch (e) {
    forgetError.value = e.message;
  }
  confirmingUpload.value = '';
}
const uploadedOnce = (kindOf, name) => info.value.uploads.some((upload) => upload.kind === kindOf && upload.name === name);
</script>

<template>
  <div class="stack">
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <section v-if="loaded && !info.configured" class="panel">
      <h2><Icon name="alert" /> Set up once: your own Google project</h2>
      <p class="hint first">
        YouTube takes uploads from a tool only through a Google Cloud project of your own. It is free and takes about ten
        minutes. The steps, one by one, are in <code>docs/youtube-upload.md</code>; in short:
      </p>
      <ol class="steps">
        <li>In Google Cloud, make a project and switch on <strong>YouTube Data API v3</strong>.</li>
        <li>Set up the sign-in screen as <strong>External</strong>, then press <strong>Publish app</strong>. Left in “Testing”, Google ends every sign-in after 7 days.</li>
        <li>
          Create an OAuth client of the type <strong>Web application</strong> with this redirect address:
          <span class="row middle address"><code>{{ info.redirect }}</code><button class="small fixed" @click="copyRedirect"><Icon name="copy" /> {{ copiedRedirect ? 'Copied' : 'Copy' }}</button></span>
        </li>
        <li>Put its id and secret in the file <code>.env</code> as <code>YOUTUBE_CLIENT_ID=</code> and <code>YOUTUBE_CLIENT_SECRET=</code>, and start the dashboard again.</li>
      </ol>
    </section>

    <section v-if="info.configured" class="panel">
      <h2><Icon name="youtube" /> Your channels</h2>
      <p class="hint first">
        A channel is connected by signing in on Google's own page, once on each computer. Google's page asks for two things: to
        upload videos, and to view the YouTube account. The tool uses the second only to read the channel's name, YouTube's
        lists of categories and languages, and how an uploaded video stands. The sign-in is kept on this computer only.
      </p>
      <ul v-if="info.channels.length" class="channels">
        <li v-for="channel in info.channels" :key="channel.id">
          <div class="row middle">
            <strong class="fixed">{{ channel.title }}</strong>
            <span class="muted">{{ channel.handle }}</span>
            <span class="muted fixed">connected {{ when(channel.connectedAt) }}</span>
            <button v-if="confirmingChannel !== channel.id" class="small fixed" @click="confirmingChannel = channel.id"><Icon name="cross" /> Disconnect</button>
          </div>
          <div v-if="confirmingChannel === channel.id" class="confirm" role="alertdialog" :aria-label="`Disconnect ${channel.title}?`">
            <span>
              Disconnect {{ channel.title }} on this computer? Its videos on YouTube stay. To take the permission away at
              Google too, remove the app under “Third-party access” in your Google account.
            </span>
            <button class="small danger" @click="disconnect(channel.id)">Disconnect</button>
            <button class="small" @click="confirmingChannel = ''">Keep</button>
          </div>
        </li>
      </ul>
      <p v-else-if="loaded" class="empty">No channel is connected on this computer yet.</p>
      <div class="row middle actions">
        <a class="button fixed" :href="api.youtubeConnectUrl" target="_blank" rel="noopener"><Icon name="plus" /> Connect a channel</a>
        <span class="muted">Google's page opens in a new tab and shows a warning that the app is not verified: it is your own. Choose “Advanced”, then go on.</span>
      </div>
    </section>

    <section v-if="info.configured" class="panel">
      <h2><Icon name="film" /> The video</h2>
      <div class="row middle">
        <div class="choices fixed" role="group" aria-label="What to upload">
          <button :aria-pressed="kind === 'clip'" @click="kind = 'clip'">Clips</button>
          <button :aria-pressed="kind === 'compilation'" @click="kind = 'compilation'">Compilations</button>
        </div>
        <span class="muted">A vertical video of up to 3 minutes becomes a Short on YouTube by itself.</span>
      </div>
      <p v-if="postChanged" class="notice">Save the text of {{ picked.label }} below, or put it back, before choosing another video.</p>
      <p v-else-if="typedChanged" class="notice">You changed the text of {{ picked.label }} below. Upload it, or press “Put back”, before choosing another video: the change is kept nowhere else.</p>
      <ul v-if="kind === 'clip'" class="videos">
        <li v-for="clip in clips" :key="clip.name">
          <button class="pick" :class="{ current: picked?.kind === 'clip' && picked.name === clip.name }" :disabled="unsaved || uploading" @click="pickClip(clip)">
            <strong>{{ clip.name }}</strong>
            <span class="muted numbers">{{ clip.seconds ? `${Math.round(clip.seconds)} s` : '' }}</span>
            <span v-if="uploadedOnce('clip', clip.name)" class="chip good">uploaded</span>
          </button>
        </li>
        <li v-if="loaded && clips.length === 0" class="empty">No finished clips yet.</li>
      </ul>
      <ul v-else class="videos">
        <li v-for="compilation in compilations" :key="compilation.id">
          <button class="pick" :class="{ current: picked?.kind === 'compilation' && picked.name === compilation.id }" :disabled="unsaved || uploading || !compilation.final" @click="pickCompilation(compilation)">
            <strong>{{ compilation.name }}</strong>
            <span v-if="!compilation.final" class="muted">not generated yet</span>
            <span v-if="uploadedOnce('compilation', compilation.id)" class="chip good">uploaded</span>
          </button>
        </li>
        <li v-if="loaded && compilations.length === 0" class="empty">No compilations yet.</li>
      </ul>
    </section>

    <section v-if="info.configured && picked" class="panel">
      <h2><Icon name="up" /> {{ picked.label }}</h2>
      <div class="upload">
        <div>
          <video :key="picked.url" :src="picked.url" controls playsinline :class="{ tall: picked.tall }" />
          <template v-if="picked.kind === 'compilation'">
            <div v-if="thumb" class="thumb" :style="{ aspectRatio: `${THUMBNAIL_SIZE.width} / ${THUMBNAIL_SIZE.height}` }" v-html="thumb" />
            <label v-if="thumb" class="tick"><input v-model="form.thumbnail" type="checkbox" /> Set this picture as the thumbnail</label>
            <p v-if="thumb" class="hint">YouTube takes a thumbnail only from a channel verified by phone. If it is refused, the video is still uploaded.</p>
            <p v-else class="hint">No thumbnail goes with it: this compilation has no card, so there is no match to draw.</p>
          </template>
        </div>

        <div class="stack">
          <div v-if="picked.kind === 'clip' && clipText !== null">
            <label for="up-post">The clip's text: the first line is the title, the rest the description</label>
            <textarea id="up-post" v-model="postText" rows="7" />
            <div class="row middle actions">
              <span class="muted">This is the clip's <code>post.txt</code>, the same text as on the clip's own page.</span>
              <button class="fixed small" :disabled="!postChanged" @click="postText = clipText">Put back</button>
              <button class="fixed small" :class="{ primary: postChanged }" :disabled="!postChanged" @click="savePost">Save</button>
            </div>
          </div>
          <div v-else-if="picked.kind === 'clip'">
            <label for="up-title">Title</label>
            <input id="up-title" v-model="form.title" type="text" autocomplete="off" />
            <label for="up-description" class="gap">Description</label>
            <textarea id="up-description" v-model="form.description" rows="4" />
            <p class="hint">This clip was made without a title, so it has no text of its own. What you type here goes to YouTube only.</p>
          </div>
          <div v-else>
            <label for="up-ctitle">Title</label>
            <input id="up-ctitle" v-model="form.title" type="text" autocomplete="off" />
            <label for="up-cdescription" class="gap">Description</label>
            <textarea id="up-cdescription" v-model="form.description" rows="10" />
            <div class="row middle actions">
              <span class="muted">
                They start as the compilation's own. What you change here goes to YouTube with this upload only: the
                compilation keeps its text, and the tags come from the Compilations page.
              </span>
              <button class="fixed small" :disabled="!typedChanged" @click="putBack">Put back</button>
            </div>
          </div>
          <p class="hint" :class="{ over: text.title.length > MAX_TITLE || bytes(text.description) > MAX_DESCRIPTION_BYTES }">
            Title {{ text.title.length }} of {{ MAX_TITLE }} characters, description {{ bytes(text.description) }} of {{ MAX_DESCRIPTION_BYTES }} bytes.
          </p>

          <div class="row">
            <div>
              <label for="up-channel">Channel</label>
              <select id="up-channel" v-model="form.channel">
                <option v-for="channel in info.channels" :key="channel.id" :value="channel.id">{{ channel.title }}</option>
              </select>
            </div>
            <div>
              <label for="up-privacy">Who can see it</label>
              <select id="up-privacy" v-model="form.privacy" :disabled="form.timed">
                <option value="private">Private: only you</option>
                <option value="unlisted">Unlisted: anyone with the link</option>
                <option value="public">Public</option>
              </select>
            </div>
            <div v-if="categories.length">
              <label for="up-category">Category</label>
              <select id="up-category" v-model="form.categoryId">
                <option value="">YouTube's own choice</option>
                <option v-for="category in categories" :key="category.id" :value="category.id">{{ category.title }}</option>
              </select>
            </div>
            <div>
              <label for="up-language">Language of the video</label>
              <select id="up-language" v-model="form.language">
                <option value="">Not set</option>
                <option v-for="language in languages" :key="language.id" :value="language.id">{{ language.name }}</option>
              </select>
            </div>
          </div>

          <div>
            <label class="tick"><input v-model="form.timed" type="checkbox" /> Go public by itself at a time I set</label>
            <div v-if="form.timed" class="row middle">
              <input v-model="form.publishLocal" class="fixed" type="datetime-local" :min="soonest" aria-label="Publish time" />
              <span class="muted">In this computer's time. The video is uploaded as private and YouTube makes it public then.</span>
            </div>
          </div>
          <label class="tick"><input v-model="form.madeForKids" type="checkbox" /> This video is made for children</label>
          <p class="hint">YouTube asks this of every video. Left unticked, the video is declared as not made for children.</p>

          <div v-if="already" class="notice">
            This video is already on {{ already.channelTitle }}, uploaded {{ when(already.uploadedAt) }}.
            <label class="tick"><input v-model="form.again" type="checkbox" /> Upload it again, as a second copy</label>
          </div>

          <div class="row middle actions">
            <span class="muted" role="status">{{ uploading ? 'An upload is on its way: see Activity. It can be stopped there.' : problem }}</span>
            <button class="primary fixed" :disabled="Boolean(problem) || starting || uploading" @click="upload">
              <Icon name="up" /> {{ starting ? 'Starting…' : `Upload to ${channelTitle || 'YouTube'}: ${form.timed ? 'private until the time set' : form.privacy}` }}
            </button>
          </div>

          <div v-if="done" class="result" role="status">
            <p><Icon name="check" /> <strong>{{ done.title }}</strong> is on {{ done.channelTitle }}: {{ done.publishAt ? `private until ${when(done.publishAt)}` : done.privacy }}.</p>
            <p v-if="done.thumbnail === 'refused'" class="warned">The thumbnail was not taken: {{ done.thumbnailError }}</p>
            <p>
              <a :href="watchUrl(done.videoId)" target="_blank" rel="noopener">Open on YouTube</a> ·
              <a :href="studioUrl(done.videoId)" target="_blank" rel="noopener">Open in YouTube Studio</a>
            </p>
            <p class="hint">YouTube goes on preparing and checking a video after it arrives. “Check” in the list below asks how it stands.</p>
          </div>
        </div>
      </div>
    </section>

    <section v-if="info.uploads.length" class="panel">
      <h2><Icon name="check" /> Uploaded from this computer</h2>
      <ul class="channels">
        <li v-for="one in info.uploads" :key="one.videoId">
          <div class="row middle">
            <a :href="watchUrl(one.videoId)" target="_blank" rel="noopener">{{ one.title }}</a>
            <span class="muted fixed">{{ one.channelTitle }} · {{ when(one.uploadedAt) }}</span>
            <span class="chip fixed">{{ one.publishAt ? `public from ${when(one.publishAt)}` : one.privacy }}</span>
            <span v-if="one.thumbnail === 'refused'" class="chip warn fixed">no thumbnail</span>
            <a class="fixed" :href="studioUrl(one.videoId)" target="_blank" rel="noopener">Studio</a>
            <button v-if="info.configured" class="small fixed" @click="check(one)"><Icon name="refresh" /> Check</button>
            <button v-if="confirmingUpload !== one.videoId" class="small fixed" @click="confirmingUpload = one.videoId"><Icon name="cross" /> Remove</button>
          </div>
          <div v-if="confirmingUpload === one.videoId" class="confirm" role="alertdialog" :aria-label="`Remove ${one.title} from this list?`">
            <span>
              Take “{{ one.title }}” off this list? The video stays on YouTube; to delete it there, use Studio. Once it is off
              the list, the same file can be uploaded again without the warning.
            </span>
            <button class="small danger" @click="forgetUpload(one.videoId)">Remove</button>
            <button class="small" @click="confirmingUpload = ''">Keep</button>
          </div>
          <p v-if="states[one.videoId]" class="hint">On YouTube now: {{ states[one.videoId] }}</p>
        </li>
      </ul>
      <p v-if="forgetError" class="error">{{ forgetError }}</p>
      <p class="hint">What is shown here is what was sent. A video changed or deleted later on YouTube is not updated here until you press Check. Remove takes a video off this list only.</p>
    </section>
  </div>
</template>

<style scoped>
.steps { margin: 8px 0 0; padding-left: 22px; font-size: 14px; }
.steps li + li { margin-top: 6px; }
.address { margin-top: 4px; gap: 8px; }
.address code { overflow-wrap: anywhere; }
.channels { list-style: none; margin: 10px 0 0; padding: 0; }
.channels li { padding: 8px 0; border-top: 1px solid var(--line); }
.channels li:first-child { border-top: 0; }
.actions { margin-top: 10px; }
/* A link that is a button: connecting opens Google's page in a tab of its own. */
a.button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 6px 14px;
  border-radius: var(--radius); background: var(--accent); color: var(--accent-text); font-weight: 650; text-decoration: none;
}
a.button:hover { background: var(--accent-hover); color: var(--accent-text); }
.videos { list-style: none; margin: 10px 0 0; padding: 0; max-height: 260px; overflow: auto; border: 1px solid var(--line); border-radius: var(--radius); }
.videos li + li { border-top: 1px solid var(--line); }
.pick {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 6px 10px;
  border: 0; border-radius: 0; background: transparent; text-align: left;
}
.pick strong { font-weight: 550; overflow-wrap: anywhere; flex: 1 1 auto; }
.pick.current { background: var(--accent-tint); }
.upload { display: grid; grid-template-columns: minmax(220px, 340px) minmax(0, 1fr); gap: var(--gap); align-items: start; margin-top: 10px; }
/* The stage of a player is black, whatever the palette. */
video { width: 100%; background: black; border-radius: var(--radius); display: block; }
video.tall { max-width: 260px; aspect-ratio: 9 / 16; margin: 0 auto; }
.thumb { margin-top: 10px; border-radius: var(--radius); overflow: hidden; }
.thumb :deep(svg) { display: block; width: 100%; height: 100%; }
.tick { display: flex; align-items: center; gap: 8px; margin: 8px 0 0; font-weight: 400; }
.tick input { width: auto; }
.gap { margin-top: 10px; }
.shown { margin: 0; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--radius); font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }
.over { color: var(--bad); }
.result { border: 1px solid var(--good); border-radius: var(--radius); padding: 10px 12px; background: var(--good-bg); }
.result p { margin: 0 0 4px; }
.warned { color: var(--warn); }
@media (max-width: 800px) { .upload { grid-template-columns: 1fr; } }
</style>
