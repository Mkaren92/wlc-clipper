// A planned match's videos, made and uploaded with only the phone at hand (src/matchDay/video.js,
// server/matchVideos.js). The finder is played: how well it finds is measured, not tested.
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { readMatch, saveCardPng } from '../src/cards/match.js';
import { videoItems } from '../src/compilation/draft.js';
import { listCompilations, readTimeline, saveTimeline } from '../src/compilation/timeline.js';
import { goalTag } from '../src/marks/sums.js';
import { cardsDrawn, undrawnMatches } from '../src/matchDay/cards.js';
import { addPlan, changePlan, putAction, readPlans } from '../src/matchDay/plans.js';
import { createVideoMaker, saveThumbnail, whyNoVideo } from '../src/matchDay/video.js';
import { probe } from '../src/probe.js';
import { run, STOPPED, withStop } from '../src/run.js';
import { saveSources } from '../src/sources.js';
import { readUploads, saveChannel, saveUsualUpload, usualUpload } from '../src/youtube/store.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-match-videos-'));
afterAll(() => rm(root, { recursive: true, force: true }));

const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee'];
const urlOf = (id) => `https://www.youtube.com/watch?v=${id}`;
const people = ['Ann', 'Bob', 'Cat', 'Dan', 'Eve'];
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
const ff = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
let png; let clip;
beforeAll(async () => {
  png = path.join(root, 'card.png');
  clip = path.join(root, 'clip.mp4');
  await Promise.all([
    ff(['-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080', '-frames:v', '1', png]),
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]),
  ]);
});

/** A match that has ended, five streams of it recorded, with a goal, a red card nobody was heard at, and a goal with no time. */
async function setUp(name, { finds, running = false } = {}) {
  const dir = path.join(root, name);
  const [dataDir, inDir, soundsDir] = ['data', 'in', 'sounds'].map((one) => path.join(dir, one));
  for (const one of [dataDir, inDir, soundsDir]) await mkdir(one, { recursive: true });
  await saveSources(dataDir, people.map((who, i) => ({ id: who.toLowerCase(), name: who, url: `https://www.youtube.com/@${who.toLowerCase()}`, clubs: [i < 3 ? 'Barcelona' : 'Getafe'] })));
  const plan = await addPlan(dataDir, { home: 'Barcelona', away: 'Getafe', kickoff: Date.now() - 4 * 3600_000 });
  await changePlan(dataDir, plan, () => ({ endedAt: Date.now() - 3600_000, recorded: ids.map((videoId, i) => ({ videoId, source: people[i].toLowerCase() })) }));
  await putAction(dataDir, plan, 'xgoal0001', { kind: 'goal', team: 'home', time: '12:00', note: 'Smith' });
  await putAction(dataDir, plan, 'xred00001', { kind: 'red', team: 'away', time: '30:00', note: 'Jones' });
  await putAction(dataDir, plan, 'xgoal0002', { kind: 'goal', team: 'away', note: 'Late' });
  const asked = [];
  const options = {
    dataDir, inDir, soundsDir, pageOpen: () => true, waits: { every: 20, cards: 2000, thumbnails: 60 },
    recorder: { list: async () => ids.map((videoId, i) => ({ id: `r${i}`, videoId, url: urlOf(videoId), channel: people[i], status: running ? 'recording' : 'ended', bytes: 1 })) },
    resolveVideo: async (library, file) => path.join(inDir, file),
    finder: { find: async (given) => {
      asked.push(given);
      const cells = finds ?? [['xgoal0001', 0, true], ['xgoal0001', 3, false], ['xgoal0001', 1, null]];
      return { silent: [], cells: await Promise.all(cells.map(async ([key, i, sure]) => {
        const cell = { key, url: urlOf(ids[i]), src: `rec:r${i}`, at: 1, sure: Boolean(sure) };
        if (sure === null) return cell; // found, and neither sure nor almost
        const file = `${people[i]}-${key}.mp4`;
        await writeFile(path.join(inDir, file), await readFile(clip));
        return { ...cell, ...(sure ? {} : { almost: true }), clip: file };
      })) };
    } },
  };
  /** The dashboard's page: draws the cards as soon as there are any. */
  const draw = async () => {
    for (const { match, at } of await undrawnMatches(dataDir)) {
      for (const card of match.cards) await saveCardPng(dataDir, match.id, card.id, 'landscape', await readFile(png));
      await cardsDrawn(dataDir, match.id, at);
    }
  };
  const page = setInterval(() => draw().catch(() => {}), 20);
  return { dataDir, inDir, plan, asked, options, maker: createVideoMaker(options), close: () => clearInterval(page), planNow: async () => (await readPlans(dataDir)).find((one) => one.id === plan) };
}

describe('the timeline of a match\'s video', () => {
  const match = { id: 'm', cards: [{ id: 'a', type: 'goal', team: 'away' }, { id: 'b', type: 'red', team: 'home' }, { id: 'c', type: 'var' }, { id: 'full', type: 'fulltime' }] };
  it('keeps a goal and full time without a clip, leaves other empty cards out, and puts the action\'s own team first', () => {
    const clips = [{ action: 'a', file: '1.mp4', source: 'ann', credit: 'Ann' }, { action: 'a', file: '2.mp4', source: 'dan', credit: 'Dan' }, { action: 'c', file: '3.mp4', source: 'ann', credit: 'Ann' }];
    const teams = [{ club: 'Getafe', streamers: ['dan'] }, { club: 'Barcelona', streamers: ['ann'] }];
    const short = (items) => items.map((item) => item.cardId ?? item.name);
    expect(short(videoItems({ match, home: 'Barcelona', away: 'Getafe', clips, teams }))).toEqual(['a', '2.mp4', '1.mp4', 'c', '3.mp4', 'full']);
    const empty = videoItems({ match, home: 'Barcelona', away: 'Getafe', clips: [] });
    expect(empty).toMatchObject([{ kind: 'card', matchId: 'm', cardId: 'a' }, { cardId: 'full' }]);
    expect(new Set(empty.map((item) => item.id)).size).toBe(2);
  });
});

describe('making the videos of a match', () => {
  it('makes one with the almost sure clips and one without, says where to look, and leaves what there was alone', async () => {
    const { dataDir, plan, asked, maker, close, planNow } = await setUp('both');
    await saveTimeline(dataDir, { id: 'older', name: 'Older', items: [], post: { callToAction: 'Subscribe!', title: 'Another match' } });
    const steps = new Set();
    await maker.make(plan, (step) => steps.add(step));
    close();
    // Asked for the actions with a time and a card, each with the moment it was pressed.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ almost: true, streams: ids.map(urlOf), actions: [{ key: 'xgoal0001', time: 720, half: 'first', label: 'Goal Barcelona Smith', done: [] }, { key: 'xred00001' }] });
    expect(asked[0].actions[0].tap).toBeGreaterThan(0);

    const { videos, cards } = await planNow();
    const [all, sure] = videos.made;
    expect([all.which, all.clips, sure.which, sure.clips]).toEqual(['all', 2, 'sure', 1]);
    const [full, safe] = await Promise.all([all, sure].map((one) => readTimeline(dataDir, one.compilation)));
    const short = (timeline) => timeline.items.map((item) => item.cardId ?? item.name);
    expect(short(full)).toEqual(['xgoal0001', 'Ann-xgoal0001.mp4', 'Dan-xgoal0001.mp4', 'xgoal0002', 'fulltime']); // no red card: nobody was heard
    expect(short(safe)).toEqual(['xgoal0001', 'Ann-xgoal0001.mp4', 'xgoal0002', 'fulltime']);
    // A card of 3 s, Ann's clip of 1 s, and then the one to look at.
    expect(all.checks).toEqual([{ at: 4, action: 'Goal 12:00', who: 'Dan' }]);
    expect(sure.checks).toEqual([]);
    expect(videos.missing).toEqual(['Goal 12:00: no clip from Bob, Cat, Eve.', 'Red card 30:00: no clip, so its card is left out.', 'Goal with no match time: no clip, only its card.']);
    expect(full.items[1].credit).toBe('Ann');
    expect(full.post).toMatchObject({ callToAction: 'Subscribe!' });
    expect(full.post.title).toMatch(/1-1/);
    expect(safe.post.title).not.toBe(full.post.title);
    expect(full.post.hashtags).toMatch(/#Barcelona/);
    // The red card is in neither video, so neither says there is one.
    for (const { post } of [full, safe]) expect(`${post.title} ${post.hashtags} ${post.tags}`).not.toMatch(/red ?card|jones/i);
    for (const one of [all, sure]) expect((await probe(path.join(dataDir, 'compilations', one.compilation, 'final.mp4'))).duration).toBeCloseTo(one.seconds, 1);
    // The safe one is made of the other's pieces: the same files, not copies.
    const work = (one) => path.join(dataDir, 'compilations', one.compilation, 'work');
    const piece = async (one) => (await stat(path.join(work(one), (await readFile(path.join(work(one), 'list.txt'), 'utf8')).split('\n')[1].slice(6, -1)))).ino;
    expect(await piece(sure)).toBe(await piece(all));
    expect([...steps]).toEqual(['cards', 'items', 'joining', 'thumbnails']);
    expect((await readTimeline(dataDir, 'older')).post.title).toBe('Another match');

    // Asked for what is still to be drawn, and no more once it is there.
    expect((await maker.undrawn()).map((one) => one.id).sort()).toEqual([all.compilation, sure.compilation].sort());
    await saveThumbnail(dataDir, all.compilation, JPG);
    expect((await maker.undrawn()).map((one) => one.id)).toEqual([sure.compilation]);
    await expect(saveThumbnail(dataDir, '../x', JPG)).rejects.toThrow(/No such/);

    // Again: two new ones, and cards that still say what was entered are not made again.
    await maker.make(plan);
    const again = await planNow();
    expect(again.cards.at).toBe(cards.at);
    expect(again.videos.made.map((one) => one.compilation)).not.toContain(all.compilation);
    expect(await listCompilations(dataDir)).toHaveLength(5);
  }, 60_000);

  it('makes one video when every clip is as sure as the others', async () => {
    const sureOnly = await setUp('sure', { finds: [['xgoal0001', 0, true]] });
    const almostOnly = await setUp('almost', { finds: [['xgoal0001', 0, false]] });
    const { made: [one, ...none] } = await sureOnly.maker.make(sureOnly.plan);
    const { made: [other, ...neither] } = await almostOnly.maker.make(almostOnly.plan);
    sureOnly.close();
    almostOnly.close();
    expect([one.which, none, other.which, other.checks.length, neither]).toEqual(['sure', [], 'all', 1, []]);
    expect((await readTimeline(sureOnly.dataDir, one.compilation)).name).toBe('Barcelona v Getafe');
  }, 60_000);

  it('takes a clip the owner marked by hand, whatever it is called, and does not ask for it again', async () => {
    const { dataDir, inDir, plan, asked, maker, close, planNow } = await setUp('own', { finds: [] });
    await ff(['-i', clip, '-c', 'copy', '-metadata', `comment=${goalTag(0.5)}`, path.join(inDir, '10 bob_bbbbbbbbbbb_mark-h1-12m00s.mp4')]);
    await writeFile(path.join(inDir, 'old cat_ccccccccccc_mark-h1-12m00s.mp4'), await readFile(clip)); // found before, never looked at
    await maker.make(plan);
    close();
    expect(asked[0].actions.map((action) => action.done)).toEqual([[urlOf('bbbbbbbbbbb')], []]);
    const [{ which, clips, compilation }] = (await planNow()).videos.made;
    expect([which, clips]).toEqual(['sure', 1]);
    expect((await readTimeline(dataDir, compilation)).items[1]).toMatchObject({ name: '10 bob_bbbbbbbbbbb_mark-h1-12m00s.mp4', credit: 'Bob' });
  }, 60_000);

  it('leaves nothing behind when it fails or is stopped, and says so when no page draws the cards', async () => {
    const { dataDir, plan, options, maker, close, planNow } = await setUp('fails');
    const failing = createVideoMaker({ ...options, build: async () => { throw new Error('the disk is full'); } });
    await expect(failing.make(plan)).rejects.toThrow('the disk is full');
    expect(await listCompilations(dataDir)).toEqual([]);
    expect((await planNow()).videos).toBe(undefined);
    const stop = new AbortController();
    const stopped = withStop(stop.signal, () => createVideoMaker({ ...options, waits: { ...options.waits, thumbnails: 60_000 } }).make(plan, (step) => step === 'thumbnails' && stop.abort()));
    await expect(stopped).rejects.toThrow(STOPPED);
    expect(await listCompilations(dataDir)).toEqual([]);
    close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await putAction(dataDir, plan, 'xgoal0001', { kind: 'goal', team: 'home', time: '12:00', note: 'Smithson' }); // new cards, and nobody to draw them
    await expect(createVideoMaker({ ...options, waits: { every: 10, cards: 50, thumbnails: 50 } }).make(plan)).rejects.toThrow(/cards were not drawn/);
    await expect((await setUp('nothing', { finds: [['xgoal0001', 1, null]] })).maker.make(plan)).rejects.toThrow(/No such planned match/);
    expect(maker).toBeTruthy();
  }, 60_000);

  it('says why not, before anything is started', async () => {
    const goal = { kind: 'goal', team: 'home', time: '12:00', note: '' };
    const good = { actions: [goal], files: { here: 8, running: 0 }, drawn: false, page: true };
    const why = (more) => whyNoVideo({ ...good, ...more });
    expect(why({})).toBe('');
    expect(why({ actions: [] })).toMatch(/Nothing entered/);
    expect(why({ actions: [{ ...goal, team: null }] })).toMatch(/Choose the team/);
    expect(why({ actions: [{ ...goal, time: '' }] })).toMatch(/time on the match clock/);
    expect(why({ files: { here: 8, running: 1 } })).toMatch(/still being recorded/);
    expect(why({ files: { here: 4, running: 0 } })).toMatch(/^4 of its streams are recorded/);
    expect(why({ page: false })).toMatch(/not open/);
    expect(why({ page: false, drawn: true })).toBe('');
    const { plan, maker, close } = await setUp('running', { running: true });
    await expect(maker.make(plan)).rejects.toThrow(/still being recorded/);
    close();
  });
});

describe('the videos from the phone', () => {
  const HOST = 'something.ngrok-free.app';
  const KEY = 'k'.repeat(64);
  const CHANNEL = 'UCabcdefghijklmnopqrstuv';
  const sent = [];
  /** YouTube, played: takes a whole file at once. */
  const google = async (address, { method = 'GET', headers = {}, body } = {}) => {
    const url = new URL(address);
    const json = (status, data, more = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...more } });
    if (url.pathname === '/token') return json(200, { access_token: 'access', expires_in: 3600 });
    if (url.pathname.endsWith('/thumbnails/set')) { sent.at(-1).thumbnail = Buffer.from(body); return json(200, {}); }
    if (method === 'POST') { sent.push({ resource: JSON.parse(body) }); return json(200, {}, { location: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=s' }); }
    expect(headers['Content-Range']).toBeTruthy();
    return json(201, { id: `video${String(sent.length).padStart(6, '0')}`, status: { privacyStatus: 'private' } });
  };
  let made; let doors;
  beforeAll(async () => {
    const { dataDir, inDir, plan, maker, close } = await setUp('phone');
    await maker.make(plan);
    close();
    await saveThumbnail(dataDir, (await readPlans(dataDir))[0].videos.made[0].compilation, JPG);
    const dir = path.dirname(dataDir);
    const recordings = path.join(dir, 'recordings');
    await mkdir(recordings);
    for (const [i, videoId] of ids.entries()) {
      const id = `${people[i].toLowerCase()}_${videoId}_rec-20261230-20000${i}`;
      await writeFile(path.join(recordings, `${id}.ts`), 'x');
      await writeFile(path.join(recordings, `${id}.json`), JSON.stringify({ url: urlOf(videoId), videoId, channel: people[i], startedAt: Date.now(), status: 'ended', endedAt: Date.now() }));
    }
    const build = (login) => createApp({
      inDir, dataDir, recordingsDir: recordings, outDir: path.join(dir, 'out'), briefsDir: path.join(dir, 'briefs'), partsDir: path.join(dir, 'parts'), marksDir: path.join(dir, 'marks'), toolVersion: 'test',
      youtube: { clientId: '1234567890-abc.apps.googleusercontent.com', clientSecret: 'made-up-secret', fetch: google }, phone: { host: HOST, login, key: KEY },
    });
    const listen = async (app) => {
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      return { server, port: server.address().port };
    };
    const [closed, signedIn] = [build(''), build('owner@example.com')];
    doors = { open: await listen(closed.phoneApp), signedIn: await listen(signedIn.phoneApp), dashboard: await listen(signedIn.app) };
    made = { dataDir, plan, jobs: signedIn.jobs };
  }, 60_000);
  afterAll(() => Promise.all(Object.values(doors ?? {}).map(({ server }) => new Promise((resolve) => server.close(resolve)))));

  const ask = (door, where, method = 'GET', body = undefined) => new Promise((resolve, reject) => {
    const own = door === 'dashboard' ? { host: `127.0.0.1:${doors[door].port}` } : { host: HOST, 'x-clipper-key': KEY, 'x-clipper-user': door === 'open' ? 'phone' : 'owner@example.com' };
    const request = http.request({ port: doors[door].port, host: '127.0.0.1', path: where, method, headers: { ...own, ...(body ? { 'content-type': Buffer.isBuffer(body) ? 'image/jpeg' : 'application/json' } : {}) } }, async (res) => {
      let text = '';
      for await (const part of res) text += part;
      resolve({ status: res.statusCode, data: JSON.parse(text) });
    });
    request.on('error', reject);
    request.end(body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)));
  });

  it('are not there while the page asks for no sign-in', async () => {
    const at = `/api/match-day/${made.plan}/videos`;
    const day = (await ask('open', '/api/match-day')).data;
    expect(day.videos).toBe(null);
    expect(day.plans[0].videos).toBe(undefined);
    for (const [method, where] of [['POST', at], ['POST', `${at}/stop`], ['PUT', `${at}/text`], ['POST', `${at}/upload`]]) expect((await ask('open', where, method, {})).status, where).toBe(404);
    // Drawing is the dashboard's own, whoever is signed in.
    for (const door of ['open', 'signedIn']) {
      expect((await ask(door, '/api/match-videos/undrawn')).status).toBe(404);
      expect((await ask(door, '/api/youtube/usual', 'PUT', { channel: CHANNEL })).status).toBe(404);
    }
    expect(sent).toEqual([]);
  });

  it('go up as private, both with one press and each once, with the text typed on the phone', async () => {
    const at = `/api/match-day/${made.plan}/videos`;
    const mine = async () => (await ask('signedIn', '/api/match-day')).data.plans[0].videos;
    expect((await mine()).made.map((one) => [one.which, one.thumbnail, one.upload])).toEqual([['all', true, null], ['sure', false, null]]);
    expect((await mine()).wait).toBe('');
    expect((await ask('signedIn', `${at}/upload`, 'POST')).data.error).toMatch(/No channel is chosen/);
    await saveChannel(made.dataDir, { id: CHANNEL, title: 'Mine', handle: '@mine', refreshToken: 'secret-token' });
    expect((await ask('dashboard', '/api/youtube/usual', 'PUT', { channel: CHANNEL, categoryId: '17', language: 'es' })).status).toBe(200);
    expect((await ask('dashboard', '/api/youtube/usual', 'PUT', { channel: 'UCzzzzzzzzzzzzzzzzzzzzzz' })).status).toBe(404);

    for (const bad of [{ which: 'all', title: '' }, { which: 'all', title: 'x'.repeat(101) }, { which: 'all', title: 'a <b>' }, { hashtags: '#a '.repeat(61) }]) expect((await ask('signedIn', `${at}/text`, 'PUT', bad)).status, JSON.stringify(bad)).toBe(400);
    await ask('signedIn', `${at}/text`, 'PUT', { which: 'all', title: ' My own title ' });
    const typed = (await ask('signedIn', `${at}/text`, 'PUT', { hashtags: '#Typed' })).data;
    expect(typed.videos.channel).toBe('Mine');
    expect(JSON.stringify(typed)).not.toContain('secret-token');
    expect(typed.plans[0].videos.made.map((one) => [one.title === 'My own title', one.hashtags])).toEqual([[true, '#Typed'], [false, '#Typed']]);

    // What the phone sends cannot make them public.
    expect((await ask('signedIn', `${at}/upload`, 'POST', { privacy: 'public', channel: 'UCzzzzzzzzzzzzzzzzzzzzzz' })).status).toBe(200);
    await made.jobs.idle();
    expect(sent.map((one) => one.resource.status.privacyStatus)).toEqual(['private', 'private']);
    expect(sent[0].resource.snippet).toMatchObject({ title: 'My own title', categoryId: '17', defaultLanguage: 'es' });
    expect(sent[0].resource.snippet.description).toMatch(/00:00 .*\n[\s\S]*#Typed/);
    expect(sent.map((one) => Boolean(one.thumbnail))).toEqual([true, false]);
    expect((await mine()).made.map((one) => one.upload?.videoId)).toEqual(['video000001', 'video000002']);
    expect((await ask('signedIn', `${at}/upload`, 'POST')).status).toBe(409);
    expect(await readUploads(made.dataDir)).toHaveLength(2);
    expect((await ask('signedIn', `${at}/stop`, 'POST')).status).toBe(409);
  }, 30_000);

  it('get their thumbnail from the dashboard\'s page, a JPG for a video that exists', async () => {
    const waiting = (await ask('dashboard', '/api/match-videos/undrawn')).data;
    expect(waiting).toHaveLength(1);
    const at = `/api/match-videos/${waiting[0].id}/thumbnail`;
    expect((await ask('dashboard', at, 'PUT', Buffer.alloc(500, 1))).status).toBe(400);
    expect((await ask('dashboard', '/api/match-videos/nothing/thumbnail', 'PUT', JPG)).status).toBe(404);
    expect((await ask('dashboard', at, 'PUT', JPG)).status).toBe(200);
    expect((await ask('dashboard', '/api/match-videos/undrawn')).data).toEqual([]);
  });

  it('go to the channel chosen on the Upload page, or the only one there is', async () => {
    const dataDir = path.join(root, 'usual');
    await mkdir(dataDir);
    expect(await usualUpload(dataDir)).toBe(null);
    await saveChannel(dataDir, { id: CHANNEL, title: 'One', handle: '', refreshToken: 'a' });
    expect(await usualUpload(dataDir)).toMatchObject({ channel: { title: 'One' }, language: 'en' });
    const other = CHANNEL.replace('ab', 'ba');
    await saveChannel(dataDir, { id: other, title: 'Two', handle: '', refreshToken: 'b' });
    expect(await usualUpload(dataDir)).toBe(null); // two, and nothing says which
    await saveUsualUpload(dataDir, { channel: other, categoryId: null, language: null });
    expect(await usualUpload(dataDir)).toMatchObject({ channel: { title: 'Two' }, language: null });
    await expect(saveUsualUpload(dataDir, { channel: 'x' })).rejects.toThrow();
  });
});
