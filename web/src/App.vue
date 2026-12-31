<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { api } from './api.js';
import ClipView from './components/ClipView.vue';
import Icon from './components/Icon.vue';
import NewClip from './components/NewClip.vue';
import TrashButton from './components/TrashButton.vue';
import CardMaker from './pages/CardMaker.vue';
import Combiner from './pages/Combiner.vue';
import CompilationBuilder from './pages/CompilationBuilder.vue';
import Download from './pages/Download.vue';
import MatchDay from './pages/MatchDay.vue';
import MyData from './pages/MyData.vue';
import Sources from './pages/Sources.vue';
import Teams from './pages/Teams.vue';
import Upload from './pages/Upload.vue';
import { clock, fileSize } from './format.js';
import { drafts } from './drafts.js';
import { describe, isActive, jobs, refresh as refreshJobs, visibleJobs } from './jobs.js';
import { liveCount, stopWatchingLive, watchLive } from './live.js';
import { stopWatchingPlannedCards, watchPlannedCards } from './plannedCards.js';
import { stopWatchingSync, sync, syncNeedsALook, watchSync } from './sync.js';

const videos = ref([]);
const clips = ref([]);
const parts = ref([]);
const briefs = ref([]);
const error = ref('');
const loaded = ref(false);

// Which page is open. Kept in the address after #, so a reload stays on it.
const PAGES = [
  { id: 'clips', name: 'Clips', icon: 'scissors' },
  { id: 'cards', name: 'Cards', icon: 'card', title: 'Match cards', about: 'Still cards shown between reaction clips: a goal, a red card, a VAR reaction, a penalty won, the final score. Saved per match, and used on the Compilations page.' },
  { id: 'combine', name: 'Combine', icon: 'split', title: 'Combine two videos', about: 'Put a reaction and the thing reacted to side by side, line them up by eye, and make one video of the two to use in a compilation.' },
  { id: 'compilations', name: 'Compilations', icon: 'layers', title: 'Compilations', about: 'Put videos and cards in order and make one video out of them, with credits and a description file.' },
  { id: 'download', name: 'Download', icon: 'download', title: 'Download', about: 'Bring part of a YouTube video, a whole one, every streamer\'s clip of a goal, marked by hand in a recording or a finished stream, or the moments a finished stream\'s chat exploded into your videos, from a channel that has agreed.' },
  { id: 'upload', name: 'Upload', icon: 'up', title: 'Upload to YouTube', about: 'Send a finished clip or a generated compilation to one of your own YouTube channels: private, unlisted or public, or private until a time you set.' },
  { id: 'sources', name: 'Sources', icon: 'link', title: 'Sources', about: 'The channels that have agreed to let you use their videos.' },
  { id: 'match-day', name: 'Match day', icon: 'video', title: 'Match day', about: 'Plan a match: its streams are found, recorded from five minutes before kick-off, and stopped when you say it has ended.' },
  { id: 'teams', name: 'Teams', icon: 'star', title: 'Teams', about: 'The teams whose matches you record and each one\'s streamers, both in order of importance.' },
  { id: 'data', name: 'My data', icon: 'box', title: 'My data', about: 'Your channels, teams, clubs, logos, sounds and briefs, kept the same on every computer through your private GitHub repository.' },
];
const isPage = (id) => PAGES.some((known) => known.id === id);
const page = ref(isPage(location.hash.slice(1)) ? location.hash.slice(1) : 'clips');
const current = computed(() => PAGES.find((known) => known.id === page.value));
function go(id) {
  page.value = id;
  location.hash = id;
}
// Follow the address when it changes without a reload: a link, or Back and Forward.
const onHash = () => {
  if (isPage(location.hash.slice(1))) page.value = location.hash.slice(1);
};
window.addEventListener('hashchange', onHash);

// What the main area shows: a video to cut from, or a finished clip.
const view = ref({ kind: 'none' });

// The browser tab says where you are.
watch([page, view], () => {
  const where = page.value === 'clips' ? view.value.name ?? 'Clips' : current.value.name;
  document.title = `${where} · WLC Clipper`;
}, { immediate: true });

async function refresh() {
  try {
    [videos.value, clips.value, briefs.value, parts.value] = await Promise.all([api.videos(), api.clips(), api.briefs(), api.parts()]);
    // A ticked box whose file is gone is unticked.
    for (const kind of Object.keys(LISTS)) picked[kind] = picked[kind].filter((name) => LISTS[kind].all().some((one) => one.name === name));
    error.value = '';
  } catch (e) {
    error.value = e.message;
  }
  loaded.value = true;
}

// Deleting asks once, in place, because it cannot be undone. Escape takes the question away.
const confirming = ref('');
const onKey = (event) => {
  if (event.key === 'Escape') confirming.value = '';
};
window.addEventListener('keydown', onKey);
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('hashchange', onHash);
  stopWatchingLive();
  stopWatchingPlannedCards();
  stopWatchingSync();
});

const firstVideo = () => (videos.value.length > 0 ? { kind: 'video', name: videos.value[0].name } : { kind: 'none' });

async function deleteClip(name) {
  try {
    await api.deleteClip(name);
    confirming.value = '';
    // If the deleted clip was on screen, go back to a source video.
    if (view.value.kind === 'clip' && view.value.name === name) view.value = firstVideo();
    await refresh();
  } catch (e) {
    confirming.value = '';
    error.value = e.message;
  }
}

async function deleteVideo(name) {
  try {
    await api.deleteVideo(name);
    confirming.value = '';
    await refresh();
    // If the deleted video was on screen, show another one.
    if (view.value.kind === 'video' && view.value.name === name) view.value = firstVideo();
  } catch (e) {
    confirming.value = '';
    error.value = e.message;
  }
}
// How many clips were cut from a video: they lose the ability to be rendered again when it goes.
const clipsFrom = (name) => clips.value.filter((clip) => clip.source === name).length;

async function deletePart(name) {
  try {
    await api.deletePart(name);
    confirming.value = '';
    if (view.value.kind === 'part' && view.value.name === name) view.value = firstVideo();
    await refresh();
  } catch (e) {
    confirming.value = '';
    error.value = e.message;
  }
}

// Several at once (asked for on 2026-11-27): tick the boxes, then one question for all of them.
// Each one is still deleted by its own call, one after another, so every safeguard of a single
// delete holds for each: the server checks the name and refuses while a job is running.
const LISTS = {
  video: { all: () => videos.value, remove: (name) => api.deleteVideo(name), one: 'video', many: 'videos' },
  clip: { all: () => clips.value, remove: (name) => api.deleteClip(name), one: 'clip', many: 'clips' },
  part: { all: () => parts.value, remove: (name) => api.deletePart(name), one: 'part', many: 'parts' },
};
const picked = reactive({ video: [], clip: [], part: [] });
const deleting = ref(false);
const allPicked = (kind) => LISTS[kind].all().length > 0 && picked[kind].length === LISTS[kind].all().length;
function pickAll(kind, on) {
  picked[kind] = on ? LISTS[kind].all().map((one) => one.name) : [];
  if (!on && confirming.value === `bulk:${kind}`) confirming.value = '';
}
const countOf = (kind) => `${picked[kind].length} ${picked[kind].length === 1 ? LISTS[kind].one : LISTS[kind].many}`;
// How many clips were cut from the ticked videos, each clip once.
const clipsFromPicked = () => clips.value.filter((clip) => picked.video.includes(clip.source)).length;

async function deletePicked(kind) {
  const names = [...picked[kind]];
  let done = 0;
  deleting.value = true;
  try {
    for (const name of names) {
      await LISTS[kind].remove(name);
      done += 1;
      picked[kind] = picked[kind].filter((other) => other !== name);
    }
  } catch (e) {
    // The rest stay ticked, so the same button finishes the job once whatever stopped it is over.
    error.value = done > 0 ? `${done} of ${names.length} were deleted, then it stopped: ${e.message}` : e.message;
  }
  deleting.value = false;
  confirming.value = '';
  const failed = error.value;
  await refresh();
  if (failed) error.value = failed;
  // If the one on screen was among them, show another.
  if (view.value.kind === kind && !LISTS[kind].all().some((one) => one.name === view.value.name)) view.value = firstVideo();
}

// A part opened on the cutting screen: it is put among the videos (the same file, not a copy) first.
const openingPart = ref(false);
async function cutFromPart(name) {
  openingPart.value = true;
  try {
    const { video } = await api.partToVideo(name);
    await openVideo(video);
  } catch (e) {
    error.value = e.message;
  } finally {
    openingPart.value = false;
  }
}

// A video just downloaded, opened on the Clips page to cut.
async function openVideo(name) {
  go('clips');
  await refresh();
  view.value = { kind: 'video', name };
}

async function openClip(name) {
  await refresh();
  view.value = { kind: 'clip', name };
}

// A job that finishes may have made or changed a clip, so the lists are read again.
// The time of the newest finish, not how many have finished: the server remembers the last 50 jobs,
// so after a busy evening that count stands still and new clips would no longer appear here.
watch(() => jobs.list.reduce((newest, job) => Math.max(newest, job.finishedAt ?? 0), 0), refresh);

// Stopping a job that is waiting or running. The list is read again at once, so the result shows.
const stopping = ref([]);
async function stopJob(job) {
  stopping.value.push(job.id);
  try {
    await api.stopJob(job.id);
  } catch {
    // It finished by itself in the meantime; the list will say so.
  }
  await refreshJobs();
  stopping.value = stopping.value.filter((id) => id !== job.id);
}

// Where a finished job's notice leads.
function openJob(job) {
  jobs.dismissed.push(job.id);
  if (job.kind === 'compile' || job.kind === 'combine') {
    const where = job.kind === 'compile' ? 'compilations' : 'combine';
    if (job.about) drafts[where].wanted.value = job.about;
    return go(where);
  }
  if (job.kind === 'titles') return go('compilations');
  if (job.kind === 'upload') return go('upload');
  if (job.kind === 'match-video') return go('match-day');
  if (job.kind === 'pictures' || job.kind === 'channel') return go('sources');
  if (job.kind === 'fetch') return openVideo(job.result.name);
  if (job.kind === 'mark-clip') return openVideo(job.result.name);
  if (job.kind === 'mark-window' || job.kind === 'mark-find') return go('download');
  if (job.kind === 'chat-clips') {
    const first = job.result.clips.find((clip) => clip.name);
    return first ? openVideo(first.name) : go('download');
  }
  go('clips');
  // Their label is the video they were about.
  if (['suggest', 'chat', 'chat-check', 'hook', 'transcript'].includes(job.kind)) view.value = { kind: 'video', name: job.label };
  else if (job.kind === 'part') view.value = { kind: 'part', name: job.result.name };
  else openClip(job.kind === 'cut' ? job.result.clip : job.label);
}

onMounted(async () => {
  refreshJobs();
  watchLive();
  watchPlannedCards();
  watchSync();
  await refresh();
  // Something may have been opened while the lists were read.
  if (view.value.kind === 'none') view.value = firstVideo();
});
</script>

<template>
  <div class="layout">
    <aside>
      <div class="brand">
        <span class="logo" aria-hidden="true"><Icon name="scissors" /></span>
        <h1>WLC Clipper</h1>
      </div>

      <nav aria-label="Pages">
        <button
          v-for="p in PAGES" :key="p.id" :class="{ current: page === p.id }"
          :aria-current="page === p.id ? 'page' : undefined" @click="go(p.id)"
        >
          <Icon :name="p.icon" /> {{ p.name }}
          <!-- How many of the channels are live right now, on whichever page you are. -->
          <span v-if="p.id === 'sources' && liveCount() > 0" class="chip bad on-air">{{ liveCount() }} live</span>
          <!-- Syncing needs a look: it is failing, or two PCs changed the same thing. -->
          <!-- Something changed there is not saved yet. It stays until it is saved or the tab is closed. -->
          <span v-if="page !== p.id && drafts[p.id]?.waiting()" class="chip warn on-air">not saved</span>
          <span v-if="p.id === 'data' && syncNeedsALook()" class="chip warn on-air">check sync</span>
          <span v-else-if="p.id === 'data' && sync.connected && sync.state === 'offline'" class="chip on-air">offline</span>
        </button>
      </nav>

      <!-- Work going on, and work just finished. It is here on every page. -->
      <section v-if="visibleJobs().length > 0" class="activity" aria-live="polite">
        <h3>Activity</h3>
        <ul>
          <li v-for="job in visibleJobs()" :key="job.id" :class="job.status">
            <span v-if="isActive(job)" class="spinner" aria-hidden="true" />
            <Icon v-else :name="job.status === 'done' ? 'check' : job.status === 'stopped' ? 'stop' : 'alert'" />
            <span class="text">{{ describe(job) }}</span>
            <!-- Work that is waiting or running can be stopped. Nothing finished is lost by it. -->
            <span v-if="isActive(job)" class="buttons">
              <button class="small" :disabled="stopping.includes(job.id)" :aria-label="`Stop: ${describe(job)}`" @click="stopJob(job)">
                <Icon name="stop" /> {{ stopping.includes(job.id) ? 'Stopping…' : 'Stop' }}
              </button>
            </span>
            <span v-else class="buttons">
              <button v-if="job.status === 'done'" class="small primary" @click="openJob(job)">
                {{ ['suggest', 'chat', 'chat-check', 'hook'].includes(job.kind) ? 'Show' : 'Open' }}
              </button>
              <button class="small" @click="jobs.dismissed.push(job.id)">Close</button>
            </span>
          </li>
        </ul>
      </section>

      <div v-if="page === 'clips'" class="lists">
        <section>
          <h3>Videos <span class="count">{{ videos.length }}</span></h3>
          <p v-if="loaded && videos.length === 0" class="empty">
            No videos yet. Put files in the <code>in</code> folder and reload, or download one on the Download page.
          </p>
          <div v-if="videos.length > 0" class="bulk">
            <label class="check"><input type="checkbox" :checked="allPicked('video')" @change="pickAll('video', $event.target.checked)" /> All</label>
            <button v-if="picked.video.length > 0" class="small danger" :disabled="deleting" @click="confirming = 'bulk:video'">Delete {{ countOf('video') }}</button>
          </div>
          <div v-if="confirming === 'bulk:video' && picked.video.length > 0" class="confirm" role="alertdialog" :aria-label="`Delete ${countOf('video')}?`">
            <span>
              Delete the {{ countOf('video') }} you ticked? This cannot be undone.
              <template v-if="clipsFromPicked() > 0">
                {{ clipsFromPicked() === 1 ? '1 clip was cut from them. It stays' : `${clipsFromPicked()} clips were cut from them. They stay` }},
                but can no longer be rendered again or have caption words fixed.
              </template>
            </span>
            <button class="small danger" :disabled="deleting" @click="deletePicked('video')">{{ deleting ? 'Deleting…' : 'Delete' }}</button>
            <button class="small" :disabled="deleting" @click="confirming = ''">Cancel</button>
          </div>
          <div v-for="video in videos" :key="video.name" class="item-row">
            <input v-model="picked.video" type="checkbox" class="pick" :value="video.name" :aria-label="`Tick ${video.name}`" />
            <button
              class="item" :class="{ current: view.kind === 'video' && view.name === video.name }"
              :aria-current="view.kind === 'video' && view.name === video.name ? 'true' : undefined"
              @click="view = { kind: 'video', name: video.name }"
            >
              <span class="name">{{ video.name }}</span>
              <span class="detail">{{ fileSize(video.size) }}</span>
            </button>
            <TrashButton v-if="confirming !== `video:${video.name}`" :label="`Delete ${video.name}`" @click="confirming = `video:${video.name}`" />
            <div v-else class="confirm" role="alertdialog" :aria-label="`Delete ${video.name}?`">
              <span>
                Delete {{ video.name }} from your videos? This cannot be undone.
                <template v-if="clipsFrom(video.name) > 0">
                  {{ clipsFrom(video.name) === 1 ? '1 clip was cut from it. It stays' : `${clipsFrom(video.name)} clips were cut from it. They stay` }},
                  but can no longer be rendered again or have caption words fixed.
                </template>
              </span>
              <button class="small danger" @click="deleteVideo(video.name)">Delete</button>
              <button class="small" @click="confirming = ''">Cancel</button>
            </div>
          </div>
        </section>

        <section>
          <h3>Clips <span class="count">{{ clips.length }}</span></h3>
          <p v-if="loaded && clips.length === 0" class="empty">Clips you cut appear here.</p>
          <div v-if="clips.length > 0" class="bulk">
            <label class="check"><input type="checkbox" :checked="allPicked('clip')" @change="pickAll('clip', $event.target.checked)" /> All</label>
            <button v-if="picked.clip.length > 0" class="small danger" :disabled="deleting" @click="confirming = 'bulk:clip'">Delete {{ countOf('clip') }}</button>
          </div>
          <div v-if="confirming === 'bulk:clip' && picked.clip.length > 0" class="confirm" role="alertdialog" :aria-label="`Delete ${countOf('clip')}?`">
            <span>
              Delete the {{ countOf('clip') }} you ticked? This cannot be undone. Each clip goes with its files.
            </span>
            <button class="small danger" :disabled="deleting" @click="deletePicked('clip')">{{ deleting ? 'Deleting…' : 'Delete' }}</button>
            <button class="small" :disabled="deleting" @click="confirming = ''">Cancel</button>
          </div>
          <div v-for="clip in clips" :key="clip.name" class="item-row">
            <input v-model="picked.clip" type="checkbox" class="pick" :value="clip.name" :aria-label="`Tick ${clip.name}`" />
            <button
              class="item" :class="{ current: view.kind === 'clip' && view.name === clip.name }"
              :aria-current="view.kind === 'clip' && view.name === clip.name ? 'true' : undefined"
              @click="view = { kind: 'clip', name: clip.name }"
            >
              <span class="name">{{ clip.name }}</span>
              <span class="detail">{{ clip.source }} · {{ clock(clip.start) }}–{{ clock(clip.end) }}</span>
              <span v-if="clip.failedChecks > 0" class="chip bad">{{ clip.failedChecks }} failed</span>
            </button>
            <TrashButton v-if="confirming !== clip.name" :label="`Delete ${clip.name}`" @click="confirming = clip.name" />
            <div v-else class="confirm" role="alertdialog" :aria-label="`Delete ${clip.name}?`">
              <span>Delete {{ clip.name }} and its files? This cannot be undone.</span>
              <button class="small danger" @click="deleteClip(clip.name)">Delete</button>
              <button class="small" @click="confirming = ''">Cancel</button>
            </div>
          </div>
        </section>

        <section>
          <h3>Parts <span class="count">{{ parts.length }}</span></h3>
          <p v-if="loaded && parts.length === 0" class="empty">Parts saved as they are, at the original size, appear here.</p>
          <div v-if="parts.length > 0" class="bulk">
            <label class="check"><input type="checkbox" :checked="allPicked('part')" @change="pickAll('part', $event.target.checked)" /> All</label>
            <button v-if="picked.part.length > 0" class="small danger" :disabled="deleting" @click="confirming = 'bulk:part'">Delete {{ countOf('part') }}</button>
          </div>
          <div v-if="confirming === 'bulk:part' && picked.part.length > 0" class="confirm" role="alertdialog" :aria-label="`Delete ${countOf('part')}?`">
            <span>
              Delete the {{ countOf('part') }} you ticked? This cannot be undone.
            </span>
            <button class="small danger" :disabled="deleting" @click="deletePicked('part')">{{ deleting ? 'Deleting…' : 'Delete' }}</button>
            <button class="small" :disabled="deleting" @click="confirming = ''">Cancel</button>
          </div>
          <div v-for="part in parts" :key="part.name" class="item-row">
            <input v-model="picked.part" type="checkbox" class="pick" :value="part.name" :aria-label="`Tick ${part.name}`" />
            <button
              class="item" :class="{ current: view.kind === 'part' && view.name === part.name }"
              :aria-current="view.kind === 'part' && view.name === part.name ? 'true' : undefined"
              @click="view = { kind: 'part', name: part.name }"
            >
              <span class="name">{{ part.name }}</span>
              <span class="detail">{{ fileSize(part.size) }}</span>
            </button>
            <TrashButton v-if="confirming !== `part:${part.name}`" :label="`Delete ${part.name}`" @click="confirming = `part:${part.name}`" />
            <div v-else class="confirm" role="alertdialog" :aria-label="`Delete ${part.name}?`">
              <span>Delete {{ part.name }}? This cannot be undone.</span>
              <button class="small danger" @click="deletePart(part.name)">Delete</button>
              <button class="small" @click="confirming = ''">Cancel</button>
            </div>
          </div>
        </section>
      </div>

    </aside>

    <main :class="page">
      <header v-if="current.title" class="page-head">
        <h1>{{ current.title }}</h1>
        <p>{{ current.about }}</p>
      </header>

      <CardMaker v-if="page === 'cards'" />
      <Combiner v-else-if="page === 'combine'" />
      <CompilationBuilder v-else-if="page === 'compilations'" />
      <Download v-else-if="page === 'download'" @open="openVideo" />
      <Upload v-else-if="page === 'upload'" />
      <Sources v-else-if="page === 'sources'" />
      <MatchDay v-else-if="page === 'match-day'" />
      <Teams v-else-if="page === 'teams'" />
      <MyData v-else-if="page === 'data'" />
      <template v-else>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <NewClip v-if="view.kind === 'video'" :key="view.name" :video="view.name" :briefs="briefs" />
        <ClipView v-else-if="view.kind === 'clip'" :key="view.name" :name="view.name" @changed="refresh" />
        <section v-else-if="view.kind === 'part'" :key="view.name" class="part">
          <header class="page-head">
            <h1>{{ view.name }}</h1>
            <p>A part saved as it is, at the original size. The file is in the <code>parts</code> folder.</p>
          </header>
          <div class="panel">
            <video :src="api.partUrl(view.name)" controls playsinline />
            <p class="row middle part-actions">
              <button class="fixed primary" :disabled="openingPart" @click="cutFromPart(view.name)">
                <Icon name="scissors" /> Cut clips from this part
              </button>
              <a class="fixed" :href="api.partUrl(view.name)" :download="view.name">Download this part</a>
            </p>
            <p class="hint">
              “Cut clips from this part” puts it under Videos and opens it there, with captions, suggestions and everything else.
              It is the same file under two names, so it takes no more room, and it stays here too. Deleting one leaves the other.
            </p>
          </div>
        </section>
        <section v-else-if="loaded && !error" class="panel welcome">
          <span class="logo big" aria-hidden="true"><Icon name="film" /></span>
          <h2>Start with a video</h2>
          <p class="muted">
            Put a video file in the project's <code>in</code> folder and reload this page. If a channel has agreed to
            let you use its videos, you can also download part of one from YouTube.
          </p>
          <button class="primary" @click="go('download')"><Icon name="download" /> Open Download</button>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: 290px minmax(0, 1fr); min-height: 100vh; }

aside {
  position: sticky; top: 0; height: 100vh; overflow-y: auto;
  display: flex; flex-direction: column; gap: 18px; padding: 18px 14px;
  background: var(--soft); border-right: 1px solid var(--line);
}
.brand { display: flex; align-items: center; gap: 10px; padding: 0 4px; }
.brand h1 { font-size: 18px; }
.logo {
  display: grid; place-items: center; width: 34px; height: 34px; flex: none; border-radius: 10px;
  background: var(--accent); color: var(--accent-text);
}
.logo .icon { width: 19px; height: 19px; }
.logo.big { width: 56px; height: 56px; border-radius: 16px; }
.logo.big .icon { width: 28px; height: 28px; }

nav { display: flex; flex-direction: column; gap: 2px; }
nav button {
  justify-content: flex-start; gap: 10px; width: 100%; min-height: 38px; padding: 6px 10px;
  border-color: transparent; background: transparent; color: var(--text); font-weight: 550;
}
nav button:hover:not(:disabled) { background: var(--soft-strong); border-color: transparent; }
nav button.current, nav button.current:hover { background: var(--accent); color: var(--accent-text); }
/* "2 live", at the right end of the Sources button. */
nav .on-air { margin-left: auto; }

h3 { display: flex; align-items: center; gap: 6px; padding: 0 4px; }
.count { font-weight: 650; letter-spacing: 0; background: var(--highlight); color: var(--highlight-text); border-radius: 999px; padding: 0 7px; }
.lists { display: flex; flex-direction: column; gap: 18px; }
.item-row { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }
/* Ticking several to delete at once: a box on each row, and "All" with the button above the list. */
.pick { flex: none; margin: 0 4px 0 2px; }
.bulk { display: flex; align-items: center; gap: 10px; min-height: 28px; margin: 0 0 4px 2px; font-size: 13px; }
.bulk + .confirm { margin: 0 0 8px; background: var(--panel); }
.item {
  flex: 1; min-width: 0; min-height: 0; flex-direction: column; align-items: flex-start; gap: 1px;
  padding: 6px 10px; text-align: left; font-weight: 400;
  border-color: transparent; background: transparent; color: var(--text);
}
.item:hover:not(:disabled) { background: var(--soft-strong); border-color: transparent; }
.item.current, .item.current:hover { background: var(--panel); border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); }
.item .name { font-size: 14px; font-weight: 600; word-break: break-all; }
.item .detail { font-size: 12px; color: var(--muted); word-break: break-all; }
.item .chip { margin-top: 3px; }
.item-row .confirm { flex: 1 1 100%; margin: 2px 0 6px; background: var(--panel); }
.empty { margin: 0; text-align: left; font-size: 13px; padding: 10px 12px; }

.activity ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.activity li {
  display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; padding: 9px 10px; font-size: 13px;
  background: var(--panel); border: 1px solid var(--accent); border-radius: var(--radius);
}
.activity li .spinner, .activity li .icon { margin-top: 3px; }
.activity li.done { border-color: var(--good); background: var(--good-bg); }
.activity li.done .icon { color: var(--good); }
.activity li.failed { border-color: var(--bad); background: var(--bad-bg); }
.activity li.failed .icon { color: var(--bad); }
.activity .text { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-word; }
.activity .buttons { flex: 1 1 100%; display: flex; gap: 6px; justify-content: flex-end; }

main { padding: 24px 28px 40px; min-width: 0; }
main.cards, main.compilations { max-width: 1600px; }
main.sources { max-width: 1250px; }
main.download { max-width: 1100px; }
main.clips { max-width: 1500px; }
.part video { width: 100%; max-height: 70vh; background: black; border-radius: var(--radius); display: block; }
.part-actions { gap: 12px; margin: 10px 0 0; }
.welcome { max-width: 560px; margin: 8vh auto 0; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.welcome h2 { font-size: 20px; margin: 0; }

@media (max-width: 900px) {
  .layout { grid-template-columns: 1fr; }
  aside { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--line); }
  nav { flex-direction: row; flex-wrap: wrap; }
  nav button { width: auto; }
  /* The lists scroll in a box of their own, so the page itself starts near the top. */
  .lists { max-height: 250px; overflow-y: auto; padding-right: 4px; }
  main { padding: 16px 14px 32px; }
}
</style>
