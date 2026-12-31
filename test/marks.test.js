// Goal clips marked by hand (src/marks/): the sums the page and the engine share, and the desk
// that makes the strip's pictures, the player's pieces and the clips, on a generated recording
// with the real ffmpeg. The recorder is a stand-in: nothing here records or reaches YouTube.
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMarkDesk, markName } from '../src/marks/marks.js';
import {
  afterGoal, beganAt, clipAround, formatMatchTime, formatPlace, goalTag, guessMoment, guessPlace, halfOf, halfProblem, isMarkedName, MARK_AFTER, MARK_BEFORE,
  parseMatchTime, parsePlace, parseTypedTime, pieceAround, readGoalTag, stripPlaces, TIMER_AFTER, USUAL_BREAK,
} from '../src/marks/sums.js';
import { probe } from '../src/probe.js';
import { addActions, addStreams, attachPlans, draftText, MATCHES, newForm, placePlan, plannedForms, plansWait, readDraft, sortRecorded, takeFound, urlsIn } from '../web/src/marksDraft.js';
import { run } from '../src/run.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-marks-test-'));
afterAll(() => rm(root, { recursive: true, force: true }));

describe('times on the match clock and places in a stream', () => {
  it('reads a time as typed, with added time saying its half', () => {
    expect(parseMatchTime('21:08')).toBe(1268);
    expect(() => parseMatchTime('21:8')).toThrow(/not a time on the match clock/);
    expect(parseTypedTime('45+2')).toEqual({ seconds: 2820, half: 'first' });
    expect(parseTypedTime('45+1:40')).toEqual({ seconds: 2800, half: 'first' });
    expect(parseTypedTime('90+3')).toEqual({ seconds: 5580, half: 'second' });
    expect(parseTypedTime('77+2:31')).toEqual({ seconds: 4771, half: null });
    expect(parseTypedTime('47:15')).toEqual({ seconds: 2835, half: null });
    expect(() => parseTypedTime('45+25')).toThrow(/up to 20 minutes more/);
    expect(formatMatchTime(2835)).toBe('47:15');
    expect(halfOf(2835)).toBe('second');
    expect(halfProblem(2835, 'first')).toBe('');
    expect(halfProblem(3700, 'first')).toMatch(/cannot be in the first half/);
    expect(halfProblem(1268, 'second')).toMatch(/cannot be in the second half/);
  });

  it('reads and writes a place in a stream', () => {
    expect(parsePlace('1:23:45')).toBe(5025);
    expect(parsePlace('23:45')).toBe(1425);
    expect(parsePlace('90')).toBe(90);
    expect(() => parsePlace('1:2')).toThrow(/not a place in the stream/);
    expect(formatPlace(5025.9)).toBe('1:23:45');
    expect(formatPlace(65)).toBe('1:05');
  });

  it('places the strip, the piece and the clip inside what there is', () => {
    expect(stripPlaces(185, 60)).toEqual([0, 60, 120, 180]);
    expect(stripPlaces(180, 60)).toEqual([0, 60, 120]);
    expect(stripPlaces(0, 60)).toEqual([]);
    expect(pieceAround(600, 7200)).toEqual({ start: 540, end: 660 });
    expect(pieceAround(20, 7200)).toEqual({ start: 0, end: 80 });
    // Near the end of what is recorded so far, the piece ends there.
    expect(pieceAround(990, 1000)).toEqual({ start: 930, end: 1000 });
    expect(clipAround(600)).toEqual({ start: 600 - MARK_BEFORE, end: 600 + MARK_AFTER });
    expect(clipAround(2)).toEqual({ start: 0, end: 2 + MARK_AFTER });
    // The owner's choice of 2026-12-12: 5 s before the goal and 20 after.
    expect([MARK_BEFORE, MARK_AFTER]).toEqual([5, 20]);
  });

  it('guesses where the next goal is from the goals already marked in the same stream', () => {
    // Nothing marked: no guess.
    expect(guessPlace({ seconds: 1268, half: 'first' }, [])).toBeNull();
    // 21:08 marked at 30:00 of the recording; 33:20 is 12:12 later.
    const first = { seconds: 1268, half: 'first', at: 1800 };
    expect(guessPlace({ seconds: 2000, half: 'first' }, [first])).toBe(1800 + 732);
    // The nearest marked goal of the same half is the one counted from.
    const later = { seconds: 2600, half: 'first', at: 3150 };
    expect(guessPlace({ seconds: 2500, half: 'first' }, [first, later])).toBe(3050);
    // 47:15 in the second half is not the 47:15 of the first half's added time: the break is added.
    expect(guessPlace({ seconds: 2835, half: 'second' }, [first])).toBe(1800 + (2835 - 1268) + USUAL_BREAK);
    expect(guessPlace({ seconds: 2835, half: 'first' }, [first])).toBe(1800 + (2835 - 1268));
    // Counted back from a second-half goal, the break is taken off, and the guess never goes before the start.
    expect(guessPlace({ seconds: 600, half: 'first' }, [{ seconds: 3000, half: 'second', at: 900 }])).toBe(0);
  });

  it('guesses the first goal of a recording from a goal marked in another recording of the match', () => {
    const first = { seconds: 1268, half: 'first' };
    // Started at 1000 s of the clock, 30 s back in its stream; the other 200 s later, at the live end.
    const a = { startedAt: 1_000_000, late: 30 };
    const b = { startedAt: 1_200_000 };
    expect([beganAt(a), beganAt(b)]).toEqual([970, 1200]);
    const marked = [{ ...first, at: 1800, began: beganAt(a) }];
    // The same goal, at the same moment: 2770 of the clock, which is 1570 s into the other.
    expect(guessMoment(first, marked)).toBe(2770);
    expect(guessMoment(first, marked) - beganAt(b)).toBe(1570);
    // Another goal, moved by the match clock; and nothing marked in any recording is no guess.
    expect(guessMoment({ seconds: 1328, half: 'first' }, marked)).toBe(2830);
    expect(guessMoment(first, [])).toBeNull();
    expect(guessMoment(first, [{ ...first, at: 1800 }])).toBeNull();
  });

  it('knows a clip made from a mark by its name, and where its goal is', () => {
    expect(markName({ label: '1-0', channel: 'Papillon', fileId: 'pkStu8LFpq8', seconds: 1268, half: 'first' })).toBe('1-0 papillon_pkStu8LFpq8_mark-h1-21m08s.mp4');
    expect(markName({ label: '', channel: 'yummy_2 야미', fileId: 'pkStu8LFpq8', seconds: 5580, half: 'second' })).toBe('yummy-2-야미_pkStu8LFpq8_mark-h2-93m00s.mp4');
    expect(markName({ label: '2 1!', channel: 'Papillon', fileId: 'tw123456', seconds: 2835, half: 'first' })).toBe('2-1 papillon_tw123456_mark-h1-47m15s.mp4');
    expect(isMarkedName('1-0 papillon_pkStu8LFpq8_mark-h1-21m08s.mp4')).toBe(true);
    expect(isMarkedName('1-0 papillon_pkStu8LFpq8_live-h1-21m08s.mp4')).toBe(false);
    expect(isMarkedName('papillon_pkStu8LFpq8_21m03s-21m33s.mp4')).toBe(false);
    expect(afterGoal('1-0 papillon_pkStu8LFpq8_mark-h1-21m08s.mp4')).toBe(MARK_AFTER);
    expect(afterGoal('1-0 papillon_pkStu8LFpq8_live-h1-21m08s.mp4')).toBe(TIMER_AFTER);
    expect(afterGoal(undefined)).toBe(TIMER_AFTER);
  });

  it('writes the mark a clip keeps as a tag, and reads back only a tag it wrote', () => {
    expect(goalTag(5.123)).toBe('wlc-clipper goal 5.12');
    expect(goalTag(-1)).toBe('wlc-clipper goal 0.00');
    expect(readGoalTag(goalTag(6.5))).toBe(6.5);
    expect(readGoalTag(' wlc-clipper goal 7 ')).toBe(7);
    for (const other of [undefined, null, '', 'goal 5', 'Encoded by someone', 'wlc-clipper goal -3', 'wlc-clipper goal 5s', 'wlc-clipper goal 1e3']) expect(readGoalTag(other), String(other)).toBe(null);
  });
});

describe("the page's draft of the matches (web/src/marksDraft.js)", () => {
  it('takes in the actions entered for a planned match, each once, and leaves the owner\'s rows alone', () => {
    const form = newForm();
    addActions(form, [{ id: 'xgoal0001', time: '12:30', label: 'Goal Barcelona' }]);
    expect(form.actions).toMatchObject([{ key: 'xgoal0001', time: '12:30', half: 'auto', label: 'Goal Barcelona' }]);
    form.actions[0].time = '12:40';
    addActions(form, [{ id: 'xgoal0001', time: '12:30', label: 'Goal Barcelona' }, { id: 'xredcard1', time: '', label: 'Red card' }]);
    expect(form.actions.map((one) => one.time)).toEqual(['12:40', '']);
    // The ids come back from the browser's store, so nothing is put in twice after a reload.
    expect(readDraft(draftText([form, newForm(), newForm()], 0), { streams: 20, actions: 20 }).forms[0].actions.map((one) => one.key)).toEqual(['xgoal0001', 'xredcard1']);
  });

  const limits = { streams: 20, actions: 20 };
  const link = (id) => `https://www.youtube.com/watch?v=${id}`;

  it('holds three matches, and a draft kept with two opens with the third empty', () => {
    expect(MATCHES).toBe(3);
    const two = JSON.stringify({ matches: [
      { streams: [{ url: link('aaaaaaaaaaa') }], actions: [{ key: 'a1', time: '21:08', half: 'auto', label: '1-0', marks: { [link('aaaaaaaaaaa')]: { src: 'yt', at: 1268 } } }] },
      { streams: [{ url: link('bbbbbbbbbbb') }], actions: [] },
    ], match: 1 });
    const { forms, match } = readDraft(two, limits);
    expect(match).toBe(1);
    expect(forms).toHaveLength(3);
    expect(forms.map((form) => form.streams.map((stream) => stream.url))).toEqual([[link('aaaaaaaaaaa')], [link('bbbbbbbbbbb')], ['']]);
    expect(forms[0].actions[0]).toMatchObject({ key: 'a1', time: '21:08', label: '1-0', marks: { [link('aaaaaaaaaaa')]: { src: 'yt', at: 1268 } } });
  });

  it('keeps the third match and its choice across a reload', () => {
    const forms = Array.from({ length: 3 }, newForm);
    forms[2].streams[0].url = link('ccccccccccc');
    forms[2].actions[0].time = '67:30';
    const again = readDraft(draftText(forms, 2, ['', '', `${link('ddddddddddd')}\n`]), limits);
    expect(again.match).toBe(2);
    // The links typed to be recorded and not started yet come back too.
    expect(again.boxes).toEqual(['', '', `${link('ddddddddddd')}\n`]);
    expect(readDraft(null, limits).boxes).toEqual(['', '', '']);
    expect(again.forms[2].streams[0].url).toBe(link('ccccccccccc'));
    expect(again.forms[2].actions[0].time).toBe('67:30');
    // A choice of a match that is not there opens match 1.
    expect(readDraft(JSON.stringify({ matches: [], match: 3 }), limits).match).toBe(0);
  });
});

describe('planned matches in the three matches of the page', () => {
  const at = (name) => `https://www.youtube.com/watch?v=${name.padEnd(11, '0')}`;
  // Two matches at once, and one streamer ("both") recorded for the two of them (the evening of 2026-12-30).
  const plans = [
    { id: 'p1', home: 'Red Town', away: 'Blue City', streams: ['a', 'b', 'both'].map(at), actions: [{ id: 'xgoal0001' }] },
    { id: 'p2', home: 'Green Park', away: 'White Hill', streams: ['c', 'd', 'both'].map(at), actions: [{ id: 'xgoal0002' }] },
  ];
  const all = ['a', 'b', 'c', 'd', 'both'].map(at);
  const three = () => [newForm(), newForm(), newForm()];

  it('gives each planned match its own, with a streamer of both in both', () => {
    const forms = three();
    expect(sortRecorded(forms, 0, plans, [...all, at('other')])).toEqual([]);
    expect(forms.map(urlsIn)).toEqual([[...plans[0].streams, at('other')], plans[1].streams, []]);
    expect(forms.map((form) => form.home)).toEqual(['Red Town', 'Green Park', null]);
    const before = forms.map(urlsIn);
    sortRecorded(forms, 2, plans, [...all, at('other')]); // pressed again, with another match on the screen
    expect(forms.map(urlsIn)).toEqual(before);
  });
  it('sorts out two matches that went into one, and leaves what is marked where it is', () => {
    const forms = three();
    addStreams(forms[0], all);
    addActions(forms[0], [{ id: 'xgoal0001', time: '3:00', label: 'one' }, { id: 'xgoal0002', time: '4:00', label: 'two' }]);
    forms[0].actions[0].marks[at('c')] = { src: 'rec:c', at: 5 };
    sortRecorded(forms, 0, plans, all);
    expect(forms.map(urlsIn)).toEqual([[at('a'), at('b'), at('c'), at('both')], plans[1].streams, []]);
    expect(forms.map((form) => form.actions.map((one) => one.key.startsWith('x') && one.key))).toEqual([['xgoal0001'], ['xgoal0002'], [false]]);
  });
  it('knows a planned match by its teams, then by the streams that are its alone', () => {
    const forms = three();
    placePlan(forms, 1, plans[0], plans);
    expect([...plannedForms(forms, plans)]).toEqual([['p1', 1]]); // the shared stream does not make it the second match too
    addStreams(forms[2], [at('d')]);
    expect(plannedForms(forms, plans).get('p2')).toBe(2);
    const full = three();
    full.forEach((form, index) => addStreams(form, [at(`own${index}`)]));
    expect(sortRecorded(full, 0, plans, all)).toEqual(['Red Town – Blue City', 'Green Park – White Hill']);
    expect(full.map((form) => urlsIn(form).length)).toEqual([1, 1, 1]);
  });
});

describe('a planned match put into the first empty match when its recording starts', () => {
  const at = (name) => `https://www.youtube.com/watch?v=${name.padEnd(11, '0')}`;
  const plan = (id, home, streams, phase = 'recording') => ({ id, home, away: `${home} B`, phase, streams: streams.map(at), actions: [] });
  /** The page's side: what it keeps, looked at again with the plans as they stand. */
  const page = (attached = {}) => {
    const kept = { forms: [newForm(), newForm(), newForm()], boxes: ['', '', ''], attached };
    return { kept, look: (...plans) => { const { attached: now, noRoom } = attachPlans(kept, plans); kept.attached = now; return noRoom; }, streams: () => kept.forms.map(urlsIn), homes: () => kept.forms.map((form) => form.home) };
  };

  it('waits for the recording, then takes the first empty one, and streams found later join it', () => {
    const { kept, look, streams, homes } = page();
    addStreams(kept.forms[0], [at('own')]);
    expect(look(plan('p1', 'Red', [], 'looking'), plan('p2', 'Green', [], 'planned'))).toEqual([]);
    expect(homes()).toEqual([null, null, null]);
    look(plan('p1', 'Red', ['a']), plan('p2', 'Green', [], 'planned'));
    expect(homes()).toEqual([null, 'Red', null]);
    look(plan('p1', 'Red', ['a', 'b']), plan('p2', 'Green', ['c', 'b']));
    expect(streams()).toEqual([[at('own')], [at('a'), at('b')], [at('c'), at('b')]]);
    expect(plansWait(kept.attached, [plan('p1', 'Red', ['a', 'b']), plan('p2', 'Green', ['c', 'b'])])).toBe(false);
  });

  it('does not bring back what was cleared or taken out', () => {
    const { kept, look, streams } = page();
    look(plan('p1', 'Red', ['a', 'b']));
    kept.forms[0].streams = kept.forms[0].streams.filter((one) => one.url !== at('a'));
    look(plan('p1', 'Red', ['a', 'b', 'c']));
    expect(streams()[0]).toEqual([at('b'), at('c')]);
    kept.forms[0] = newForm();
    look(plan('p1', 'Red', ['a', 'b', 'c'], 'ended'));
    expect(streams()).toEqual([[], [], []]);
  });

  it('says when all three are in use, and goes in once one is cleared', () => {
    const { kept, look, homes } = page();
    kept.boxes[2] = at('typed'); // links typed to be recorded: not an empty match
    const plans = [plan('p1', 'Red', ['a']), plan('p2', 'Green', ['b']), plan('p3', 'Blue', ['c'], 'ended')];
    expect(look(...plans)).toEqual(['Blue – Blue B']);
    expect(plansWait(kept.attached, plans)).toBe(true);
    kept.forms[0] = newForm();
    expect(look(...plans)).toEqual([]);
    expect(homes()).toEqual(['Blue', 'Green', null]);
  });

  it('leaves the matches that had ended before it could do this, and is kept with the forms', () => {
    const { kept, look, homes } = page(null);
    look(plan('old', 'Old', ['x'], 'ended'), plan('p1', 'Red', ['a']));
    expect(homes()).toEqual(['Red', null, null]);
    const again = readDraft(draftText(kept.forms, 0, kept.boxes, kept.attached), { streams: 20, actions: 20 });
    expect(again.attached).toEqual({ old: [at('x')], p1: [at('a')] });
    expect(readDraft(draftText(kept.forms, 0), { streams: 20, actions: 20 }).attached).toBe(null);
    look(plan('p1', 'Red', ['a'])); // the old plan was removed
    expect(Object.keys(kept.attached)).toEqual(['p1']);
  });
});

describe('what happened, kept with the marks for the draft video', () => {
  it('stays over a reload, and anything else kept there is not taken', () => {
    const form = { ...newForm(), home: 'Fulham', away: '' };
    addActions(form, [{ id: 'xgoal0001', time: '21:08', label: 'Goal', kind: 'goal', team: 'home', who: 'Saka' }]);
    form.actions[0].type = 'header';
    const limits = { streams: 20, actions: 20 };
    const [again, other] = readDraft(draftText([form, newForm(), newForm()], 0), limits).forms;
    expect(again).toMatchObject({ home: 'Fulham', away: '', actions: [{ kind: 'goal', team: 'home', who: 'Saka', type: 'header' }] });
    expect(other).toMatchObject({ home: null, away: null, actions: [{ kind: '', team: null, who: null, type: '' }] });
    const odd = readDraft(JSON.stringify({ matches: [{ home: 5, actions: [{ time: '1:00', kind: 'win', team: 'us', who: 7, type: 'x' }] }] }), limits).forms[0];
    expect(odd).toMatchObject({ home: null, actions: [{ kind: '', team: null, who: null, type: '' }] });
  });
});

describe('what "Find the reactions" found, put into a match', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name) => `https://www.youtube.com/watch?v=${name.padEnd(11, '0')}`);
  const form = newForm();
  addStreams(form, [a, b, c, d]);
  addActions(form, [{ id: 'xgoal0001', time: '21:08', label: 'Goal' }]);
  const [action] = form.actions;
  action.marks[a] = { src: 'rec:a', at: 100, clip: 'mine.mp4' };
  const cell = (url, more) => ({ key: 'xgoal0001', url, src: `rec:${url.at(-11)}`, at: 50, ...more });

  it('leaves the owner\'s marks, takes a clip as one to check, and only looks where it was not sure', () => {
    const says = takeFound(form, [cell(a, { clip: 'other.mp4' }), cell(b, { clip: 'b.mp4' }), cell(c, {}), cell(d, { kept: 'd.mp4' }), cell('https://elsewhere', { clip: 'x.mp4' }), { ...cell(b, { clip: 'x.mp4' }), key: 'xgone' }]);
    expect(action.marks).toEqual({ [a]: { src: 'rec:a', at: 100, clip: 'mine.mp4' }, [b]: { src: 'rec:b', at: 50, clip: 'b.mp4', found: true } });
    expect(action.looks).toEqual({ [c]: { src: 'rec:c', at: 50 }, [d]: { src: 'rec:d', at: 50 } });
    expect(says).toEqual([{ key: 'xgoal0001', url: d, text: expect.stringMatching(/You marked this one before/) }]);
    // Asked again: a clip found before stays where it is now less sure, and moves where it is sure of another place.
    takeFound(form, [cell(b, { at: 70 }), cell(c, { at: 60, clip: 'c.mp4' })]);
    expect(action.marks[b]).toMatchObject({ at: 50, found: true });
    expect([action.marks[c].at, action.looks[c]]).toEqual([60, undefined]);
    takeFound(form, [cell(b, { at: 70, clip: 'b.mp4' })]);
    expect(action.marks[b]).toMatchObject({ at: 70, found: true });
  });

  it('is kept over a reload with what is not checked yet, and the job that is still looking', () => {
    form.find = { id: 'job-1', at: 5 };
    const limits = { streams: 20, actions: 20 };
    const [again, other] = readDraft(draftText([form, newForm(), newForm()], 0), limits).forms;
    expect(again.actions[0]).toMatchObject({ marks: action.marks, looks: action.looks });
    expect([again.find, other.find]).toEqual([{ id: 'job-1', at: 5 }, null]);
    expect(readDraft(JSON.stringify({ matches: [{ find: 'x', actions: [{ time: '1:00', looks: { [a]: { src: '/etc', at: 1 } } }] }] }), limits).forms[0]).toMatchObject({ find: null, actions: [{ looks: {} }] });
  });
});

describe('the marking desk, on a recording', () => {
  let dir;
  let outDir;
  let recording;
  let running = false;
  const ID = 'papillon_pkStu8LFpq8_rec-20261212-200000';
  // Stands in for the recorder: one recording, Papillon's, with its file.
  const recorder = {
    withFile: async (id) => (id === ID ? { id: ID, url: 'https://www.youtube.com/watch?v=pkStu8LFpq8', videoId: 'pkStu8LFpq8', channel: 'Papillon', title: 'The match, live', file: recording, running: () => running } : null),
  };
  let desk;

  beforeAll(async () => {
    dir = path.join(root, 'rec');
    outDir = path.join(root, 'videos');
    await mkdir(dir);
    recording = path.join(dir, `${ID}.ts`);
    // 90 seconds with the second written on the picture, as a transport stream, like a recording.
    // The bundled font is named bare: ffmpeg runs in its folder.
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '90',
      '-vf', "drawtext=fontfile=LiberationSans-Bold.ttf:fontsize=120:fontcolor=white:x=20:y=20:text='%{eif\\:floor(t)\\:d\\:2}'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-f', 'mpegts', recording,
    ], { cwd: path.resolve('assets/fonts') });
    desk = createMarkDesk({ recorder, outDir, tempDir: path.join(root, 'temp') });
  }, 60_000);

  it('says how much of a source there is, and refuses one it does not know', async () => {
    expect(await desk.source('rec', ID)).toMatchObject({ kind: 'rec', id: ID, offset: 0, running: false, channel: 'Papillon', fileId: 'pkStu8LFpq8' });
    expect((await desk.source('rec', ID)).seconds).toBeCloseTo(90, 0);
    await expect(desk.source('rec', 'someone_pkStu8LFpq8_rec-20261212-200000')).rejects.toMatchObject({ status: 404 });
    await expect(desk.source('win', 'w000000000000')).rejects.toMatchObject({ status: 404 });
    await expect(desk.source('file', '../secret')).rejects.toMatchObject({ status: 404 });
  });

  it('makes a picture of a second once, and refuses a second that is not recorded', async () => {
    const one = await desk.frame('rec', ID, 30);
    expect(path.basename(one)).toMatch(/^frame-[0-9a-f]{16}-30\.jpg$/);
    expect(await probe(one)).toMatchObject({ width: 320 });
    expect(await desk.frame('rec', ID, 30)).toBe(one);
    await expect(desk.frame('rec', ID, 95)).rejects.toMatchObject({ status: 416 });
    await expect(desk.frame('rec', ID, 1.5)).rejects.toMatchObject({ status: 416 });
    expect(await desk.tempFile(path.basename(one))).toBe(one);
    expect(await desk.tempFile('../frame-0000000000000000-30.jpg')).toBeNull();
  }, 30_000);

  it('does not mark a clip the tool found as the owner\'s, and never puts one in place of a clip the owner marked', async () => {
    const given = { kind: 'rec', id: ID, time: 300, half: 'first', label: 'found' };
    const found = await desk.clip({ ...given, at: 40, found: true });
    expect(found).toMatchObject({ tagged: false, replaced: false });
    const file = path.join(outDir, found.name);
    expect((await probe(file)).goalMark).toBeUndefined();
    // Found again: made again. Then the owner marks it, and it is the owner's.
    expect(await desk.clip({ ...given, at: 42, found: true })).toMatchObject({ replaced: true });
    expect(await desk.clip({ ...given, at: 41 })).toMatchObject({ name: found.name, replaced: true, tagged: true });
    const mine = (await probe(file)).goalMark;
    expect(mine).toBeGreaterThan(4.9);
    expect(await desk.clip({ ...given, at: 60, found: true })).toEqual({ name: found.name, kept: true });
    expect((await probe(file)).goalMark).toBe(mine);
    await rm(file);
  }, 60_000);

  it('cuts the piece around a place for the player, and keeps only the newest pieces', async () => {
    const piece = await desk.piece('rec', ID, 40);
    expect(piece).toMatchObject({ name: expect.stringMatching(/^piece-[0-9a-f]{16}\.mp4$/), start: 0 });
    // It ends where the recording does (one still being written, half a second short of that).
    expect(piece.end).toBeCloseTo(90, 0);
    expect(piece.zero).toBe(0);
    const made = await probe(await desk.tempFile(piece.name));
    expect(made.duration).toBeGreaterThan(88);
    // The piece's own second 0 is the recording's second `zero`; a later one begins on a keyframe before its start.
    const later = await desk.piece('rec', ID, 75);
    expect(later.start).toBe(15);
    expect(later.zero).toBeLessThanOrEqual(15);
    expect(later.zero).toBeGreaterThan(12.9);
    for (let n = 0; n < 7; n++) await desk.piece('rec', ID, 70);
    expect((await desk.temporary()).filter((name) => name.startsWith('piece-'))).toHaveLength(8);
    expect(await desk.tempFile(piece.name)).toBeNull();
  }, 60_000);

  it('cuts the clip around a mark into the videos, 5 s before to 20 s after, and replaces it when marked again', async () => {
    const made = await desk.clip({ kind: 'rec', id: ID, at: 40.5, time: 1268, half: 'first', label: '1-0' });
    expect(made).toMatchObject({ name: '1-0 papillon_pkStu8LFpq8_mark-h1-21m08s.mp4', start: 35.5, place: 40.5, replaced: false });
    expect(await readdir(outDir)).toEqual(['1-0 papillon_pkStu8LFpq8_mark-h1-21m08s.mp4']);
    // It begins on the keyframe before 35.5 (every 2 s), so a little early, and ends 20 s after the mark.
    expect(made.goalAt).toBeGreaterThanOrEqual(5);
    expect(made.goalAt).toBeLessThan(7.1);
    expect(Math.abs(made.seconds - made.goalAt - MARK_AFTER)).toBeLessThan(0.25);
    // The clip keeps the mark, where a compilation reads it, and writing it changed nothing else:
    // the same length, picture and sound both from zero, and no file left over from the writing.
    expect(made.tagged).toBe(true);
    const clipInfo = await probe(path.join(outDir, made.name));
    expect(clipInfo.goalMark).toBe(made.goalAt);
    expect(Math.abs(clipInfo.duration - made.seconds)).toBeLessThan(0.02);
    const starts = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', path.join(outDir, made.name)]);
    for (const time of starts.stdout.trim().split('\n')) expect(Math.abs(Number(time))).toBeLessThan(0.1);
    // Marked again, a second later: the same action of the same stream, so the same file, made again.
    const again = await desk.clip({ kind: 'rec', id: ID, at: 41.5, time: 1268, half: 'first', label: '1-0' });
    expect(again).toMatchObject({ name: made.name, replaced: true, place: 41.5, tagged: true });
    expect(await readdir(outDir)).toEqual([made.name]);
    // The clip made again keeps the new mark.
    expect((await probe(path.join(outDir, made.name))).goalMark).toBe(again.goalAt);
  }, 60_000);

  it('measures a recording again once it has ended, and then keeps that length', async () => {
    let length = 17;
    let measured = 0;
    const fresh = createMarkDesk({ recorder, outDir, tempDir: path.join(root, 'fresh'), measure: async () => (measured++, length) });
    running = true;
    try {
      expect((await fresh.source('rec', ID)).seconds).toBe(17);
    } finally {
      running = false;
    }
    length = 45;
    expect(await fresh.source('rec', ID)).toMatchObject({ seconds: 45, running: false });
    expect((await fresh.source('rec', ID)).seconds).toBe(45);
    expect(measured).toBe(2);
  });

  it('never cuts a clip short: one whose last second is not recorded yet waits', async () => {
    running = true;
    try {
      await expect(desk.clip({ kind: 'rec', id: ID, at: 80, time: 2835, half: 'second' })).rejects.toThrow(/does not reach 20 s after the goal yet: wait \d+ s/);
    } finally {
      running = false;
    }
    await expect(desk.clip({ kind: 'rec', id: ID, at: 80, time: 2835, half: 'second' })).rejects.toThrow(/ends \d+ s too soon/);
    await expect(desk.clip({ kind: 'rec', id: ID, at: Number.NaN, time: 2835, half: 'second' })).rejects.toThrow(/Mark where the goal is first/);
    expect(await readdir(outDir)).toHaveLength(1);
  });
});
