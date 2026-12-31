// "Make the videos" (asked for on 2026-12-31): a planned match's video with only the phone at hand.
// One run finds the reactions in the recordings, cuts their clips, makes the cards and generates two
// videos: one with the clips it is sure or almost sure of, and one with the sure ones alone. The owner
// watches the first in YouTube Studio and publishes one of the two.
//
// This is the one place where a found clip goes into a video before the owner has looked at it, and it
// was asked for as exactly that. Both videos are new compilations, uploaded only when the owner says so
// and always as private (server/matchVideos.js).
import { readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { matchScore } from '../cards/config.js';
import { readMatch } from '../cards/match.js';
import { buildCompilation, lendSegments } from '../compilation/build.js';
import { creditsOf, fansIn, STANDING_POST, suggestHashtags, suggestTags, titleIdeas } from '../compilation/description.js';
import { called, CARD_KINDS, cardsProblem, videoItems } from '../compilation/draft.js';
import { compilationDir, deleteCompilation, listCompilations, newCompilationId, readTimeline, saveTimeline } from '../compilation/timeline.js';
import { madeName } from '../fetchLink.js';
import { markName } from '../marks/marks.js';
import { ENOUGH_ALMOST } from '../marks/react.js';
import { halfOf, parseTypedTime } from '../marks/sums.js';
import { creditPictures } from '../pictures.js';
import { probe } from '../probe.js';
import { STOPPED, stopSignalHere } from '../run.js';
import { creditLinks, readSources } from '../sources.js';
import { readTeams } from '../teams.js';
import { actionText } from './actions.js';
import { cardsOf, makeCards, markOf } from './cards.js';
import { changePlan, readPlans } from './plans.js';

/** The two videos, by what is in them. */
export const VIDEO_KINDS = { all: 'sure and almost sure clips', sure: 'only sure clips' };

const hasClips = (one) => CARD_KINDS.includes(one.kind);

/**
 * Why a match's videos cannot be made now, in words for the owner, or ''.
 *
 * @param {object} given
 * @param {object[]} given.actions
 * @param {{ here: number, running: number }} given.files   its streams recorded here, and the recordings still going
 * @param {boolean} given.drawn   whether its cards are made and drawn as they are now
 * @param {boolean} given.page    whether a page of the dashboard is open: only that can draw them
 */
export function whyNoVideo({ actions, files, drawn, page }) {
  const problem = cardsProblem(actions);
  if (problem) return problem;
  if (!actions.some((one) => hasClips(one) && one.time)) return 'Give the goals their time on the match clock: the clips are looked for by it.';
  if (files.running > 0) return 'Its streams are still being recorded. Press “The match has ended”: they stop two minutes later.';
  if (files.here < ENOUGH_ALMOST) return `${files.here === 1 ? '1 of its streams is' : `${files.here} of its streams are`} recorded on this computer. With fewer than ${ENOUGH_ALMOST}, no reaction can be found surely enough.`;
  if (!drawn && !page) return 'The cards are drawn by the dashboard\'s own page, and it is not open in the PC\'s browser. Open it there first.';
  return '';
}

export const thumbnailFile = (dataDir, compilation) => path.join(compilationDir(dataDir, compilation), 'thumbnail.jpg');
const isThere = (file) => stat(file).then((info) => info.isFile(), () => false);

/** Keep the thumbnail a dashboard page drew for one of these videos: the phone cannot draw it, so it has to be there when the owner presses Upload. */
export async function saveThumbnail(dataDir, compilation, image) {
  await readTimeline(dataDir, compilation); // throws unless it is a saved compilation
  const file = thumbnailFile(dataDir, compilation);
  await writeFile(`${file}.writing`, image);
  await rename(`${file}.writing`, file);
}

/**
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.inDir      the videos folder, where clips are
 * @param {string} options.soundsDir
 * @param {ReturnType<import('../marks/find.js').createFinder>} options.finder
 * @param {ReturnType<import('../record.js').createRecorder>} options.recorder
 * @param {(library: string, name: string) => Promise<string>} options.resolveVideo
 * @param {() => boolean} options.pageOpen   whether a page of the dashboard has asked for something to draw lately
 * @param {typeof buildCompilation} [options.build]   replaced in tests
 * @param {{ every: number, cards: number, thumbnails: number }} [options.waits]   how often to look, and how long to wait, for what a page draws
 */
export function createVideoMaker({ dataDir, inDir, soundsDir, finder, recorder, resolveVideo, pageOpen, build = buildCompilation, waits = { every: 1000, cards: 3 * 60_000, thumbnails: 2 * 60_000 } }) {
  /** The compilations of a run that is going on. */
  const making = new Set();

  const planOf = async (id) => {
    const plan = (await readPlans(dataDir)).find((one) => one.id === id);
    if (!plan) throw new Error('No such planned match.');
    return plan;
  };

  /** Look until it is so. False when it took too long; a stopped job ends the waiting. */
  async function until(isSo, long) {
    const signal = stopSignalHere();
    for (const end = Date.now() + long; ;) {
      if (signal?.aborted) throw new Error(STOPPED);
      if (await isSo()) return true;
      if (Date.now() >= end) return false;
      await new Promise((resolve) => setTimeout(resolve, waits.every));
    }
  }

  /** The clips the owner marked by hand before, whatever they were named after: they carry the mark (goalTag). */
  async function ownClips(recordings, asked) {
    const names = await readdir(inDir).catch(() => []);
    const own = [];
    for (const { url, channel, videoId } of recordings) {
      for (const { key, time, half } of asked) {
        if (own.some((clip) => clip.action === key && clip.url === url)) continue; // a stream may have two recordings
        const made = markName({ channel, fileId: videoId, seconds: time, half });
        for (const file of names.filter((name) => madeName(name) === made)) {
          if ((await probe(path.join(inDir, file)).catch(() => null))?.goalMark === undefined) continue;
          own.push({ action: key, url, file, sure: true });
          break;
        }
      }
    }
    return own;
  }

  /** The sentences that are the same under every video, from the compilation saved last. */
  async function standingPost() {
    const all = await Promise.all((await listCompilations(dataDir)).map(async (one) => ({ post: one.post, at: (await stat(path.join(compilationDir(dataDir, one.id), 'timeline.json'))).mtimeMs })));
    const last = all.sort((a, b) => b.at - a.at)[0];
    return last ? Object.fromEntries(STANDING_POST.map((key) => [key, last.post[key]])) : {};
  }

  /**
   * @param {string} planId
   * @param {(step: string, detail?: object) => void} [onStep]
   */
  async function make(planId, onStep = () => {}) {
    const before = await planOf(planId);
    const ids = new Set(before.recorded.map((one) => one.videoId));
    const all = (await recorder.list()).filter((one) => ids.has(one.videoId));
    const recordings = all.filter((one) => one.bytes > 0);
    const cards = await cardsOf(dataDir, before);
    const asIs = Boolean(cards && !cards.changed);
    const problem = whyNoVideo({
      actions: before.actions, drawn: asIs && cards.drawn, page: pageOpen(),
      files: { here: new Set(recordings.map((one) => one.videoId)).size, running: all.filter((one) => one.status === 'recording' || one.why === 'retrying').length },
    });
    if (problem) throw new Error(problem);

    // First, so that they are drawn while the reactions are looked for. Cards that say what was
    // entered are left alone: the owner may have changed them on the Cards page.
    if (!asIs) await makeCards(dataDir, planId);
    const plan = await planOf(planId);
    const [sources, teams] = await Promise.all([readSources(dataDir), readTeams(dataDir)]);
    const nameOf = (videoId) => {
      const { source } = plan.recorded.find((one) => one.videoId === videoId) ?? {};
      const channel = recordings.find((one) => one.videoId === videoId)?.channel;
      const known = sources.find((one) => one.id === source) ?? sources.find((one) => one.name === channel);
      return { source: known?.id ?? source ?? null, credit: (known?.name ?? channel ?? '').slice(0, 60) };
    };

    const urls = [...new Set(recordings.map((one) => one.url))];
    const timed = plan.actions.filter((one) => hasClips(one) && one.time).map((one) => {
      const { seconds, half } = parseTypedTime(one.time);
      return { key: one.id, time: seconds, half: half ?? halfOf(seconds), label: actionText(one, plan), tap: one.at, marks: [] };
    });
    const own = await ownClips(recordings, timed);
    const asked = timed.map((action) => ({ ...action, done: own.filter((clip) => clip.action === action.key).map((clip) => clip.url) }));
    const { cells } = asked.every((action) => action.done.length === urls.length) ? { cells: [] }
      : await finder.find({ streams: urls, actions: asked, kickoff: plan.kickoff, almost: true, onStep });
    const clips = [
      ...own,
      // One kept is the owner's own under that name.
      ...cells.filter((cell) => cell.clip || cell.kept).map((cell) => ({ action: cell.key, url: cell.url, file: cell.clip ?? cell.kept, sure: cell.sure || Boolean(cell.kept) })),
    ].map((clip) => ({ ...clip, ...nameOf(recordings.find((one) => one.url === clip.url).videoId) }));
    if (clips.length === 0) throw new Error('No reaction was found surely enough, so there is nothing to make a video of. The goals can be marked by hand on the Download page.');

    onStep('cards');
    if (!await until(async () => (await cardsOf(dataDir, await planOf(planId)))?.drawn, waits.cards)) {
      throw new Error('The cards were not drawn: the dashboard\'s page has to be open in the PC\'s browser, and not asleep in a hidden tab. Open it and press this again.');
    }

    const match = await readMatch(dataDir, (await planOf(planId)).cards.match);
    const wanted = [
      ...(clips.some((clip) => !clip.sure) ? [{ which: 'all', clips }] : []),
      ...(clips.some((clip) => clip.sure) ? [{ which: 'sure', clips: clips.filter((clip) => clip.sure) }] : []),
    ].map((video) => ({ ...video, items: videoItems({ match, home: plan.home, away: plan.away, clips: video.clips, teams, sources }) }));
    const standing = await standingPost();
    const titles = new Set();
    const mine = [];
    try {
      for (const video of wanted) {
        const credits = creditsOf(video.items);
        const fans = fansIn(match, credits.map((credit) => sources.find((one) => one.name.toLowerCase() === credit.toLowerCase())?.clubs ?? []));
        // Its text tells of what is in it: a red card nobody was heard at is not in the video. Goals always are.
        const shown = { ...match, cards: match.cards.filter((card) => video.items.some((item) => item.cardId === card.id)) };
        const ideas = titleIdeas(shown, matchScore(match), fans);
        const name = `${match.home} v ${match.away}`.slice(0, 60) + (video.which === 'sure' && wanted.length > 1 ? ' (only sure)' : '');
        const timeline = await saveTimeline(dataDir, {
          id: await newCompilationId(dataDir, name), name, preset: 'landscape', items: video.items,
          // The two get different titles, so they can be told apart on YouTube.
          post: { ...standing, title: ideas.find((idea) => !titles.has(idea)) ?? ideas[0], hashtags: suggestHashtags(shown), tags: suggestTags(shown, matchScore(match), credits).join(', ') },
        });
        titles.add(timeline.post.title);
        making.add(timeline.id);
        mine.push(timeline.id);
        video.timeline = timeline;
      }

      const [links, pictures] = [creditLinks(sources), await creditPictures(dataDir, sources)];
      const made = [];
      // A clip that was in the videos made of this match before, or is in the first of these, is not encoded again.
      const lenders = (plan.videos?.made ?? []).map((one) => one.compilation);
      for (const [index, { which, timeline, clips: inIt }] of wanted.entries()) {
        for (const lender of lenders) await lendSegments(dataDir, lender, timeline.id);
        const step = { video: index + 1, videos: wanted.length, total: timeline.items.length };
        onStep('items', { ...step, done: 0 });
        let done = 0;
        const built = await build({
          timeline, dataDir, resolveVideo, soundsDir, links, pictures,
          onProgress: (progress) => {
            if (progress.joining) return onStep('joining', step);
            if (progress.status !== 'working') done += 1;
            onStep('items', { ...step, done });
          },
        });
        lenders.push(timeline.id);
        const checks = [];
        let at = 0;
        for (const [i, item] of timeline.items.entries()) {
          const clip = item.kind === 'video' && inIt.find((one) => one.file === item.name);
          if (clip && !clip.sure) checks.push({ at: Math.floor(at), action: called(plan.actions.find((one) => one.id === clip.action)), who: clip.credit });
          at += built.items[i].seconds;
        }
        made.push({ which, compilation: timeline.id, seconds: built.seconds, clips: inIt.length, checks });
      }

      // They go up without one if no page draws it: the video is what matters.
      onStep('thumbnails');
      if (pageOpen()) await until(async () => (await Promise.all(mine.map((id) => isThere(thumbnailFile(dataDir, id))))).every(Boolean), waits.thumbnails);

      const streams = [...ids];
      const missing = plan.actions.filter(hasClips).flatMap((action) => {
        const without = streams.filter((videoId) => !clips.some((clip) => clip.action === action.id && recordings.some((one) => one.url === clip.url && one.videoId === videoId)));
        if (without.length === 0) return [];
        if (without.length === streams.length) return [`${called(action)}: no clip${action.kind === 'goal' ? ', only its card' : ', so its card is left out'}.`];
        return [`${called(action)}: no clip from ${without.map((videoId) => nameOf(videoId).credit || videoId).join(', ')}.`.slice(0, 2000)];
      });
      await changePlan(dataDir, planId, () => ({ videos: { at: Date.now(), of: markOf(plan.actions), made, missing } }));
      return { made, missing };
    } catch (error) {
      // Half a run is of no use, and these two were made by it a moment ago.
      for (const id of mine) await deleteCompilation(dataDir, id).catch(() => {});
      throw error;
    } finally {
      for (const id of mine) making.delete(id);
    }
  }

  /** The videos made here whose thumbnail no page has drawn yet, as their timelines. */
  async function undrawn() {
    const ids = [...making, ...(await readPlans(dataDir)).flatMap((plan) => plan.videos?.made ?? []).map((one) => one.compilation)];
    const all = await Promise.all([...new Set(ids)].map(async (id) => (await isThere(thumbnailFile(dataDir, id)) ? null : readTimeline(dataDir, id).catch(() => null))));
    return all.filter(Boolean);
  }

  return { make, undrawn };
}
