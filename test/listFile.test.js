// Reading and writing the owner's lists (src/listFile.js), by way of the channels list.
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readLibrary, saveClub } from '../src/cards/clubs.js';
import { inTurn, LIST_CHANGED, readList } from '../src/listFile.js';
import { readSources, saveSources, setSourceClubs, setSourceFavourite } from '../src/sources.js';

const root = await mkdtemp(path.join(os.tmpdir(), 'clipper-list-test-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const channels = Array.from({ length: 80 }, (_, n) => ({ id: `c${n}`, name: `Channel ${n}`, url: `https://www.youtube.com/@channel${n}`, status: 'agreed' }));

describe('the owner\'s lists on disk', () => {
  it('keeps every change when several are made in the same moment', async () => {
    const data = path.join(root, 'together');
    await saveSources(data, channels);
    // Each used to read the list before the others had written it: one change was kept, or the file was left broken.
    await Promise.all(channels.flatMap((channel, n) => [setSourceClubs(data, channel.id, [`Club ${n}`]), setSourceFavourite(data, channel.id, true)]));
    const saved = await readSources(data);
    expect(saved.map((source) => source.clubs)).toEqual(channels.map((_, n) => [`Club ${n}`]));
    expect(saved.every((source) => source.favourite)).toBe(true);
    expect((await readdir(data)).sort()).toEqual(['backups', 'sources.json']); // nothing half written is left behind
  });

  it('is whole for whoever reads it while it is written', async () => {
    const data = path.join(root, 'whole');
    await saveSources(data, channels);
    let writing = true;
    const writer = (async () => {
      for (let n = 0; n < 60; n++) await saveSources(data, channels.map((channel) => ({ ...channel, note: `${n} `.repeat(n) })));
      writing = false;
    })();
    let reads = 0;
    while (writing) {
      expect(JSON.parse(await readFile(path.join(data, 'sources.json'), 'utf8'))).toHaveLength(80);
      reads += 1;
    }
    await writer;
    expect(reads).toBeGreaterThan(20);
  });

  it('writes only over the list the new one was made from, when asked to', async () => {
    const data = path.join(root, 'still');
    await saveSources(data, channels.slice(0, 2));
    const text = await readFile(path.join(data, 'sources.json'), 'utf8');
    await setSourceClubs(data, 'c1', ['Porto']);
    await expect(saveSources(data, channels.slice(0, 1), { still: (now) => now === text })).rejects.toThrow(LIST_CHANGED);
    expect(await readSources(data)).toHaveLength(2);
    await saveSources(data, channels.slice(0, 1), { still: (now) => now !== text });
    expect(await readSources(data)).toHaveLength(1);
  });

  it('does not take a list that cannot be read for one that is not there', async () => {
    const data = path.join(root, 'unreadable');
    expect(await readSources(data)).toEqual([]);
    expect(await readList(path.join(data, 'sources.json'))).toBeNull();
    await mkdir(path.join(data, 'sources.json'), { recursive: true }); // a folder in its place cannot be read as a list
    await expect(readSources(data)).rejects.toThrow(/could not be read/);
    await mkdir(path.join(data, 'clubs.json'));
    await expect(readLibrary(data)).rejects.toThrow(/could not be read/);
  });

  it('writes the starting list of clubs once, however many ask at first', async () => {
    const data = path.join(root, 'clubs');
    const all = await Promise.all([readLibrary(data), readLibrary(data), saveClub(data, { id: 'barcelona', colour: '#123456' }), readLibrary(data)]);
    expect(all[0].clubs.length).toBeGreaterThan(50);
    expect((await readLibrary(data)).clubs.find((club) => club.id === 'barcelona').colour).toBe('#123456');
  });

  it('goes on after a change that failed', async () => {
    const file = path.join(root, 'turns.json');
    const order = [];
    const failing = inTurn(file, async () => {
      order.push('first');
      throw new Error('no');
    });
    const next = inTurn(file, async () => order.push('second'));
    await expect(failing).rejects.toThrow('no');
    await next;
    expect(order).toEqual(['first', 'second']);
  });
});
