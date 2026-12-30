<script setup>
// What happened in a match: one tap keeps the kind and the moment, the rest can be filled in after.
import { computed, reactive, ref } from 'vue';
import { ACTION_KINDS, kindLabel } from '../../../src/matchDay/actions.js';
import { drop, put, take, waiting } from '../actions.js';
import Icon from './Icon.vue';
import TrashButton from './TrashButton.vue';

const props = defineProps({ match: { type: Object, required: true } });
const emit = defineEmits(['answer']);
const answered = (answer) => emit('answer', answer);

const open = ref(''); // the action whose team and time are being filled in
const removing = ref('');
const draft = reactive({ kind: '', team: null, minute: '', added: '', second: '', note: '' });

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
  Object.assign(draft, { kind: one.kind, team: one.team, minute: found[1] ?? '', added: found[2] ?? '', second: found[3] ?? '', note: one.note ?? '' });
  open.value = one.id;
  removing.value = '';
}
function add(kind) {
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
function save(one) {
  put(props.match.id, { id: one.id, kind: draft.kind, team: draft.team, time: typedTime(), note: draft.note.trim(), pressed: one.pressed ?? one.at }, answered);
  open.value = '';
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
          <span class="what"><strong>{{ kindLabel(one.kind) }}</strong> {{ teamName(one.team) }} <template v-if="one.note">· {{ one.note }}</template>
            <small class="muted">{{ one.time ? `${one.time} on the match clock` : 'no match time yet' }} · pressed at {{ time(one.at) }}</small></span>
          <span v-if="one.waits && !one.error" class="chip warn">not sent yet</span>
          <button v-if="open !== one.id" class="small" @click="edit(one)">{{ one.time && one.team ? 'Change' : 'Fill in' }}</button>
          <TrashButton :label="`Remove ${kindLabel(one.kind)}`" @click="removing = one.id" />
        </div>
        <p v-if="one.error" class="error" role="alert">{{ one.error }} <button class="small" @click="drop(one.id)">Undo this change</button></p>
        <div v-if="removing === one.id" class="confirm" role="alertdialog">
          <span>Remove this {{ kindLabel(one.kind).toLowerCase() }}?</span>
          <button class="small danger" @click="remove(one)">Remove</button>
          <button class="small" @click="removing = ''">Cancel</button>
        </div>
        <form v-if="open === one.id" class="fill" @submit.prevent="save(one)">
          <div class="pick" role="group" aria-label="Kind">
            <button v-for="kind in ACTION_KINDS" :key="kind.id" type="button" :class="{ primary: draft.kind === kind.id }" :aria-pressed="draft.kind === kind.id" @click="draft.kind = kind.id">{{ kind.label }}</button>
          </div>
          <div class="pick" role="group" aria-label="Team">
            <button v-for="side in ['home', 'away']" :key="side" type="button" :class="{ primary: draft.team === side }" :aria-pressed="draft.team === side" @click="draft.team = draft.team === side ? null : side">{{ teamName(side) }}</button>
          </div>
          <div class="clock">
            <label>Minute<input v-model="draft.minute" type="text" inputmode="numeric" pattern="\d{1,3}" maxlength="3" placeholder="45" /></label>
            <label>+ added<input v-model="draft.added" type="text" inputmode="numeric" pattern="\d{1,2}" maxlength="2" placeholder="–" /></label>
            <label>Seconds<input v-model="draft.second" type="text" inputmode="numeric" pattern="[0-5]?\d" maxlength="2" placeholder="00" /></label>
          </div>
          <label>Note<input v-model="draft.note" type="text" maxlength="60" placeholder="scorer, or what happened" /></label>
          <div class="pick"><button class="primary">Save</button><button type="button" @click="open = ''">Later</button></div>
        </form>
      </li>
    </ul>
    <p class="hint">Tap the moment it happens: the action is kept at once. The team and the time on the match clock can wait. A goal in added time of the first half is minute 45, + added 2.</p>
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
.clock { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
</style>
