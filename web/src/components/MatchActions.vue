<script setup>
// What happened in a match: one tap keeps the kind and the moment, the rest can be filled in after.
// The form has everything a card has on the Cards page (asked for on 2026-12-31). What is left empty
// there is worked out from the goals, and shown in grey (standingsOf).
import { computed, reactive, ref } from 'vue';
import { goalCounts, goalType } from '../../../src/cards/config.js';
import { MAX_SCORERS } from '../../../src/cards/templates.js';
import { cardsGaps, cardsProblem, needsTeam, standingsOf } from '../../../src/compilation/draft.js';
import { ACTION_KINDS, actionName, CARD_FIELDS, MARKED_KINDS, typesOf, whoLabel } from '../../../src/matchDay/actions.js';
import { drop, put, take, waiting } from '../actions.js';
import { api } from '../api.js';
import Icon from './Icon.vue';
import TrashButton from './TrashButton.vue';

const props = defineProps({ match: { type: Object, required: true } });
const emit = defineEmits(['answer']);
const answered = (answer) => emit('answer', answer);

const open = ref(''); // the action whose team and time are being filled in
const removing = ref('');
const draft = reactive({ kind: '', team: null, minute: '', added: '', second: '', note: '', type: '', assist: '', showScore: false, home: '', away: '', homeScorers: '', awayScorers: '' });

/** The server's, with what this device has not sent yet laid over them. */
const actions = computed(() => {
  const mine = Object.values(waiting).filter((one) => one.plan === props.match.id);
  const all = new Map(props.match.actions.map((one) => [one.id, one]));
  for (const one of mine) {
    if (one.removed && !one.error) all.delete(one.id);
    else all.set(one.id, { at: one.pressed, ...all.get(one.id), ...one, waits: true });
  }
  return [...all.values()].sort((a, b) => b.at - a.at);
});
const teamName = (team) => (team === 'home' ? props.match.home : team === 'away' ? props.match.away : '');
const time = (at) => new Date(at).toLocaleTimeString('en-GB');

function edit(one) {
  const found = /^(\d+)(?:\+(\d+))?(?::(\d+))?$/.exec(one.time ?? '') ?? [];
  Object.assign(draft, {
    kind: one.kind, team: one.team, minute: found[1] ?? '', added: found[2] ?? '', second: found[3] ?? '', note: one.note ?? '', type: one.type || (typesOf(one.kind)[0]?.id ?? ''),
    assist: one.assist ?? '', showScore: one.showScore ?? false, home: String(one.score?.home ?? ''), away: String(one.score?.away ?? ''),
    homeScorers: (one.scorers?.home ?? []).join('\n'), awayScorers: (one.scorers?.away ?? []).join('\n'),
  });
  open.value = one.id;
  removing.value = '';
}
/** Another kind has other types. */
function setKind(kind) {
  if (draft.kind !== kind) Object.assign(draft, { kind, type: typesOf(kind)[0]?.id ?? '' });
}
/** The type in words, unless it is the usual one or what the action is called already. */
const typeName = (one) => (one.kind !== 'goal' || goalCounts(one.type)) && typesOf(one.kind).slice(1).find((type) => type.id === one.type)?.label;
function add(kind) {
  // A match ends once: a second tap opens the full time there is.
  const ended = kind === 'fulltime' && actions.value.find((one) => one.kind === 'fulltime');
  if (ended) {
    edit(ended);
    return;
  }
  const id = put(props.match.id, { kind }, answered);
  edit({ id, kind, team: null });
}
const digits = (value) => String(value ?? '').trim();
/** The three boxes as a time is written: 67:20, or 45+2:10 with added time. */
const typedTime = () => {
  const [minute, added, second] = [draft.minute, draft.added, draft.second].map(digits);
  if (!minute && !added && !second) return '';
  return `${minute}${added ? `+${added}` : ''}:${second.padStart(2, '0')}`;
};
/** How the match stands: as the list has it, and with the open action as it is being filled in, but without a score of its own. */
const standing = computed(() => standingsOf(actions.value));
const counted = computed(() => {
  const now = standingsOf(actions.value.map((one) => (one.id === open.value ? { ...one, kind: draft.kind, team: draft.team, time: typedTime(), note: draft.note, type: draft.type, score: null } : one)));
  return { ...now, score: draft.kind === 'fulltime' ? now.score : now.after.get(open.value) ?? now.score };
});
const scoreText = (score) => (score ? `${score.home}–${score.away}` : '');
/** The score a card in the list has: a goal's, the end's, and any other only where the owner gave one. */
const scoreOf = (one) => scoreText(one.kind === 'fulltime' ? one.score ?? standing.value.score : one.kind === 'goal' && one.team ? standing.value.after.get(one.id) : one.score);
const has = (field) => CARD_FIELDS[field].includes(draft.kind) && (field !== 'assist' || goalType(draft.type).assist) && (field !== 'score' || draft.kind !== 'red' || draft.showScore);
const scoreLabel = computed(() => (draft.kind === 'fulltime' ? 'final score' : draft.kind === 'goal' && goalCounts(draft.type) ? 'score after' : 'score'));
const SCORE_HINT = {
  penalty: 'The score is the one before the penalty is taken.',
  var: 'The score is the one the match stands at after the decision.',
};
/** One box left empty takes the counted number; both empty is no score of its own. */
const typedScore = () => {
  const [home, away] = [draft.home, draft.away].map(digits);
  if (!has('score') || (!home && !away)) return null;
  return { home: Number(home || counted.value.score.home), away: Number(away || counted.value.score.away) };
};
const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const typedScorers = () => {
  const [home, away] = [lines(draft.homeScorers), lines(draft.awayScorers)];
  return has('scorers') && home.length + away.length > 0 ? { home, away } : null;
};
/** As on the Cards page: replaces both lists and the score, so a line can be changed by hand. */
function fillFromGoals() {
  const { score, scorers } = counted.value;
  Object.assign(draft, { home: String(score.home), away: String(score.away), homeScorers: scorers.home.join('\n'), awayScorers: scorers.away.join('\n') });
}
function save(one) {
  put(props.match.id, {
    id: one.id, kind: draft.kind, team: draft.team, time: typedTime(), note: draft.note.trim(), type: draft.type,
    assist: has('assist') ? draft.assist.trim() : '', showScore: has('showScore') && draft.showScore, score: typedScore(), scorers: typedScorers(),
    pressed: one.pressed ?? one.at,
  }, answered);
  open.value = '';
}

// --- Its cards on the Cards page (src/matchDay/cards.js) ---------------------------

const making = ref(false);
const cardsError = ref('');
/** Why the cards cannot be made now, or ''. */
const cardsWait = computed(() => (open.value ? 'Save the action that is open first, or press Later.'
  : Object.values(waiting).some((one) => one.plan === props.match.id) ? 'Something you entered is not sent yet. It is sent as soon as there is a connection.'
    : cardsProblem(actions.value)));
async function makeCards() {
  making.value = true;
  cardsError.value = '';
  try {
    emit('answer', await api.makeCards(props.match.id));
  } catch (e) {
    cardsError.value = e.refused ? e.message : 'No answer from the dashboard. Press it again in a moment.';
  }
  making.value = false;
}

function remove(one) {
  take(props.match.id, one.id, answered);
  removing.value = '';
  open.value = '';
}
</script>

<template>
  <div class="actions">
    <h3>What happened</h3>
    <div class="kinds">
      <button v-for="kind in ACTION_KINDS" :key="kind.id" @click="add(kind.id)"><Icon name="plus" /> {{ kind.label }}</button>
    </div>
    <ul v-if="actions.length">
      <li v-for="one in actions" :key="one.id">
        <div class="line">
          <span class="what"><strong>{{ actionName(one) }}</strong> {{ teamName(one.team) }} <template v-if="one.note">· {{ one.note }}</template> <template v-if="typeName(one)">· {{ typeName(one) }}</template> <template v-if="scoreOf(one)">· {{ scoreOf(one) }}</template>
            <small class="muted"><template v-if="one.assist">assist {{ one.assist }} · </template><template v-if="one.kind !== 'fulltime'">{{ one.time ? `${one.time} on the match clock` : 'no match time yet' }} · </template>pressed at {{ time(one.at) }}</small></span>
          <span v-if="one.waits && !one.error" class="chip warn">not sent yet</span>
          <button v-if="open !== one.id" class="small" @click="edit(one)">{{ one.kind === 'fulltime' || (one.time && (one.team || !needsTeam(one.kind))) ? 'Change' : 'Fill in' }}</button>
          <TrashButton :label="`Remove ${actionName(one)}`" @click="removing = one.id" />
        </div>
        <p v-if="one.error" class="error" role="alert">{{ one.error }} <button class="small" @click="drop(one.id)">Undo this change</button></p>
        <div v-if="removing === one.id" class="confirm" role="alertdialog">
          <span>Remove this {{ actionName(one).toLowerCase() }}?</span>
          <button class="small danger" @click="remove(one)">Remove</button>
          <button class="small" @click="removing = ''">Cancel</button>
        </div>
        <form v-if="open === one.id" class="fill" @submit.prevent="save(one)">
          <div v-if="draft.kind !== 'fulltime'" class="pick" role="group" aria-label="Kind">
            <button v-for="kind in MARKED_KINDS" :key="kind.id" type="button" :class="{ primary: draft.kind === kind.id }" :aria-pressed="draft.kind === kind.id" @click="setKind(kind.id)">{{ kind.label }}</button>
          </div>
          <div v-if="draft.kind !== 'fulltime'" class="pick" role="group" aria-label="Team">
            <button v-for="side in ['home', 'away']" :key="side" type="button" :class="{ primary: draft.team === side }" :aria-pressed="draft.team === side" @click="draft.team = draft.team === side ? null : side">{{ teamName(side) }}</button>
          </div>
          <p v-if="draft.type === 'own-goal'" class="hint">For an own goal, choose the team the goal counts for.</p>
          <p v-if="draft.type === 'disallowed'" class="hint">It does not count in the score or the scorers.</p>
          <div v-if="draft.kind !== 'fulltime'" class="boxes three">
            <label>Minute<input v-model="draft.minute" type="text" inputmode="numeric" pattern="\d{1,3}" maxlength="3" placeholder="45" /></label>
            <label>+ added<input v-model="draft.added" type="text" inputmode="numeric" pattern="\d{1,2}" maxlength="2" placeholder="–" /></label>
            <label>Seconds<input v-model="draft.second" type="text" inputmode="numeric" pattern="[0-5]?\d" maxlength="2" placeholder="00" /></label>
          </div>
          <label v-if="draft.kind !== 'fulltime'">{{ whoLabel(draft.kind, draft.type) }}<input v-model="draft.note" type="text" maxlength="80" autocomplete="off" /></label>
          <label v-if="has('assist')">Assist (optional)<input v-model="draft.assist" type="text" maxlength="80" autocomplete="off" /></label>
          <label v-if="typesOf(draft.kind).length">{{ draft.kind === 'goal' ? 'Kind of goal' : 'Kind of red card' }}
            <select v-model="draft.type"><option v-for="type in typesOf(draft.kind)" :key="type.id" :value="type.id">{{ type.label }}</option></select>
          </label>
          <label v-if="has('showScore')" class="check"><input v-model="draft.showScore" type="checkbox" /> Show the current score</label>
          <template v-if="has('score')">
            <div class="boxes">
              <label v-for="side in ['home', 'away']" :key="side">{{ teamName(side) }} {{ scoreLabel }}<input v-model="draft[side]" type="text" inputmode="numeric" pattern="\d{1,2}" maxlength="2" autocomplete="off" :placeholder="String(counted.score[side])" /></label>
            </div>
            <p class="hint">{{ SCORE_HINT[draft.kind] }} Left empty, it is counted from the goals: the number in grey.</p>
          </template>
          <template v-if="has('scorers')">
            <div class="boxes">
              <label v-for="side in ['home', 'away']" :key="side">{{ teamName(side) }} scorers<textarea v-model="draft[`${side}Scorers`]" rows="4" :placeholder="counted.scorers[side].join('\n')" /></label>
            </div>
            <p class="hint">One scorer on each line. Both left empty, they are taken from the goals.</p>
            <p v-if="Math.max(lines(draft.homeScorers).length, lines(draft.awayScorers).length) > MAX_SCORERS" class="hint bad" role="status">The card has room for {{ MAX_SCORERS }} scorers on each side. The ones below that are not on it: put two on one line.</p>
            <button type="button" @click="fillFromGoals">Fill from the goals</button>
          </template>
          <div class="pick"><button class="primary">Save</button><button type="button" @click="open = ''">Later</button></div>
        </form>
      </li>
    </ul>
    <p class="hint">Tap the moment it happens: the action is kept at once. The rest can wait until you make the cards. A goal in added time of the first half is minute 45, + added 2.</p>

    <div v-if="actions.length" class="made">
      <h3>Cards</h3>
      <p v-if="match.cards" role="status" :class="{ again: match.cards.changed }">
        {{ match.cards.count }} {{ match.cards.count === 1 ? 'card was' : 'cards were' }} put on the Cards page at {{ time(match.cards.at) }}.
        <template v-if="match.cards.changed">Something was entered or changed since: make them again.</template>
        <template v-else-if="!match.cards.drawn">Their pictures are drawn by the dashboard, once it is open in the PC's browser.</template>
        <template v-else>They are ready.</template>
      </p>
      <button :class="{ primary: !match.cards || match.cards.changed }" :disabled="Boolean(cardsWait) || making" @click="makeCards">
        <Icon name="card" /> {{ making ? 'Making…' : match.cards ? 'Make the cards again' : 'Make the cards' }}
      </button>
      <p v-if="cardsWait" class="hint">{{ cardsWait }}</p>
      <p v-for="gap in cardsWait ? [] : cardsGaps(actions)" :key="gap" class="hint">{{ gap }}</p>
      <p v-if="cardsError" class="error" role="alert">{{ cardsError }}</p>
      <p class="hint">Everything above becomes one match on the Cards page, with full time at the end. Making it again replaces that match's cards, with anything you changed in them on the Cards page.</p>
    </div>
  </div>
</template>

<style scoped>
.actions { border-top: 1px solid var(--line); margin: 10px 0; padding-top: 10px; }
h3 { margin: 0 0 8px; font-size: 15px; }
.kinds, .pick { display: flex; flex-wrap: wrap; gap: 8px; }
.kinds button { min-height: 46px; flex: 1 1 100px; }
.pick button { min-height: 42px; }
ul { list-style: none; margin: 10px 0 0; padding: 0; }
li { border-top: 1px solid var(--line); padding: 6px 0; }
.line { display: flex; align-items: center; gap: 8px; }
.what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.what small { display: block; }
.fill { display: grid; gap: 10px; padding: 8px 0; max-width: 520px; }
.fill label { margin: 0; }
.boxes { display: grid; grid-template-columns: repeat(2, 1fr); align-items: end; gap: 8px; }
.boxes.three { grid-template-columns: repeat(3, 1fr); }
.fill .hint { margin: 0; }
.made { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 10px; }
.made > button { min-height: 46px; }
.made p { margin: 6px 0; }
.again { color: var(--warn); }
</style>
