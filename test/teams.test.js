// The teams to record and each one's streamers, in order (src/teams.js, server/teams.js).
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { saveSources } from '../src/sources.js';
import { parseTeams, readTeams } from '../src/teams.js';
import { acceptEntry } from '../src/transfer/contents.js';

let dir, dataDir, server, base;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-teams-'));
  dataDir = path.join(dir, 'data');
  for (const name of ['in', 'out', 'briefs']) await mkdir(path.join(dir, name));
  const { app } = createApp({ inDir: path.join(dir, 'in'), outDir: path.join(dir, 'out'), briefsDir: path.join(dir, 'briefs'), partsDir: path.join(dir, 'parts'), dataDir, marksDir: path.join(dir, 'marks'), toolVersion: 'test' });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  await saveSources(dataDir, [
    ...['a', 'b', 'c'].map((id) => ({ id, name: `Channel ${id}`, url: `https://www.youtube.com/@${id}` })),
    { id: 'tw', name: 'On Twitch', url: 'https://www.twitch.tv/someone' },
    { id: 'asked', name: 'Asked', url: 'https://www.youtube.com/@asked', status: 'asked' },
  ]);
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});
async function ask(method, where, body) {
  const response = await fetch(base + where, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await response.json();
  return { status: response.status, error: data.error, teams: data.teams?.map((team) => `${team.club}:${team.streamers.join('')}`) };
}

it('keeps teams and streamers in the owner\'s order, one change at a time', async () => {
  expect(await ask('GET', '/teams')).toMatchObject({ status: 200, teams: [] });
  for (const club of ['Barcelona', 'Bodø/Glimt', 'Arsenal']) await ask('POST', '/teams', { club });
  expect(await ask('POST', '/teams', { club: ' Barcelona ' })).toMatchObject({ status: 400, error: expect.stringMatching(/already/) });
  expect((await ask('POST', '/teams', {})).status).toBe(400);

  expect((await ask('PUT', '/teams/Arsenal/place', { before: 'Barcelona' })).teams).toEqual(['Arsenal:', 'Barcelona:', 'Bodø/Glimt:']);
  expect((await ask('PUT', '/teams/Arsenal/place', { before: null })).teams).toEqual(['Barcelona:', 'Bodø/Glimt:', 'Arsenal:']);
  expect((await ask('PUT', '/teams/Arsenal/place', {})).status).toBe(400);
  expect((await ask('PUT', '/teams/Arsenal/place', { before: 'Nobody' })).status).toBe(404);

  for (const id of ['a', 'b', 'c']) await ask('POST', '/teams/Barcelona/streamers', { id });
  expect((await ask('PUT', '/teams/Barcelona/streamers/c/place', { before: 'a' })).teams[0]).toBe('Barcelona:cab');
  expect((await ask('PUT', '/teams/Barcelona/streamers/c/place', { before: 'c' })).teams[0]).toBe('Barcelona:cab');
  expect((await ask('DELETE', '/teams/Barcelona/streamers/a')).teams[0]).toBe('Barcelona:cb');
  // A name with a slash in it is one team's name.
  expect((await ask('POST', `/teams/${encodeURIComponent('Bodø/Glimt')}/streamers`, { id: 'b' })).teams[1]).toBe('Bodø/Glimt:b');

  await ask('PUT', '/teams/Arsenal/matches', { matches: 'champions-league' });
  expect((await ask('PUT', '/teams/Arsenal/matches', { matches: 'cups' })).status).toBe(400);
  expect((await readTeams(dataDir)).map((team) => team.matches)).toEqual(['all', 'all', 'champions-league']);
});

it('takes only an agreed YouTube channel of the sources list, once', async () => {
  const add = (id) => ask('POST', '/teams/Barcelona/streamers', { id });
  expect(await add('tw')).toMatchObject({ status: 400, error: expect.stringMatching(/only YouTube/) });
  for (const id of ['asked', 'nobody', undefined]) expect((await add(id)).status).toBe(404);
  expect((await add('b')).status).toBe(400);
  expect((await ask('POST', '/teams/Nobody/streamers', { id: 'a' })).status).toBe(404);
});

it('takes a removed channel out of every team, and leaves the channels alone when a team goes', async () => {
  await ask('DELETE', '/sources/b');
  expect((await ask('GET', '/teams')).teams).toEqual(['Barcelona:c', 'Bodø/Glimt:', 'Arsenal:']);
  expect((await ask('DELETE', '/teams/Barcelona')).teams).toEqual(['Bodø/Glimt:', 'Arsenal:']);
  expect((await (await fetch(`${base}/sources`)).json()).sources.map((source) => source.id)).toContain('c');
});

it('loses none of several changes made at once, keeps copies, and travels', async () => {
  await Promise.all(['X', 'Y', 'Z'].map((club) => ask('POST', '/teams', { club })));
  expect((await ask('GET', '/teams')).teams).toHaveLength(5);
  expect((await readdir(path.join(dataDir, 'backups', 'teams'))).length).toBeGreaterThan(3);
  expect(acceptEntry('data/teams.json')).toBe(true);
  // Sync compares the file with the list written out again: they must be the same text.
  const text = await readFile(path.join(dataDir, 'teams.json'), 'utf8');
  expect(`${JSON.stringify(parseTeams(JSON.parse(text)), null, 2)}\n`).toBe(text);
  // A streamer whose channel is not in the list is no reason to refuse the whole list.
  expect(parseTeams([{ club: 'A', streamers: ['gone'] }])[0].streamers).toEqual(['gone']);
});
