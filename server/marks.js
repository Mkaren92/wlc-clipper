// Goal clips marked by hand (src/marks/): looking through a recording or a stretch of a finished
// stream, and cutting the clip around the owner's mark.
//
// Pictures and pieces are made on request and are not jobs: each takes a second or two, and the
// owner looks through a stream while a clip or a download is being made. Downloading a stretch
// and cutting a clip are jobs, so they wait their turn like any other work. The browser names a
// source (`rec` and a recording's id, `win` and a stretch's id) and never a path.
import { z } from 'zod';
import { formatMatchTime, formatPlace, MAX_MATCH_SECONDS } from '../src/marks/sums.js';
import { readSources } from '../src/sources.js';
import { HttpError } from './http.js';

const kind = z.enum(['rec', 'win']);
const id = z.string().min(1).max(200);
const seconds = z.number().finite().min(0).max(24 * 3600);
const pieceRequest = z.strictObject({ kind, id, at: seconds });
const windowRequest = z.strictObject({ url: z.string().min(1).max(300), at: seconds });
const clipRequest = z.strictObject({
  kind, id, at: seconds,
  time: z.number().finite().min(0).max(MAX_MATCH_SECONDS),
  half: z.enum(['first', 'second']),
  label: z.string().max(200).default(''),
});

/** An error from the desk, with the status it carries (404, 416), or 400. */
const asHttp = (error) => new HttpError(error.status ?? 400, error.message);

/**
 * @param {import('express').Express} app
 * @param {object} options
 * @param {ReturnType<import('../src/marks/marks.js').createMarkDesk>} options.desk
 * @param {ReturnType<import('./jobs.js').createJobs>} options.jobs
 * @param {string} options.dataDir
 * @param {import('../src/fetch.js').Downloader} [options.downloader]   replaced in tests
 */
export function addMarkRoutes(app, { desk, jobs, dataDir, downloader }) {
  // How much of a source there is so far, and whose stream it is.
  app.get('/api/marks/source/:kind/:id', async (req, res) => {
    const parsed = z.strictObject({ kind, id }).safeParse(req.params);
    if (!parsed.success) throw new HttpError(404, 'No such recording.');
    const one = await desk.source(parsed.data.kind, parsed.data.id).catch((error) => {
      throw asHttp(error);
    });
    res.json({ kind: one.kind, id: one.id, seconds: one.seconds, offset: one.offset, running: one.running, channel: one.channel, url: one.url, title: one.title });
  });

  // A small picture of a source at a whole second, for the strip.
  app.get('/api/marks/frame/:kind/:id/:at', async (req, res) => {
    const at = Number(req.params.at);
    const parsed = z.strictObject({ kind, id, at: z.number().int().min(0).max(24 * 3600) }).safeParse({ ...req.params, at });
    if (!parsed.success) throw new HttpError(404, 'No such picture.');
    const file = await desk.frame(parsed.data.kind, parsed.data.id, parsed.data.at).catch((error) => {
      throw asHttp(error);
    });
    // The picture of a second never changes, so the browser may keep it.
    res.sendFile(file, { headers: { 'Cache-Control': 'private, max-age=3600' } });
  });

  // The piece of a source around a place, for the player.
  app.post('/api/marks/piece', async (req, res) => {
    const parsed = pieceRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const made = await desk.piece(parsed.data.kind, parsed.data.id, parsed.data.at).catch((error) => {
      throw asHttp(error);
    });
    res.json(made);
  });

  app.get('/media/marks/:name', async (req, res) => {
    const file = await desk.tempFile(req.params.name);
    if (!file) throw new HttpError(404, 'That piece is no longer here. Choose the place again.');
    res.sendFile(file, { headers: { 'Cache-Control': 'no-store' } });
  });

  // Downloads a stretch of a finished stream around a place in it, by the ordinary fetch.
  app.post('/api/marks/window', async (req, res) => {
    const parsed = windowRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const sources = await readSources(dataDir);
    const job = jobs.add('mark-window', `10 minutes of a stream around ${formatPlace(parsed.data.at)}`, (onStep) =>
      desk.window({ ...parsed.data, sources, downloader, onStep }));
    res.status(202).json(job);
  });

  // Cuts the clip around a mark into the videos folder.
  app.post('/api/marks/clip', async (req, res) => {
    const parsed = clipRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    // A source that is not there is said now, not when the job's turn comes.
    const one = await desk.source(parsed.data.kind, parsed.data.id).catch((error) => {
      throw asHttp(error);
    });
    const job = jobs.add('mark-clip', `the clip of ${formatMatchTime(parsed.data.time)} from ${one.channel || 'a stream'}`, () => desk.clip(parsed.data));
    res.status(202).json(job);
  });
}
