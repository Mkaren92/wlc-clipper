// What is open on the Cards, Combine and Compilations pages, with everything changed there and not
// saved yet. It is kept here and not inside the pages, so nothing is lost by going to another page,
// by opening another match, or by going on working while a save is on its way (all three threw work
// away until 2026-12-22). It is kept until the browser's tab is closed or reloaded, and the browser
// asks before that.
import { computed, reactive, ref } from 'vue';

const copy = (value) => JSON.parse(JSON.stringify(value));
const NEW = 'new:';

/**
 * @param {(value: any) => string} textOf   what of a thing is the owner's to save, as text: two equal texts need no save
 * @param {{ held?: string[], inPlace?: boolean }} [options]
 *   `held`: what the server adds to it (a made video), which is taken over whatever was changed here;
 *   `inPlace`: a save leaves the open one as it stands, for a page whose players would start over
 */
export function createDrafts(textOf, { held = [], inPlace = false } = {}) {
  const current = ref(null);
  const savedText = ref('');
  /** The open one's id, or a mark of its own for one that was never saved. */
  const openKey = ref('');
  /** Which one a notice in the side column asked to see. */
  const wanted = ref('');
  /** Changed and put aside: key -> { value, savedText }. */
  const kept = reactive({});
  const unsaved = computed(() => current.value !== null && textOf(current.value) !== savedText.value);
  let made = 0;

  function show(key, value, text) {
    openKey.value = key;
    current.value = value;
    savedText.value = text;
  }
  function putAside() {
    if (unsaved.value) kept[openKey.value] = { value: current.value, savedText: savedText.value };
  }
  function takeBack(key) {
    const left = kept[key];
    delete kept[key];
    return left;
  }

  return {
    current, unsaved, openKey, wanted, kept,

    /** Open a saved one: as it was left when something in it is not saved yet, else as it is saved. */
    open(saved) {
      putAside();
      const left = takeBack(saved.id);
      if (!left) {
        const value = copy(saved);
        return show(saved.id, value, textOf(value));
      }
      for (const field of held) left.value[field] = saved[field];
      show(saved.id, left.value, left.savedText);
    },
    /** Open one that is not saved anywhere. An empty one is nothing to lose until something is typed; a copy is. */
    openNew(value, { worthKeeping = false } = {}) {
      putAside();
      show(`${NEW}${++made}`, value, worthKeeping ? '' : textOf(value));
    },
    /** Open one that was never saved and was put aside. */
    resume(key) {
      putAside();
      const left = takeBack(key);
      if (left) show(key, left.value, left.savedText);
    },
    /** The ones never saved that wait: [key, value]. */
    waitingNew: () => Object.entries(kept).filter(([key]) => key.startsWith(NEW)).map(([key, { value }]) => [key, value]),
    isNew: () => openKey.value.startsWith(NEW),
    /** Close what is open, without keeping what was changed in it. */
    close: () => show('', null, ''),
    /** One was deleted: nothing of it is kept. */
    remove(id) {
      delete kept[id];
      if (openKey.value === id) show('', null, '');
    },

    /**
     * A save was answered. `editing` is what was open when it was sent, `sent` its text then. What was
     * changed since stays, and is not saved yet; the answer replaces only what nobody touched.
     *
     * @returns {boolean} whether something was changed meanwhile
     */
    settle(editing, sent, saved) {
      const changed = textOf(editing) !== sent;
      let value = editing;
      if (changed || inPlace) {
        editing.id = saved.id;
        for (const field of held) editing[field] = saved[field];
      } else value = copy(saved);
      const text = changed ? sent : textOf(value);
      if (current.value === editing) {
        show(saved.id, value, text);
        return changed;
      }
      // Another one was opened while it was being saved.
      for (const [key, left] of Object.entries(kept)) {
        if (left.value !== editing) continue;
        delete kept[key];
        if (changed) kept[saved.id] = { value: editing, savedText: text };
      }
      return changed;
    },

    /** Which one a page shows when it is opened: the one a notice asked for, else the last one open, else the first. */
    pick(list) {
      const key = wanted.value || openKey.value;
      wanted.value = '';
      return list.find((one) => one.id === key) ?? list[0] ?? null;
    },
    /** Whether anything waits to be saved, open or put aside. */
    waiting: () => unsaved.value || Object.keys(kept).length > 0,
  };
}

/** By the page's name in the address. */
export const drafts = {
  cards: createDrafts((match) => JSON.stringify(match)),
  combine: createDrafts(({ result: _result, ...settings }) => JSON.stringify(settings), { held: ['result'], inPlace: true }),
  compilations: createDrafts(({ name, preset, items, post, outline }) => JSON.stringify({ name, preset, items, post, outline }), { held: ['final', 'description', 'made'] }),
};

globalThis.addEventListener?.('beforeunload', (event) => {
  if (!Object.values(drafts).some((one) => one.waiting())) return;
  event.preventDefault();
  event.returnValue = '';
});
