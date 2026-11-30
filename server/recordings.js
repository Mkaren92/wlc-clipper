// Recording live streams (src/record.js): start, stop, list and remove.
//
// A recording is not a job: it runs for hours beside the queue, so cuts and clips go on while
// it does. The page asks for the list while it is open.
import { z } from 'zod';
import { isRecordingId, MAX_RECORD_SECONDS, MAX_RECORDINGS } from '../src/record.js';
import { HttpError } from './http.js';

const startRequest = z.strictObject({ url: z.string().min(1).max(300) });

/**
 * @param {import('express').Express} app
 * @param {object} options
 * @param {ReturnType<import('../src/record.js').createRecorder>} options.recorder
 * @param {ReturnType<import('./jobs.js').createJobs>} options.jobs
 */
export function addRecordingRoutes(app, { recorder, jobs }) {
  app.get('/api/recordings', async (req, res) => {
    res.json({ recordings: await recorder.list(), max: MAX_RECORDINGS, maxSeconds: MAX_RECORD_SECONDS });
  });

  // Starts recording one live stream. The stream is looked up first, so the answer takes a few
  // seconds; a stream that is not live, or not from a channel in the list, is refused here.
  app.post('/api/recordings', async (req, res) => {
    const parsed = startRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const recording = await recorder.start({ url: parsed.data.url }).catch((error) => {
      throw new HttpError(400, error.message);
    });
    res.status(201).json(recording);
  });

  // Stops a recording. What was recorded is kept.
  app.post('/api/recordings/:id/stop', async (req, res) => {
    if (!isRecordingId(req.params.id) || !recorder.stop(req.params.id)) throw new HttpError(404, 'No such recording is running.');
    res.json({ ok: true });
  });

  // Removes a finished recording, by name. Not while it is being recorded, and not while a job
  // runs: a job may be cutting clips out of it.
  app.delete('/api/recordings/:id', async (req, res) => {
    if (!isRecordingId(req.params.id)) throw new HttpError(404, 'No such recording.');
    if (jobs.busy()) throw new HttpError(409, 'Something is being made right now. Try again when it has finished.');
    await recorder.remove(req.params.id).catch((error) => {
      throw new HttpError(/still being recorded/.test(error.message) ? 409 : 404, error.message);
    });
    res.json({ ok: true });
  });
}
