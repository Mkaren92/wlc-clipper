// Videos stored in pieces, with the real ffmpeg: which are copied before they are read from the
// middle, and that nothing of the picture is lost then.
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { savePart } from '../src/part.js';
import { run } from '../src/run.js';
import { isInPieces, withWhole } from '../src/whole.js';

let dir;
const file = (name) => path.join(dir, name);
const ff = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
/** The pictures of a stretch read as every cut reads it, each as a hash. */
async function pictures(source, start, seconds) {
  const { stdout } = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', start.toFixed(3), '-t', seconds.toFixed(3), '-i', source, '-map', '0:v:0', '-vf', 'fps=30:start_time=0', '-frames:v', String(seconds * 30), '-f', 'framemd5', '-']);
  return stdout.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(',').at(-1).trim());
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-whole-'));
  // A keyframe every 5 s and pieces of 4 s: the pieces do not begin on keyframes, as in the goal video of 2026-12-09.
  await ff(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=60', '-t', '20', '-c:v', 'libx264', '-preset', 'veryfast', '-g', '300', '-keyint_min', '300', '-sc_threshold', '0', '-bf', '0', '-pix_fmt', 'yuv420p', file('whole.mp4')]);
  const inPieces = (name, flags) => ff(['-i', file('whole.mp4'), '-c', 'copy', '-movflags', flags, '-frag_duration', '4000000', file(name)]);
  await inPieces('pieces.mp4', 'empty_moov+default_base_moof+dash+global_sidx');
  await inPieces('recorded.mp4', 'frag_keyframe+empty_moov+default_base_moof');
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('a video stored in pieces', () => {
  it('is known by the index in front of its pieces; ordinary files and recordings are not', async () => {
    expect(await isInPieces(file('pieces.mp4'))).toBe(true);
    for (const name of ['whole.mp4', 'recorded.mp4', 'missing.mp4']) expect(await isInPieces(file(name)), name).toBe(false);
  });

  it('is read whole from inside it, where ffmpeg by itself loses seconds of picture', async () => {
    const lost = (seen, wanted) => seen.length !== wanted.length || seen.filter((one, i) => one !== wanted[i]).length > 15;
    const wanted = await pictures(file('whole.mp4'), 12, 7);
    // The fault itself. Should a newer ffmpeg read such a file right, this line says so, and whole.js can go.
    expect(lost(await pictures(file('pieces.mp4'), 12, 7), wanted)).toBe(true);
    const work = file('work');
    await mkdir(work);
    const seen = await withWhole({ source: file('pieces.mp4'), start: 12, end: 19, dir: work }, async (source) => {
      expect(source).not.toBe(file('pieces.mp4'));
      return pictures(source, 12, 7);
    });
    expect(seen).toEqual(wanted);
    expect(await readdir(work)).toEqual([]); // the copy is gone
    // From the beginning nothing is copied, and neither is an ordinary file.
    for (const [name, start] of [['pieces.mp4', 0], ['whole.mp4', 12]]) {
      await withWhole({ source: file(name), start, end: 19, dir: work }, async (source) => expect(source).toBe(file(name)));
    }
  }, 60_000);

  it('gives a part with every picture', async () => {
    const made = (name) => savePart({ source: file(name), start: 12, end: 16, outDir: file('parts') });
    const [a, b] = [await made('whole.mp4'), await made('pieces.mp4')];
    expect(await pictures(b.file, 0, 4)).toEqual(await pictures(a.file, 0, 4));
  }, 60_000);
});
