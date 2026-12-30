// scripts/always-on.sh, with a stand-in for npm: nothing real is started.
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-always-'));
afterAll(() => rm(dir, { recursive: true, force: true }));
const script = path.join(import.meta.dirname, '..', 'scripts', 'always-on.sh');

/** @param {number} port */
function begin(port) {
  // A group of its own, so that Ctrl+C reaches the script and what it started, as in a terminal.
  const child = spawn('bash', [script], { detached: true, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CLIPPER_PORT: String(port), CLIPPER_AGAIN: '0.1', RUNS: path.join(dir, 'runs') } });
  let text = '';
  child.stdout.on('data', (chunk) => (text += chunk));
  return { child, ended: new Promise((resolve) => child.on('close', (code) => resolve({ code, text }))) };
}

describe('keeping the dashboard running', () => {
  it('starts it again when it ends by itself, and not after Ctrl+C', async () => {
    // Ends at once twice, then stays.
    await writeFile(path.join(dir, 'npm'), '#!/usr/bin/env bash\necho "$*" >> "$RUNS"\n[ "$(wc -l < "$RUNS")" -lt 3 ] && exit 1\nexec sleep 30\n');
    await chmod(path.join(dir, 'npm'), 0o755);
    const runs = async () => (await readFile(path.join(dir, 'runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
    const { child, ended } = begin(1);
    for (let n = 0; n < 200 && (await runs()).length < 3; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    process.kill(-child.pid, 'SIGINT');
    const { text } = await ended;
    expect(await runs()).toEqual(['run dashboard', 'run dashboard', 'run dashboard']);
    expect(text.match(/ended by itself/g)).toHaveLength(2);
    expect(text).toMatch(/Stopped\.\s*$/);
  });

  it('leaves a dashboard that is running already alone', async () => {
    const server = http.createServer((req, res) => res.end('ok')).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const before = await readFile(path.join(dir, 'runs'), 'utf8').catch(() => '');
    const { code, text } = await begin(server.address().port).ended;
    expect([code, text]).toEqual([0, expect.stringMatching(/running already/)]);
    expect(await readFile(path.join(dir, 'runs'), 'utf8').catch(() => '')).toBe(before);
    await new Promise((resolve) => server.close(resolve));
  });
});
