// "Find the reactions" (src/marks/react.js, loudness.js, find.js) on a made-up match: eight streams
// that hear the same crowd, each with a delay and a voice of its own. How well it does on real streams
// is measured, not tested: docs/decisions.md, "Finding each streamer's reaction".
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createFinder } from '../src/marks/find.js';
import { readLoudness } from '../src/marks/loudness.js';
import { ENOUGH, ENOUGH_ALMOST, findReactions, kickoffs, STEP } from '../src/marks/react.js';
import { run } from '../src/run.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-react-test-'));
afterAll(() => rm(root, { recursive: true, force: true }));

const KICKOFF = 1_800_000_000;
const FIRST = KICKOFF + 40; // when the halves really began, on the middle stream's clock
const SECOND = FIRST + 66 * 60;
const DELAYS = [0, -14, 6, 25, 50, -40, 9, -3];
const actions = [{ seconds: 300, half: 'first' }, { seconds: 1500, half: 'first' }, { seconds: 2700 + 1200, half: 'second' }];
const happened = [FIRST + 300, FIRST + 1500, SECOND + 1200];

/** Numbers that look random and are the same in every run. */
function noise(seed) {
  let a = seed;
  return () => {
    a = (Math.imul(a ^ (a >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return a / 4294967296;
  };
}
/** What all of them react to: a wave of excitement every so often, and a great one at each action. */
const waves = (() => {
  const random = noise(3);
  const list = [];
  for (let at = KICKOFF - 600; at < SECOND + 3300; at += 20 + random() * 60) list.push({ at, loud: 4 + random() * 8, long: 2 + random() * 5 });
  return [...list.filter((wave) => happened.every((at) => Math.abs(wave.at - at) > 30)), ...happened.map((at) => ({ at, loud: 22, long: 6 }))];
})();
function stream(delay, seed, began = KICKOFF - 300 + seed * 11, seconds = 7800, crowd = waves) {
  const random = noise(seed + 10);
  const levels = Array.from({ length: seconds / STEP }, () => -45 + random() * 6);
  for (const { at, loud, long } of crowd) {
    const from = Math.round((at + delay - began) / STEP);
    for (let i = Math.max(0, from); i < Math.min(levels.length, from + long / STEP); i++) levels[i] += loud;
  }
  // And a shout of its own now and then, louder than any goal: why one stream alone is not enough.
  for (let n = 0; n < 6; n++) {
    const from = Math.floor(random() * levels.length);
    for (let i = from; i < Math.min(levels.length, from + 30); i++) levels[i] += 30;
  }
  return { parts: [{ began, levels }] };
}
const streams = DELAYS.map((delay, i) => stream(delay, i));
const off = (found) => found.flatMap((row, i) => row.map((one, s) => Math.abs(one.at - happened[i] - DELAYS[s])));

describe('finding where each streamer reacts', () => {
  it('finds every stream\'s own delay from the planned kick-off alone, and is sure of it', () => {
    const found = findReactions({ streams, actions, kickoff: KICKOFF });
    expect(Math.max(...off(found))).toBeLessThan(5);
    expect(found.flat().filter((one) => one.sure).length).toBeGreaterThan(18);
    expect(findReactions({ streams, actions, kickoff: KICKOFF })).toEqual(found); // the same answer when asked again
  }, 60_000);

  it('needs no planned kick-off once a goal is marked, and is sure of nothing with few streams', () => {
    const marks = [{ action: 0, stream: 4, at: happened[0] + DELAYS[4] }];
    const found = findReactions({ streams, actions, marks });
    expect(Math.max(...off(found))).toBeLessThan(5);
    expect(found[0][4].at).toBeCloseTo(marks[0].at, 0);
    const few = findReactions({ streams: streams.slice(0, ENOUGH - 1), actions, kickoff: KICKOFF });
    expect(few.flat().some((one) => one.sure)).toBe(false);
    // With one stream too few to be sure it is almost sure of most, and with fewer than five of none.
    expect(few.flat().filter((one) => one.almost).length).toBeGreaterThan(12);
    expect(found.flat().some((one) => one.sure && one.almost)).toBe(false);
    const fewer = findReactions({ streams: streams.slice(0, ENOUGH_ALMOST - 1), actions, kickoff: KICKOFF });
    expect(fewer.flat().some((one) => one.sure || one.almost)).toBe(false);
    expect(() => findReactions({ streams, actions })).toThrow(/Nothing says when/);
  }, 60_000);

  it('is not sure of a goal after half time that depends on the delay from before it', () => {
    // The owner's case: this streamer paused the match at half time and went on 20 s later than before.
    // In the second half they follow the others little, and shout at the old place, and a little louder at the new one.
    const [who, later] = [7, 20];
    const paused = stream(DELAYS[who], who);
    const { began, levels } = paused.parts[0];
    const random = noise(77);
    for (let i = Math.round((SECOND - 400 - began) / STEP); i < levels.length; i++) levels[i] = -45 + random() * 6;
    const shout = (at, loud) => levels.fill(loud, Math.round((at - began) / STEP), Math.round((at + 6 - began) / STEP));
    const old = happened[2] + DELAYS[who];
    shout(old, -14);
    shout(old + later, -10);
    const found = findReactions({ streams: streams.map((one, s) => (s === who ? paused : one)), actions, kickoff: KICKOFF });
    expect(Math.abs(found[2][who].at - old)).toBeLessThan(5); // the tie to the first half still decides where it would look
    expect(found[2][who].margin).toBeGreaterThan(3); // and by that alone it was sure of it, 20 s wrong
    expect(found[2][who].apart).toBeGreaterThan(15); // with the delay free to change, it is the new place
    expect(found[2][who].sure).toBe(false);
    expect(found[2].filter((one) => one.sure)).toHaveLength(streams.length - 1); // the others are as sure as before
  }, 60_000);

  it('finds goals that were entered minutes after they happened', () => {
    // 2027-01-02: entered 2 to 5.5 minutes late, the whole second half was looked for too late, and surely.
    const second = [300, 900, 1200].map((clock) => ({ seconds: 2700 + clock, half: 'second', tap: SECOND + clock + 160 + clock / 10 }));
    const crowd = [...waves.filter((wave) => wave.at < SECOND || Math.abs(wave.at - SECOND - 300) > 30 && Math.abs(wave.at - SECOND - 900) > 30), ...[300, 900].map((clock) => ({ at: SECOND + clock, loud: 22, long: 6 }))];
    const found = findReactions({ streams: DELAYS.map((delay, i) => stream(delay, i, undefined, undefined, crowd)), actions: second, kickoff: KICKOFF });
    found.forEach((row, i) => row.forEach((one, s) => expect(Math.abs(one.at - SECOND - [300, 900, 1200][i] - DELAYS[s])).toBeLessThan(5)));
  }, 60_000);

  it('does not take a louder moment for the only goal of a half when the other half says it cannot be', () => {
    // The same day: one goal in the first half, and a big chance missed after it that every streamer shouted louder at.
    const again = FIRST + 62.5 * 60; // a short break, as on that day
    const goals = [happened[0], again + 300, again + 1200];
    const chance = { at: happened[0] + 150, loud: 30, long: 9 };
    const crowd = [...waves.filter((wave) => wave.loud < 22 && [...goals, chance.at].every((at) => Math.abs(wave.at - at) > 30)), chance, ...goals.map((at) => ({ at, loud: 22, long: 6 }))];
    const heard = DELAYS.map((delay, i) => stream(delay, i, undefined, undefined, crowd));
    const first = (asked) => findReactions({ streams: heard, actions: asked, kickoff: KICKOFF })[0].map((one, s) => one.at - DELAYS[s]);
    const second = [300, 1200].map((clock) => ({ seconds: 2700 + clock, half: 'second' }));
    for (const at of first([actions[0], ...second])) expect(Math.abs(at - happened[0])).toBeLessThan(5);
    // Alone, nothing tells the goal from the chance.
    expect(Math.abs(first([actions[0]])[0] - chance.at)).toBeLessThan(5);
  }, 60_000);

  it('looks for the kick-offs where a mark, a tap or the plan puts them', () => {
    const ask = (more) => kickoffs({ actions, marks: [], kickoff: null, ...more });
    expect(ask({})).toEqual({ first: null, second: null });
    const planned = ask({ kickoff: KICKOFF });
    expect(planned.first[0]).toBeLessThan(FIRST);
    expect(planned.second[0]).toBeLessThan(SECOND);
    expect(planned.second[1]).toBeGreaterThan(SECOND);
    // A tap says when it was at the latest, and the earliest one says most. Tapped the next morning: as if it was not.
    const tapped = (...taps) => ask({ kickoff: KICKOFF, actions: actions.map((action, i) => ({ ...action, tap: taps[i] ?? null })) }).first;
    expect(tapped(happened[0] + 20)).toEqual([planned.first[0], FIRST + 20 + 15]);
    expect(tapped(happened[0] + 200, happened[1] + 60)).toEqual([planned.first[0], FIRST + 60 + 15]);
    expect(tapped(happened[0] + 40_000)).toEqual(planned.first);
    expect(ask({ actions: [{ ...actions[0], tap: happened[0] + 20 }, actions[1], actions[2]] }).first).toEqual([FIRST + 35 - 600, FIRST + 35]);
    // A mark says where its half began, and about where the other did.
    const marked = ask({ marks: [{ action: 2, at: happened[2] }] });
    expect(marked.second).toEqual([SECOND, SECOND]);
    expect(marked.first[0]).toBeLessThan(FIRST);
    expect(marked.first[1]).toBeGreaterThan(FIRST);
  });
});

describe('listening to a recording', () => {
  it('gives the loudness of every tenth of a second, with missing sound as silence', async () => {
    const file = path.join(root, 'beep.ts');
    // Silence, with a voice-high tone from second 4 to 5, and the sound itself beginning only at second 2.
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=64x64:rate=25', '-itsoffset', '2', '-f', 'lavfi', '-i', 'aevalsrc=exprs=\'if(between(t,2,3),0.5*sin(2*PI*1000*t),0)\':sample_rate=44100', '-t', '8', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-f', 'mpegts', file]);
    const levels = await readLoudness(file);
    // Counted from the file's beginning, not from its first sound.
    expect(levels.length).toBeGreaterThan(75);
    const loud = levels.flatMap((level, i) => (level > -20 ? [i * STEP] : []));
    expect(loud[0]).toBeGreaterThan(3.8);
    expect(loud[0]).toBeLessThan(4.2);
    expect(loud.at(-1)).toBeLessThan(5.2);
    expect(Math.min(...levels)).toBeGreaterThanOrEqual(-120);
  }, 30_000);
});

describe('finding the reactions of a match in its recordings', () => {
  const url = (i) => `https://www.youtube.com/watch?v=${String(i).repeat(11)}`;
  const recordings = streams.map(({ parts: [part] }, i) => ({ id: `r${i}`, url: url(i), channel: `Channel ${i}`, startedAt: part.began * 1000, late: 0, bytes: 1, file: `r${i}.ts` }));
  const given = {
    streams: [...recordings.map((one) => one.url), 'https://www.youtube.com/watch?v=notrecorded'],
    actions: actions.map((action, i) => ({ key: `a${i}`, time: action.seconds, half: action.half, label: `goal ${i}`, tap: null, marks: [] })).reverse(),
    kickoff: KICKOFF * 1000,
  };
  /** Stand-ins for the recorder, the desk and the listening. */
  const set = ({ list = recordings, clip = async ({ id, time }) => ({ name: `${id}-${time}.mp4` }) } = {}) => {
    const cut = [];
    const listened = [];
    const finder = createFinder({
      recorder: { list: async () => list, withFile: async (id) => list.find((one) => one.id === id) },
      desk: { clip: async (asked) => { cut.push(asked); return clip(asked); } },
      listen: async (file) => { listened.push(file); if (file === 'broken.ts') throw new Error('x'); return streams[Number(file[1])].parts[0].levels; },
    });
    return { finder, cut, listened };
  };

  it('cuts the clips it is sure of as found, leaves the owner\'s marks alone, and only listens once', async () => {
    const { finder, cut, listened } = set({ clip: async ({ id, time }) => (id === 'r2' ? { name: 'mine.mp4', kept: true } : id === 'r3' ? Promise.reject(new Error('too soon')) : { name: `${id}-${time}.mp4` }) });
    const mine = { url: url(0), src: 'rec:r0', at: happened[0] - streams[0].parts[0].began };
    const steps = [];
    const asked = { ...given, actions: given.actions.map((action) => (action.key === 'a0' ? { ...action, marks: [mine] } : action)) };
    const { cells, silent } = await finder.find({ ...asked, onStep: (step) => steps.push(step) });
    expect(silent).toEqual([]);
    expect(cells).toHaveLength(8 * 3 - 1); // not the marked one, and nothing for the stream that is not recorded
    expect(cells.some((cell) => cell.key === 'a0' && cell.url === url(0))).toBe(false);
    for (const cell of cells) {
      const s = Number(cell.src.at(-1));
      expect(Math.abs(streams[s].parts[0].began + cell.at - happened[Number(cell.key[1])] - DELAYS[s])).toBeLessThan(5);
      expect(Boolean(cell.clip || cell.kept || cell.problem)).toBe(cell.sure);
      expect(Object.keys(cell)).not.toContain('recording'); // no path goes to the page
    }
    expect(cut.length).toBe(cells.filter((cell) => cell.sure).length);
    expect(cut.every((one) => one.found === true && one.kind === 'rec')).toBe(true);
    expect(cells.filter((cell) => cell.sure && cell.src === 'rec:r2').every((cell) => cell.kept === 'mine.mp4')).toBe(true);
    expect(cells.filter((cell) => cell.sure && cell.src === 'rec:r3').every((cell) => cell.problem === 'too soon')).toBe(true);
    expect([...new Set(steps)]).toEqual(['listening', 'comparing', 'clips']);
    await finder.find(asked);
    expect(listened).toHaveLength(8);
  }, 60_000);

  it('cuts the clips it is almost sure of only when asked, and none for a stream that has one', async () => {
    const six = { ...given, streams: given.streams.slice(0, 6), actions: given.actions.map((action) => (action.key === 'a1' ? { ...action, done: [url(2)] } : action)) };
    const { finder, cut } = set();
    const plain = await finder.find(six);
    expect(cut).toEqual([]);
    expect(plain.cells.some((cell) => 'almost' in cell)).toBe(false);
    const { cells } = await finder.find({ ...six, almost: true });
    expect(cells.some((cell) => cell.key === 'a1' && cell.url === url(2))).toBe(false);
    expect(cells.filter((cell) => cell.almost).length).toBeGreaterThan(10);
    expect(cut).toHaveLength(cells.filter((cell) => cell.almost).length);
    expect(cells.every((cell) => Boolean(cell.clip) === Boolean(cell.almost) && !cell.sure)).toBe(true);
    expect(cut.every((one) => one.found === true)).toBe(true); // never written over one of the owner's
  }, 60_000);

  it('says what is missing before it listens, and goes on without a recording that has no sound', async () => {
    const none = set({ list: [] });
    await expect(none.finder.find(given)).rejects.toThrow(/None of these streams is recorded here/);
    const { finder, listened } = set();
    await expect(finder.find({ ...given, kickoff: null })).rejects.toThrow(/Mark one goal by hand first/);
    expect(listened).toEqual([]);
    const broken = set({ list: recordings.map((one, i) => (i === 5 ? { ...one, file: 'broken.ts' } : one)) });
    const { cells, silent } = await broken.finder.find(given);
    expect(silent).toEqual(['Channel 5']);
    expect(new Set(cells.map((cell) => cell.src)).size).toBe(7);
    await expect(set({ list: recordings.slice(0, 1) }).finder.find(given)).rejects.toThrow(/at least two/);
  }, 60_000);
});
