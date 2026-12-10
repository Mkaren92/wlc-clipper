// Clips at a match time: the time on the match clock, how looks at a timer are put together,
// finding the timer's last digit by what changes, and the whole request against made-up streams
// (the downloader and the reader are stand-ins; nothing reaches YouTube). One group at the end
// runs the real reader, ffmpeg and Tesseract, on a generated video with a running timer, and is
// skipped on a machine without Tesseract.
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '../src/run.js';
import { parseSources } from '../src/sources.js';
import { agreedOffset, formatMatchTime, halfOf, halfProblem, parseMatchTime, parseTypedTime } from '../src/timer/matchTime.js';
import { boxAround, changingDigit, timerReader, timerValue, timerWords } from '../src/timer/read.js';
import { checkTimerRequest, clipsAtMatchTimes } from '../src/timer/timerClips.js';

describe('a time on the match clock', () => {
  it('is minutes and seconds, and minutes may pass 99', () => {
    expect(parseMatchTime('21:08')).toBe(1268);
    expect(parseMatchTime(' 68:55 ')).toBe(4135);
    expect(parseMatchTime('107:00')).toBe(6420);
    expect(formatMatchTime(1268)).toBe('21:08');
    expect(formatMatchTime(6420)).toBe('107:00');
    for (const wrong of ['', '21', '21:8', '21:60', '1:02:03', 'half time', '999:00']) {
      expect(() => parseMatchTime(wrong), wrong).toThrow(/not a time on the match clock/);
    }
  });

  it('is read as football writes added time too, which says its half', () => {
    expect(parseTypedTime('21:08')).toEqual({ seconds: 1268, half: null });
    expect(parseTypedTime('47:00')).toEqual({ seconds: 2820, half: null });
    // 45+2 is 47:00 on a clock that runs on, and it is the first half whatever 47:00 would be taken for.
    expect(parseTypedTime('45+2')).toEqual({ seconds: 2820, half: 'first' });
    expect(parseTypedTime(' 45 + 1:40 ')).toEqual({ seconds: 2800, half: 'first' });
    expect(parseTypedTime('90+3')).toEqual({ seconds: 5580, half: 'second' });
    expect(parseTypedTime('90+2:15')).toEqual({ seconds: 5535, half: 'second' });
    expect(halfProblem(parseTypedTime('45+2').seconds, 'first')).toBe('');
    // Any minute can have time added to it; only 45 and 90 say the half.
    expect(parseTypedTime('77+2:31')).toEqual({ seconds: 79 * 60 + 31, half: null });
    expect(parseTypedTime('44+2')).toEqual({ seconds: 46 * 60, half: null });
    for (const wrong of ['45+', '45+2:7', '45+2:60', '45+30', '+2', '90+3:00:00', '45:10+2', '149+5']) expect(() => parseTypedTime(wrong), wrong).toThrow(/not a time on the match clock/);
  });

  it('belongs to the second half from 45:00, unless the owner says it was added to the first', () => {
    expect(halfOf(parseMatchTime('44:59'))).toBe('first');
    expect(halfOf(parseMatchTime('45:00'))).toBe('second');
    expect(halfProblem(parseMatchTime('46:10'), 'first')).toBe('');
    expect(halfProblem(parseMatchTime('46:10'), 'second')).toBe('');
    expect(halfProblem(parseMatchTime('21:08'), 'second')).toMatch(/21:08 cannot be in the second half/);
    expect(halfProblem(parseMatchTime('60:00'), 'first')).toMatch(/60:00 cannot be in the first half/);
  });
});

describe('looks at a timer, put together', () => {
  // A timer that shows 20:00 at second 100 of a file and runs: every look gives the same offset.
  const running = (from, count) => Array.from({ length: count }, (_, k) => ({ t: from + k, readings: [1200 + (from + k - 100)] }));

  it('agree on a running timer, to the second', () => {
    expect(agreedOffset(running(100, 5))).toEqual({ offset: -1100, looks: 5, of: 5 });
    // The file's seconds need not be whole: the file begins a little before the second asked for.
    expect(agreedOffset(running(100.73, 5)).offset).toBeCloseTo(-1100, 5);
  });

  it('are not led astray by misreadings, even one that every way of reading shares', () => {
    const looks = running(100, 6);
    // 20:02 read as 20:07 by one way and as nothing by the rest; 20:04 read as 28:04 by all.
    looks[2].readings = [1207];
    looks[4].readings = [1684];
    looks[5].readings = [];
    expect(agreedOffset(looks)).toEqual({ offset: -1100, looks: 3, of: 6 });
    // A look counts once however many ways gave the same reading, and may hold a right and a wrong one.
    looks[2].readings = [1207, 1202, 1202];
    expect(agreedOffset(looks).looks).toBe(4);
  });

  it('do not agree on a timer that stands still, counts down, or is read too rarely', () => {
    const standing = Array.from({ length: 5 }, (_, k) => ({ t: 100 + k, readings: [0] }));
    const countdown = Array.from({ length: 5 }, (_, k) => ({ t: 100 + k, readings: [600 - k] }));
    expect(agreedOffset(standing)).toBeNull();
    expect(agreedOffset(countdown)).toBeNull();
    expect(agreedOffset(running(100, 2))).toBeNull();
    expect(agreedOffset(running(100, 2), { atLeast: 2 })).not.toBeNull();
    expect(agreedOffset([])).toBeNull();
    // Two offsets with the same support: nothing says which.
    const split = [...running(100, 3), ...running(103, 3).map((look) => ({ t: look.t, readings: [look.readings[0] + 40] }))];
    expect(agreedOffset(split)).toBeNull();
  });
});

describe('what the reader gave, tidied', () => {
  it('takes only a time as a reading', () => {
    expect(timerValue('21:08\n')).toBe(1268);
    expect(timerValue(' 107:00 ')).toBe(6420);
    for (const wrong of ['', '2108', '21:8', '21:75', '1:02:03', '999:00']) expect(timerValue(wrong), wrong).toBeNull();
  });

  it('finds words that look like a timer in Tesseract\'s table, in the whole picture\'s pixels', () => {
    const row = (text, left, top, width, height) => ['5', '1', '1', '1', '1', '1', left, top, width, height, '96', text].join('\t');
    const table = ['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext', row('RMA', 20, 30, 80, 40), row('21:08', 600, 80, 240, 68), row('21.09', 10, 10, 20, 8), row('0', 300, 80, 30, 68), ''].join('\n');
    // Read at twice its size, from a band that starts 360 pixels down: boxes come back in the picture's own pixels.
    expect(timerWords(table, { scale: 2, top: 360 })).toEqual([{ x: 300, y: 400, w: 120, h: 34 }, { x: 5, y: 365, w: 10, h: 4 }]);
    expect(timerWords('')).toEqual([]);
  });

  it('gives a box room around the digits, inside the picture', () => {
    const size = { width: 1920, height: 1080 };
    expect(boxAround({ x: 1653, y: 45, w: 118, h: 46 }, size)).toEqual({ x: 1625, y: 31, w: 167, h: 74 });
    const corner = boxAround({ x: 4, y: 2, w: 118, h: 46 }, size);
    expect([corner.x, corner.y]).toEqual([0, 0]);
    const edge = boxAround({ x: 1800, y: 1040, w: 118, h: 40 }, size);
    expect([edge.x + edge.w, edge.y + edge.h]).toEqual([1920, 1080]);
  });
});

describe('the last digit of a timer, found by what changes', () => {
  const WIDTH = 160;
  const HEIGHT = 70;
  // A grey plate, with a digit's cell that is drawn differently every second.
  function frames(count, draw) {
    return Array.from({ length: count }, (_, k) => {
      const frame = new Uint8Array(WIDTH * HEIGHT).fill(200);
      draw(k, (x, y, value) => {
        frame[y * WIDTH + x] = value;
      });
      return frame;
    });
  }
  // Something digit-like in a cell: thick strokes that are in another place each second.
  const digit = (set, k, left, top, wide, high) => {
    for (let y = top; y < top + high; y++) {
      for (let x = left; x < left + wide; x++) if ((x - left + y - top + k * 5) % 9 < 5) set(x, y, 20);
    }
  };

  it('is the spot that changes every second, with its true rows and right end', () => {
    const found = changingDigit(frames(5, (k, set) => {
      digit(set, k, 110, 20, 18, 30);
      // The digit before it changes once, when a ten is passed, and a small light blinks once.
      digit(set, k >= 3 ? 1 : 0, 88, 20, 18, 30);
      if (k === 2) for (let y = 4; y < 9; y++) for (let x = 6; x < 11; x++) set(x, y, 20);
    }), WIDTH, HEIGHT);
    expect(found).not.toBeNull();
    expect(Math.abs(found.x + found.w - 128)).toBeLessThanOrEqual(2);
    expect(Math.abs(found.y - 20)).toBeLessThanOrEqual(2);
    expect(Math.abs(found.h - 30)).toBeLessThanOrEqual(3);
  });

  it('is not found where nothing changes, where everything does, or in too few pictures', () => {
    expect(changingDigit(frames(5, () => {}), WIDTH, HEIGHT)).toBeNull();
    // Moving picture all over, as behind a see-through plate.
    let seed = 7;
    const noise = frames(5, (k, set) => {
      for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) set(x, y, (seed = (seed * 16807) % 2147483647) % 256);
    });
    expect(changingDigit(noise, WIDTH, HEIGHT)).toBeNull();
    expect(changingDigit(frames(2, (k, set) => digit(set, k, 110, 20, 18, 30)), WIDTH, HEIGHT)).toBeNull();
  });
});

// A made-up stream's match timer: what it shows at a second of the stream, or null when no
// timer is on screen. It stands at 00:00 until kickoff, is away during the break, and starts
// the second half at 45:00.
function matchTimer({ kickoff, added = 120, breakFor = 900, slip = null, hidden = [], misread = (shown) => shown }) {
  const firstEnds = kickoff + 2700 + added;
  const secondStarts = firstEnds + breakFor;
  return (second) => {
    if (hidden.some(([from, to]) => second >= from && second < to)) return null;
    if (second < kickoff) return 0;
    if (second <= firstEnds) return Math.floor(second - kickoff);
    if (second < secondStarts) return null;
    if (second > secondStarts + 2700 + 600) return null;
    // A streamer's timer that loses time: from `slip.at` it shows `slip.by` seconds less.
    // `misread`: what the reader makes of a time the timer shows, for a digit it always gets wrong.
    return misread(Math.floor(2700 + second - secondStarts - (slip && second >= slip.at ? slip.by : 0)));
  };
}

describe('clips at match times', () => {
  let dir;
  let short;
  let long;
  const sources = parseSources([{ id: 'p', name: 'Papillon', url: 'https://www.youtube.com/@papillon', status: 'agreed' }]);
  const link = (id) => `https://www.youtube.com/watch?v=${id}`;
  const A = 'pkStu8LFpq8';
  const B = 'bAs18RaxIfg';
  const TIMER_BOX = { x: 100, y: 20, w: 120, h: 40 };

  // Every download is a copy of one of two small videos: a probe's few seconds, or a clip's half minute.
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-test-'));
    short = path.join(dir, 'short.mp4');
    long = path.join(dir, 'long.mp4');
    const make = (file, seconds) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
    await make(short, 6);
    await make(long, 31);
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** A downloader and a reader for made-up streams: `streams[id]` is { timer, info }. */
  function standIns(streams) {
    const done = { info: 0, downloads: [] };
    /** Which stream and which second of it each downloaded file starts at. */
    const starts = new Map();
    const idOf = (url) => new URL(url).searchParams.get('v');
    const downloader = {
      isInstalled: async () => true,
      info: async (url) => {
        done.info += 1;
        return { id: idOf(url), title: `Stream ${idOf(url)}`, channel: 'Papillon', channelId: 'UCp', handle: '@papillon', duration: 9000, live: 'was_live', ...streams[idOf(url)].info };
      },
      download: async (job) => {
        done.downloads.push([idOf(job.url), job.start, job.end]);
        const file = path.join(job.dir, `${job.name}.mp4`);
        await copyFile(job.end - job.start > 8 ? long : short, file);
        starts.set(file, { id: idOf(job.url), start: job.start });
      },
    };
    const reader = {
      isInstalled: async () => true,
      // A place that is not the timer comes first, as on a real picture.
      async* places() {
        yield { x: 5, y: 5, w: 60, h: 20 };
        yield TIMER_BOX;
      },
      read: async (file, { from, count, box }) => {
        const { id, start } = starts.get(file);
        return Array.from({ length: count }, (_, k) => {
          const shows = box.x === TIMER_BOX.x ? streams[id].timer(start + from + k) : null;
          return { t: from + k, readings: shows === null ? [] : [shows] };
        });
      },
    };
    return { done, downloader, reader };
  }
  const goals = [
    { time: parseMatchTime('21:08'), half: 'first', label: '0-1' },
    { time: parseMatchTime('60:01'), half: 'second', label: '02' },
    { time: parseMatchTime('68:55'), half: 'second', label: '12 Vini!' },
  ];
  let folders = 0;
  const outFolder = async () => {
    const outDir = path.join(dir, `in${++folders}`);
    await mkdir(outDir);
    return outDir;
  };

  it('finds each action in the stream by its timer, in both halves, and names the clips by the owner\'s text', async () => {
    // Kickoff 25 minutes in; the middle of the stream falls in the break, so the timer is found on the second look.
    const { done, downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500 }) } });
    const outDir = await outFolder();
    const steps = [];
    const result = await clipsAtMatchTimes({ urls: [link(A)], actions: goals, sources, outDir, downloader, reader, onStep: (step, detail) => steps.push(`${step} ${detail.done ?? '-'}/${detail.total ?? '-'}`) });
    expect(result).toMatchObject({ asked: 3, made: 3, streams: [{ url: link(A), videoId: A, channel: 'Papillon', error: null }] });
    // First half: second 1500 + 21:08. Second half: it began at 1500 + 45:00 + 2:00 + 15:00.
    expect(result.streams[0].clips.map((clip) => [clip.label, clip.start, clip.end, clip.check, clip.late])).toEqual([
      ['0-1', 2763, 2793, 'right', 0],
      ['02', 6116, 6146, 'right', 0],
      ['12 Vini!', 6650, 6680, 'right', 0],
    ]);
    // The owner's text, made fit for a file name, then a space, then the name the tool makes.
    expect((await readdir(outDir)).sort()).toEqual([
      `0-1 papillon_${A}_46m03s-46m33s.mp4`,
      `02 papillon_${A}_1h41m56s-1h42m26s.mp4`,
      `12-Vini papillon_${A}_1h50m50s-1h51m20s.mp4`,
    ]);
    expect(result.streams[0].clips.map((clip) => clip.name).sort()).toEqual((await readdir(outDir)).sort());
    // Looked up once, for its probes and its clips; three probes found both halves.
    expect(done.info).toBe(1);
    expect(done.downloads.filter(([, start, end]) => end - start < 8).map(([, start]) => start)).toEqual([4500, 3150, 6000]);
    expect(steps[0]).toBe('looking -/-');
    expect(steps.filter((step) => step.startsWith('fetching'))).toEqual(['fetching 0/3', 'fetching 1/3', 'fetching 2/3']);
  }, 60_000);

  it('tells the halves apart when the first timer it meets shows 45:00 to 60:00', async () => {
    // In the second half at 53:00: twenty minutes on, so not the first half, whose timer stands 17 minutes back.
    const second = standIns({ [A]: { timer: matchTimer({ kickoff: 300 }) } });
    const one = await clipsAtMatchTimes({ urls: [link(A)], actions: goals, sources, outDir: await outFolder(), downloader: second.downloader, reader: second.reader });
    expect(one.streams[0].clips.map((clip) => [clip.start, clip.check])).toEqual([[300 + 1268 - 5, 'right'], [4020 - 2700 + 3601 - 5, 'right'], [4020 - 2700 + 4135 - 5, 'right']]);

    // In time added to the first half, at 46:40: the same timer shows 05:00 five minutes after its 00:00.
    const added = standIns({ [A]: { timer: matchTimer({ kickoff: 1700, added: 300 }) } });
    const sameTime = [{ time: parseMatchTime('46:10'), half: 'first', label: 'added' }, { time: parseMatchTime('46:10'), half: 'second', label: 'second' }];
    const two = await clipsAtMatchTimes({ urls: [link(A)], actions: sameTime, sources, outDir: await outFolder(), downloader: added.downloader, reader: added.reader });
    // The same time on the clock, 46:10, is two moments 15 minutes and 5 minutes of added time apart.
    expect(two.streams[0].clips.map((clip) => [clip.label, clip.start, clip.check])).toEqual([['added', 1700 + 2770 - 5, 'right'], ['second', 5600 - 2700 + 2770 - 5, 'right']]);
  }, 60_000);

  it('fetches a clip again, corrected, when the timer has lost time since it was read, and carries the correction on', async () => {
    // From second 6300 of the stream the timer shows 31 seconds less (seen on a real stream on 2026-11-29).
    const { done, downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500, slip: { at: 6300, by: 31 } }) } });
    const outDir = await outFolder();
    const actions = [goals[2], { time: parseMatchTime('75:00'), half: 'second', label: 'red' }];
    const result = await clipsAtMatchTimes({ urls: [link(A)], actions, sources, outDir, downloader, reader });
    // Without the lost time 68:55 would be at second 6655; it is 31 seconds later.
    expect(result.streams[0].clips.map((clip) => [clip.start, clip.check, clip.late])).toEqual([[6655 + 31 - 5, 'right', 0], [2520 + 4500 + 31 - 5, 'right', 0]]);
    // The first clip was fetched twice, the second once; the clip that missed is not left among the videos.
    expect(done.downloads.filter(([, start, end]) => end - start > 8).map(([, start]) => start)).toEqual([6650, 6681, 7046]);
    expect(await readdir(outDir)).toHaveLength(2);
  }, 60_000);

  it('goes back to the first part when the corrected one points back to it: the timer was misread, not moved', async () => {
    // Every time in minute 77 is read as minute 71 (seen on a real stream on 2026-12-09: 77:31 read
    // as 71:31 on every look, and the part six minutes later was kept).
    const { done, downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500, misread: (shown) => (Math.floor(shown / 60) === 77 ? shown - 360 : shown) }) } });
    const outDir = await outFolder();
    const actions = [{ time: parseMatchTime('77:31'), half: 'second', label: '21' }, { time: parseMatchTime('80:00'), half: 'second', label: 'red' }];
    const result = await clipsAtMatchTimes({ urls: [link(A)], actions, sources, outDir, downloader, reader });
    // The second half begins at second 5220 of the stream: 77:31 is second 7171 and 80:00 second 7320.
    // The first clip is where the half's timer says, marked as not checked; the next is not moved.
    expect(result.streams[0].clips.map((clip) => [clip.start, clip.check, clip.late])).toEqual([[7171 - 5, 'unread', null], [7320 - 5, 'right', 0]]);
    // Fetched, fetched six minutes later, and fetched again where it was; then the second clip, once.
    expect(done.downloads.filter(([, start, end]) => end - start > 8).map(([, start]) => start)).toEqual([7166, 7526, 7166, 7315]);
    expect(await readdir(outDir)).toHaveLength(2);
  }, 60_000);

  it('keeps a clip whose timer cannot be read, and says so', async () => {
    // The scoreboard is away for a minute around the goal (the streamer shows something else).
    const { downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500, hidden: [[2740, 2800]] }) } });
    const result = await clipsAtMatchTimes({ urls: [link(A)], actions: [goals[0]], sources, outDir: await outFolder(), downloader, reader });
    expect(result.streams[0].clips).toMatchObject([{ start: 2763, check: 'unread', late: null, name: expect.stringMatching(/^0-1 papillon_/) }]);
  }, 60_000);

  it('goes on to the next stream when one shows no timer, is live, or is not a channel in the list', async () => {
    const streams = {
      [A]: { timer: () => null },
      [B]: { timer: matchTimer({ kickoff: 1500 }) },
      dQw4w9WgXcQ: { timer: matchTimer({ kickoff: 1500 }), info: { live: 'is_live' } },
      aaaaaaaaaaa: { timer: matchTimer({ kickoff: 1500 }), info: { channel: 'Someone', channelId: 'UCz', handle: '@someone' } },
    };
    const { done, downloader, reader } = standIns(streams);
    const outDir = await outFolder();
    const result = await clipsAtMatchTimes({ urls: Object.keys(streams).map(link), actions: [goals[0]], sources, outDir, downloader, reader });
    expect(result).toMatchObject({ asked: 4, made: 1 });
    expect(result.streams.map((stream) => stream.error)).toEqual([
      expect.stringMatching(/No running match timer was found/), null, expect.stringMatching(/still live/), expect.stringMatching(/"Someone", which is not in your sources list/),
    ]);
    // Only the live one is "not ready yet"; the others are real failures, not to be asked again as they are.
    expect(result.streams.map((stream) => stream.waiting)).toEqual([null, null, 'live', null]);
    expect(result.streams[1].clips).toMatchObject([{ start: 2763, check: 'right' }]);
    // Nothing was downloaded from the live stream or the other channel.
    expect(done.downloads.some(([id]) => id === 'dQw4w9WgXcQ' || id === 'aaaaaaaaaaa')).toBe(false);
    expect(await readdir(outDir)).toHaveLength(1);
  }, 60_000);

  it('skips a stream that is not ready yet, says why, and goes on with the others', async () => {
    // The first stream has ended but YouTube is still preparing it; the third is still live.
    const streams = {
      dQw4w9WgXcQ: { timer: matchTimer({ kickoff: 1500 }), info: { live: 'post_live', title: 'Just ended' } },
      [A]: { timer: matchTimer({ kickoff: 1500 }) },
      aaaaaaaaaaa: { timer: matchTimer({ kickoff: 1500 }), info: { live: 'is_live' } },
      [B]: { timer: matchTimer({ kickoff: 1500 }) },
    };
    const { done, downloader, reader } = standIns(streams);
    const outDir = await outFolder();
    const result = await clipsAtMatchTimes({ urls: Object.keys(streams).map(link), actions: goals.slice(0, 2), sources, outDir, downloader, reader });
    expect(result).toMatchObject({ asked: 8, made: 4, skipped: 2, before: 5, after: 25 });
    expect(result.streams.map((stream) => [stream.waiting, stream.clips.filter((clip) => clip.check === 'right').length])).toEqual([['preparing', 0], [null, 2], ['live', 0], [null, 2]]);
    // A skipped stream is named, so the page can say which, and its message says to ask again later.
    expect(result.streams[0]).toMatchObject({ channel: 'Papillon', title: 'Just ended', error: expect.stringMatching(/still preparing the video. Ask again for it in a while/) });
    expect(result.streams[2].error).toMatch(/still live/);
    // Nothing was downloaded from either, and the actions come back as they were checked, to ask again with.
    expect(done.downloads.some(([id]) => id === 'dQw4w9WgXcQ' || id === 'aaaaaaaaaaa')).toBe(false);
    expect(await readdir(outDir)).toHaveLength(4);
    expect(result.actions).toEqual(goals.slice(0, 2));
  }, 60_000);

  it('says that a half was not found, and that a time is outside the stream', async () => {
    // The stream was ended at half-time: the second half's timer is nowhere.
    const half = standIns({ [A]: { timer: matchTimer({ kickoff: 1500 }), info: { duration: 4400 } } });
    const one = await clipsAtMatchTimes({ urls: [link(A)], actions: goals.slice(0, 2), sources, outDir: await outFolder(), downloader: half.downloader, reader: half.reader });
    expect(one.streams[0].clips).toMatchObject([{ check: 'right' }, { error: expect.stringMatching(/timer of the second half was not found/) }]);
    // The stream began 25 minutes into the match: its first minutes still show the first half's
    // timer, which says where 21:08 would be, before the stream's start. A later goal is there.
    const late = standIns({ [A]: { timer: matchTimer({ kickoff: -1500 }), info: { duration: 6000 } } });
    const two = await clipsAtMatchTimes({ urls: [link(A)], actions: [goals[0], { time: parseMatchTime('30:00'), half: 'first', label: '' }], sources, outDir: await outFolder(), downloader: late.downloader, reader: late.reader });
    expect(two.streams[0].clips).toMatchObject([{ error: expect.stringMatching(/21:08 is outside this stream/) }, { start: 300 - 5, check: 'right', name: `papillon_${A}_4m55s-5m25s.mp4` }]);
  }, 60_000);

  it('takes a streamer\'s own time for an action in place of the match time, for that stream alone', async () => {
    // B's timer is in step with A's, but B reacts 30 s later: the owner gives 21:38 for B.
    const { downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500 }) }, [B]: { timer: matchTimer({ kickoff: 1500 }) } });
    const outDir = await outFolder();
    const actions = [{ ...goals[0], own: { [`https://youtu.be/${B}`]: parseMatchTime('21:38') } }, goals[1]];
    const result = await clipsAtMatchTimes({ urls: [link(A), link(B)], actions, sources, outDir, downloader, reader });
    expect(result.streams.map((stream) => stream.clips.map((clip) => [clip.label, clip.time, clip.matchTime, clip.start, clip.check]))).toEqual([
      [['0-1', 1268, undefined, 2763, 'right'], ['02', 3601, undefined, 6116, 'right']],
      [['0-1', 1298, 1268, 2793, 'right'], ['02', 3601, undefined, 6116, 'right']],
    ]);
    // Its file is named by its own time, so a part made again with a corrected time is a new file.
    expect(result.streams[1].clips[0].name).toBe(`0-1 papillon_${B}_46m33s-47m03s.mp4`);
    // The checked actions come back with the own time under the stream's link, to ask again with.
    expect(result.actions[0].own).toEqual({ [link(B)]: 1298 });
    // An own time for a stream that is not asked for, or in the other half, is refused before anything is asked.
    const ask = (own) => clipsAtMatchTimes({ urls: [link(A)], actions: [{ ...goals[0], own }], sources, outDir: path.join(dir, 'never'), downloader, reader });
    await expect(ask({ [link(B)]: 1298 })).rejects.toThrow(/not in the list/);
    await expect(ask({ [link(A)]: 4000 })).rejects.toThrow(/own time: /);
  }, 60_000);

  it('checks the whole request before any stream is asked about', async () => {
    const { done, downloader, reader } = standIns({ [A]: { timer: matchTimer({ kickoff: 1500 }) } });
    const ask = (more) => clipsAtMatchTimes({ urls: [link(A)], actions: [goals[0]], sources, outDir: path.join(dir, 'never'), downloader, reader, ...more });
    await expect(ask({ urls: [] })).rejects.toThrow(/at least one stream/);
    await expect(ask({ urls: [link(A), 'https://example.com/watch?v=x'] })).rejects.toThrow(/^Stream 2: /);
    await expect(ask({ urls: Array.from({ length: 21 }, (_, n) => link(`aaaaaaaaa${String(n).padStart(2, '0')}`)) })).rejects.toThrow(/At most 20 streams/);
    await expect(ask({ actions: [] })).rejects.toThrow(/at least one action/);
    await expect(ask({ actions: [{ time: 1268, half: 'second' }] })).rejects.toThrow(/Action 1: 21:08 cannot be in the second half/);
    await expect(ask({ actions: [{ time: 1268, half: 'both' }] })).rejects.toThrow(/which half/);
    await expect(ask({ actions: [{ time: -5, half: 'first' }] })).rejects.toThrow(/Action 1: give its time/);
    await expect(ask({ after: 0 })).rejects.toThrow(/seconds after between 1 and 120/);
    await expect(ask({ reader: { ...reader, isInstalled: async () => false } })).rejects.toThrow(/sudo apt install tesseract-ocr/);
    expect(done.info).toBe(0);
    // The same stream given twice, in two spellings, is one stream.
    expect(checkTimerRequest({ urls: [link(A), `https://youtu.be/${A}?t=120`], actions: [goals[0]] }).links).toEqual([{ url: link(A), id: A, site: 'youtube' }]);
  });
});

// The real reader, on a video made here: a moving test picture with a plate that stands still
// at the top and a timer on it that shows 21:03 at the start and runs.
const hasReader = await timerReader().isInstalled();
describe.skipIf(!hasReader)('the real reader, on a generated video with a running timer', () => {
  let dir;
  const STARTS = 21 * 60 + 3;
  const video = async (name, [letters, plate]) => {
    const file = path.join(dir, name);
    const clock = `%{eif\\:floor((t+${STARTS})/60)\\:d\\:2}\\:%{eif\\:mod(floor(t+${STARTS})\\,60)\\:d\\:2}`;
    // The bundled font is named bare: ffmpeg runs in its folder.
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '8',
      '-vf', `drawbox=x=500:y=30:w=280:h=70:color=${plate}:t=fill,drawtext=fontfile=LiberationSans-Bold.ttf:fontsize=44:fontcolor=${letters}:x=580:y=44:text='${clock}'`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file,
    ], { cwd: path.resolve('assets/fonts') });
    return file;
  };
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-timer-real-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each([['light on dark', ['white', '0x303840']], ['dark on light', ['black', 'white']]])('finds the timer and reads it second by second: %s', async (name, colours) => {
    const file = await video(`${name.replaceAll(' ', '-')}.mp4`, colours);
    const reader = timerReader();
    let box = null;
    for await (const place of reader.places(file, { at: 0.25, seconds: 5 })) {
      if (agreedOffset(await reader.read(file, { from: 0.25, count: 5, box: place }))) {
        box = place;
        break;
      }
    }
    // The digits are drawn from x 580, y 44, about 120 wide and 32 high: the box holds them.
    expect(box).not.toBeNull();
    expect(box.x).toBeLessThan(585);
    expect(box.x + box.w).toBeGreaterThan(695);
    expect(box.y).toBeLessThan(50);
    expect(box.y + box.h).toBeGreaterThan(72);
    // The look at `from + k` is the picture shown at that moment, wherever in the second `from` falls.
    for (const from of [0, 0.25, 0.75]) {
      const looks = await reader.read(file, { from, count: 6, box });
      expect(looks.map((look) => look.t)).toEqual([0, 1, 2, 3, 4, 5].map((k) => from + k));
      expect(looks.map((look) => look.readings), `from ${from}`).toEqual([0, 1, 2, 3, 4, 5].map((k) => [STARTS + Math.floor(from + k)]));
      expect(agreedOffset(looks).looks).toBe(6);
    }
    // Inside a loose box the timer's own rows are found by what changes, and a box of them reads the same.
    const fitted = await reader.fit(file, { from: 0.25, count: 5, box: { x: 440, y: 0, w: 420, h: 140 } });
    expect(fitted.length).toBeGreaterThan(0);
    expect(fitted.every((one) => one.y >= 30 && one.y + one.h <= 100 && one.x + one.w > 695)).toBe(true);
    let reads = false;
    for (const one of fitted) {
      reads = agreedOffset(await reader.read(file, { from: 0.25, count: 5, box: one }))?.offset === 0.25 - STARTS;
      if (reads) break;
    }
    expect(reads).toBe(true);
  }, 120_000);
});
