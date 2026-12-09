// Recording a live stream, and cutting clips out of a recording. The downloader and the
// recording itself are stand-ins: nothing here reaches YouTube. The cuts are made by the real
// ffmpeg on a generated recording, and the last group reads a generated match timer with the
// real reader (skipped on a machine without Tesseract).
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkLiveManifest, createRecorder, cutRecording, isRecordingId, MAX_RECORDINGS, pickLiveStreams, recordedSeconds } from '../src/record.js';
import { isStopped, run } from '../src/run.js';
import { parseSources } from '../src/sources.js';
import { parseMatchTime } from '../src/timer/matchTime.js';
import { timerReader } from '../src/timer/read.js';
import { clipsAtMatchTimes } from '../src/timer/timerClips.js';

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

  it('chooses the largest picture up to 1080p and the fullest sound, and names them by their data rate, not their place', () => {
    const streams = [
      { index: 0, codec_type: 'video', height: 144, tags: { variant_bitrate: '290288' } },
      { index: 1, codec_type: 'audio', tags: { variant_bitrate: '290288' } },
      { index: 2, codec_type: 'video', height: 1080, tags: { variant_bitrate: '4742048' } },
      { index: 3, codec_type: 'audio', tags: { variant_bitrate: '4742048' } },
      { index: 4, codec_type: 'video', height: 1080, tags: { variant_bitrate: '6500000' } },
      { index: 5, codec_type: 'video', height: 2160, tags: { variant_bitrate: '18000000' } },
      { index: 6, codec_type: 'data' },
    ];
    expect(pickLiveStreams(streams)).toEqual({ video: '0:v:m:variant_bitrate:6500000', audio: '0:a:m:variant_bitrate:4742048', height: 1080 });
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
  });
});

describe('recording live streams', () => {
  let folders = 0;
  /** A recorder over made-up streams: `streams[id]` is what YouTube says about it. */
  function standIns(streams, { free = 50e9 } = {}) {
    const dir = path.join(root, `recordings${++folders}`);
    // `offset` moves the recorder's clock on, as a PC that slept finds it moved on when it wakes.
    const state = { free, asked: [], recorded: [], backs: [], ends: new Map(), picture: null, down: false, offset: 0 };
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
        onPicked({ height: state.picture.asked });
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
    const recorder = createRecorder({ dir, sources: async () => sources, downloader, record, freeSpace: async () => state.free, every: 20, stalled: 60_000, retryWaits: [0.05, 0.05], now: () => Date.now() + state.offset });
    return { dir, state, recorder };
  }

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
    expect((await recorder.ofVideo(A)).map((one) => [one.id, one.channel, one.running()])).toEqual([[started.id, 'Papillon', true]]);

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
    expect((await recorder.ofVideo(A))[0].running()).toBe(false);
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
    // Both files are the stream's, the newest first, for cutting clips from.
    expect((await recorder.ofVideo(A)).map((one) => one.running())).toEqual([true, false]);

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
    expect(state.backs.at(-1)).toBe(300);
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

// The whole thing with the real reader: recordings of a "match" with a timer on a plate, as
// transport streams, and clips asked for by the match clock.
const hasReader = await timerReader().isInstalled();
describe.skipIf(!hasReader)('clips at a match time, cut from a recording', () => {
  let dir;
  let outDir;
  /** A recording whose timer shows `starts` (seconds on the match clock) at its first second. */
  const make = async (name, starts, seconds) => {
    const file = path.join(dir, name);
    const clock = `%{eif\\:floor((t+${starts})/60)\\:d\\:2}\\:%{eif\\:mod(floor(t+${starts})\\,60)\\:d\\:2}`;
    // The bundled font is named bare: ffmpeg runs in its folder.
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=330', '-t', String(seconds),
      '-vf', `drawbox=x=500:y=30:w=280:h=70:color=0x303840:t=fill,drawtext=fontfile=LiberationSans-Bold.ttf:fontsize=44:fontcolor=white:x=580:y=44:text='${clock}'`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-f', 'mpegts', file,
    ], { cwd: path.resolve('assets/fonts') });
    return file;
  };
  const FIRST = parseMatchTime('21:03');
  const noDownloads = { isInstalled: async () => true, info: async () => { throw new Error('a recorded stream must not be asked about'); } };
  const ask = (actions, recorded) => clipsAtMatchTimes({ urls: [link(A)], actions, sources, outDir, downloader: noDownloads, recordings: async (videoId) => (videoId === A ? recorded : []) });
  const entry = (file, running = () => false) => ({ id: path.basename(file, '.ts'), file, channel: 'Papillon', title: 'The match, live', running });

  beforeAll(async () => {
    dir = path.join(root, 'match');
    outDir = path.join(root, 'match-videos');
    await mkdir(dir);
    await mkdir(outDir);
  });

  it('finds each action in the recording by its timer, names the clip by the match clock, and does not make it twice', async () => {
    const file = await make('first.ts', FIRST, 100);
    const goal = { time: parseMatchTime('21:43'), half: 'first', label: '1-0' };
    const late = { time: parseMatchTime('22:30'), half: 'first', label: '2-0' };
    const result = await ask([goal, late], [entry(file)]);
    expect(result).toMatchObject({ asked: 2, made: 1, streams: [{ url: link(A), videoId: A, channel: 'Papillon', title: 'The match, live', recorded: true, error: null }] });
    // 21:43 is second 40 of the recording: the part is its seconds 35 to 65, checked by the timer inside it.
    expect(result.streams[0].clips[0]).toMatchObject({ label: '1-0', name: `1-0 papillon_${A}_live-h1-21m43s.mp4`, start: 35, end: 65, check: 'right' });
    expect(result.streams[0].clips[0].seconds).toBeGreaterThan(29.5);
    // 22:30 would end at second 112 of a recording that stopped at 100: it is not cut short.
    expect(result.streams[0].clips[1]).toMatchObject({ label: '2-0', error: expect.stringMatching(/22:30 is outside this recording/) });
    expect(await readdir(outDir)).toEqual([`1-0 papillon_${A}_live-h1-21m43s.mp4`]);

    // Asked again with the same goal, as the owner does after every new one: it is already there.
    const again = await ask([goal], [entry(file)]);
    expect(again.streams[0].clips).toMatchObject([{ name: `1-0 papillon_${A}_live-h1-21m43s.mp4`, already: true, check: 'kept' }]);
    expect(again.made).toBe(1);
    expect(await readdir(outDir)).toHaveLength(1);
  }, 240_000);

  it('waits for a part whose last second is not recorded yet, and takes an action from the recording that holds it', async () => {
    // The stream's first recording broke off after 100 s (made above); a second one took over
    // in the second half and is still growing: only its first 50 seconds are written so far.
    const whole = await make('second-whole.ts', parseMatchTime('70:00'), 100);
    const bytes = await readFile(whole);
    const cutAt = Math.floor(bytes.length / 2 / 188) * 188; // a transport stream breaks cleanly between its packets
    const growing = path.join(dir, 'second.ts');
    await writeFile(growing, bytes.subarray(0, cutAt));
    const have = await recordedSeconds(growing);
    expect(have).toBeGreaterThan(40);
    expect(have).toBeLessThan(60);
    let running = true;
    setTimeout(async () => {
      await appendFile(growing, bytes.subarray(cutAt));
      running = false;
    }, 6000);

    // 71:10 is second 70 of the second recording, which is not written yet; 21:20 is in the first one only.
    const goal = { time: parseMatchTime('71:10'), half: 'second', label: '1-1' };
    const early = { time: parseMatchTime('21:20'), half: 'first', label: 'chance' };
    const result = await ask([goal, early], [entry(growing, () => running), entry(path.join(dir, 'first.ts'))]);
    expect(result.streams[0].clips).toMatchObject([
      { name: `1-1 papillon_${A}_live-h2-71m10s.mp4`, start: 65, end: 95, check: 'right' },
      { name: `chance papillon_${A}_live-h1-21m20s.mp4`, start: 12, end: 42, check: 'right' },
    ]);
    expect(result.made).toBe(2);
    expect(result.streams[0].clips[0].seconds).toBeGreaterThan(29.5);
  }, 240_000);
});
