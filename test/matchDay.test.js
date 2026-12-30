// Planned matches: which streams are about the match, which are recorded, and when (src/matchDay/).
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { startingLibrary } from '../src/cards/clubs.js';
import { choose, importance, listsOf } from '../src/matchDay/choose.js';
import { createMatchDay } from '../src/matchDay/desk.js';
import { addPlan, changePlan, readPlans, removePlan } from '../src/matchDay/plans.js';
import { clubsIn, readTitle } from '../src/matchDay/titles.js';
import { acceptEntry } from '../src/transfer/contents.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-matchday-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const MIN = 60_000;
const CLUBS = startingLibrary().clubs.map((club) => club.name);

describe('what a title is about', () => {
  const about = (title, home = 'Barcelona', away = 'Getafe', more = {}) => readTitle(title, { home, away, clubs: CLUBS, ...more });

  it('knows the match by both teams, however they are written', () => {
    for (const title of ['BARCELONA VS GETAFE LIVE WATCHALONG', '🔴 Barça - Getafe | LaLiga', 'Getafe v FC Barcelona Live Reaction', 'BARCA 2-1 GETAFE LIVE']) expect(about(title), title).toBe('match');
    expect(about('MAN UTD vs SPURS WATCHALONG', 'Manchester United', 'Tottenham Hotspur')).toBe('match');
    expect(about('Atleti vs Inter Milan UCL semi final', 'Atlético Madrid', 'Inter')).toBe('match');
    expect(about('Bayern München gegen PSG', 'Bayern Munich', 'Paris Saint-Germain')).toBe('match');
  });
  it('is not sure of a title that names one team or none', () => {
    for (const title of ['LIVE WATCHALONG', 'WATCHALONG vs GETAFE', 'BARCA LIVE!!', 'come and hang out', '']) expect(about(title), title).toBe('unsure');
    // Both teams, but talked about and not watched, or the women's match.
    for (const title of ['Barcelona vs Getafe PREVIEW', 'Barcelona Women vs Getafe Women', 'Barcelona 3-0 Getafe post match phone in']) expect(about(title), title).toBe('unsure');
  });
  it('passes over another match, and a stream about something else', () => {
    for (const title of ['REAL MADRID VS SEVILLA WATCHALONG', 'Barcelona vs Girona and Real Betis vs Sevilla', 'Q&A with the subs', 'Barca transfer news LIVE', 'FC 26 career mode', 'Arsenal 2-0 Chelsea']) expect(about(title), title).toBe('other');
    // "Como" is a word in Spanish.
    expect(about('Barca: como vs quien?')).toBe('unsure');
  });
  it('is not sure of a stream that never stops', () => {
    const kickoff = Date.parse('2026-12-30T20:00:00Z');
    expect(about('Barcelona vs Getafe', undefined, undefined, { kickoff, started: '2026-12-30T19:30:00Z' })).toBe('match');
    expect(about('Barcelona vs Getafe', undefined, undefined, { kickoff, started: '2026-11-13T01:36:29Z' })).toBe('unsure');
    expect(about('AFTV 24/7 2026-12-30 12:13', 'Arsenal', 'Chelsea')).toBe('other');
  });
  it('does not take one club for another', () => {
    expect([...clubsIn('Atletico Madrid vs Inter Milan', CLUBS)].sort()).toEqual(['Atlético Madrid', 'Inter']);
    expect([...clubsIn('Manchester City vs Leeds', CLUBS)].sort()).toEqual(['Leeds United', 'Manchester City']);
    expect(about('Atletico Madrid vs Getafe', 'Real Madrid', 'Getafe')).toBe('other');
  });
});

describe('who is recorded', () => {
  const team = (club, ids) => ({ club, matches: 'all', streamers: ids.split('') });
  const pick = (lists, count, states, hold) => choose({ lists, count, hold, stateOf: (id) => states[id] ?? 'sure' }).join('');
  const one = [{ team: 'A', ids: [...'abcdefghij'] }];
  const two = [{ team: 'A', ids: [...'abcdefg'] }, { team: 'B', ids: [...'bchijkl'] }];

  it('takes the first ones that are live with the match', () => {
    expect(pick(one, 8, {})).toBe('abcdefgh');
    expect(pick(one, 8, { a: 'waiting', c: 'no' })).toBe('bdefghij');
    expect(pick(one, 3, { j: 'yes', a: 'no' })).toBe('jbc'); // ticked by the owner
    expect(pick(one, 1, { i: 'yes', j: 'yes' })).toBe('ij'); // even beyond the number
  });
  it('takes half from each of two teams, moving down where one streamer is in both', () => {
    expect(pick(two, 8, {})).toBe('abcdhijk');
    expect(pick(two, 5, {})).toBe('abchi'); // the odd one to the more important team
    expect(pick(two, 8, { h: 'no', i: 'no', j: 'no', k: 'no' })).toBe('abcdlefg'); // the other list fills what one cannot
    expect(pick(two, 8, { g: 'yes' })).toBe('gabchijk'); // a ticked one takes one of its own list's places
  });
  it('keeps a favourite\'s place until kick-off', () => {
    expect(pick(one, 3, { a: 'waiting', b: 'waiting' }, true)).toBe('c');
    expect(pick(one, 3, { a: 'waiting', b: 'waiting' }, false)).toBe('cde');
    expect(pick(two, 4, { a: 'waiting', h: 'waiting' }, true)).toBe('bc'); // a waited for; b is the first team's, so the second's first is c
  });
  it('reads the lists of a match from the teams, in their order', () => {
    const teams = [team('Barcelona', 'ab'), team('Arsenal', 'cd')];
    expect(listsOf({ home: 'Arsenal', away: 'Barcelona', streamers: ['x'] }, teams)).toEqual([{ team: 'Barcelona', ids: ['a', 'b'] }, { team: 'Arsenal', ids: ['c', 'd'] }, { team: null, ids: ['x'] }]);
    expect(listsOf({ home: 'Inter', away: 'Roma', streamers: [] }, teams)).toEqual([]);
    expect([importance({ home: 'Arsenal', away: 'Barcelona' }, teams), importance({ home: 'Lyon', away: 'Arsenal' }, teams), importance({ home: 'Inter', away: 'Roma' }, teams)]).toEqual([0, 1, 2]);
  });
});

const vid = (name) => name.padEnd(11, '_');
const KICKOFF = Date.parse('2026-12-30T20:00:00Z');
let made = 0;
/** A desk with a made-up clock, YouTube and recorder. */
async function desk({ streams = {}, lists = { Barcelona: Object.keys(streams) } } = {}) {
  const dataDir = path.join(root, `d${++made}`);
  await mkdir(dataDir, { recursive: true });
  const world = { now: KICKOFF - 60 * MIN, streams, asked: [], recordings: [], refuse: {}, onStart: null };
  world.list = async () => world.recordings.map((one) => ({ ...one }));
  const channels = [...new Set([...Object.keys(streams), ...Object.values(lists).flat()])];
  const downloader = { live: async (url) => {
    const id = url.split('@')[1];
    world.asked.push(id);
    const title = world.streams[id];
    if (title === null) throw new Error('no answer');
    return title === undefined ? { live: false } : { live: true, videoId: vid(world.ids?.[id] ?? id), title, handle: `@${id}`, started: world.now / 1000 - 600 };
  } };
  const recorder = {
    list: () => world.list(),
    start: async ({ url }) => {
      const videoId = url.split('v=')[1];
      if (world.refuse[videoId]) throw new Error(world.refuse[videoId]);
      const one = { id: `r${world.recordings.length}`, videoId, status: 'recording', why: null, channel: videoId, bytes: 1, behind: 0 };
      world.recordings.unshift(one);
      await world.onStart?.(one);
      return one;
    },
    stop: (id) => { Object.assign(world.recordings.find((one) => one.id === id), { status: 'ended', why: 'stopped' }); return true; },
  };
  const day = createMatchDay({
    dataDir, recordingsDir: dataDir, recorder, downloader, now: () => world.now, freeSpace: async () => 1e12, clubs: async () => CLUBS,
    sources: async () => channels.map((id) => ({ id, name: id, url: `https://www.youtube.com/@${id}`, status: 'agreed', clubs: [] })),
    teams: async () => Object.entries(lists).map(([club, streamers]) => ({ club, matches: 'all', streamers })),
  });
  const on = () => world.recordings.filter((one) => one.status === 'recording').map((one) => one.videoId.replace(/_+$/, '')).sort();
  const at = async (minutes) => { world.now = KICKOFF + minutes * MIN; await day.tick(); };
  const plan = (home = 'Barcelona', away = 'Getafe', kickoff = KICKOFF) => addPlan(dataDir, { home, away, kickoff });
  return { dataDir, world, day, on, at, plan, asked: () => world.asked.splice(0).sort().join('') };
}
const GAME = 'Barcelona vs Getafe LIVE';

describe('a match by the clock', () => {
  it('asks only about the match\'s streamers from half an hour before, records from five minutes before, and stops after the end', async () => {
    const { world, day, on, at, plan, asked } = await desk({ streams: { a: GAME, b: 'LIVE WATCHALONG', c: GAME, x: GAME }, lists: { Barcelona: ['a', 'b', 'c'], Arsenal: ['x'] } });
    const id = await plan();
    await at(-31);
    expect(asked()).toBe('');
    await at(-30);
    expect(asked()).toBe('abc');
    await at(-29);
    expect(asked()).toBe(''); // not again so soon
    expect(on()).toEqual([]);
    expect((await day.view()).plans[0]).toMatchObject({ phase: 'looking', candidates: [{ id: 'a', fits: 'match', chosen: true }, { id: 'b', fits: 'unsure', chosen: false }, { id: 'c', chosen: true }] });
    await at(-5);
    expect(on()).toEqual(['a', 'c']); // never the one it is not sure of
    expect((await day.view()).plans[0].streams).toEqual([vid('a'), vid('c')].map((one) => `https://www.youtube.com/watch?v=${one}`));
    await at(50);
    expect(on()).toEqual(['a', 'c']);

    // The match ends: nothing stops for two minutes, and then only what was started for it.
    world.recordings.push({ id: 'mine', videoId: vid('byhand'), status: 'recording', why: null });
    await day.end(id);
    await at(51);
    expect(on()).toEqual(['a', 'byhand', 'c']);
    await day.resume(id); // pressed by mistake
    await at(53);
    expect(on()).toEqual(['a', 'byhand', 'c']);
    await day.end(id);
    await at(55);
    expect(on()).toEqual(['byhand']);
    await expect(day.resume(id)).rejects.toThrow(/stopped already/);
    // The same stream recorded by hand afterwards is left alone, and nothing starts again.
    world.recordings.unshift({ id: 'later', videoId: vid('a'), status: 'recording', why: null });
    await at(56);
    await at(57);
    expect(on()).toEqual(['a', 'byhand']);
  });

  it('waits for a favourite until kick-off, then takes the next one, and goes on filling for half an hour', async () => {
    const { world, day, on, at, plan, dataDir } = await desk({ streams: { c: GAME, d: GAME }, lists: { Barcelona: ['a', 'b', 'c', 'd'] } });
    await changePlan(dataDir, await plan(), () => ({ count: 3 }));
    await at(-5);
    expect(on()).toEqual(['c']);
    world.streams.a = GAME;
    await at(-3);
    expect(on()).toEqual(['a', 'c']);
    await at(0);
    expect(on()).toEqual(['a', 'c', 'd']);
    world.streams.b = GAME;
    await at(6);
    expect(on()).toEqual(['a', 'c', 'd']); // full
    expect((await day.view()).plans[0].recorded).toBe(3);
  });

  it('does what the owner ticks, for that stream only', async () => {
    const { world, on, at, plan, dataDir } = await desk({ streams: { a: GAME, b: 'LIVE', c: GAME } });
    const id = await plan();
    await at(-20);
    await changePlan(dataDir, id, () => ({ picks: { a: 'no', b: vid('b'), c: vid('another') }, links: [vid('pasted')] }));
    await at(-5);
    expect(on()).toEqual(['b', 'c', 'pasted']); // c by its title: the tick was for another stream
    world.streams.a = GAME;
    await at(10);
    expect(on()).toEqual(['b', 'c', 'pasted']);
  });

  it('records three matches of eight and no more, the most important first', async () => {
    const lists = Object.fromEntries([['Barcelona', 'a'], ['Real Madrid', 'b'], ['Arsenal', 'c'], ['Chelsea', 'd']].map(([club, letter]) => [club, Array.from({ length: 9 }, (_, n) => `${letter}${n}`)]));
    const games = { a: GAME, b: 'Real Madrid vs Sevilla', c: 'Arsenal vs Everton', d: 'Chelsea vs Fulham' };
    const { on, at, plan, day } = await desk({ streams: Object.fromEntries(Object.values(lists).flat().map((id) => [id, games[id[0]]])), lists });
    await plan('Chelsea', 'Fulham');
    await plan('Arsenal', 'Everton');
    await plan('Sevilla', 'Real Madrid');
    await plan();
    await at(-5);
    await at(1);
    expect(on().map((name) => name[0]).join('')).toBe('aaaaaaaabbbbbbbbcccccccc');
    expect((await day.view()).plans.find((one) => one.home === 'Chelsea').problems[0]).toMatch(/24 streams are being recorded already/);
  });

  it('goes on after the dashboard was closed in the middle, and not with a stream the owner stopped', async () => {
    const { world, on, at, plan } = await desk({ streams: { a: GAME, b: GAME, c: GAME } });
    await plan();
    await at(-5);
    for (const one of world.recordings) Object.assign(one, { status: 'ended', why: one.videoId === vid('a') ? 'stopped' : one.videoId === vid('b') ? 'closed' : 'stream-ended' });
    await at(40);
    expect(on()).toEqual(['b']);
  });

  it('starts late when the dashboard was off at kick-off', async () => {
    const { on, at, plan } = await desk({ streams: { a: GAME } });
    await plan();
    await at(50);
    expect(on()).toEqual(['a']);
  });

  it('starts nothing once the end was pressed while it was starting them', async () => {
    const { world, day, on, at, plan } = await desk({ streams: { a: GAME, b: GAME, c: GAME } });
    const id = await plan();
    world.onStart = async () => { world.onStart = null; await day.end(id); };
    await at(-5);
    expect(on()).toEqual(['a']); // the second was not begun
    await at(-2);
    expect(on()).toEqual([]);
  });

  it('stops a stream two matches share only when both have ended', async () => {
    const both = 'Barcelona vs Getafe and Arsenal vs Everton multi watchalong';
    const { day, on, at, plan } = await desk({ streams: { a: both }, lists: { Barcelona: ['a'], Arsenal: ['a'] } });
    const [first, second] = [await plan(), await plan('Arsenal', 'Everton')];
    await at(-5);
    expect(on()).toEqual(['a']);
    await day.end(first);
    await at(10);
    expect(on()).toEqual(['a']);
    await day.end(second);
    await at(13);
    expect(on()).toEqual([]);
  });

  it('gives a stream that cannot be started three tries, says why, and forgets a match nobody ended', async () => {
    const { world, day, on, at, plan } = await desk({ streams: { a: GAME, b: GAME } });
    world.refuse[vid('a')] = 'The stream could not be looked up.';
    await plan();
    let tries = 0;
    world.refuse = new Proxy(world.refuse, { get: (all, key) => { if (key === vid('a')) tries++; return all[key]; } });
    for (let n = 0; n < 6; n++) await at(-5 + n);
    expect(tries / 2).toBe(3); // read once to look and once to say
    expect((await day.view()).plans[0]).toMatchObject({ recorded: 1, problems: ['a: The stream could not be looked up.'] });
    await at(170);
    expect(on()).toEqual(['b']);
    await at(176);
    expect(on()).toEqual([]);
    expect((await day.view()).plans[0].phase).toBe('ended');
  });

  it('records a streamer again who comes back with a new stream of this match', async () => {
    const { world, on, at, plan, dataDir } = await desk({ streams: { a: GAME, b: GAME, c: GAME } });
    await changePlan(dataDir, await plan(), () => ({ count: 2 }));
    await at(-5);
    expect(on()).toEqual(['a', 'b']);
    const end = (name) => Object.assign(world.recordings.find((one) => one.videoId === vid(name)), { status: 'ended', why: 'stream-ended' });
    end('b');
    delete world.streams.b;
    await at(5);
    expect(on()).toEqual(['a', 'c']); // its place goes to the next one while it is early
    end('a');
    world.streams.a = 'chatting after';
    world.ids = { a: 'again' };
    await at(50);
    expect(on()).toEqual(['c']);
    world.streams.a = GAME;
    await at(56);
    expect(on()).toEqual(['again', 'c']);
  });

  it('records the other matches when one of them fails', async () => {
    const { world, day, on, at, plan } = await desk({ streams: { a: GAME, x: 'Arsenal vs Everton' }, lists: { Barcelona: ['a'], Arsenal: ['x'] } });
    await plan();
    await plan('Arsenal', 'Everton');
    await at(-10);
    let calls = 0;
    const list = world.list;
    world.list = async () => { if (++calls === 1) throw new Error('disk trouble'); return list(); };
    await at(-5);
    expect(on()).toEqual(['x']);
    expect((await day.view()).plans.find((one) => one.home === 'Barcelona').problems).toEqual(['This match: disk trouble']);
    await at(-4);
    expect(on()).toEqual(['a', 'x']);
    expect((await day.view()).plans.every((one) => one.problems.length === 0)).toBe(true);
  });

  it('finds a team however it was typed', async () => {
    const { dataDir } = await desk();
    await addPlan(dataDir, { home: 'barca', away: ' TOTTENHAM ', kickoff: KICKOFF }, ['Barcelona', ...CLUBS]);
    await addPlan(dataDir, { home: 'Girona', away: 'man utd', kickoff: KICKOFF }, CLUBS);
    expect((await readPlans(dataDir)).map((one) => `${one.home}-${one.away}`)).toEqual(['Barcelona-Tottenham Hotspur', 'Girona-Manchester United']);
    await expect(addPlan(dataDir, { home: 'barca', away: 'Barcelona', kickoff: KICKOFF }, CLUBS)).rejects.toThrow(/the same/);
  });

  it('keeps what was known of a stream that could not be asked about once', async () => {
    const { world, day, at, plan } = await desk({ streams: { a: GAME } });
    await plan();
    await at(-30);
    world.streams.a = null;
    await at(-24);
    expect((await day.view()).plans[0].candidates[0].live).toBe(true);
    await at(-18);
    expect((await day.view()).plans[0].candidates[0].live).toBe(null);
  });

  it('keeps plans on this PC, one a match', async () => {
    const { dataDir, plan } = await desk();
    const id = await plan();
    await expect(plan()).rejects.toThrow(/planned already/);
    await expect(plan('Barcelona', 'barcelona')).rejects.toThrow(/the same/);
    await expect(addPlan(dataDir, { home: 'A', away: 'B' })).rejects.toThrow(/kick-off/);
    expect(JSON.parse(await readFile(path.join(dataDir, 'match-plans.json'), 'utf8'))).toHaveLength(1);
    expect(acceptEntry('data/match-plans.json')).toBe(false);
    await removePlan(dataDir, id);
    expect(await readPlans(dataDir)).toEqual([]);
  });
});

describe('over the dashboard', () => {
  let server, base, recorder, open, now = KICKOFF - 20 * MIN;
  const dir = path.join(root, 'app');
  beforeAll(async () => {
    for (const name of ['in', 'out', 'briefs', 'data']) await mkdir(path.join(dir, name), { recursive: true });
    const id = 'dQw4w9WgXcQ';
    const { isStopped } = await import('../src/run.js');
    open = () => createApp({
      inDir: path.join(dir, 'in'), outDir: path.join(dir, 'out'), briefsDir: path.join(dir, 'briefs'), partsDir: path.join(dir, 'parts'), dataDir: path.join(dir, 'data'), marksDir: path.join(dir, 'marks'), toolVersion: 'test',
      matchDayOptions: { now: () => now, freeSpace: async () => 5e9 },
      downloader: {
        isInstalled: async () => true,
        live: async (url) => (url.includes('@one') ? { live: true, videoId: id, title: 'LIVE', handle: '@one' } : { live: false }),
        liveStream: async () => ({ id, title: 'LIVE', channel: 'One', channelId: 'UC', handle: '@one', live: 'is_live', manifest: 'https://manifest.googlevideo.com/x.m3u8', agent: 'T' }),
      },
      liveRecord: async ({ file }) => { await writeFile(file, 'x'); while (!isStopped()) await new Promise((r) => setTimeout(r, 10)); throw new Error('stopped'); },
    });
    const built = open();
    recorder = built.recorder;
    server = built.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
    await ask('PUT', '/sources', [{ id: 'one', name: 'One', url: 'https://www.youtube.com/@one' }, { id: 'tw', name: 'Tw', url: 'https://www.twitch.tv/tw' }]);
  });
  afterAll(async () => {
    await recorder.stopAll();
    await new Promise((resolve) => server.close(resolve));
  });
  async function ask(method, where, body) {
    const response = await fetch(base + where, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }

  it('plans a match of clubs in no list, takes a ticked stream, records it and ends it', async () => {
    expect((await ask('POST', '/match-day', { home: 'Inter', away: '' })).status).toBe(400);
    const planned = (await ask('POST', '/match-day', { home: 'Atlético Madrid', away: 'Inter', kickoff: KICKOFF })).data;
    expect(planned).toMatchObject({ max: 24, free: 5e9, plans: [{ phase: 'looking', count: 8, candidates: [] }] });
    const at = `/match-day/${planned.plans[0].id}`;
    expect((await ask('POST', `${at}/streamers`, { id: 'tw' })).status).toBe(400);
    expect((await ask('POST', `${at}/streamers`, { id: 'nobody' })).status).toBe(404);
    await ask('POST', `${at}/streamers`, { id: 'one' });
    expect((await ask('POST', `${at}/look`)).data.plans[0].candidates).toMatchObject([{ id: 'one', live: true, fits: 'unsure', chosen: false }]);
    expect((await ask('PUT', `${at}/picks/one`, { pick: 'dQw4w9WgXcQ' })).data.plans[0].candidates[0]).toMatchObject({ said: 'yes', chosen: true });
    expect((await ask('PUT', `${at}/picks/one`, { pick: '../x' })).status).toBe(400);
    for (const count of [0, 25, 2.5, '8']) expect((await ask('PUT', `${at}/count`, { count })).status).toBe(400);
    expect((await ask('POST', `${at}/links`, { url: 'https://example.com/x' })).status).toBe(400);

    now = KICKOFF - 4 * MIN;
    await ask('PUT', `${at}/count`, { count: 10 }); // any change is acted on at once
    let one;
    for (let n = 0; n < 200 && one?.recording?.status !== 'recording'; n++) {
      await new Promise((r) => setTimeout(r, 20));
      one = (await ask('GET', '/match-day')).data.plans[0].candidates[0];
    }
    expect(one.recording).toMatchObject({ status: 'recording', channel: 'One' });
    expect((await ask('DELETE', at)).status).toBe(409);

    // The dashboard is closed in the middle and opened again: the recording goes on in a new file.
    await recorder.stopAll();
    const again = open();
    await again.matchDay.tick();
    const files = (await again.recorder.list()).filter((file) => file.videoId === 'dQw4w9WgXcQ');
    expect(files.map((file) => file.why ?? file.status).sort()).toEqual(['closed', 'recording']);
    recorder = again.recorder;

    expect((await ask('POST', `${at}/end`)).data.plans[0].phase).toBe('ending');
    now += 3 * MIN;
    await again.matchDay.tick();
    for (let n = 0; n < 200 && recorder.count() > 0; n++) await new Promise((r) => setTimeout(r, 20));
    expect(recorder.count()).toBe(0);
    expect((await ask('DELETE', at)).data.plans).toEqual([]);
    expect((await ask('POST', `${at}/end`)).status).toBe(404);
  });
});
