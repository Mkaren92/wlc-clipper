// Recording a live stream, and cutting clips out of a recording. The downloader and the
// recording itself are stand-ins: nothing here reaches YouTube. The cuts are made by the real
// ffmpeg on a generated recording.
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filePrefix } from '../src/fetch.js';
import { checkLiveManifest, createRecorder, cutRecording, isRecordingId, liveInput, MAX_RECORDINGS, pickLiveStreams, recordedSeconds } from '../src/record.js';
import { isStopped, run } from '../src/run.js';
import { parseSources } from '../src/sources.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-record-test-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const sources = parseSources([{ id: 'p', name: 'Papillon', url: 'https://www.youtube.com/@papillon', status: 'agreed' }]);
const link = (id) => `https://www.youtube.com/watch?v=${id}`;
const A = 'pkStu8LFpq8';
const B = 'bAs18RaxIfg';
/** Wait until `check` gives something, looking every few milliseconds. */
async function until(check, { within = 4000 } = {}) {
  for (const started = Date.now(); Date.now() - started < within;) {
    const found = await check();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('It did not happen in time.');
}

describe('what YouTube says about a live stream, checked', () => {
  it('takes a playlist only from YouTube\'s own video hosts, over https', () => {
    expect(checkLiveManifest('https://manifest.googlevideo.com/api/manifest/hls_variant/x/y.m3u8')).toMatch(/^https:\/\/manifest\.googlevideo\.com\//);
    for (const wrong of ['', 'file:///etc/passwd', 'http://manifest.googlevideo.com/x.m3u8', 'https://googlevideo.com.example.com/x.m3u8', 'https://user@manifest.googlevideo.com/x', 'https://manifest.googlevideo.com:8443/x', 'https://example.com/x.m3u8']) {
      expect(() => checkLiveManifest(wrong), wrong).toThrow(/live playlist/);
    }
  });

  it('reads a live playlist over https only, and asks for it compressed', () => {
    const manifest = 'https://manifest.googlevideo.com/api/manifest/hls_variant/x.m3u8';
    expect(liveInput(manifest, 'Test')).toEqual(['-protocol_whitelist', 'https,tls,tcp,crypto', '-user_agent', 'Test', '-headers', 'Accept-Encoding: gzip\r\n', '-i', manifest]);
    // The playlist is the last input option, and nothing lets ffmpeg open a plain file or http.
    expect(liveInput(manifest).at(-1)).toBe(manifest);
    expect(liveInput(manifest)).not.toContain('-user_agent');
  });

  it('chooses the largest picture up to 1080p and the sound of its own version, and names them by their data rate, not their place', () => {
    // As YouTube's live playlists have them: every version carries its own sound, labelled with the version's rate.
    const streams = [
      { index: 0, codec_type: 'video', height: 144, tags: { variant_bitrate: '290288' } },
      { index: 1, codec_type: 'audio', tags: { variant_bitrate: '290288' } },
      { index: 2, codec_type: 'video', height: 1080, tags: { variant_bitrate: '4742048' } },
      { index: 3, codec_type: 'audio', tags: { variant_bitrate: '4742048' } },
      { index: 4, codec_type: 'video', height: 1080, tags: { variant_bitrate: '6500000' } },
      { index: 5, codec_type: 'audio', tags: { variant_bitrate: '6500000' } },
      { index: 6, codec_type: 'video', height: 2160, tags: { variant_bitrate: '18000000' } },
      { index: 7, codec_type: 'audio', tags: { variant_bitrate: '18000000' } },
      { index: 8, codec_type: 'data' },
    ];
    // Never the 4K version's sound: ffmpeg would download that whole version for it (2026-12-12).
    expect(pickLiveStreams(streams)).toEqual({ video: '0:v:m:variant_bitrate:6500000', audio: '0:a:m:variant_bitrate:6500000', height: 1080 });
    // A picture whose version has no sound of its own takes the fullest sound there is.
    expect(pickLiveStreams(streams.filter((stream) => stream.index !== 5))).toEqual({ video: '0:v:m:variant_bitrate:6500000', audio: '0:a:m:variant_bitrate:18000000', height: 1080 });
    // The same streams in another order give the same choice: the place in the list says nothing (see record.js).
    expect(pickLiveStreams([...streams].reverse().map((stream, index) => ({ ...stream, index })))).toEqual(pickLiveStreams(streams));
    // Only a stream whose playlist states no rate is named by its place; a rate is never taken from anything but digits.
    expect(pickLiveStreams([{ index: 0, codec_type: 'video', height: 720 }, { index: 1, codec_type: 'audio', tags: { variant_bitrate: '1:v' } }])).toEqual({ video: '0:0', audio: '0:1', height: 720 });
    expect(pickLiveStreams([{ index: 0, codec_type: 'video', height: 720 }])).toEqual({ video: '0:0', audio: null, height: 720 });
    expect(() => pickLiveStreams([{ index: 0, codec_type: 'video', height: 2160 }, { index: 1, codec_type: 'audio' }])).toThrow(/no picture/);
  });

  it('knows a recording by its name', () => {
    expect(isRecordingId(`papillon_${A}_rec-20261130-174656`)).toBe(true);
    expect(isRecordingId(`papillon_${A}_rec-20261130-174656_2`)).toBe(true);
    for (const wrong of ['', '../x', `papillon_${A}_rec-20261130-174656.ts`, `papillon_${A}_0m00s-1m00s`, `Papillon_${A}_rec-20261130-174656`, undefined]) expect(isRecordingId(wrong), String(wrong)).toBe(false);
    // A channel named in another alphabet: the name the recorder makes for it is one it knows
    // (2026-12-12: "yummy_2 야미" recorded for hours without being listed, and could not be stopped).
    for (const channel of ['yummy_2 야미', 'Ünal TV', 'Футбол Live', 'نادي', 'नमस्ते फुटबॉल']) {
      expect(isRecordingId(`${filePrefix(channel)}_${A}_rec-20261212-213134`), channel).toBe(true);
    }
    for (const wrong of [`야미/.._${A}_rec-20261212-213134`, `ÜNAL_${A}_rec-20261212-213134`, `야미 tv_${A}_rec-20261212-213134`]) expect(isRecordingId(wrong), wrong).toBe(false);
  });
});

describe('recording live streams', () => {
  let folders = 0;
  /** A recorder over made-up streams: `streams[id]` is what YouTube says about it. */
  function standIns(streams, { free = 50e9, retryWaits = [0.05, 0.05] } = {}) {
    const dir = path.join(root, `recordings${++folders}`);
    // `offset` moves the recorder's clock on, as a PC that slept finds it moved on when it wakes.
    // `held`: how many seconds of the stream a recording's file holds, as measuring it would say.
    const state = { free, asked: [], recorded: [], backs: [], ends: new Map(), picture: null, down: false, offset: 0, held: null };
    const idOf = (url) => new URL(url).searchParams.get('v');
    const downloader = {
      isInstalled: async () => true,
      liveStream: async (url) => {
        state.asked.push(idOf(url));
        if (state.down) throw new Error('YouTube could not be asked.');
        return { id: idOf(url), title: `Stream ${idOf(url)}`, channel: 'Papillon', channelId: 'UCp', handle: '@papillon', live: 'is_live', manifest: 'https://manifest.googlevideo.com/api/manifest/hls_variant/x.m3u8', agent: 'Test', ...streams[idOf(url)] };
      },
    };
    // A recording writes a file and goes on until it is told to end, or is stopped.
    const record = async ({ manifest, file, seconds, back, onPicked }) => {
      state.recorded.push({ manifest, file: path.basename(file), seconds });
      state.backs.push(back);
      if (state.picture) {
        // A real picture, and what the recording said it asked for.
        onPicked({ height: state.picture.asked, late: state.picture.late });
        await copyFile(state.picture.file, file);
      } else await writeFile(file, 'recorded');
      await new Promise((resolve, reject) => {
        const look = setInterval(() => {
          if (!isStopped()) return;
          clearInterval(look);
          reject(new Error('stopped'));
        }, 10);
        state.ends.set(path.basename(file, '.ts'), {
          end: () => (clearInterval(look), resolve()),
          fail: () => (clearInterval(look), reject(new Error('ffmpeg exited with code 1.'))),
        });
      });
    };
    const recorder = createRecorder({ dir, sources: async () => sources, downloader, record: (job) => record(job), freeSpace: async () => state.free, every: 20, stalled: 60_000, retryWaits, now: () => Date.now() + state.offset,
      measure: async () => {
        if (state.held === null) throw new Error('The recording could not be read yet.');
        return state.held;
      },
    });
    return { dir, state, recorder };
  }

  it('keeps how far back in its stream a recording began, while it records and in its note after', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const file = path.join(root, 'picture.bin');
    await writeFile(file, 'recorded');
    state.picture = { asked: 1080, late: 42, file };
    const { id } = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(id));
    expect((await recorder.list())[0]).toMatchObject({ id, status: 'recording', late: 42 });
    recorder.stop(id);
    await until(async () => JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8')).status === 'ended');
    expect(JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8'))).toMatchObject({ status: 'ended', late: 42 });
  });

  it('says how far a recording has fallen behind its stream, while it records', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const started = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(started.id));
    // Not measured yet: nothing is said.
    expect((await recorder.list())[0]).toMatchObject({ status: 'recording', behind: null });
    // Ten minutes after it began, its file holds two minutes of the stream (Papillon on 2026-12-12).
    state.held = 120;
    state.offset = 600_000;
    await appendFile(path.join(dir, `${started.id}.ts`), ' and more');
    // 480 s, plus the real time the test itself took since the recording began (a second or so
    // when the whole suite runs at once). It once gave 0: the recorder read the time before the
    // clock moved on and the length after; it now reads the time once the length is measured.
    const measured = await until(async () => (await recorder.list()).find((one) => one.behind !== null));
    expect(measured.id).toBe(started.id);
    expect(measured.behind).toBeGreaterThanOrEqual(480);
    expect(measured.behind).toBeLessThanOrEqual(485);
    // One that keeps up is not behind: a recording that began further back never counts as ahead either.
    state.held = 700;
    await appendFile(path.join(dir, `${started.id}.ts`), ' and more');
    expect(await until(async () => (await recorder.list()).find((one) => one.behind === 0))).toMatchObject({ id: started.id });
    // Once it has ended, nothing is said.
    recorder.stop(started.id);
    expect(await until(async () => (await recorder.list()).find((one) => one.status === 'ended'))).toMatchObject({ behind: null });
  });

  it('starts a recording that stays behind its stream again, from where its file ends, and leaves one that catches up alone', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const grow = (one) => appendFile(path.join(dir, `${one.id}.ts`), 'more');
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    // 300 s of the stream's time have gone by, and the file holds 100 of them.
    state.offset = 300_000;
    state.held = 100;
    await grow(first);
    await until(async () => (await recorder.list())[0].behind >= 200);
    // Two minutes later it has caught up by 50 s: slow, but on its way. It goes on.
    state.offset = 430_000;
    state.held = 280;
    await grow(first);
    await until(async () => (await recorder.list())[0].behind <= 155);
    expect(recorder.count()).toBe(1);
    expect(state.backs).toEqual([0]);
    // Two more minutes, and it is no nearer: started again, back to where the file ends and a little more.
    state.offset = 560_000;
    state.held = 400;
    await grow(first);
    const all = await until(async () => {
      const list = await recorder.list();
      return list.length === 2 && list.some((one) => one.why === 'reconnected') ? list : null;
    });
    expect(all.map((one) => one.status).sort()).toEqual(['ended', 'recording']);
    expect(state.backs[1]).toBeGreaterThanOrEqual(190);
    expect(state.backs[1]).toBeLessThanOrEqual(195);
    recorder.stop(all.find((one) => one.status === 'recording').id);
    await until(() => recorder.count() === 0);
  });

  it('does not start slow recordings again when most are behind: then it is the line', async () => {
    const { dir, state, recorder } = standIns({ [A]: {}, [B]: {} });
    const both = [await recorder.start({ url: link(A) }), await recorder.start({ url: link(B) })];
    await until(() => both.every((one) => state.ends.get(one.id)));
    const look = async (offset, held) => {
      Object.assign(state, { offset, held });
      for (const one of both) await appendFile(path.join(dir, `${one.id}.ts`), 'more');
      await until(async () => (await recorder.list()).every((one) => one.behind >= offset / 1000 - held && one.behind <= offset / 1000 - held + 5));
    };
    // Both fall behind together, look by look, for far longer than one alone would be given.
    await look(90_000, 80);
    await look(200_000, 120);
    await look(290_000, 160);
    await look(380_000, 180);
    expect(recorder.count()).toBe(2);
    expect(state.backs).toEqual([0, 0]);
    await recorder.stopAll();
  });

  it('records a live stream of a channel in the list into a file named by the tool, until it is stopped', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const started = await recorder.start({ url: `https://youtu.be/${A}?t=30` });
    expect(started).toMatchObject({ url: link(A), videoId: A, channel: 'Papillon', title: `Stream ${A}`, status: 'recording', why: null, endedAt: null });
    expect(started.id).toMatch(new RegExp(`^papillon_${A}_rec-\\d{8}-\\d{6}$`));
    expect(isRecordingId(started.id)).toBe(true);
    // The playlist YouTube named is recorded, for at most three hours.
    expect(state.recorded).toEqual([{ manifest: 'https://manifest.googlevideo.com/api/manifest/hls_variant/x.m3u8', file: `${started.id}.ts`, seconds: 3 * 3600 }]);
    expect((await readdir(dir)).sort()).toEqual([`${started.id}.json`, `${started.id}.ts`]);
    expect(recorder.count()).toBe(1);
    const found = await recorder.withFile(started.id);
    expect([found.id, found.channel, found.videoId, found.file, found.running()]).toEqual([started.id, 'Papillon', A, path.join(dir, `${started.id}.ts`), true]);
    expect(await recorder.withFile('..')).toBeNull();

    // The same stream is not recorded twice, and a running recording is not removed.
    await expect(recorder.start({ url: link(A) })).rejects.toThrow(/already being recorded/);
    await expect(recorder.remove(started.id)).rejects.toThrow(/still being recorded/);
    expect(recorder.stop('papillon_aaaaaaaaaaa_rec-20260101-000000')).toBe(false);

    await until(() => state.ends.get(started.id)); // the stand-in has written its file
    expect(recorder.stop(started.id)).toBe(true);
    const ended = await until(async () => (await recorder.list()).find((one) => one.status === 'ended'));
    expect(ended).toMatchObject({ id: started.id, why: 'stopped', bytes: 8 });
    expect(ended.endedAt).toBeGreaterThanOrEqual(ended.startedAt);
    // What was recorded is kept, and can still be cut from; then it is removed with its note.
    expect((await recorder.withFile(started.id)).running()).toBe(false);
    expect(recorder.count()).toBe(0);
    await recorder.remove(started.id);
    expect(await readdir(dir)).toEqual([]);
    await expect(recorder.remove(started.id)).rejects.toThrow(/No such recording/);
    await expect(recorder.remove('../../etc/passwd')).rejects.toThrow(/No such recording/);
  });

  it('refuses what is not a live YouTube stream of a channel in the list, before anything is recorded', async () => {
    const { dir, state, recorder } = standIns({
      [A]: { live: 'was_live' }, [B]: { live: 'is_upcoming' }, aaaaaaaaaaa: { channel: 'Someone', channelId: 'UCz', handle: '@someone' },
      bbbbbbbbbbb: { manifest: 'https://example.com/live.m3u8' }, ccccccccccc: { manifest: '' },
    });
    await expect(recorder.start({ url: 'https://www.twitch.tv/videos/123456' })).rejects.toThrow(/Only a YouTube stream/);
    await expect(recorder.start({ url: 'https://www.youtube.com/@papillon' })).rejects.toThrow();
    expect(state.asked).toEqual([]); // not asked about at all
    await expect(recorder.start({ url: link(A) })).rejects.toThrow(/not live, so there is nothing to record/);
    await expect(recorder.start({ url: link(B) })).rejects.toThrow(/has not started yet/);
    await expect(recorder.start({ url: link('aaaaaaaaaaa') })).rejects.toThrow(/"Someone", which is not in your sources list/);
    await expect(recorder.start({ url: link('bbbbbbbbbbb') })).rejects.toThrow(/address this tool does not take video from/);
    await expect(recorder.start({ url: link('ccccccccccc') })).rejects.toThrow(/no live playlist/);
    expect(state.recorded).toEqual([]);
    expect(await readdir(dir).catch(() => [])).toEqual([]);
  });

  it('says how it ended: the stream ended, or the disk was nearly full', async () => {
    const streams = { [A]: {}, [B]: {} };
    const { state, recorder } = standIns(streams);
    const one = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(one.id));
    // The stream is over when ffmpeg ends: YouTube is asked, and says so.
    streams[A].live = 'post_live';
    state.ends.get(one.id).end();
    expect(await until(async () => (await recorder.list()).find((each) => each.id === one.id && each.status === 'ended' && each.why !== 'retrying'))).toMatchObject({ why: 'stream-ended' });

    // Less than the floor is left while it records: it is ended, and what it has is kept.
    const two = await recorder.start({ url: link(B) });
    await until(() => state.ends.get(two.id));
    state.free = 1e9;
    expect(await until(async () => (await recorder.list()).find((each) => each.id === two.id && each.status === 'ended'))).toMatchObject({ why: 'disk', bytes: 8 });
    // And none is started on a disk that full.
    streams[A].live = 'is_live';
    await expect(recorder.start({ url: link(A) })).rejects.toThrow(/too little free disk space/);
  });

  it('starts a recording that broke off again, into a new file, while the stream is still live', async () => {
    const streams = { [A]: {} };
    const { state, recorder } = standIns(streams);
    const first = await recorder.start({ url: link(A) });
    (await until(() => state.ends.get(first.id))).fail();
    const again = await until(async () => {
      const all = await recorder.list();
      return all.length === 2 && all.some((one) => one.why === 'restarted') ? all : null;
    });
    expect(again.map((one) => [one.status, one.why]).sort()).toEqual([['ended', 'restarted'], ['recording', null]]);
    expect(state.asked).toEqual([A, A]); // the stream was asked about again before the new file
    // Both files are the stream's, each to be marked in: the new one still records, the old one has ended.
    const files = await recorder.list();
    expect(await Promise.all(files.map(async (one) => (await recorder.withFile(one.id)).running()))).toEqual([true, false]);

    // When the stream has ended meanwhile, nothing new is started: it ended with the stream.
    streams[A].live = 'post_live';
    const second = again.find((one) => one.status === 'recording');
    (await until(() => state.ends.get(second.id))).fail();
    // A recording that broke off says so until YouTube has been asked whether the stream goes on.
    expect(await until(async () => (await recorder.list()).find((one) => one.id === second.id && one.status === 'ended' && !['failed', 'retrying'].includes(one.why)))).toMatchObject({ why: 'stream-ended' });
    expect(recorder.count()).toBe(0);
    expect(await recorder.list()).toHaveLength(2);
  });

  it('goes on in a new file when ffmpeg ends without complaint and the stream is still live', async () => {
    // ffmpeg ends so, with nothing wrong to report, the moment the connection drops (measured on
    // 2026-12-09); until then it was taken for the end of the stream and nothing was started again.
    const { state, recorder } = standIns({ [A]: {} });
    const first = await recorder.start({ url: link(A) });
    (await until(() => state.ends.get(first.id))).end();
    const again = await until(async () => {
      const all = await recorder.list();
      return all.length === 2 && all.some((one) => one.why === 'restarted') ? all : null;
    });
    expect(again.map((one) => [one.status, one.why]).sort()).toEqual([['ended', 'restarted'], ['recording', null]]);
    // The new recording begins some pieces back in the stream, to cover what was lost; the first began at its end.
    expect(state.backs[0]).toBe(0);
    expect(state.backs[1]).toBeGreaterThanOrEqual(30);
    recorder.stop(again.find((one) => one.status === 'recording').id);
    await until(() => recorder.count() === 0);
  });

  it('gives every recording time to go on by itself after the PC slept, and starts one that does not as far back as before', async () => {
    // On 2026-12-08 the PC slept for 34 minutes with eight streams recording. When it woke, four
    // ffmpegs went on by themselves; every file had stood still for 34 minutes, and the first look
    // must not end those for it.
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const { dir, state, recorder } = standIns({ [A]: {}, [B]: {} });
    const a = await recorder.start({ url: link(A) });
    const b = await recorder.start({ url: link(B) });
    await until(() => state.ends.get(a.id) && state.ends.get(b.id));
    await wait(80); // the watch has seen both files
    state.offset += 34 * 60_000; // asleep
    await wait(120); // several looks after waking
    expect((await recorder.list()).map((one) => one.status)).toEqual(['recording', 'recording']);

    // A goes on by itself; B's ffmpeg stays frozen. Time passes in steps now, as it does awake.
    for (let step = 0; step < 8; step++) {
      await appendFile(path.join(dir, `${a.id}.ts`), 'more');
      state.offset += 10_000;
      await wait(50);
    }
    expect(await until(async () => (await recorder.list()).find((one) => one.id === b.id && one.why === 'restarted'))).toMatchObject({ status: 'ended' });
    // As far back as it may go: counted from when its file last grew, before the sleep, not from the waking.
    expect(state.backs.at(-1)).toBe(600);
    expect((await recorder.list()).find((one) => one.id === a.id)).toMatchObject({ status: 'recording', why: null });

    for (const one of await recorder.list()) if (one.status === 'recording') recorder.stop(one.id);
    await until(() => recorder.count() === 0);
  });

  it('asks again when YouTube cannot be asked, and gives the stream up when it stays so', async () => {
    const { state, recorder } = standIns({ [A]: {}, [B]: {} });
    // The connection is down when the recording breaks off, and back before the second ask.
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    state.down = true;
    state.ends.get(first.id).end();
    await until(async () => (await recorder.list()).some((one) => one.id === first.id && one.why === 'retrying'));
    await until(() => state.asked.filter((id) => id === A).length >= 2); // asked while it was down
    state.down = false;
    const back = await until(async () => {
      const all = await recorder.list();
      return all.some((one) => one.status === 'recording') && all.some((one) => one.why === 'restarted') ? all : null;
    });
    expect(state.asked.filter((id) => id === A).length).toBeGreaterThanOrEqual(3); // at the start, while down, and again
    recorder.stop(back.find((one) => one.status === 'recording').id);
    await until(() => recorder.count() === 0);

    // It stays down: after the last wait the stream is given up, and the row says it broke off.
    const second = await recorder.start({ url: link(B) });
    await until(() => state.ends.get(second.id));
    state.down = true;
    state.ends.get(second.id).end();
    expect(await until(async () => (await recorder.list()).find((one) => one.id === second.id && one.why === 'failed'))).toMatchObject({ status: 'ended' });
    expect(state.asked.filter((id) => id === B)).toHaveLength(1 + 3); // once to start, then at once and after each of the two waits
    expect(recorder.count()).toBe(0);
  });

  it('goes on from where the old file ends, however far behind it was and however long YouTube took to answer', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    // 300 s after it began the file holds 250 of the stream: it is 50 behind when its connection drops.
    state.offset = 300_000;
    state.held = 250;
    await appendFile(path.join(dir, `${first.id}.ts`), 'more');
    await until(async () => (await recorder.list())[0].behind >= 50);
    state.down = true;
    state.ends.get(first.id).fail();
    await until(() => state.asked.length >= 2);
    // YouTube answers again two minutes later.
    state.offset += 120_000;
    state.down = false;
    const all = await until(async () => {
      const list = await recorder.list();
      return list.length === 2 ? list : null;
    });
    // 50 behind, 120 waited and 30 to begin in: with less there is a hole between the two files.
    expect(state.backs[1]).toBeGreaterThanOrEqual(200);
    expect(state.backs[1]).toBeLessThanOrEqual(206);
    recorder.stop(all.find((one) => one.status === 'recording').id);
    await until(() => recorder.count() === 0);
  });

  it('can be stopped while it waits to go on, and then does not', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    state.down = true;
    state.ends.get(first.id).end();
    await until(async () => (await recorder.list())[0].why === 'retrying');
    expect(recorder.stop(first.id)).toBe(true);
    expect((await recorder.list())[0]).toMatchObject({ status: 'ended', why: 'stopped' });
    state.down = false;
    await new Promise((resolve) => setTimeout(resolve, 200)); // longer than both waits
    expect(recorder.count()).toBe(0);
    expect((await recorder.list()).map((one) => one.why)).toEqual(['stopped']);
    expect(JSON.parse(await readFile(path.join(dir, `${first.id}.json`), 'utf8')).why).toBe('stopped');
    expect(recorder.stop(first.id)).toBe(false);
  });

  it('does not write the note of a recording removed while it waited to go on', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} }, { retryWaits: [0.05, 0.05, 0.6, 1.5, 1.5] });
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    state.down = true;
    state.ends.get(first.id).end();
    await until(async () => (await recorder.list())[0].why === 'retrying');
    await until(async () => JSON.parse(await readFile(path.join(dir, `${first.id}.json`), 'utf8')).why === 'retrying');
    await new Promise((resolve) => setTimeout(resolve, 1000)); // a file is named by its second
    await recorder.remove(first.id);
    state.down = false;
    // The stream goes on in a new file all the same; the removed one does not come back as an empty row.
    const list = await until(async () => {
      const all = await recorder.list();
      return all.some((one) => one.status === 'recording') ? all : null;
    });
    recorder.stop(list.find((one) => one.status === 'recording').id);
    await until(() => recorder.count() === 0);
    expect((await recorder.list()).map((one) => one.id)).not.toContain(first.id);
    expect((await readdir(dir)).filter((name) => name.startsWith(`${first.id}.`))).toEqual([]);
  });

  it('takes Record pressed for a stream that waits to go on as its going on', async () => {
    const { state, recorder } = standIns({ [A]: {} }, { retryWaits: [0.05, 0.05, 30] });
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    state.down = true;
    state.ends.get(first.id).end();
    await until(() => state.asked.length >= 4); // asked after the short waits; the next is far off
    state.offset += 60_000;
    state.down = false;
    const second = await recorder.start({ url: link(A) });
    expect(second.status).toBe('recording');
    expect((await recorder.list()).find((one) => one.id === first.id)).toMatchObject({ why: 'restarted' });
    expect(state.backs[1]).toBeGreaterThanOrEqual(90);
    recorder.stop(second.id);
    await until(() => recorder.count() === 0);
  });

  it('says of a recording that waited to go on when the dashboard was closed that it was closed', async () => {
    const { dir, state, recorder } = standIns({ [A]: {} });
    const first = await recorder.start({ url: link(A) });
    await until(() => state.ends.get(first.id));
    state.down = true;
    state.ends.get(first.id).end();
    await until(async () => JSON.parse(await readFile(path.join(dir, `${first.id}.json`), 'utf8')).why === 'retrying');
    const later = createRecorder({ dir, sources: async () => sources, downloader: { isInstalled: async () => true } });
    expect(await later.list()).toMatchObject([{ id: first.id, status: 'ended', why: 'closed' }]);
    await recorder.stopAll();
  });

  it('gives a stream up when its recording ends at once three times in a row', async () => {
    const { state, recorder } = standIns({ [A]: {} });
    let current = await recorder.start({ url: link(A) });
    for (let n = 0; n < 3; n++) {
      (await until(() => state.ends.get(current.id))).end();
      if (n === 2) break;
      const before = current.id;
      current = await until(async () => (await recorder.list()).find((one) => one.status === 'recording' && one.id !== before));
    }
    const last = current.id;
    expect(await until(async () => (await recorder.list()).find((one) => one.id === last && one.why === 'failed'))).toMatchObject({ status: 'ended' });
    expect(recorder.count()).toBe(0);
    expect(state.asked).toHaveLength(3);
  });

  it('throws a recording away and starts again when its picture is not the one that was asked for', async () => {
    // 360 lines were recorded where 1080 were asked for (a 240p picture was recorded so on 2026-11-30).
    const small = path.join(root, 'small.ts');
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '10', '-pix_fmt', 'yuv420p', '-f', 'mpegts', small]);
    const wrong = standIns({ [A]: {} });
    wrong.state.picture = { file: small, asked: 1080 };
    await wrong.recorder.start({ url: link(A) });
    // Tried four times in all, and nothing is left: no file a clip could be cut from.
    await until(() => wrong.state.asked.length === 4 && wrong.recorder.count() === 0, { within: 20_000 });
    await until(async () => (await readdir(wrong.dir)).length === 0, { within: 5000 });
    expect(await wrong.recorder.list()).toEqual([]);

    // The picture that was asked for: the recording goes on.
    const right = standIns({ [A]: {} });
    right.state.picture = { file: small, asked: 360 };
    const kept = await right.recorder.start({ url: link(A) });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await right.recorder.list()).map((one) => [one.id, one.status])).toEqual([[kept.id, 'recording']]);
    right.recorder.stop(kept.id);
    await until(() => right.recorder.count() === 0);
  }, 60_000);

  it('records several at once up to a limit, ends them all when the dashboard closes, and knows afterwards what was cut off', async () => {
    const ids = Array.from({ length: MAX_RECORDINGS + 1 }, (_, n) => `aaaaaaaaa${String(n).padStart(2, '0')}`);
    const { dir, recorder } = standIns(Object.fromEntries(ids.map((id) => [id, {}])));
    for (const id of ids.slice(0, MAX_RECORDINGS)) await recorder.start({ url: link(id) });
    await expect(recorder.start({ url: link(ids.at(-1)) })).rejects.toThrow(new RegExp(`At most ${MAX_RECORDINGS} streams`));
    await recorder.stopAll();
    expect(recorder.count()).toBe(0);
    expect((await recorder.list()).map((one) => [one.status, one.why])).toEqual(ids.slice(0, MAX_RECORDINGS).map(() => ['ended', 'closed']));

    // A note that still says "recording" with nothing running here is from a dashboard that was closed.
    const left = `papillon_${A}_rec-20261130-174656`;
    await writeFile(path.join(dir, `${left}.json`), JSON.stringify({ url: link(A), videoId: A, channel: 'Papillon', title: 'Left behind', startedAt: 1, endedAt: null, status: 'recording', why: null }));
    await writeFile(path.join(dir, `${left}.ts`), 'half a recording');
    await writeFile(path.join(dir, 'notes.json'), '{}'); // not a recording's note: left alone
    expect((await recorder.list()).find((one) => one.id === left)).toMatchObject({ status: 'ended', why: 'closed', bytes: 16 });
    expect(JSON.parse(await readFile(path.join(dir, `${left}.json`), 'utf8')).status).toBe('recording'); // the note itself is not rewritten by looking
  });
});

// A "recording": a transport stream, as a live recording is, of a picture that shows a new
// number every second, with a keyframe every two seconds as live streams have.
describe('a cut out of a recording', () => {
  let dir;
  let recording;
  let same;
  beforeAll(async () => {
    dir = path.join(root, 'cuts');
    await mkdir(dir);
    recording = path.join(dir, 'rec.ts');
    // The same pictures as an MP4, to look a second up in: asked for a second of a transport
    // stream, ffmpeg gives the keyframe after it (which is why a cut needs the care it takes).
    same = path.join(dir, 'same.mp4');
    // The bundled font is named bare: ffmpeg runs in its folder.
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '30',
      '-vf', "drawtext=fontfile=LiberationSans-Bold.ttf:fontsize=150:fontcolor=white:x=40:y=20:text='%{eif\\:floor(t)\\:d\\:2}'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-bf', '2', '-c:a', 'aac', same], { cwd: path.resolve('assets/fonts') });
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', same, '-c', 'copy', '-f', 'mpegts', recording]);
  }, 60_000);
  /** One picture of a file at a second, small and grey, as a file to compare pictures with. */
  const picture = async (file, second, name) => {
    const raw = path.join(dir, `${name}.gray`);
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(second), '-i', file, '-frames:v', '1', '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', raw]);
    return readFile(raw);
  };
  /** How far apart two such pictures are, as the mean difference of their points (0 to 255). */
  const apart = (a, b) => a.reduce((sum, value, k) => sum + Math.abs(value - b[k]), 0) / a.length;
  const starts = async (file) => {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,start_time,duration', '-of', 'json', file]);
    return Object.fromEntries(JSON.parse(stdout).streams.map((stream) => [stream.codec_type, { start: Number(stream.start_time), seconds: Number(stream.duration) }]));
  };

  it('knows how long a recording is so far', async () => {
    expect(await recordedSeconds(recording)).toBeCloseTo(30, 0);
    await expect(recordedSeconds(path.join(dir, 'nothing.ts'))).rejects.toThrow();
  });

  it.each([[11, 17], [10, 16], [0.5, 5], [13.7, 20]])('begins on the keyframe before second %s, with picture and sound together, and says how early that is', async (start, end) => {
    const out = path.join(dir, `cut-${start}.mp4`);
    const cut = await cutRecording({ file: recording, start, end, out });
    // The keyframes are at every even second: the cut begins on the last one that is not after the start.
    const keyframe = Math.floor(start / 2) * 2;
    expect(cut.early).toBeGreaterThanOrEqual(0);
    expect(cut.early).toBeCloseTo(start - keyframe, 0.5);
    expect(cut.seconds).toBeGreaterThan(end - start + cut.early - 0.2);
    expect(cut.seconds).toBeLessThan(end - start + cut.early + 0.5);
    // The end is where it was asked for, to a few frames (0.16 to 0.22 s here, 0.02 to 0.13 s on a
    // 30-second cut): a compilation counts back from a clip's end to find its goal
    // (src/compilation/goal.js), since the early start is saved nowhere.
    expect(Math.abs(cut.seconds - cut.early - (end - start))).toBeLessThan(0.25);
    // Nothing is hidden at its start: the picture and the sound both begin within a frame or two of zero.
    const made = await starts(out);
    expect(made.video.start).toBeLessThan(0.1);
    expect(made.audio.start).toBeLessThan(0.1);
    expect(Math.abs(made.video.seconds - made.audio.seconds)).toBeLessThan(0.3);
    // The picture half a second after the file's second `early` is the recording's picture half a
    // second after the asked start: the same number, where the second before or after shows another.
    const [inCut, there, before, after] = [await picture(out, cut.early + 0.5, 'cut'), await picture(same, start + 0.5, 'there'), await picture(same, start - 0.5, 'before'), await picture(same, start + 1.5, 'after')];
    expect(apart(inCut, there)).toBeLessThan(1);
    if (start >= 1) expect(apart(inCut, before)).toBeGreaterThan(3);
    expect(apart(inCut, after)).toBeGreaterThan(3);
    expect(await readdir(dir)).not.toContain(`cut-${start}.mp4.part`);
  }, 60_000);
});
