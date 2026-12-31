<script setup>
// "Make the draft video", under the marks of a match: what happened at each action, and one button
// that puts the cards and every streamer's clip in order as a compilation (src/compilation/draft.js).
import { computed, onMounted, ref } from 'vue';
import { draftProblem, fillFromNames, needsTeam } from '../../../src/compilation/draft.js';
import { formatMatchTime } from '../../../src/marks/sums.js';
import { CARD_FIELDS, MARKED_KINDS, typesOf, whoLabel } from '../../../src/matchDay/actions.js';
import { api } from '../api.js';
import { drafting, makeDraft, openDraft } from '../draftVideo.js';
import Icon from './Icon.vue';

const props = defineProps({
  form: { type: Object, required: true },
  match: { type: Number, required: true },
  /** The actions that can be marked: `{ raw, seconds, settled }`. */
  actions: { type: Array, required: true },
  /** The streams, `{ url, name }`. */
  streams: { type: Array, required: true },
  /** Whether a clip of this match is being cut. */
  cutting: { type: Boolean, required: true },
  /** Whether an action above has a time that cannot be read. */
  unread: { type: Boolean, required: true },
});

const plans = ref([]); // the Match day page's, for what was entered there
const clubs = ref([]);
const readPlans = async () => { plans.value = (await api.matchDay().catch(() => null))?.plans ?? plans.value; };
onMounted(async () => {
  const [library] = await Promise.all([api.clubs().catch(() => null), readPlans()]);
  clubs.value = [...new Set((library?.clubs ?? []).map((club) => club.name))].sort();
});
const entered = computed(() => new Map(plans.value.flatMap((plan) => plan.actions.map((action) => [action.id, action]))));
const plan = computed(() => plans.value.find((one) => one.actions.some((action) => props.actions.some(({ raw }) => raw.key === action.id))));

/** The teams: as typed here, else the planned match's. */
const team = (side) => computed({ get: () => props.form[side] ?? plan.value?.[side] ?? '', set: (value) => { props.form[side] = value; } });
const home = team('home');
const away = team('away');
/** What happened: as said here, else as entered on the Match day page, else as a goal's name tells it. */
const rows = computed(() => fillFromNames(props.actions.map(({ raw, seconds, settled }) => {
  const known = entered.value.get(raw.key);
  const kind = raw.kind || known?.kind || '';
  return {
    raw, seconds, half: settled, time: raw.time.trim(), label: raw.label, name: formatMatchTime(seconds),
    // The rest of the card is entered on the Match day page and only shown here.
    ...(known?.kind === kind ? Object.fromEntries(Object.keys(CARD_FIELDS).filter((field) => field in known).map((field) => [field, known[field]])) : {}),
    kind, team: raw.team ?? known?.team ?? null, who: raw.who ?? known?.note ?? '', type: raw.type || (known?.kind === kind ? known.type : '') || '',
  };
})));
const problem = computed(() => (props.unread ? 'Correct the time of the action above first.'
  : draftProblem({ home: home.value, away: away.value, actions: rows.value }) || (props.cutting ? 'Clips of this match are still being cut.' : '')));
/** Clips the tool found that the owner has not looked at yet: none of them goes into a video. */
const unseen = computed(() => props.actions.reduce((sum, { raw }) => sum + props.streams.filter(({ url }) => raw.marks?.[url]?.found).length, 0));
const mine = computed(() => drafting.match === props.match);
/** Another kind has other types. */
function setKind(action, kind) {
  Object.assign(action, { kind, type: '' });
}

const more = ({ assist, score }) => [assist && `assist ${assist}`, score && `score ${score.home}–${score.away}`].filter(Boolean).join(' · ');

/** With the plan read again first: the phone may have sent something since this page was opened. */
async function make() {
  await readPlans();
  if (problem.value) return;
  await makeDraft(props.match, {
    home: home.value, away: away.value, fullTime: plan.value?.actions.findLast((one) => one.kind === 'fulltime') ?? null,
    actions: rows.value.map(({ raw, ...row }) => ({ ...row, marked: props.streams.map(({ url, name }) => ({ url, name, clip: raw.marks?.[url]?.found ? '' : raw.marks?.[url]?.clip ?? '' })) })),
  });
}
</script>

<template>
  <section class="draft" aria-labelledby="draft-title">
    <h3 id="draft-title"><Icon name="layers" /> Make the draft video</h3>
    <p class="hint">
      A card for each action in the order of the match, every streamer's clip under it, and the full-time card at the end, as a new
      compilation for you to check. The streamers of the action's team come first, in the order of the Teams page.
    </p>
    <div class="row">
      <div><label :for="`draft-home-${match}`">Home team</label><input :id="`draft-home-${match}`" v-model="home" type="text" list="draft-clubs" maxlength="80" autocomplete="off" /></div>
      <div><label :for="`draft-away-${match}`">Away team</label><input :id="`draft-away-${match}`" v-model="away" type="text" list="draft-clubs" maxlength="80" autocomplete="off" /></div>
      <datalist id="draft-clubs"><option v-for="club in clubs" :key="club" :value="club" /></datalist>
    </div>
    <div v-for="row in rows" :key="row.raw.key" class="happened" role="group" :aria-label="`What happened at ${row.name}`">
      <strong class="numbers">{{ row.name }} <span class="muted">{{ row.half === 'first' ? '1st' : '2nd' }}</span></strong>
      <select :value="row.kind" :aria-label="`What happened at ${row.name}`" @change="setKind(row.raw, $event.target.value)">
        <option value="" disabled>What happened?</option>
        <option v-for="kind in MARKED_KINDS" :key="kind.id" :value="kind.id">{{ kind.label }}</option>
      </select>
      <select v-if="typesOf(row.kind).length" :value="row.type || typesOf(row.kind)[0].id" :aria-label="`Kind of ${row.kind === 'goal' ? 'goal' : 'red card'} at ${row.name}`" @change="row.raw.type = $event.target.value">
        <option v-for="type in typesOf(row.kind)" :key="type.id" :value="type.id">{{ type.label }}</option>
      </select>
      <select v-if="needsTeam(row.kind)" :value="row.team ?? ''" :aria-label="`Team at ${row.name}`" @change="row.raw.team = $event.target.value">
        <option value="" disabled>{{ row.kind === 'goal' ? 'Goal for…' : 'Team…' }}</option>
        <option value="home">{{ home || 'Home team' }}</option>
        <option value="away">{{ away || 'Away team' }}</option>
      </select>
      <input v-if="row.kind && row.kind !== 'other'" :value="row.who" type="text" maxlength="80" autocomplete="off" :placeholder="whoLabel(row.kind, row.type)" :aria-label="`${whoLabel(row.kind, row.type)} at ${row.name}`" @input="row.raw.who = $event.target.value" />
      <span v-if="more(row)" class="muted">{{ more(row) }}</span>
    </div>
    <p v-if="unseen" class="hint">{{ unseen }} {{ unseen === 1 ? 'clip' : 'clips' }} the tool found {{ unseen === 1 ? 'is' : 'are' }} not checked yet, and will be left out.</p>
    <div class="row middle end">
      <button class="primary fixed" :disabled="Boolean(problem) || drafting.busy" @click="make">
        <span v-if="drafting.busy && mine" class="spinner" aria-hidden="true" /><Icon v-else name="layers" /> {{ drafting.busy && mine ? 'Drawing the cards…' : 'Make the draft' }}
      </button>
      <span v-if="problem" class="muted">{{ problem }}</span>
    </div>
    <p v-if="mine && drafting.error" class="error" role="alert">{{ drafting.error }}</p>
    <div v-if="mine && drafting.made" class="made" role="status">
      <p>
        <Icon name="check" /> <strong>{{ drafting.made.name }}</strong> is a new compilation with {{ drafting.made.clips }} {{ drafting.made.clips === 1 ? 'clip' : 'clips' }}.
        <button class="small" @click="openDraft">Open it</button>
      </p>
      <template v-if="drafting.made.notes.length">
        <p>To look at:</p>
        <ul><li v-for="note in drafting.made.notes" :key="note">{{ note }}</li></ul>
        <p class="hint">Cards are changed on the Cards page. Making the draft again makes another one, and leaves this one as it is.</p>
      </template>
    </div>
  </section>
</template>

<style scoped>
.draft { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line); }
h3 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; }
.draft > .hint { margin-bottom: 10px; }
.happened { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.happened strong { flex: 0 0 90px; }
.happened select { flex: 0 1 170px; width: auto; }
.happened input { flex: 1 1 200px; width: auto; }
.end { margin-top: 12px; }
.made { margin-top: 12px; }
.made ul { margin: 4px 0 8px; padding-left: 20px; overflow-wrap: anywhere; }
</style>
