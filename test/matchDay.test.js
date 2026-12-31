// Planned matches: which streams are about the match, which are recorded, and when (src/matchDay/).
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { openTunnel, phoneKey, phoneRules } from '../server/ngrok.js';
import { createPhoneApp, phoneSettings } from '../server/phone.js';
import { isStopped, run, stopSignalHere } from '../src/run.js';
import { startingLibrary } from '../src/cards/clubs.js';
import { cardPngPath, deleteMatch, listMatches, readMatch, saveMatch } from '../src/cards/match.js';
import { cardsDrawn, cardsOf, makeCards, undrawnMatches } from '../src/matchDay/cards.js';
import { choose, importance, listsOf } from '../src/matchDay/choose.js';
import { createMatchDay } from '../src/matchDay/desk.js';
import { actionText } from '../src/matchDay/actions.js';
import { addPlan, changePlan, putAction, readPlans, removeAction, removePlan } from '../src/matchDay/plans.js';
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

describe('what happened in a match', () => {
  it('keeps each action once, by the moment it was pressed', async () => {
    const { dataDir, plan } = await desk();
    const id = await plan();
    const act = (name, action, now = KICKOFF) => putAction(dataDir, id, name, action, now);
    await act('xgoal0001', { kind: 'goal', ago: 5000 });
    await act('xgoal0001', { kind: 'goal', ago: 9000 }, KICKOFF + 4000); // sent again: the answer was lost
    await act('xredcard1', { kind: 'red', team: 'away', time: ' 45+2:10 ', note: ' second yellow ', ago: 60_000 });
    await act('xgoal0001', { kind: 'penalty', team: 'home', time: '67:20' }, KICKOFF + 90_000);
    expect((await readPlans(dataDir))[0].actions).toEqual([
      { id: 'xredcard1', kind: 'red', team: 'away', time: '45+2:10', note: 'second yellow', at: KICKOFF - 60_000 },
      { id: 'xgoal0001', kind: 'penalty', team: 'home', time: '67:20', note: '', at: KICKOFF - 5000 },
    ]);
    expect(() => act('xgoal0002', { kind: 'goal', time: '67' })).toThrow(/match clock/);
    expect(() => act('xgoal0002', { kind: 'goal', ago: -1 })).toThrow(/how long ago/);
    await expect(act('../x', { kind: 'goal' })).rejects.toThrow(/not an action/);
    await expect(act('xgoal0002', { kind: 'corner' })).rejects.toThrow(/not an action/);
    await expect(putAction(dataDir, 'pnothing', 'xgoal0002', { kind: 'goal' })).rejects.toThrow(/No such/);
    await removeAction(dataDir, id, 'xredcard1');
    await removeAction(dataDir, id, 'xredcard1');
    expect((await readPlans(dataDir))[0].actions).toHaveLength(1);
    expect(actionText({ kind: 'red', team: 'away', note: 'late' }, { home: 'A', away: 'B' })).toBe('Red card B late');

    // The kind of goal or of red card, for the card: kept when a page from before it sends none, gone with another kind.
    const type = async (action) => { await act('xgoal0003', action); return (await readPlans(dataDir))[0].actions.find((one) => one.id === 'xgoal0003').type; };
    expect(await type({ kind: 'goal', type: 'header' })).toBe('header');
    expect(await type({ kind: 'goal', note: 'Salah' })).toBe('header');
    expect(await type({ kind: 'red' })).toBeUndefined();
    expect(await type({ kind: 'red', type: 'second-yellow' })).toBe('second-yellow');
    expect(await type({ kind: 'var', type: 'second-yellow' })).toBeUndefined();
    expect(await type({ kind: 'goal', type: '<b>' })).toBeUndefined();
    expect(await type({ kind: 'goal', type: 'disallowed' })).toBe('disallowed');
    expect(actionText({ kind: 'goal', type: 'disallowed', team: 'home', note: '' }, { home: 'A', away: 'B' })).toBe('Goal disallowed A');
  });

  it('keeps the rest of what a card can say, each for the kinds that have it', async () => {
    const { dataDir, plan } = await desk();
    const id = await plan();
    const act = async (action) => {
      await putAction(dataDir, id, 'xgoal0001', action, KICKOFF);
      const { id: _, kind, team, time, note, at, ...card } = (await readPlans(dataDir))[0].actions[0];
      return card;
    };
    const all = { assist: ' Rice ', showScore: true, score: { home: 1, away: 2 }, scorers: { home: ["Salah 12'"], away: [] } };
    expect(await act({ kind: 'goal', ...all })).toEqual({ assist: 'Rice', score: { home: 1, away: 2 } });
    expect(await act({ kind: 'goal' })).toEqual({ assist: 'Rice', score: { home: 1, away: 2 } }); // a page from before sends none of it
    expect(await act({ kind: 'goal', assist: '', score: null })).toEqual({});
    expect(await act({ kind: 'red', ...all })).toEqual({ showScore: true, score: { home: 1, away: 2 } });
    expect(await act({ kind: 'red', showScore: false, score: null })).toEqual({});
    expect(await act({ kind: 'var', ...all })).toEqual({ score: { home: 1, away: 2 } });
    expect(await act({ kind: 'other', ...all })).toEqual({});
    expect(await act({ kind: 'fulltime', ...all })).toEqual({ score: { home: 1, away: 2 }, scorers: { home: ["Salah 12'"], away: [] } });
    for (const wrong of [{ score: { home: -1, away: 0 } }, { score: { home: 1 } }, { score: '1-0' }, { scorers: { home: ['x'.repeat(81)], away: [] } }]) {
      await expect(act({ kind: 'fulltime', ...wrong }), JSON.stringify(wrong)).rejects.toThrow(/not an action/);
    }
  });
});

describe('the cards made from what happened', () => {
  const dataDir = path.join(root, 'made-cards');
  const cards = async () => cardsOf(dataDir, (await readPlans(dataDir))[0]);
  it('replaces its own match and no other, and says what is still to be done', async () => {
    await mkdir(dataDir, { recursive: true });
    const own = await saveMatch(dataDir, { id: 'barcelona-vs-getafe', home: 'Barcelona', away: 'Getafe', colours: { home: '#111111', away: '#222222' } }); // made by hand
    const id = await addPlan(dataDir, { home: 'Barcelona', away: 'Getafe', kickoff: KICKOFF });
    await expect(makeCards(dataDir, id)).rejects.toThrow(/has a card/);
    await expect(makeCards(dataDir, 'pnothing1')).rejects.toThrow(/No such/);
    await putAction(dataDir, id, 'xgoal0001', { kind: 'goal', team: 'home', time: '12:00', note: 'Smith' });
    expect(await cards()).toBe(null);
    await Promise.all([makeCards(dataDir, id), makeCards(dataDir, id)]); // pressed twice
    expect((await listMatches(dataDir)).map((one) => one.id).sort()).toEqual([own.id, 'barcelona-vs-getafe-2']);
    expect(await cards()).toMatchObject({ match: 'barcelona-vs-getafe-2', count: 2, drawn: false, changed: false });

    const [{ at }] = await undrawnMatches(dataDir);
    await cardsDrawn(dataDir, 'barcelona-vs-getafe-2', at - 1); // drawn from an older one
    expect((await cards()).drawn).toBe(false);
    await cardsDrawn(dataDir, 'barcelona-vs-getafe-2', at);
    expect(await undrawnMatches(dataDir)).toEqual([]);
    const picture = cardPngPath(dataDir, 'barcelona-vs-getafe-2', 'xgoal0001', 'landscape');
    await mkdir(path.dirname(picture), { recursive: true });
    await writeFile(picture, 'old');

    await putAction(dataDir, id, 'xred00001', { kind: 'red', team: 'away', time: '90+6', note: 'Late' }); // after the final whistle
    expect(await cards()).toMatchObject({ drawn: true, changed: true });
    await makeCards(dataDir, id);
    expect(await cards()).toMatchObject({ match: 'barcelona-vs-getafe-2', count: 3, drawn: false, changed: false });
    await expect(stat(picture)).rejects.toThrow();
    expect((await readMatch(dataDir, 'barcelona-vs-getafe-2')).cards.map((card) => card.id)).toEqual(['xgoal0001', 'xred00001', 'fulltime']);
    expect(await readMatch(dataDir, own.id)).toEqual(own);

    await deleteMatch(dataDir, 'barcelona-vs-getafe-2');
    expect(await cards()).toBe(null);
    await makeCards(dataDir, id);
    expect((await cards()).count).toBe(3);
  });
});

describe('the phone\'s door', () => {
  const HOST = 'something.ngrok-free.app';
  const KEY = 'k'.repeat(64);
  let server, port;
  beforeAll(async () => {
    const dir = path.join(root, 'phone');
    for (const name of ['in', 'out', 'briefs', 'data', 'web/assets']) await mkdir(path.join(dir, name), { recursive: true });
    await writeFile(path.join(dir, 'web', 'phone.html'), 'the phone page');
    await writeFile(path.join(dir, 'web', 'index.html'), 'the dashboard');
    const make = (phone) => createApp({ inDir: path.join(dir, 'in'), outDir: path.join(dir, 'out'), briefsDir: path.join(dir, 'briefs'), partsDir: path.join(dir, 'parts'), dataDir: path.join(dir, 'data'), marksDir: path.join(dir, 'marks'), webDir: path.join(dir, 'web'), toolVersion: 'test', phone });
    expect(make(null).phoneApp).toBe(null);
    expect(() => make({ host: 'nothing', login: 'a@example.com', key: KEY })).toThrow(/not a web address/);
    for (const login of ["a'] || true || ['@example.com", 'me']) expect(() => make({ host: HOST, login, key: KEY })).toThrow(/not an email address/);
    expect(() => make({ host: HOST, login: 'a@example.com' })).toThrow(/needs a key/);
    expect(phoneSettings({ host: ` https://${HOST}/ `, login: 'a@example.com' }).host).toBe(HOST);
    server = make({ host: HOST, login: 'Owner@example.com', key: KEY }).phoneApp.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    port = server.address().port;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  // fetch does not let a Host be set.
  const ask = (where, { method = 'GET', host = HOST, login = 'owner@example.com', key = KEY, origin, body } = {}) => new Promise((resolve, reject) => {
    const sent = http.request({ port, host: '127.0.0.1', path: where, method, headers: { host, ...(login ? { 'x-clipper-user': login } : {}), ...(key ? { 'x-clipper-key': key } : {}), ...(origin ? { origin } : {}), ...(body ? { 'content-type': 'application/json' } : {}) } }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      resolve({ status: res.statusCode, text });
    });
    sent.on('error', reject);
    sent.end(body && JSON.stringify(body));
  });

  it('answers the owner through ngrok, and nobody else', async () => {
    expect(await ask('/')).toEqual({ status: 200, text: 'the phone page' });
    expect((await ask('/api/match-day', { origin: `https://${HOST}` })).status).toBe(200);
    const refused = [{ key: '' }, { key: 'x'.repeat(64) }, { key: `${KEY}, ${KEY}` }, { login: 'owner@example.com, someone@example.com' }, { login: '' }, { login: 'someone@example.com' }, { host: `127.0.0.1:${port}` }, { host: 'evil.example.com' }, { origin: 'https://evil.example.com' }, { origin: `http://${HOST}` }, { origin: 'null' }];
    for (const how of refused) for (const where of ['/', '/api/match-day']) expect((await ask(where, how)).status, JSON.stringify(how)).toBe(403);
  });
  it('has the match day and nothing else of the dashboard', async () => {
    for (const where of ['/api/sources', '/api/clubs', '/api/recordings', '/api/videos', '/api/jobs', '/api/sync', '/api/youtube', '/api/phone', '/api/matches', '/api/matches/undrawn', '/media/in/x.mp4', '/index.html']) expect((await ask(where)).status, where).toBe(404);
    for (const where of ['/api/cut', '/api/fetch', '/api/recordings', '/api/youtube/uploads']) expect((await ask(where, { method: 'POST', body: {} })).status, where).toBe(404);
    expect(JSON.parse((await ask('/api/match-day/names')).text)).toMatchObject({ teams: [], channels: [] });
    const made = JSON.parse((await ask('/api/match-day', { method: 'POST', body: { home: 'barca', away: 'Getafe', kickoff: KICKOFF } })).text);
    const at = `/api/match-day/${made.plans[0].id}/actions/xgoal0001`;
    expect(JSON.parse((await ask(at, { method: 'PUT', body: { kind: 'goal', time: '12:30' } })).text).plans[0]).toMatchObject({ home: 'Barcelona', actions: [{ kind: 'goal', time: '12:30' }] });
    expect((await ask(at, { method: 'PUT', body: { kind: 'goal', time: '12' } })).status).toBe(400);
    expect((await ask(at.replace('/actions/xgoal0001', '/cards'), { method: 'POST' })).status).toBe(400); // the goal has no team
    await ask(at, { method: 'PUT', body: { kind: 'goal', team: 'home', time: '12:30' } });
    expect(JSON.parse((await ask(at.replace('/actions/xgoal0001', '/cards'), { method: 'POST' })).text).plans[0].cards).toMatchObject({ count: 2, changed: false });
    expect(JSON.parse((await ask(at, { method: 'DELETE' })).text).plans[0].actions).toEqual([]);
  });
});

describe('ngrok for the phone', () => {
  const dataDir = path.join(root, 'tunnel');
  const about = { host: 'something.ngrok-free.app', login: 'owner@example.com', port: 4519 };
  it('has one key, kept private, and rules that ask for the sign-in before anything else', async () => {
    const key = await phoneKey(dataDir);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await phoneKey(dataDir)).toBe(key);
    expect((await stat(path.join(dataDir, 'phone', 'key'))).mode & 0o777).toBe(0o600);
    for (const name of ['key', 'rules.json']) expect(acceptEntry(`data/phone/${name}`)).toBe(false);
    const actions = phoneRules({ login: about.login, key }).on_http_request.flatMap((rule) => rule.actions.map((action) => action.type));
    expect(actions).toEqual(['oauth', 'deny', 'add-headers']);
  });
  it('is started with its rules, says how it stands without ngrok\'s own words, and is started again until closed', async () => {
    const state = { url: '', open: false, problem: '' };
    const calls = [];
    const start = async (command, args, { onLine }) => {
      calls.push([command, ...args]);
      if (calls.length === 1) throw new Error('ngrok exited with code 1.\nauthentication failed: 2abcTOKEN ERR_NGROK_107');
      onLine('{"lvl":"info","msg":"started tunnel"}');
      await new Promise((resolve) => stopSignalHere().addEventListener('abort', resolve));
      throw new Error('stopped');
    };
    const tunnel = await openTunnel({ dataDir, ...about, key: await phoneKey(dataDir), state, start, again: 50 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(state).toMatchObject({ open: false, problem: expect.stringMatching(/does not accept the token.*ERR_NGROK_107/) });
    expect(state.problem).not.toMatch(/TOKEN/);
    for (let n = 0; n < 100 && !state.open; n++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(state).toMatchObject({ open: true, problem: '' });
    expect(calls[1]).toEqual(expect.arrayContaining(['ngrok', '--url', 'https://something.ngrok-free.app', '--traffic-policy-file', path.join(dataDir, 'phone', 'rules.json'), '--inspect=false']));
    expect((await stat(path.join(dataDir, 'phone', 'rules.json'))).mode & 0o777).toBe(0o600);
    await tunnel.close();
    expect(calls).toHaveLength(2);
  });
  it('needs neither an address nor a sign-in: ngrok gives the address, and the page answers to that one', async () => {
    const key = await phoneKey(dataDir);
    expect(phoneRules({ login: '', key }).on_http_request.flatMap((rule) => rule.actions.map((action) => action.type))).toEqual(['add-headers']);
    const state = { url: '', open: false, problem: '' };
    let args;
    const start = async (_, given, { onLine }) => {
      args = given;
      onLine('{"msg":"started tunnel","url":"https://0b8d.ngrok-free.app"}');
      await new Promise((resolve) => stopSignalHere().addEventListener('abort', resolve));
      throw new Error('stopped');
    };
    const app = createPhoneApp({ key, address: () => state.url, addRoutes: (to) => to.get('/api/x', (req, res) => res.json({ ok: true })) });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const ask = (host, headers = { 'x-clipper-key': key, 'x-clipper-user': 'phone' }) => new Promise((resolve, reject) => {
      http.get({ port: server.address().port, host: '127.0.0.1', path: '/api/x', headers: { host, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    expect(await ask('')).toBe(403); // no address yet
    const tunnel = await openTunnel({ dataDir, host: '', login: '', port: 4519, key, state, start });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(args).not.toContain('--url');
    expect(state).toMatchObject({ url: 'https://0b8d.ngrok-free.app', open: true });
    expect(await ask('0b8d.ngrok-free.app')).toBe(200);
    expect(await ask('evil.example.com')).toBe(403);
    expect(await ask('0b8d.ngrok-free.app', {})).toBe(403); // not through this tool's ngrok
    await tunnel.close();
    expect(state).toMatchObject({ url: '', open: false });
    await new Promise((resolve) => server.close(resolve));
  });
  it('gives the lines of a program as they come', async () => {
    const lines = [];
    const { stdout } = await run('printf', ['one\\ntwo\\nrest'], { onLine: (line) => lines.push(line) });
    expect([lines, stdout]).toEqual([['one', 'two'], 'rest']);
  });
});

describe('over the dashboard', () => {
  let server, base, recorder, open, now = KICKOFF - 20 * MIN;
  const dir = path.join(root, 'app');
  beforeAll(async () => {
    for (const name of ['in', 'out', 'briefs', 'data']) await mkdir(path.join(dir, name), { recursive: true });
    const id = 'dQw4w9WgXcQ';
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
