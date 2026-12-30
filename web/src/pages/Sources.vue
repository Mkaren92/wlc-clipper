<script>
// Rows with something typed and not saved, kept while another page is looked at.
let left = null;
</script>

<script setup>
// The channels whose videos may be brought in. A channel is added here only
// once it has agreed, so being in the list is what allows fetching from it
// (on the Download page).
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api } from '../api.js';
import ClubPicker from '../components/ClubPicker.vue';
import Icon from '../components/Icon.vue';
import TrashButton from '../components/TrashButton.vue';
import { isActive, jobs, track } from '../jobs.js';
import { checkLive, live, liveCount } from '../live.js';
import { takeList } from '../sourcesRows.js';
import { sync as synced } from '../sync.js';

const sources = ref([]);
const pictures = ref({}); // source id -> a number that changes with the picture
const subscribers = ref({}); // source id -> { count, checked }: as YouTube (or Twitch: followers) gave it, and when
// Every club once, by name, for marking which clubs a streamer supports. A club that is in two
// leagues is two entries in the list of clubs; here it is one, with a logo if either has one.
const clubs = ref([]);
function takeClubs(library) {
  const byName = new Map();
  for (const club of library.clubs) {
    const known = byName.get(club.name);
    if (!known || (!known.icon && club.icon)) byName.set(club.name, { name: club.name, colour: club.colour, icon: club.icon });
  }
  clubs.value = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// 18000 becomes "18K", 1250000 "1.3M". YouTube itself gives the number rounded.
const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en');
// Which channels are live: read from the shared store, which asks YouTube and Twitch every few minutes.
const isLive = (source) => live.channels[source.id]?.live === true;
// Built by the engine from the saved list, never from the answer; an older answer has only YouTube's id.
const streamLink = (source) => live.channels[source.id].url ?? `https://www.youtube.com/watch?v=${live.channels[source.id].videoId}`;
// Which site a row's address is on, read from the typed text only to choose words.
const onTwitch = (source) => /^https:\/\/(www\.|m\.)?twitch\.tv\//.test((source.url ?? '').trim());
const siteName = (source) => (onTwitch(source) ? 'Twitch' : 'YouTube');
const countWord = (source) => (onTwitch(source) ? 'followers' : 'subscribers');
// The site a row's address is on, for its badge and the filter; null while no address is typed.
const siteOfRow = (source) => {
  const url = (source.url ?? '').trim();
  if (/^https:\/\/(www\.|m\.)?twitch\.tv\//.test(url)) return 'twitch';
  if (/^https:\/\/(www\.|m\.)?youtube\.com\//.test(url)) return 'youtube';
  return null;
};
const SITE_NAMES = { youtube: 'YouTube', twitch: 'Twitch' };
// Which site's channels the list shows: 'all', 'youtube' or 'twitch'. Only what is shown changes.
const siteFilter = ref('all');
const siteCounts = computed(() => ({
  youtube: sources.value.filter((source) => siteOfRow(source) === 'youtube').length,
  twitch: sources.value.filter((source) => siteOfRow(source) === 'twitch').length,
}));
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
function liveTip(source) {
  const stream = live.channels[source.id];
  // A stream that began today is given by its time; one that has run for days, by its day as well.
  const today = stream.started && Date.now() - Date.parse(stream.started) < 20 * 3600 * 1000;
  const since = stream.started ? `, since ${today ? clockTime(stream.started) : `${day(stream.started)}, ${clockTime(stream.started)}`}` : '';
  const watching = stream.viewers !== null && stream.viewers !== undefined ? `, ${short.format(stream.viewers)} watching` : '';
  return `Live${since}${watching}: ${stream.title}. Opens the stream on ${siteName(source)}.`;
}
const unchecked = computed(() => sources.value.filter((source) => live.channels[source.id]?.live === null).length);

// The rows are shown with the owner's favourites first, whatever their count (2026-11-27), then
// the most subscribers first. A channel with no count yet, such as one just added, goes to the end
// of its group, and channels with the same count keep the order they were added in.
// Only the order on the page changes; the saved list keeps its own.
const ordered = computed(() => [...sources.value]
  // A row with no address yet is always shown, so a channel being added never disappears.
  .filter((source) => siteFilter.value === 'all' || !siteOfRow(source) || siteOfRow(source) === siteFilter.value)
  .sort((a, b) =>
  // Favourites come first; among them, and among the rest, channels that are live right now come
  // first, then the others by subscribers.
  Number(Boolean(b.favourite)) - Number(Boolean(a.favourite))
    || Number(isLive(b)) - Number(isLive(a))
    || (subscribers.value[b.id]?.count ?? -1) - (subscribers.value[a.id]?.count ?? -1)));

// A favourite is saved the moment it is marked, like a club, for a channel that is already saved:
// only that one thing goes to the server, which changes that one channel in the list it holds.
async function setFavourite(source) {
  const before = Boolean(source.favourite);
  source.favourite = !before;
  if (!isSaved(source)) return; // a new row is saved whole, with "Save the list" or its sync button
  error.value = '';
  clubError.value = { ...clubError.value, [source.id]: '' };
  try {
    const answer = await api.setSourceFavourite(source.id, !before);
    take(answer);
    note.value = `${source.name}: ${before ? 'no longer a favourite' : 'a favourite'}. Saved.`;
  } catch (e) {
    // Not saved: the row goes back to what is saved, so it never shows a mark that is not on disk.
    source.favourite = before;
    clubError.value = { ...clubError.value, [source.id]: `Not saved: ${e.message}` };
  }
}
// The club a streamer supports is saved the moment it is chosen, for a channel that is already saved.
// Only that one thing is saved; anything else still being typed on the page stays as it is. Before,
// it waited for "Save the list", and a reload in between lost every choice made.
async function setClubs(source, chosen) {
  const before = source.clubs;
  source.clubs = chosen;
  if (!isSaved(source)) return; // a new row is saved whole, with "Save the list" or its sync button
  error.value = '';
  clubError.value = { ...clubError.value, [source.id]: '' };
  try {
    // The server changes this one channel in the list it holds; nothing else on disk is touched.
    const answer = await api.setSourceClubs(source.id, chosen);
    take(answer);
    note.value = `${source.name}: ${chosen.join(', ') || 'no club'}. Saved.`;
  } catch (e) {
    // Not saved: the row goes back to what is saved, so it never shows a choice that is not on disk.
    source.clubs = before;
    clubError.value = { ...clubError.value, [source.id]: `Not saved: ${e.message}` };
  }
}
const clubError = ref({}); // source id -> why its club could not be saved

/**
 * After something changed on the server: the page follows the list as it is saved now, and
 * everything still being typed stays as it is, "not saved" (web/src/sourcesRows.js).
 */
function take(answer) {
  sources.value = takeList(sources.value, JSON.parse(savedText.value), answer.sources);
  savedText.value = JSON.stringify(answer.sources);
  version.value = answer.version ?? version.value;
  pictures.value = answer.pictures ?? {};
  subscribers.value = answer.subscribers ?? {};
}

// Removing a channel. One that is saved is removed on the server at once, after a question, like every
// other delete in the dashboard; before, it only left the page and came back on a reload unless
// "Save the list" was pressed. A row that was never saved is simply taken off the page.
const confirming = ref('');
const isSaved = (source) => JSON.parse(savedText.value).some((known) => known.id === source.id);
function askRemove(source) {
  if (isSaved(source)) confirming.value = source.id;
  else sources.value = sources.value.filter((known) => known.id !== source.id);
}
async function remove(source) {
  error.value = '';
  note.value = '';
  try {
    // The server takes this one channel out of the list it holds; anything else still being typed stays as it is.
    const answer = await api.deleteSource(source.id);
    sources.value = sources.value.filter((known) => known.id !== source.id);
    take(answer);
    note.value = `${source.name || 'The channel'} was removed.`;
  } catch (e) {
    error.value = e.message;
  }
  confirming.value = '';
}

// A link is made only from an address that is YouTube's or Twitch's: what is in the box is typed text.
const channelLink = (url) => (/^https:\/\/(www\.|m\.)?(youtube\.com\/(@[\w.-]+|channel\/UC[\w-]+)|twitch\.tv\/\w{1,25})\/?$/.test((url ?? '').trim()) ? url.trim() : null);
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const installed = ref(true);
const loaded = ref(false);
const error = ref('');
const note = ref('');

// What the list looked like when it was last saved or read, to tell when it has changes.
const savedText = ref('[]');
const unsaved = computed(() => JSON.stringify(sources.value) !== savedText.value);

// Only what is saved counts: a channel typed in allows nothing until the list is saved.
const allowed = computed(() => JSON.parse(savedText.value).filter((source) => source.status === 'agreed'));

// The mark the saved list came with. Sent back with "Save the list", so a list that changed
// meanwhile (a sync from the other PC, another tab) is not written over with this page's older copy.
const version = ref('');
function show(answer) {
  version.value = answer.version ?? '';
  pictures.value = answer.pictures ?? {};
  subscribers.value = answer.subscribers ?? {};
  sources.value = answer.sources;
  savedText.value = JSON.stringify(answer.sources);
  installed.value = answer.downloaderInstalled;
}
// A reload or a closed tab would throw away anything typed and not saved, so the browser is told
// to ask first. (Clubs and removals are saved at once and are never in that state.)
const warnBeforeLeaving = (event) => {
  if (!unsaved.value) return;
  event.preventDefault();
  event.returnValue = '';
};
onUnmounted(() => {
  left = unsaved.value ? { rows: JSON.parse(JSON.stringify(sources.value)), saved: JSON.parse(savedText.value) } : null;
  window.removeEventListener('beforeunload', warnBeforeLeaving);
});

onMounted(async () => {
  window.addEventListener('beforeunload', warnBeforeLeaving);
  const typed = left;
  left = null;
  try {
    show(await api.sources());
    if (typed) sources.value = takeList(typed.rows, typed.saved, sources.value);
    takeClubs(await api.clubs());
  } catch (e) {
    error.value = e.message;
  }
  loaded.value = true;
});
// What a sync brings from the other PC is shown as it arrives.
watch(() => synced.result?.at, async (at) => {
  if (!at || !loaded.value || !synced.result.arrived?.some((name) => name.startsWith('data/'))) return;
  await api.sources().then(take).catch(() => {});
});

function add() {
  sources.value.push({ id: `s${Date.now().toString(36)}`, name: '', url: '', status: 'agreed', note: '', clubs: [], favourite: false });
  note.value = '';
}

async function save() {
  error.value = '';
  note.value = '';
  try {
    show(await api.saveSources(sources.value, version.value));
    note.value = 'Saved.';
  } catch (e) {
    error.value = e.message;
  }
}

// The channels' profile pictures, shown beside a streamer's name when they are credited.
const gettingPictures = computed(() => jobs.list.find((job) => job.kind === 'pictures' && isActive(job)));
const pictureError = ref('');
async function getPictures() {
  pictureError.value = '';
  try {
    const started = await api.fetchPictures();
    const result = await track(started);
    // What came is on this page already, so the side column need not announce it, unless some failed.
    if (result.failed.length === 0) jobs.dismissed.push(started.id);
    else pictureError.value = `Not fetched: ${result.failed.map((one) => `${one.name} (${one.error})`).join('; ')}`;
    take(await api.sources());
    note.value = `${result.fetched.length} ${result.fetched.length === 1 ? 'channel' : 'channels'} updated: picture and subscribers.`;
    // A count that does not come used to pass in silence, and the old one stayed (2026-12-22).
    if (result.uncounted?.length) note.value += ` No subscriber count came for: ${result.uncounted.join(', ')}.`;
  } catch (e) {
    pictureError.value = e.message;
  }
}

// One channel, from its address alone: its name when the box is empty, its picture and its subscriber count.
// The server puts it in the saved list, so only this row is brought up to date here
// and anything else still being typed stays as it is.
const syncing = computed(() => jobs.list.find((job) => job.kind === 'channel' && isActive(job)));
const syncingId = ref('');
async function sync(source) {
  error.value = '';
  pictureError.value = '';
  note.value = '';
  syncingId.value = source.id;
  try {
    const started = await api.syncSource({ id: source.id, url: source.url, name: source.name, clubs: source.clubs });
    const result = await track(started);
    jobs.dismissed.push(started.id);
    Object.assign(source, result.source);
    take(await api.sources());
    const count = result.subscribers === null || result.subscribers === undefined
      ? `${siteName(result.source)} gave no ${countWord(result.source).slice(0, -1)} count`
      : `${short.format(result.subscribers)} ${countWord(result.source)}`;
    if (result.pictureError) pictureError.value = `${result.source.name} is saved (${count}), but its picture was not fetched: ${result.pictureError}`;
    else note.value = `${result.source.name} is in your list, with its picture: ${count}.`;
  } catch (e) {
    error.value = e.message;
  }
  syncingId.value = '';
}

</script>

<template>
  <div class="stack sources">
    <section class="panel">
      <div class="row middle head">
        <h2 class="fixed">Channels</h2>
        <span class="chip mark fixed">{{ sources.length }}</span>
        <div class="fixed sites" role="group" aria-label="Show the channels of">
          <button
            v-for="site in ['all', 'youtube', 'twitch']" :key="site" class="small" :class="{ chosen: siteFilter === site }"
            :aria-pressed="siteFilter === site" @click="siteFilter = site"
          >
            <span v-if="site !== 'all'" class="site-mark" :class="site" aria-hidden="true"><Icon :name="site" /></span>
            {{ site === 'all' ? 'All' : SITE_NAMES[site] }}
            <span class="numbers muted">{{ site === 'all' ? sources.length : siteCounts[site] }}</span>
          </button>
        </div>
        <span />
        <button class="fixed" :disabled="unsaved || Boolean(gettingPictures) || !installed || allowed.length === 0" :title="unsaved ? 'Save the list first' : ''" @click="getPictures">
          <span v-if="gettingPictures" class="spinner" aria-hidden="true" /><Icon v-else name="download" /> Update pictures and subscribers
        </button>
        <button class="fixed" @click="add"><Icon name="plus" /> Add a channel</button>
      </div>
      <p class="hint first">
        Add a channel only once it has agreed to let you use its videos. Paste its address and press the round arrows
        on its row: the name, picture and subscriber count come from YouTube (on Twitch, the follower count) and the
        channel is saved. A streamer's Twitch channel is a row of its own. Press the star on a row to make the channel a
        favourite: favourites are listed first, whatever their count. After them, and among them, channels that are live
        come first, then the rest by subscribers or followers. Hover over a number or a LIVE mark for the details.
        Under “Supports”, choose the club a streamer supports. The star and the club are saved as you choose.
      </p>
      <div class="row middle live-line" role="status">
        <span v-if="live.checking" class="fixed running"><span class="spinner" aria-hidden="true" /> Asking YouTube and Twitch who is live…</span>
        <template v-else-if="live.checked">
          <span v-if="liveCount() > 0" class="chip bad fixed">{{ liveCount() }} live now</span>
          <span v-else class="chip fixed">Nobody is live</span>
          <span class="muted fixed">checked at {{ clockTime(live.checked) }}{{ unchecked > 0 ? `; ${unchecked} could not be checked` : '' }}</span>
        </template>
        <span v-else class="muted fixed">Not checked yet who is live.</span>
        <span />
        <button class="fixed small" :disabled="live.checking || !installed" @click="checkLive"><Icon name="sync" /> Check who is live</button>
      </div>
      <p v-if="live.error" class="notice">{{ live.error }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="pictureError" class="error" role="alert">{{ pictureError }}</p>
      <p v-if="loaded && sources.length === 0" class="empty">No channels yet. Add the first one that has agreed.</p>

      <div v-for="(source, index) in ordered" :key="source.id" class="row source">
        <span class="who fixed">
          <span class="face" :class="{ none: !pictures[source.id] }">
            <img v-if="pictures[source.id]" :src="api.sourcePictureUrl(source.id, pictures[source.id])" :alt="`Picture of ${source.name}`" />
            <span v-else aria-hidden="true">{{ (source.name || '?').trim().charAt(0).toUpperCase() }}</span>
          </span>
          <span v-if="siteOfRow(source)" class="site-mark badge" :class="siteOfRow(source)" :title="`A ${SITE_NAMES[siteOfRow(source)]} channel`">
            <Icon :name="siteOfRow(source)" /><span class="sr">{{ SITE_NAMES[siteOfRow(source)] }}</span>
          </span>
        </span>
        <button
          class="fixed quiet icon-only star" :aria-pressed="Boolean(source.favourite)"
          :aria-label="source.favourite ? `Take ${source.name || 'this channel'} out of your favourites` : `Make ${source.name || 'this channel'} a favourite`"
          :title="source.favourite ? 'A favourite: listed first. Press to take the star off.' : 'Make it a favourite: favourites are listed first'"
          @click="setFavourite(source)"
        ><Icon name="star" /></button>
        <div class="name">
          <label :for="`name-${source.id}`" :class="{ sr: index > 0 }">Name</label>
          <input :id="`name-${source.id}`" v-model="source.name" type="text" placeholder="Name, or leave empty and press sync" />
        </div>
        <div class="wide">
          <label :for="`url-${source.id}`" :class="{ sr: index > 0 }">Channel address</label>
          <span class="address" :class="{ marked: siteOfRow(source) }">
            <span v-if="siteOfRow(source)" class="site-mark inside" :class="siteOfRow(source)" aria-hidden="true"><Icon :name="siteOfRow(source)" /></span>
            <input :id="`url-${source.id}`" v-model="source.url" type="text" placeholder="https://www.youtube.com/@name or https://www.twitch.tv/name" />
          </span>
        </div>
        <div class="fixed supports">
          <span class="label" :class="{ sr: index > 0 }">Supports</span>
          <ClubPicker :model-value="source.clubs" :clubs="clubs" :max="1" :label="source.name || 'this channel'" @update:model-value="setClubs(source, $event)" />
        </div>
        <div class="fixed air">
          <a v-if="isLive(source)" class="chip bad" :href="streamLink(source)" target="_blank" rel="noopener noreferrer" :title="liveTip(source)">LIVE</a>
        </div>
        <div class="fixed subs" :title="subscribers[source.id] ? `${whole.format(subscribers[source.id].count)} ${countWord(source)}, checked ${day(subscribers[source.id].checked)}` : 'Not looked up yet. Press sync.'">
          <span class="label" :class="{ sr: index > 0 }">Subscribers</span>
          <span class="count numbers">{{ subscribers[source.id] ? short.format(subscribers[source.id].count) : '–' }}</span>
        </div>
        <a
          v-if="channelLink(source.url)" class="fixed go" :href="channelLink(source.url)" target="_blank" rel="noopener noreferrer"
          :aria-label="`Open ${source.name || 'this channel'} on ${siteName(source)} in a new tab`" :title="`Open the channel on ${siteName(source)}`"
        ><Icon name="external" /></a>
        <span v-else class="fixed go off" title="Give the channel's address first" aria-hidden="true"><Icon name="external" /></span>
        <button
          class="fixed quiet icon-only sync" :disabled="!source.url.trim() || Boolean(syncing) || Boolean(gettingPictures) || !installed"
          :aria-label="`Get the name, picture and ${onTwitch(source) ? 'follower' : 'subscriber'} count of ${source.name || 'this channel'} from ${siteName(source)}`" :title="`Get the name, picture and ${onTwitch(source) ? 'follower' : 'subscriber'} count from ${siteName(source)}`" @click="sync(source)"
        >
          <span v-if="syncing && syncingId === source.id" class="spinner" aria-hidden="true" /><Icon v-else name="sync" />
        </button>
        <TrashButton class="fixed" :label="`Remove ${source.name || 'this channel'} from the list`" @click="askRemove(source)" />
        <p v-if="clubError[source.id]" class="error club-error" role="alert">{{ clubError[source.id] }}</p>
        <div v-if="confirming === source.id" class="confirm" role="alertdialog">
          <span>Remove {{ source.name || 'this channel' }} from your channels? Its picture and subscriber count go with it, and you can no longer fetch from it. Videos you already fetched stay.</span>
          <button class="small danger" @click="remove(source)">Remove</button>
          <button class="small" @click="confirming = ''">Cancel</button>
        </div>
      </div>

      <div class="row middle actions">
        <button class="fixed primary" :disabled="!unsaved" @click="save">Save the list</button>
        <span v-if="unsaved" class="chip warn fixed">Changes not saved</span>
        <span v-else role="status" class="muted">{{ note }}</span>
      </div>
    </section>

  </div>
</template>

<style scoped>
.head { gap: 8px; }
.head h2, .panel > h2 { margin: 0; }
.panel > h2 { display: flex; align-items: center; gap: 8px; }
.first { margin: 6px 0 12px; }
/* One line per channel. Only the first row shows the labels; the rest keep them for screen readers. */
.source { margin-top: 6px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
/* Which site a channel is on: YouTube in the text colour, Twitch in the accent, each with its own shape. */
.who { position: relative; width: 36px; height: 36px; }
.site-mark { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; vertical-align: -3px; }
.site-mark .icon { width: 11px; height: 11px; stroke-width: 2.4; }
.site-mark.youtube { background: var(--text); color: var(--bg); }
.site-mark.twitch { background: var(--accent); color: var(--accent-text); }
.site-mark.badge { position: absolute; right: -4px; bottom: -3px; box-shadow: 0 0 0 2px var(--panel); }
.site-mark.inside { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); width: 20px; height: 20px; }
.site-mark.inside .icon { width: 13px; height: 13px; }
.address { position: relative; display: block; }
.address.marked input { padding-left: 36px; }
.sites { display: flex; gap: 4px; }
.sites button { display: inline-flex; align-items: center; gap: 5px; }
.sites button.chosen { background: var(--accent-tint); border-color: var(--accent); }
/* The channel's picture, or its first letter until one has been fetched. */
.face {
  display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; overflow: hidden;
  background: var(--soft-strong); color: var(--text); font-weight: 700;
}
.face img { width: 100%; height: 100%; }
.sync { min-height: 32px; min-width: 32px; padding: 6px; color: var(--muted); }
/* The favourite star: a quiet outline, filled in the page's highlight once the channel is a favourite. */
.star { min-height: 32px; min-width: 32px; padding: 6px; color: var(--muted); }
.star:hover:not(:disabled) { color: var(--highlight); }
.star[aria-pressed='true'] { color: var(--highlight); }
.star[aria-pressed='true'] :deep(path) { fill: currentColor; }
/* The link to the channel, sized and coloured like the buttons beside it. */
.go { display: inline-grid; place-items: center; width: 32px; height: 36px; border-radius: var(--radius); color: var(--muted); }
a.go:hover { color: var(--accent); background: var(--soft); }
.go.off { opacity: 0.35; }
.sync:hover:not(:disabled) { color: var(--accent); }
.source .confirm, .source .club-error { flex: 1 1 100%; margin: 0 0 6px; }
/* The clubs a streamer supports: up to three small logos. */
.supports { width: 84px; }
.supports .label { display: block; margin-bottom: 4px; font-size: 13px; font-weight: 550; color: var(--muted); }
/* Who is live: the line above the list, and the mark on a row. A part can be downloaded only after a stream has ended. */
.live-line { margin: 0 0 10px; gap: 8px; }
.live-line .running { display: inline-flex; align-items: center; gap: 8px; }
.air { width: 44px; text-align: center; line-height: 36px; }
.air a { text-decoration: none; }
.air a:hover { outline: 2px solid var(--bad); }
/* The subscriber count: a label on the first row like the boxes have, and the number in line with them. */
.subs { width: 84px; text-align: right; }
.subs .label { display: block; margin-bottom: 4px; font-size: 13px; font-weight: 550; color: var(--muted); }
.subs .count { display: block; line-height: 36px; font-weight: 650; }
.name { flex: 1 1 180px; }
.wide { flex: 3 1 260px; }
.actions { margin-top: 14px; }
.error { margin-top: 10px; }
</style>
