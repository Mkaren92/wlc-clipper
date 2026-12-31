// A match day by itself: looks for each planned match's streams, starts recording them five minutes
// before kick-off, and stops them when the owner says the match has ended (asked for on 2026-12-30).
//
// It works by looking at the clock every few seconds, never by one long wait: a PC that slept, or a
// dashboard started again in the middle of a match, goes on from what is saved.
//
// It does nothing the owner could not do by hand. Recordings are started and stopped only through
// the recorder (src/record.js), with every rule it has: agreed channels, live streams, the 3 hours.
import { statfs } from 'node:fs/promises';
import { checkLive } from '../live.js';
import { cardsOf } from './cards.js';
import { choose, importance, listsOf, MATCH_DAY_MAX } from './choose.js';
import { changePlan, readPlans } from './plans.js';
import { readTitle } from './titles.js';

const MINUTE = 60_000;
/** The streams are looked for from this long before kick-off. */
export const LOOK_BEFORE = 30 * MINUTE;
/** Recording starts this long before kick-off. */
export const RECORD_BEFORE = 5 * MINUTE;
/** Streams that come late are taken until this long after kick-off. */
export const LATE_UNTIL = 30 * MINUTE;
/** Until this long before kick-off a place is kept for a favourite who is not live; streams are started one by one, which takes a while. */
export const HOLD_UNTIL = 2 * MINUTE;
/** A streamer whose stream ended and who comes back with a new one is looked for until this long after kick-off. */
export const BACK_UNTIL = 105 * MINUTE;
/** Recordings go on this long after the owner says the match has ended: a streamer sees the end later. */
export const AFTER_END = 2 * MINUTE;
/** With nobody saying it ended, a match is over after this: the recordings' own limit is 3 hours. */
export const LONGEST = 3 * 3600_000;
// How often the match's streamers are asked about: rarely while there is time, often around the start.
const EVERY = 5 * MINUTE;
const EVERY_NEAR = 2 * MINUTE;
const NEAR = 10 * MINUTE;
// A stream that could not be started is tried this many times.
const TRIES = 3;
/** What a recording takes, for the disk: measured at about 20 MB a minute (src/record.js), for two hours. */
export const BYTES_EACH = 2.4e9;

const isYoutube = (source) => /^https:\/\/(?:www\.|m\.)?youtube\.com\//.test(source.url);
const watchUrl = (videoId) => `https://www.youtube.com/watch?v=${videoId}`;

/**
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.recordingsDir
 * @param {ReturnType<import('../record.js').createRecorder>} options.recorder
 * @param {import('../fetch.js').Downloader} options.downloader
 * @param {() => Promise<import('../sources.js').Source[]>} options.sources
 * @param {() => Promise<import('../teams.js').Team[]>} options.teams
 * @param {() => Promise<string[]>} options.clubs   every club's name, to notice a title about another match
 * @param {() => number} [options.now]   the clock; replaced in tests
 * @param {(dir: string) => Promise<number | null>} [options.freeSpace]
 */
export function createMatchDay({ dataDir, recordingsDir, recorder, downloader, sources, teams, clubs, now = Date.now, freeSpace = (dir) => statfs(dir).then((disk) => disk.bavail * disk.bsize, () => null) }) {
  /** What the last look found, by plan: when, and each streamer's stream. Not kept on disk: it is old in minutes. */
  const looks = new Map();
  /** Why a stream could not be started, by plan and stream. */
  const problems = new Map();
  /** The matches whose recordings were stopped: a stream recorded by hand afterwards is not theirs to stop. */
  const stopped = new Set();
  let timer = null;

  const startsAt = (plan) => plan.kickoff - RECORD_BEFORE;
  const over = (plan) => plan.endedAt !== null || now() >= startsAt(plan) + LONGEST;
  function phaseOf(plan) {
    if (plan.endedAt !== null) return now() < plan.endedAt + AFTER_END ? 'ending' : 'ended';
    if (over(plan)) return 'ended';
    if (now() >= startsAt(plan)) return 'recording';
    return now() >= plan.kickoff - LOOK_BEFORE ? 'looking' : 'planned';
  }

  /** Everything the choice is made from, read once. */
  async function read() {
    const [plans, all, order, names] = await Promise.all([readPlans(dataDir), sources(), teams(), clubs()]);
    return { plans, order, names, known: new Map(all.filter((source) => source.status === 'agreed' && isYoutube(source)).map((source) => [source.id, source])) };
  }

  /** A match's streamers, each with their stream and what is made of it. */
  function candidatesOf(plan, { order, names, known, plans }) {
    const found = looks.get(plan.id)?.channels ?? {};
    // Another match planned for about the same time is one a title may be about, listed club or not.
    const others = plans.filter((one) => one.id !== plan.id).flatMap((one) => [one.home, one.away]);
    const lists = listsOf(plan, order).map((list) => ({ ...list, ids: list.ids.filter((id) => known.has(id)) }));
    const people = new Map();
    for (const list of lists) {
      list.ids.forEach((id, at) => {
        if (people.has(id)) {
          people.get(id).places.push({ team: list.team, place: at + 1 });
          return;
        }
        const stream = found[id];
        const live = stream ? stream.live : undefined; // undefined: not asked yet; null: could not be asked
        const fits = live ? readTitle(stream.title, { home: plan.home, away: plan.away, clubs: [...names, ...others], started: stream.started, kickoff: plan.kickoff }) : null;
        const pick = plan.picks[id];
        const said = pick === 'no' ? 'no' : live && pick === stream.videoId ? 'yes' : null;
        const state = said === 'no' ? 'no' : !live ? 'waiting' : said === 'yes' ? 'yes' : fits === 'match' ? 'sure' : 'no';
        people.set(id, { id, name: known.get(id).name, places: [{ team: list.team, place: at + 1 }], live, fits, said, state, ...(live ? { videoId: stream.videoId, url: stream.url, title: stream.title, viewers: stream.viewers } : {}) });
      });
    }
    return { lists, people };
  }

  /** The streamers that would be recorded. A link given by hand takes a place of its own. */
  const chosenOf = (plan, { lists, people }, hold) => choose({ lists, count: Math.max(0, plan.count - plan.links.length), stateOf: (id) => people.get(id).state, hold });

  /** Ask YouTube which of a match's streamers are live, without the sign-in and nobody else. */
  async function look(plan, state) {
    const wanted = new Set(listsOf(plan, state.order).flatMap((list) => list.ids));
    const channels = await checkLive({ sources: [...state.known.values()].filter((source) => wanted.has(source.id) && plan.picks[source.id] !== 'no'), downloader });
    // One that could not be asked this time keeps what was known of it for one more look.
    const before = looks.get(plan.id)?.channels ?? {};
    for (const [id, one] of Object.entries(channels)) if (one.live === null && before[id]?.live && !before[id].stale) channels[id] = { ...before[id], stale: true };
    looks.set(plan.id, { at: now(), channels });
  }

  const running = (one) => one.status === 'recording' || one.why === 'retrying';
  /** The streamers of a match whose every recorded stream has ended by itself: they may come back with a new one. */
  function goneOf(plan, recordings) {
    const over = (videoId) => {
      const files = recordings.filter((one) => one.videoId === videoId);
      return files.length > 0 && !files.some(running) && files[0].why === 'stream-ended';
    };
    const sources = [...new Set(plan.recorded.map((one) => one.source))].filter(Boolean);
    return new Set(sources.filter((id) => plan.recorded.filter((one) => one.source === id).every((one) => over(one.videoId))));
  }
  /** Whether it is time to ask about a match's streamers again. */
  function lookIsDue(plan, gone) {
    const phase = phaseOf(plan);
    if (phase !== 'looking' && phase !== 'recording') return false;
    // Once the match is well under way only a match with nothing recorded is still looked for.
    const back = gone.size > 0 && now() <= plan.kickoff + BACK_UNTIL;
    if (phase === 'recording' && !back && (plan.recorded.length >= plan.count || (now() > plan.kickoff + LATE_UNTIL && plan.recorded.length > 0))) return false;
    const last = looks.get(plan.id)?.at;
    const every = Math.abs(now() - plan.kickoff) <= NEAR ? EVERY_NEAR : EVERY;
    // The first recordings start from a fresh answer.
    if (last !== undefined && last < startsAt(plan) - MINUTE && now() >= startsAt(plan) && plan.recorded.length === 0) return true;
    return last === undefined || now() - last >= every;
  }

  /** Start what a match should be recording and is not. */
  async function fill(plan, state) {
    const failed = problems.get(plan.id) ?? new Map();
    problems.set(plan.id, failed);
    const start = async (videoId, source, name) => {
      const entry = failed.get(videoId);
      if (entry && entry.tries >= TRIES) return;
      const recordings = await recorder.list();
      const active = recordings.filter(running);
      const there = active.some((one) => one.videoId === videoId);
      if (!there && active.length >= MATCH_DAY_MAX) {
        failed.set(videoId, { name, tries: 0, message: `Not started: ${MATCH_DAY_MAX} streams are being recorded already.` });
        return;
      }
      // Looked at again right before each start: "The match has ended" may have been pressed meanwhile.
      const fresh = (await readPlans(dataDir)).find((one) => one.id === plan.id);
      if (!fresh || over(fresh) || fresh.recorded.some((one) => one.videoId === videoId && there)) return;
      if (source && fresh.picks[source] === 'no') return;
      // Written down before it starts, so one that is starting is stopped with the rest.
      const remember = (own) => changePlan(dataDir, plan.id, (one) => ({ recorded: [...one.recorded.filter((known) => known.videoId !== videoId), { videoId, source, own }] }));
      if (there) {
        await remember(false);
        return;
      }
      await remember(true);
      try {
        const made = await recorder.start({ url: watchUrl(videoId) });
        failed.delete(videoId);
        const after = (await readPlans(dataDir)).find((one) => one.id === plan.id);
        if (!after || (over(after) && phaseOf(after) !== 'ending')) recorder.stop(made.id);
      } catch (error) {
        await changePlan(dataDir, plan.id, (one) => ({ recorded: one.recorded.filter((known) => known.videoId !== videoId) })).catch(() => {});
        failed.set(videoId, { name, tries: (entry?.tries ?? 0) + 1, message: error.message.split('\n')[0] });
      }
    };

    // Ended by a dashboard that was closed or crashed, not by the stream or the owner: go on.
    const recordings = await recorder.list();
    for (const one of plan.recorded.filter((known) => known.own)) {
      const files = recordings.filter((recording) => recording.videoId === one.videoId);
      if (files.length > 0 && !files.some(running) && files[0].why === 'closed') await start(one.videoId, one.source, files[0].channel);
    }
    const recorded = new Set(plan.recorded.map((one) => one.videoId));
    for (const videoId of plan.links) if (!recorded.has(videoId)) await start(videoId, null, watchUrl(videoId));

    const known = candidatesOf(plan, state);
    const have = new Set(plan.recorded.map((one) => one.source));
    const gone = goneOf(plan, recordings);
    // A streamer already recorded keeps their place, whatever their channel shows now. One whose stream
    // ended early gives it up while others are still being taken.
    const late = now() > plan.kickoff + LATE_UNTIL;
    for (const id of have) if (id && known.people.has(id) && (late || !gone.has(id))) known.people.get(id).state = 'yes';
    // Before kick-off a favourite who is not live yet is waited for; then the next one takes the place.
    for (const id of chosenOf(plan, known, now() < plan.kickoff - HOLD_UNTIL)) {
      const one = known.people.get(id);
      if (!one.live || recorded.has(one.videoId)) continue;
      // Back with a new stream: only when that one is this match too.
      if (have.has(id) && !(gone.has(id) && (one.fits === 'match' || one.said === 'yes'))) continue;
      await start(one.videoId, id, one.name);
    }
  }

  /** Stop what this desk started for a match. A stream another match still needs goes on. */
  async function stopFor(plan, plans) {
    const needed = new Set(plans.filter((one) => one.id !== plan.id && !over(one)).flatMap((one) => one.recorded.map((known) => known.videoId)));
    // Started by this desk, for this match or for one that shared the stream and has ended before it.
    const started = new Set(plans.flatMap((one) => one.recorded.filter((known) => known.own).map((known) => known.videoId)));
    const mine = new Set(plan.recorded.map((one) => one.videoId).filter((videoId) => started.has(videoId) && !needed.has(videoId)));
    for (const one of await recorder.list()) if (running(one) && mine.has(one.videoId)) recorder.stop(one.id);
    stopped.add(plan.id); // one that was being started meanwhile looks for itself (see `start` in `fill`)
  }

  let turn = Promise.resolve();
  /** Look at the clock once and do what is due. One at a time: a second one waits for the first. */
  function tick() {
    const done = turn.then(async () => {
      let state = await read();
      // The most important match first, so it gets the places when there are too few.
      const ids = [...state.plans].sort((a, b) => importance(a, state.order) - importance(b, state.order) || a.kickoff - b.kickoff).map((plan) => plan.id);
      const work = async (id) => {
        const plan = state.plans.find((one) => one.id === id);
        if (!plan) return;
        const phase = phaseOf(plan);
        if (phase === 'planned' || phase === 'ending') return;
        if (phase === 'ended') {
          // Only one that ended a moment ago: a recording made of the same stream later is not this match's.
          if (!stopped.has(id) && now() - (plan.endedAt ?? startsAt(plan) + LONGEST) < 30 * MINUTE) await stopFor(plan, state.plans);
          return;
        }
        if (lookIsDue(plan, goneOf(plan, await recorder.list()))) await look(plan, state);
        if (phaseOf(plan) !== 'recording') return;
        state = await read(); // a look takes a while, and the owner may have ticked something
        const fresh = state.plans.find((one) => one.id === id);
        if (fresh && phaseOf(fresh) === 'recording') await fill(fresh, state);
      };
      for (const id of ids) {
        // One match that fails must not keep the others from being recorded, and the page says so.
        try {
          await work(id);
          problems.get(id)?.delete('');
        } catch (error) {
          if (!problems.has(id)) problems.set(id, new Map());
          problems.get(id).set('', { name: 'This match', tries: 0, message: error.message.split('\n')[0] });
        }
      }
    });
    turn = done.catch(() => {});
    return done;
  }

  /** The planned matches as the page shows them, the next one first. */
  async function view() {
    const state = await read();
    const recordings = await recorder.list();
    const free = await freeSpace(recordingsDir).then((bytes) => bytes ?? freeSpace(dataDir));
    const plans = await Promise.all(state.plans.map(async (plan) => {
      const known = candidatesOf(plan, state);
      const chosen = new Set(chosenOf(plan, known, false));
      const of = (videoId) => {
        const one = recordings.find((recording) => recording.videoId === videoId && running(recording)) ?? recordings.find((recording) => recording.videoId === videoId);
        return one ? { id: one.id, status: running(one) ? 'recording' : 'ended', why: one.why, behind: one.behind, bytes: one.bytes, channel: one.channel } : null;
      };
      const mine = new Map(plan.recorded.map((one) => [one.source ?? one.videoId, of(one.videoId)]));
      return {
        id: plan.id, home: plan.home, away: plan.away, kickoff: plan.kickoff, count: plan.count, endedAt: plan.endedAt,
        phase: phaseOf(plan), startsAt: startsAt(plan), checked: looks.get(plan.id)?.at ?? null,
        candidates: [...known.people.values()].map(({ state: _, ...one }) => ({ ...one, chosen: chosen.has(one.id), recording: mine.get(one.id) ?? null })),
        links: plan.links.map((videoId) => ({ videoId, url: watchUrl(videoId), recording: mine.get(videoId) ?? null })),
        problems: [...(problems.get(plan.id)?.values() ?? [])].map((one) => `${one.name}: ${one.message}`),
        recorded: plan.recorded.length,
        actions: plan.actions,
        cards: await cardsOf(dataDir, plan),
        streams: plan.recorded.map((one) => watchUrl(one.videoId)),
        // How many of its streams have a recording on this computer, and how many of those still run.
        files: ((own) => ({ here: new Set(own.filter((one) => one.bytes > 0).map((one) => one.videoId)).size, running: own.filter(running).length }))(recordings.filter((one) => plan.recorded.some((known) => known.videoId === one.videoId))),
      };
    }));
    return { plans, free, each: BYTES_EACH, max: MATCH_DAY_MAX };
  }

  /** Forget why a stream could not be started, so it is tried again. */
  const retry = (id) => problems.delete(id);

  return {
    tick, view, retry,
    /** Ask about a match's streamers now, whatever the clock says. */
    async lookNow(id) {
      const done = turn.then(async () => {
        const state = await read();
        const plan = state.plans.find((one) => one.id === id);
        if (!plan) throw new Error('No such planned match.');
        if (over(plan)) throw new Error('This match has ended.');
        retry(id);
        await look(plan, state);
      });
      turn = done.catch(() => {});
      return done;
    },
    /** The match has ended: saved first, so nothing is started for it again; its recordings stop AFTER_END later. */
    end: (id) => changePlan(dataDir, id, (plan) => ({ endedAt: plan.endedAt ?? now() })),
    /** Pressed by mistake: the match goes on, as long as its recordings do. */
    resume: (id) => changePlan(dataDir, id, (plan) => {
      if (phaseOf(plan) !== 'ending') throw new Error('The recordings of this match have been stopped already.');
      return { endedAt: null };
    }),
    isBusy: (plan) => ['recording', 'ending'].includes(phaseOf(plan)),
    begin(every) {
      timer = setInterval(() => tick().catch(() => {}), every);
      timer.unref?.();
    },
    close: () => clearInterval(timer),
  };
}
