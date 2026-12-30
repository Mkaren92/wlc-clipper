// The page's list of work in progress (web/src/jobs.js), with the server's answers made up here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const job = (id, change = {}) => ({ id, kind: 'cut', label: 'a.mp4 0:00–0:10', status: 'running', step: null, detail: null, error: null, result: null, createdAt: 1, startedAt: 1, finishedAt: null, ...change });
const done = (id, change) => job(id, { status: 'done', finishedAt: 2, ...change });

let store;
/** What the server answers next: a list at once, or a promise of one. */
let answers;
let asked;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  answers = [];
  asked = [];
  vi.stubGlobal('fetch', async (path, options) => {
    asked.push(options);
    const answer = answers.shift();
    // An answer that never comes, until the page gives it up.
    if (answer === 'never') await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    return { ok: true, json: async () => await answer ?? [] };
  });
  store = await import('../web/src/jobs.js');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the page\'s list of jobs', () => {
  it('does not let a late answer take a just started job off the list', async () => {
    let late;
    answers.push(new Promise((resolve) => (late = resolve)), [job('x-1')]);
    const first = store.refresh(); // asked before the job was started, answered after
    const waiting = store.track(job('x-1'));
    waiting.catch(() => {});
    await vi.waitFor(() => expect(store.jobs.list).toHaveLength(1));
    late([]);
    await first;
    expect(store.jobs.list.map((one) => one.id)).toEqual(['x-1']);
  });

  it('gives an answer that never comes up, and asks again', async () => {
    // One lost answer stopped the looking for good: an upload's bar stayed at 0% to the end.
    const giveUp = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(giveUp.signal);
    answers.push('never', [job('x-1')]);
    const look = store.refresh();
    giveUp.abort(new Error('timed out'));
    await look;
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(store.jobs.list).toHaveLength(1));
  });

  it('ends the wait for a job the server no longer knows', async () => {
    answers.push([]);
    await expect(store.track(job('x-1'))).rejects.toThrow('started again');
  });

  it('puts a finished job\'s results in place once, not on every look', async () => {
    const list = () => [done('x-1', { kind: 'suggest', label: 'a.mp4', result: { moments: [{ start: 1, end: 2 }] } })];
    answers.push(list(), list());
    await store.refresh();
    const first = store.jobs.suggestions['a.mp4'];
    expect(first).toEqual([{ start: 1, end: 2 }]);
    await store.refresh();
    expect(store.jobs.suggestions['a.mp4']).toBe(first);
  });

  it('keeps hooks and the AI\'s verdicts on chat moments for their video', async () => {
    const verdict = { ai: { label: 'Goal', confidence: 0.9, description: 'A goal.' }, needsReview: false };
    answers.push([
      done('x-1', { kind: 'hook', label: 'a.mp4', result: { hooks: [{ text: 'He lost it', problems: [] }], used: {}, start: 3, end: 9 } }),
      done('x-2', { kind: 'chat-check', label: 'a.mp4', result: { error: null, results: [verdict], windows: [{ start: 10, end: 40.5 }] } }),
      // One that did not work says nothing about any moment.
      done('x-3', { kind: 'chat-check', label: 'b.mp4', result: { error: 'no', results: [{ ai: null, needsReview: false }], windows: [{ start: 1, end: 2 }] } }),
    ]);
    await store.refresh();
    expect(store.jobs.hooks['a.mp4']).toMatchObject({ start: 3, end: 9 });
    expect(store.jobs.chatChecks).toEqual({ 'a.mp4': { '10-40.5': verdict } });
  });
});
