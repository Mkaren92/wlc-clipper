<script>
// What is typed for a new match, kept while another page is looked at.
let typed = { home: '', away: '', date: '', hour: '', minute: '00' };
</script>

<script setup>
// Planned matches. The server looks at the clock and does the work (src/matchDay/desk.js), whether
// or not this page is open; the page shows how things stand and sends what the owner decides.
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { actionText } from '../../../src/matchDay/actions.js';
import { MAX_MARK_ACTIONS } from '../../../src/marks/sums.js';
import { send } from '../actions.js';
import { api } from '../api.js';
import Icon from '../components/Icon.vue';
import MatchActions from '../components/MatchActions.vue';
import MatchVideos from '../components/MatchVideos.vue';
import TrashButton from '../components/TrashButton.vue';
import { fileSize } from '../format.js';
import { addActions, placePlan, plannedForms, urlsIn } from '../marksDraft.js';
import { drafts } from '../drafts.js';
import { loadMatches, matches } from '../matches.js';

// On the phone (web/src/Phone.vue) the parts that belong to the dashboard's other pages are left out.
const props = defineProps({ phone: { type: Boolean, default: false } });

const day = ref({ plans: [], free: null, each: 0, max: 24, videos: null });
const sources = ref([]);
const clubs = ref([]);
const teams = ref([]);
const loaded = ref(false);
const lost = ref(false); // the last question got no answer
const door = ref({ url: '', open: false, problem: '' }); // the phone's page, as the dashboard has it
const error = ref('');
const busy = ref(''); // the plan something is being done to
const looking = ref('');
const confirming = ref('');
const ending = ref('');
const form = reactive({ ...typed });
// Lists and not the browser's own time box, which shows AM and PM by the browser's language.
const two = (n) => String(n).padStart(2, '0');
const HOURS = Array.from({ length: 24 }, (_, n) => two(n));
const MINUTES = Array.from({ length: 12 }, (_, n) => two(n * 5));
const links = reactive({}); // plan id -> the link being typed
const now = ref(Date.now());

const time = (at) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const when = (at) => {
  const date = new Date(at);
  return `${date.toDateString() === new Date(now.value).toDateString() ? 'today' : date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} at ${time(at)}`;
};
const left = (at) => {
  const minutes = Math.ceil((at - now.value) / 60_000);
  return minutes < 60 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 1440)} days`;
};

// The matches still to come or on now first, then the ended ones, the latest first.
const ordered = computed(() => {
  const done = day.value.plans.filter((plan) => plan.phase === 'ended');
  return [...day.value.plans.filter((plan) => plan.phase !== 'ended'), ...done.reverse()];
});
const PHASE = {
  planned: (plan) => `Streams are looked for from ${time(plan.kickoff - 30 * 60_000)}; recording starts at ${time(plan.startsAt)}, in ${left(plan.startsAt)}.`,
  looking: (plan) => `Looking for streams. Recording starts at ${time(plan.startsAt)}, in ${left(plan.startsAt)}.`,
  recording: (plan) => (plan.recorded ? 'Recording. Press “The match has ended” at the final whistle.' : 'No stream is being recorded yet. Still looking.'),
  ending: (plan) => `The match has ended. Its recordings stop at ${time(plan.endedAt + 2 * 60_000)}.`,
  ended: () => 'Ended. The recordings are on the Download page.',
};
const FITS = { match: ['good', 'this match'], unsure: ['warn', 'not sure'], other: ['', 'something else'] };
const isOn = (plan) => plan.phase === 'recording' || plan.phase === 'ending';
/** Which list a streamer stands in: "Barcelona 3". */
const places = (one) => one.places.map((place) => (place.team ? `${place.team} ${place.place}` : 'added by hand')).join(' · ');
const count = (plan) => plan.candidates.filter((one) => one.chosen).length + plan.links.length;
/** A box can be ticked for a stream that is live, and always be unticked. */
const canTick = (one) => one.live || one.said === 'no';
const addable = (plan) => sources.value.filter((source) => !plan.candidates.some((one) => one.id === source.id));
const isListed = (club) => teams.value.includes(club);
// What the matches not recorded yet will need, against what the disk has.
const need = computed(() => day.value.plans.filter((plan) => plan.phase !== 'ended' && plan.kickoff - now.value < 24 * 3600_000).reduce((sum, plan) => sum + Math.max(0, plan.count - plan.recorded) * day.value.each, 0));
const reload = () => window.location.reload();
const tight = computed(() => day.value.free !== null && need.value > day.value.free - 1.5e9);

function take(answer) {
  day.value = answer;
}
async function refresh() {
  now.value = Date.now();
  send(take); // actions that could not be sent before
  if (busy.value || document.hidden) return;
  await api.matchDay().then((answer) => {
    lost.value = false;
    if (!busy.value) take(answer);
  }).catch(() => {
    lost.value = true;
  });
  if (!props.phone) api.phone().then((one) => (door.value = one)).catch(() => {});
}
let timer = null;
onMounted(async () => {
  try {
    const [answer, names] = await Promise.all([api.matchDay(), api.matchDayNames()]);
    take(answer);
    sources.value = names.channels;
    clubs.value = names.clubs;
    teams.value = names.teams;
  } catch (e) {
    error.value = e.message;
  }
  loaded.value = true;
  if (!props.phone) api.phone().then((one) => (door.value = one)).catch(() => {});
  // ngrok's free plan counts requests (20,000 a month), so the phone asks less often.
  timer = setInterval(refresh, props.phone ? 15_000 : 5000);
  document.addEventListener('visibilitychange', refresh); // a phone taken out of a pocket shows how things stand
});
onUnmounted(() => {
  clearInterval(timer);
  document.removeEventListener('visibilitychange', refresh);
  typed = { ...form };
});

/** Do one thing to a match, and show the matches as they stand after it. */
async function act(id, work) {
  if (busy.value) return false;
  busy.value = id;
  error.value = '';
  let done = true;
  try {
    take(await work());
  } catch (e) {
    error.value = e.message;
    done = false;
  }
  busy.value = '';
  if (!done) await refresh(); // a box goes back to what is saved
  return done;
}
async function plan() {
  const kickoff = new Date(`${form.date}T${form.hour}:${form.minute}`).getTime();
  if (await act('new', () => api.planMatch({ home: form.home, away: form.away, kickoff }))) Object.assign(form, { home: '', away: '', date: '', hour: '', minute: '00' });
}
/**
 * The box of a streamer. Off: not this one, for this match. On: this stream, whatever its title says.
 * One the tool chose itself needs no tick, and one turned off goes back to being the tool's to choose.
 */
function tick(match, one) {
  const pick = one.chosen ? 'no' : one.said === 'no' && one.fits === 'match' ? null : one.live ? one.videoId : null;
  act(match.id, () => api.pickStream(match.id, one.id, pick));
}
const setCount = (match, event) => act(match.id, () => api.setPlanCount(match.id, Number(event.target.value)));
function addStreamer(match, event) {
  const id = event.target.value;
  event.target.value = '';
  if (id) act(match.id, () => api.addPlanStreamer(match.id, id));
}
async function addLink(match) {
  if (await act(match.id, () => api.addPlanLink(match.id, links[match.id]))) links[match.id] = '';
}
async function lookNow(match) {
  looking.value = match.id;
  await act(match.id, () => api.lookForStreams(match.id));
  looking.value = '';
}
// Its streams go into one of the three matches of "Mark goals by hand". That form is this browser's,
// so the server cannot fill it. A streamer recorded for two matches is put into both.
loadMatches();
const formsNow = computed(() => plannedForms(matches.forms, day.value.plans));
const formOf = (match) => formsNow.value.get(match.id) ?? -1;
/** The matches there that no planned match has taken. */
const openForms = computed(() => matches.forms.map((form, index) => ({ index, streams: urlsIn(form).length })).filter(({ index }) => ![...formsNow.value.values()].includes(index)));
const toMark = (match) => match.streams.filter((url) => formOf(match) === -1 || !urlsIn(matches.forms[formOf(match)]).includes(url));
/** The actions no form has yet. Full time has no moment to mark: the draft video takes it from here. */
const newActions = (match) => match.actions.filter((one) => one.kind !== 'fulltime' && !matches.forms.some((form) => form.actions.some((action) => action.key === one.id)));
const what = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const toSend = (match) => [[toMark(match).length, 'stream'], [newActions(match).length, 'action']].filter(([n]) => n > 0).map(([n, word]) => what(n, word)).join(' and ');
function sendToMarks(match, index) {
  loadMatches();
  const form = matches.forms[index];
  const actions = newActions(match).map((one) => ({ id: one.id, time: one.time, label: actionText(one, match), kind: one.kind, team: one.team, who: one.note || null, type: one.type }));
  const room = MAX_MARK_ACTIONS - form.actions.filter((action) => action.time.trim() || action.label.trim()).length;
  if (actions.length > room) {
    error.value = `Match ${index + 1} of “Mark goals by hand” has room for ${Math.max(0, room)} more actions.`;
    return;
  }
  placePlan(matches.forms, index, match, day.value.plans);
  addActions(form, actions);
  matches.match = index;
}
function openCards(match) {
  drafts.cards.wanted.value = match.cards.match;
  location.hash = 'cards';
}
function openVideo(id) {
  drafts.compilations.wanted.value = id;
  location.hash = 'compilations';
}
const end = (match) => act(match.id, () => api.endMatch(match.id)).then(() => { ending.value = ''; });
const remove = (match) => act(match.id, () => api.deletePlan(match.id)).then(() => { confirming.value = ''; });
</script>

<template>
  <div class="stack">
    <section class="panel plan-new">
      <h2>Plan a match</h2>
      <form class="row new" @submit.prevent="plan">
        <div><label for="plan-home">Home team</label><input id="plan-home" v-model="form.home" type="text" list="plan-clubs" autocomplete="off" required maxlength="80" /></div>
        <div><label for="plan-away">Away team</label><input id="plan-away" v-model="form.away" type="text" list="plan-clubs" autocomplete="off" required maxlength="80" /></div>
        <div><label for="plan-date">Day</label><input id="plan-date" v-model="form.date" type="date" required /></div>
        <div class="time">
          <label for="plan-hour">Kick-off, your time</label>
          <span>
            <select id="plan-hour" v-model="form.hour" required aria-label="Hour of the kick-off"><option value="" disabled>--</option><option v-for="hour in HOURS" :key="hour">{{ hour }}</option></select>
            :
            <select v-model="form.minute" aria-label="Minutes of the kick-off"><option v-for="minute in MINUTES" :key="minute">{{ minute }}</option></select>
          </span>
        </div>
        <button class="fixed primary" :disabled="Boolean(busy)"><Icon name="plus" /> Plan it</button>
        <datalist id="plan-clubs"><option v-for="club in clubs" :key="club" :value="club" /></datalist>
      </form>
      <p class="hint">
        Choose the names from the list where you can: streams are recognised by them. Streamers come from the Teams page;
        for clubs that are not there, add streamers to the match itself. The dashboard has to be running at the time of the match.
      </p>
      <p v-if="door.problem" class="notice">The page for your phone is off. {{ door.problem }}</p>
      <p v-else-if="door.url" class="hint">On your phone: <a :href="door.url" target="_blank" rel="noopener noreferrer">{{ door.url }}</a>{{ door.open ? '. Whoever has this address can use this page.' : ' (being opened)' }}</p>
      <p v-if="tight" class="notice">The matches of the next 24 hours may need about {{ fileSize(need) }}, and this computer has {{ fileSize(day.free) }} free. Recordings stop when less than 1.5 GB is left.</p>
    </section>

    <p v-if="lost && props.phone" class="notice" role="status">No answer from the dashboard. What you tap is kept here and sent later. <button class="small" @click="reload">Load the page again</button></p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="loaded && day.plans.length === 0" class="empty">No match is planned.</p>
    <section v-for="match in ordered" :key="match.id" class="panel match" :aria-label="`${match.home} – ${match.away}`">
      <div class="top">
        <h2>{{ match.home }} – {{ match.away }}</h2>
        <span class="muted">{{ when(match.kickoff) }}</span>
        <span v-if="isOn(match) && match.recorded" class="chip bad">{{ match.recorded }} recorded</span>
        <TrashButton class="bin" :label="`Remove ${match.home} – ${match.away}`" :disabled="Boolean(busy)" @click="confirming = match.id" />
      </div>
      <p class="state" role="status">{{ PHASE[match.phase](match) }}</p>
      <div v-if="confirming === match.id" class="confirm" role="alertdialog">
        <span>Remove this match from the plan, with what happened in it? Its recordings stay.</span>
        <button class="small danger" :disabled="Boolean(busy)" @click="remove(match)">Remove</button>
        <button class="small" @click="confirming = ''">Cancel</button>
      </div>
      <p v-for="problem in match.problems" :key="problem" class="error">{{ problem }}</p>

      <MatchActions v-if="match.phase !== 'planned' || match.actions.length > 0" :match="match" @answer="take" />
      <button v-if="!props.phone && match.cards" class="small open-cards" @click="openCards(match)"><Icon name="card" /> Open them on the Cards page</button>
      <MatchVideos v-if="match.actions.length > 0 && match.phase !== 'planned'" :match="match" :all="day.videos" :phone="props.phone" @answer="take" @open="openVideo" />
      <template v-if="props.phone" />
      <div v-else-if="toSend(match) && match.streams.length > 0" class="tools">
        <span>Put its {{ toSend(match) }} into “Mark goals by hand”:</span>
        <button v-if="formOf(match) !== -1" class="small" @click="sendToMarks(match, formOf(match))">Match {{ formOf(match) + 1 }}, with its streams</button>
        <button v-for="{ index, streams } in formOf(match) === -1 ? openForms : []" :key="index" class="small" @click="sendToMarks(match, index)">Match {{ index + 1 }} ({{ streams || 'empty' }})</button>
        <span v-if="formOf(match) === -1 && openForms.length === 0" class="muted">all of its matches are in use: clear one there first.</span>
      </div>
      <p v-else-if="match.streams.length > 0" class="muted">Its streams and actions are in “Mark goals by hand” on the Download page.</p>

      <template v-if="match.phase !== 'ended'">
        <div class="tools">
          <template v-if="match.phase === 'recording'">
            <button v-if="ending !== match.id" class="primary" :disabled="Boolean(busy)" @click="ending = match.id"><Icon name="stop" /> The match has ended</button>
            <div v-else class="confirm" role="alertdialog">
              <span>Stop this match's recordings in two minutes?</span>
              <button class="small danger" :disabled="Boolean(busy)" @click="end(match)">It has ended</button>
              <button class="small" @click="ending = ''">Not yet</button>
            </div>
          </template>
          <button v-if="match.phase === 'ending'" :disabled="Boolean(busy)" @click="act(match.id, () => api.resumeMatch(match.id))">It has not ended: go on recording</button>
          <label class="count">Streams to record
            <select :value="match.count" :disabled="Boolean(busy)" @change="setCount(match, $event)"><option v-for="n in day.max" :key="n" :value="n">{{ n }}</option></select>
          </label>
          <button :disabled="Boolean(busy)" @click="lookNow(match)"><span v-if="looking === match.id" class="spinner" aria-hidden="true" /><Icon v-else name="sync" /> Look for streams now</button>
          <span class="muted">{{ match.checked ? `looked at ${time(match.checked)}` : 'not looked yet' }} · {{ count(match) }} of {{ match.count }} chosen</span>
        </div>

        <p v-if="match.candidates.length === 0 && match.links.length === 0" class="notice">
          {{ isListed(match.home) || isListed(match.away) ? 'This team has no streamers yet on the Teams page.' : 'Neither club is on the Teams page.' }} Add streamers below.
        </p>
        <ul class="streams">
          <li v-for="one in match.candidates" :key="one.id" :class="{ off: !one.live && !one.recording }">
            <input :id="`${match.id}-${one.id}`" type="checkbox" :checked="one.chosen" :disabled="Boolean(busy) || Boolean(one.recording) || !canTick(one)" @change="tick(match, one)" />
            <label :for="`${match.id}-${one.id}`" class="who">
              <strong>{{ one.name }}</strong> <small class="muted">{{ places(one) }}</small>
              <span v-if="one.live" class="title">{{ one.title }}</span>
            </label>
            <span v-if="one.recording?.status === 'recording'" class="chip bad">recording{{ one.recording.behind >= 60 ? `, ${Math.round(one.recording.behind / 60)} min behind` : '' }}</span>
            <span v-else-if="one.recording" class="chip">recording ended</span>
            <span v-else-if="one.said === 'no'" class="chip">left out by you</span>
            <span v-else-if="one.said === 'yes'" class="chip good">chosen by you</span>
            <span v-else-if="one.live" class="chip" :class="FITS[one.fits][0]">{{ FITS[one.fits][1] }}</span>
            <span v-else class="muted">{{ one.live === false ? 'not live' : one.live === null ? 'could not be asked' : '' }}</span>
            <a v-if="one.live" :href="one.url" target="_blank" rel="noopener noreferrer" :aria-label="`Watch ${one.name}`">Watch</a>
            <button v-if="one.places.every((place) => !place.team) && !one.recording" class="quiet icon-only" :disabled="Boolean(busy)" :aria-label="`Take ${one.name} off this match`" @click="act(match.id, () => api.removePlanStreamer(match.id, one.id))"><Icon name="cross" /></button>
          </li>
          <li v-for="link in match.links" :key="link.videoId">
            <Icon name="link" />
            <a class="who" :href="link.url" target="_blank" rel="noopener noreferrer">{{ link.recording?.channel || link.url }}</a>
            <span v-if="link.recording" class="chip" :class="link.recording.status === 'recording' ? 'bad' : ''">{{ link.recording.status === 'recording' ? 'recording' : 'recording ended' }}</span>
            <span v-else class="chip good">by its link</span>
            <button v-if="!link.recording" class="quiet icon-only" :disabled="Boolean(busy)" aria-label="Take this link off" @click="act(match.id, () => api.removePlanLink(match.id, link.videoId))"><Icon name="cross" /></button>
          </li>
        </ul>
        <div class="row more">
          <div>
            <label :for="`add-${match.id}`">Add a streamer to this match</label>
            <select :id="`add-${match.id}`" :disabled="Boolean(busy)" @change="addStreamer(match, $event)">
              <option value="">Choose…</option>
              <option v-for="source in addable(match)" :key="source.id" :value="source.id">{{ source.name }}</option>
            </select>
          </div>
          <div>
            <label :for="`link-${match.id}`">Or a stream's link</label>
            <input :id="`link-${match.id}`" v-model="links[match.id]" type="text" placeholder="https://www.youtube.com/watch?v=…" @keydown.enter.prevent="links[match.id]?.trim() && addLink(match)" />
          </div>
          <button class="fixed" :disabled="Boolean(busy) || !links[match.id]?.trim()" @click="addLink(match)">Add</button>
        </div>
        <p class="hint">Streams marked “this match” are taken by themselves. One marked “not sure” is recorded only when you tick it. Until two minutes before kick-off, a place is kept for a higher streamer who is not live yet.</p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.new { align-items: flex-end; }
.new > div { flex: 1 1 200px; }
.new .time span { display: flex; align-items: center; gap: 6px; }
.panel h2 { margin: 0; }
.new { margin: 10px 0 6px; }
.top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.bin { margin-left: auto; }
.state { margin: 6px 0 10px; }
.tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
.tools .confirm { margin: 0; }
.open-cards { margin-bottom: 10px; }
.count { display: inline-flex; align-items: center; gap: 8px; margin: 0; }
.count select { width: 76px; }
.streams { list-style: none; margin: 0; padding: 0; }
.streams li { display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 4px 0; border-top: 1px solid var(--line); }
.streams input { width: 20px; height: 20px; flex: none; }
.who { flex: 1; min-width: 0; margin: 0; color: var(--text); font-weight: 400; overflow-wrap: anywhere; }
.title { display: block; color: var(--muted); font-size: 13px; }
.off .who { color: var(--muted); }
.more { margin-top: 10px; align-items: flex-end; }
.more > div { flex: 1 1 220px; }
</style>
