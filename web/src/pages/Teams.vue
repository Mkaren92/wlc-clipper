<script setup>
// The clubs whose matches are recorded, most important first, and each one's streamers, most
// important first. Everything here is saved the moment it is done, one thing at a time.
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api.js';
import Icon from '../components/Icon.vue';
import TrashButton from '../components/TrashButton.vue';
import { live } from '../live.js';
import { sync as synced } from '../sync.js';

const teams = ref([]);
const sources = ref([]);
const pictures = ref({});
const subscribers = ref({});
const clubs = ref([]); // every club once: { name, colour, icon }
const loaded = ref(false);
const busy = ref(false);
const error = ref('');
const note = ref('');
const open = ref(''); // the club whose streamers are shown
const confirming = ref('');
const adding = ref('');
const search = ref('');

const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const onTwitch = (source) => /^https:\/\/(www\.|m\.)?twitch\.tv\//.test(source.url);
const isLive = (id) => live.channels[id]?.live === true;
const sourceOf = computed(() => new Map(sources.value.map((source) => [source.id, source])));
const clubOf = computed(() => new Map(clubs.value.map((club) => [club.name, club])));
const freeClubs = computed(() => clubs.value.filter((club) => !teams.value.some((team) => team.club === club.name)));
const nameOf = (id) => sourceOf.value.get(id)?.name ?? 'A channel that is no longer in your sources';

/** The channels that can be added to a team: its own fans first, then the most subscribers. */
function candidates(team) {
  const wanted = search.value.trim().toLowerCase();
  const fan = (source) => Number(source.clubs.includes(team.club));
  return sources.value
    .filter((source) => source.status === 'agreed' && !onTwitch(source) && !team.streamers.includes(source.id))
    .filter((source) => !wanted || source.name.toLowerCase().includes(wanted) || source.clubs.some((club) => club.toLowerCase().includes(wanted)))
    .sort((a, b) => fan(b) - fan(a) || (subscribers.value[b.id]?.count ?? -1) - (subscribers.value[a.id]?.count ?? -1));
}

async function read() {
  const [saved, list, library] = await Promise.all([api.teams(), api.sources(), api.clubs()]);
  teams.value = saved.teams;
  sources.value = list.sources;
  pictures.value = list.pictures ?? {};
  subscribers.value = list.subscribers ?? {};
  const byName = new Map();
  for (const club of library.clubs) {
    const known = byName.get(club.name);
    if (!known || (!known.icon && club.icon)) byName.set(club.name, club);
  }
  clubs.value = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
onMounted(async () => {
  await read().catch((e) => { error.value = e.message; });
  loaded.value = true;
});
// What a sync brings from the other PC is shown as it arrives. Nothing on this page waits to be saved.
watch(() => synced.result?.at, (at) => {
  if (at && loaded.value && synced.result.arrived?.some((name) => name.startsWith('data/'))) read().catch(() => {});
});

/** Do one change, and show the list as it was saved. When it fails, the list is read again. */
async function change(work, said) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  note.value = '';
  try {
    teams.value = (await work()).teams;
    note.value = `${said} Saved.`;
  } catch (e) {
    error.value = `Not saved: ${e.message}`;
    await read().catch(() => {});
  }
  busy.value = false;
}

/** What to stand before after moving one place up or down in `names`; null is the end. */
const place = (names, index, by) => (by < 0 ? names[index - 1] : names[index + 2] ?? null);

function addTeam() {
  const club = adding.value;
  adding.value = '';
  if (club) change(() => api.addTeam(club), `${club} was added.`).then(() => show(club));
}
const moveTeam = (index, by) => {
  const names = teams.value.map((team) => team.club);
  change(() => api.moveTeam(names[index], place(names, index, by)), `${names[index]} is now number ${index + by + 1}.`);
};
const removeTeam = (club) => change(() => api.deleteTeam(club), `${club} was removed.`).then(() => { confirming.value = ''; });
const setMatches = (team, matches) => change(() => api.setTeamMatches(team.club, matches), `${team.club}: ${matches === 'all' ? 'every match' : 'only Champions League matches'}.`);
const addStreamer = (team, source) => change(() => api.addStreamer(team.club, source.id), `${source.name} was added to ${team.club}.`);
const removeStreamer = (team, id) => change(() => api.removeStreamer(team.club, id), `${nameOf(id)} was taken off ${team.club}.`);
const moveStreamer = (team, index, by) => {
  const id = team.streamers[index];
  change(() => api.moveStreamer(team.club, id, place(team.streamers, index, by)), `${nameOf(id)} is now number ${index + by + 1} for ${team.club}.`);
};
function show(club) {
  open.value = club;
  search.value = '';
}
</script>

<template>
  <div class="stack">
    <section class="panel">
      <div class="row middle head">
        <h2 class="fixed">Teams</h2>
        <span class="chip mark fixed">{{ teams.length }}</span>
        <span />
        <label for="add-team" class="sr">Add a team</label>
        <select id="add-team" v-model="adding" class="fixed add" :disabled="busy || !loaded" @change="addTeam">
          <option value="">Add a team…</option>
          <option v-for="club in freeClubs" :key="club.name" :value="club.name">{{ club.name }}</option>
        </select>
      </div>
      <p class="hint first">
        The most important team is first. Open a team to choose its streamers and put them in order, the first choice at
        the top. A streamer can be in several teams and need not be a fan. Every change is saved at once.
      </p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else class="muted said" role="status">{{ note }}</p>
      <p v-if="loaded && teams.length === 0" class="empty">No teams yet. Add the most important one first.</p>

      <div v-for="(team, index) in teams" :key="team.club" class="team" :class="{ open: open === team.club }">
        <div class="line">
          <span class="number numbers">{{ index + 1 }}</span>
          <!-- A club's own colour and logo, as the owner set them: data, not part of the page's colours. -->
          <span class="thumb" :style="clubOf.get(team.club)?.icon || !clubOf.get(team.club) ? {} : { background: clubOf.get(team.club).colour }">
            <img v-if="clubOf.get(team.club)?.icon" :src="clubOf.get(team.club).icon" alt="" />
            <span v-else aria-hidden="true">{{ team.club.charAt(0).toUpperCase() }}</span>
          </span>
          <button class="quiet title" :aria-expanded="open === team.club" @click="show(open === team.club ? '' : team.club)">
            <strong>{{ team.club }}</strong>
            <span class="muted">{{ team.streamers.length }} {{ team.streamers.length === 1 ? 'streamer' : 'streamers' }}</span>
          </button>
          <label :for="`matches-${index}`" class="sr">Which matches of {{ team.club }}</label>
          <select :id="`matches-${index}`" class="matches" :value="team.matches" :disabled="busy" @change="setMatches(team, $event.target.value)">
            <option value="all">Every match</option>
            <option value="champions-league">Champions League only</option>
          </select>
          <span class="tools">
            <button class="quiet icon-only" :disabled="busy || index === 0" :aria-label="`Move ${team.club} up`" title="Move up" @click="moveTeam(index, -1)"><Icon name="up" /></button>
            <button class="quiet icon-only" :disabled="busy || index === teams.length - 1" :aria-label="`Move ${team.club} down`" title="Move down" @click="moveTeam(index, 1)"><Icon name="down" /></button>
            <TrashButton :label="`Remove ${team.club} from the teams`" :disabled="busy" @click="confirming = team.club" />
          </span>
        </div>
        <div v-if="confirming === team.club" class="confirm" role="alertdialog">
          <span>Remove {{ team.club }} and its order of streamers? The channels stay in your sources.</span>
          <button class="small danger" :disabled="busy" @click="removeTeam(team.club)">Remove</button>
          <button class="small" @click="confirming = ''">Cancel</button>
        </div>

        <div v-if="open === team.club" class="inside">
          <div>
            <h3>In order</h3>
            <p v-if="team.streamers.length === 0" class="empty">Nobody yet. Add 10 to 12, so there are enough when some are not live.</p>
            <ol>
              <li v-for="(id, at) in team.streamers" :key="id">
                <span class="number numbers">{{ at + 1 }}</span>
                <span class="face">
                  <img v-if="pictures[id]" :src="api.sourcePictureUrl(id, pictures[id])" alt="" />
                  <span v-else aria-hidden="true">{{ nameOf(id).charAt(0).toUpperCase() }}</span>
                </span>
                <span class="who" :class="{ muted: !sourceOf.has(id) }">{{ nameOf(id) }}<small v-if="sourceOf.get(id)?.clubs.length" class="muted">{{ sourceOf.get(id).clubs.join(', ') }}</small></span>
                <span v-if="isLive(id)" class="chip bad">LIVE</span>
                <span class="tools">
                  <button class="quiet icon-only" :disabled="busy || at === 0" :aria-label="`Move ${nameOf(id)} up`" title="Move up" @click="moveStreamer(team, at, -1)"><Icon name="up" /></button>
                  <button class="quiet icon-only" :disabled="busy || at === team.streamers.length - 1" :aria-label="`Move ${nameOf(id)} down`" title="Move down" @click="moveStreamer(team, at, 1)"><Icon name="down" /></button>
                  <button class="quiet icon-only" :disabled="busy" :aria-label="`Take ${nameOf(id)} off ${team.club}`" title="Take off this team" @click="removeStreamer(team, id)"><Icon name="cross" /></button>
                </span>
              </li>
            </ol>
          </div>
          <div>
            <h3>Add a streamer</h3>
            <label :for="`find-${index}`" class="sr">Find a streamer or a club</label>
            <input :id="`find-${index}`" v-model="search" type="text" placeholder="Find a streamer or a club…" />
            <div class="found">
              <button v-for="source in candidates(team)" :key="source.id" class="quiet candidate" :disabled="busy" :aria-label="`Add ${source.name}`" @click="addStreamer(team, source)">
                <span class="face">
                  <img v-if="pictures[source.id]" :src="api.sourcePictureUrl(source.id, pictures[source.id])" alt="" />
                  <span v-else aria-hidden="true">{{ source.name.charAt(0).toUpperCase() }}</span>
                </span>
                <span class="who">{{ source.name }}<small class="muted">{{ source.clubs.join(', ') || 'no club marked' }}</small></span>
                <span class="muted numbers">{{ subscribers[source.id] ? short.format(subscribers[source.id].count) : '' }}</span>
                <Icon name="plus" />
              </button>
              <p v-if="candidates(team).length === 0" class="muted">Nobody to add. New channels are added on the Sources page.</p>
            </div>
            <p class="hint">{{ team.club }} fans are listed first. Twitch channels are left out: only YouTube streams can be recorded.</p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.head { gap: 8px; }
.head h2 { margin: 0; }
.first { margin: 6px 0 8px; }
.add { width: 200px; }
.said { min-height: 1.5em; margin: 0 0 8px; }
.team { border: 1px solid var(--line); border-radius: var(--radius); margin-top: 8px; padding: 6px 10px; }
.team.open { border-color: var(--accent); }
.line { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.number { width: 22px; flex: none; text-align: right; font-weight: 650; color: var(--muted); }
.title { flex: 1 1 150px; min-height: 40px; justify-content: flex-start; gap: 10px; text-align: left; }
.matches { width: 210px; flex: none; }
.tools { display: flex; flex: none; margin-left: auto; }
.tools .icon-only { min-height: 36px; min-width: 36px; padding: 6px; color: var(--muted); }
.thumb, .face {
  display: grid; place-items: center; width: 30px; height: 30px; flex: none; overflow: hidden;
  background: var(--soft-strong); color: var(--text); font-weight: 700; font-size: 13px;
}
.thumb { border-radius: 6px; }
.thumb > span { color: white; text-shadow: 0 0 3px black, 0 0 1px black; }
.thumb img { width: 100%; height: 100%; object-fit: contain; }
.face { border-radius: 50%; }
.face img { width: 100%; height: 100%; }
.inside { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 20px; padding: 10px 0 8px; }
.inside h3 { margin: 0 0 8px; }
ol { list-style: none; margin: 0; padding: 0; }
li { display: flex; align-items: center; gap: 8px; min-height: 42px; }
.who { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; }
.who small { display: block; font-weight: 400; }
.found { max-height: 420px; overflow-y: auto; margin-top: 6px; }
.candidate { width: 100%; min-height: 42px; padding: 4px 8px; gap: 8px; color: var(--text); font-weight: 400; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
