// Makes the draft of a match's video (src/compilation/draft.js): the match with its cards' pictures,
// then the compilation, always as new ones, so nothing the owner has changed is written over.
// Kept outside the panel, so it goes on, and its answer is still there, after another page was opened.
import { reactive } from 'vue';
import { draftOf, forMatch } from '../../src/compilation/draft.js';
import { STANDING_POST } from '../../src/compilation/description.js';
import { madeName } from '../../src/fetchLink.js';
import { api } from './api.js';
import { saveCardPictures } from './cardPng.js';
import { drafts } from './drafts.js';

export const drafting = reactive({
  busy: false,
  /** Which of the three matches it is for, and what came of it. */
  match: -1,
  error: '',
  made: /** @type {null | { id: string, name: string, clips: number, notes: string[] }} */ (null),
});

/** The channel a clip is from, by the start of its name; the longest one that fits. */
function sourceOf(file, { sources, prefixes }) {
  return sources.filter((source) => madeName(file).startsWith(`${prefixes[source.id]}_`))
    .sort((a, b) => prefixes[b.id].length - prefixes[a.id].length)[0] ?? null;
}

/**
 * @param {number} match
 * @param {{ home: string, away: string, fullTime?: object | null, actions: object[] }} given
 *   as `draftOf` takes them, with `marked`: for each stream, its link, what it is called and its clip's file (or none)
 */
export async function makeDraft(match, { home, away, fullTime = null, actions }) {
  if (drafting.busy) return;
  Object.assign(drafting, { busy: true, match, error: '', made: null });
  let saved = null;
  try {
    const [videos, channels, teams, library, compilations] = await Promise.all([api.videos(), api.sources(), api.teams(), api.clubs(), api.compilations()]);
    const there = new Set(videos.map((video) => video.name));
    // A finished stream is known here by its link alone, but its other clips say whose it is.
    const known = {};
    for (const { url, clip } of actions.flatMap((action) => action.marked)) known[url] ??= sourceOf(clip, channels)?.name;
    const draft = draftOf({
      home, away, fullTime, library, sources: channels.sources, teams: teams.teams ?? teams,
      actions: actions.map(({ marked, ...action }) => ({
        ...action,
        // A clip deleted since is as good as none.
        clips: marked.filter(({ clip }) => there.has(clip)).map(({ clip }) => {
          const source = sourceOf(clip, channels);
          return { file: clip, source: source?.id ?? null, credit: source?.name ?? '' };
        }),
        missing: marked.filter(({ clip }) => !there.has(clip)).map(({ url, name }) => known[url] ?? name),
      })),
    });
    saved = await api.createMatch(draft.match);
    await saveCardPictures(saved);
    // The sentences that are the same under every video, as a new compilation gets them.
    const before = drafts.compilations.current.value ?? compilations.at(-1);
    const post = before?.post ? Object.fromEntries(STANDING_POST.map((key) => [key, before.post[key]])) : {};
    const name = `${saved.home} v ${saved.away}`.slice(0, 80);
    const made = await api.createCompilation({ name, preset: 'landscape', items: forMatch(draft.items, saved.id), post });
    drafting.made = { id: made.id, name, clips: draft.clips, notes: draft.notes };
  } catch (e) {
    drafting.error = e.message;
    // Half a draft is of no use: the match made a moment ago goes again.
    if (saved) await api.deleteMatch(saved.id).catch(() => { drafting.error += ` The match ${saved.home} v ${saved.away} was made and is on the Cards page.`; });
  }
  drafting.busy = false;
}

export function openDraft() {
  drafts.compilations.wanted.value = drafting.made.id;
  location.hash = 'compilations';
}
