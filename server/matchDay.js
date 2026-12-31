// The planned matches (src/matchDay/): plan one, choose its streams, say when it has ended. Every
// request changes one thing and answers with all of them as they stand.
import { makeCards } from '../src/matchDay/cards.js';
import { MATCH_DAY_MAX } from '../src/matchDay/choose.js';
import { addPlan, changePlan, putAction, readPlans, removeAction, removePlan, streamIdOf } from '../src/matchDay/plans.js';
import { readSources, siteOf } from '../src/sources.js';
import { readTeams } from '../src/teams.js';
import { HttpError } from './http.js';

/**
 * @param {import('express').Express} app
 * @param {object} options
 * @param {ReturnType<import('../src/matchDay/desk.js').createMatchDay>} options.matchDay
 * @param {string} options.dataDir
 * @param {() => Promise<string[]>} options.clubs   the names of the teams and the clubs
 * @param {ReturnType<import('./matchVideos.js').createMatchVideos> | null} [options.videos]   the matches' videos; null where they
 *   cannot be made or uploaded: on the phone's page while it asks for no sign-in
 */
export function addMatchDayRoutes(app, { matchDay, dataDir, clubs, teams = () => readTeams(dataDir), videos = null }) {
  const shown = async () => (videos ? videos.withVideos(await matchDay.view()) : { ...await matchDay.view(), videos: null });
  /** Do the change, answer, and act on it at once rather than at the next look at the clock. */
  const answer = async (res, change, { act = true } = {}) => {
    await change.catch((error) => {
      throw new HttpError(error.status ?? (/^No such/.test(error.message) ? 404 : 400), error.message);
    });
    res.json(await shown());
    if (act) matchDay.tick().catch(() => {});
  };
  const youtubeSource = async (id) => {
    const source = (await readSources(dataDir)).find((one) => one.id === id && one.status === 'agreed');
    if (!source) throw new Error('No such channel in your sources list.');
    if (siteOf(source.url) !== 'youtube') throw new Error('Only YouTube streams can be recorded.');
    return id;
  };

  app.get('/api/match-day', async (req, res) => res.json(await shown()));
  // Only planned: `act` is false so that a plan made by mistake for a match that is on can still be corrected.
  app.post('/api/match-day', (req, res) => answer(res, clubs().then((names) => addPlan(dataDir, req.body ?? {}, names)), { act: false }));

  app.delete('/api/match-day/:id', async (req, res) => {
    const plan = (await readPlans(dataDir)).find((one) => one.id === req.params.id);
    if (plan && matchDay.isBusy(plan) && plan.recorded.length > 0) throw new HttpError(409, 'This match is being recorded. Say that it has ended first.');
    if (videos?.isMaking(req.params.id)) throw new HttpError(409, 'The videos of this match are being made. Stop that first.');
    await answer(res, removePlan(dataDir, req.params.id));
  });

  app.put('/api/match-day/:id/count', async (req, res) => {
    const count = req.body?.count;
    if (!Number.isInteger(count) || count < 1 || count > MATCH_DAY_MAX) throw new HttpError(400, `Give a number from 1 to ${MATCH_DAY_MAX}.`);
    await answer(res, changePlan(dataDir, req.params.id, () => ({ count })));
  });

  // What the owner says of one streamer: the stream that was ticked, "no", or null to leave it to the tool.
  app.put('/api/match-day/:id/picks/:source', async (req, res) => {
    const pick = req.body?.pick;
    if (pick !== null && typeof pick !== 'string') throw new HttpError(400, 'Say which stream, "no", or null.');
    matchDay.retry(req.params.id);
    await answer(res, changePlan(dataDir, req.params.id, (plan) => {
      const { [req.params.source]: _, ...rest } = plan.picks;
      return { picks: pick === null ? rest : { ...rest, [req.params.source]: pick } };
    }));
  });

  app.post('/api/match-day/:id/streamers', (req, res) => answer(res, (async () => {
    const id = await youtubeSource(req.body?.id);
    await changePlan(dataDir, req.params.id, (plan) => ({ streamers: [...plan.streamers.filter((one) => one !== id), id] }));
  })()));
  app.delete('/api/match-day/:id/streamers/:source', (req, res) => answer(res, changePlan(dataDir, req.params.id, (plan) => ({ streamers: plan.streamers.filter((one) => one !== req.params.source) }))));

  app.post('/api/match-day/:id/links', (req, res) => answer(res, (async () => {
    const videoId = streamIdOf(req.body?.url);
    matchDay.retry(req.params.id);
    await changePlan(dataDir, req.params.id, (plan) => ({ links: [...plan.links.filter((one) => one !== videoId), videoId] }));
  })()));
  app.delete('/api/match-day/:id/links/:videoId', (req, res) => answer(res, changePlan(dataDir, req.params.id, (plan) => ({ links: plan.links.filter((one) => one !== req.params.videoId) }))));

  // What happened in the match, entered on the phone or here. The device names the action, so one
  // sent again after a lost answer is not a second one.
  app.put('/api/match-day/:id/actions/:action', (req, res) => answer(res, (async () => putAction(dataDir, req.params.id, req.params.action, req.body ?? {}))(), { act: false }));
  app.delete('/api/match-day/:id/actions/:action', (req, res) => answer(res, removeAction(dataDir, req.params.id, req.params.action), { act: false }));

  // The actions as cards on the Cards page: the match made from this plan before, and no other, is replaced.
  app.post('/api/match-day/:id/cards', (req, res) => answer(res, makeCards(dataDir, req.params.id), { act: false }));

  // The names the page offers: a few kilobytes, where the lists themselves hold every logo.
  app.get('/api/match-day/names', async (req, res) => {
    const channels = (await readSources(dataDir)).filter((source) => source.status === 'agreed' && siteOf(source.url) === 'youtube');
    res.json({ clubs: [...new Set(await clubs())].sort((a, b) => a.localeCompare(b)), teams: (await teams()).map((team) => team.club), channels: channels.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)) });
  });

  // Asks YouTube about this match's streamers now. A few seconds; not a job.
  app.post('/api/match-day/:id/look', (req, res) => answer(res, matchDay.lookNow(req.params.id)));
  app.post('/api/match-day/:id/end', (req, res) => answer(res, matchDay.end(req.params.id)));
  app.post('/api/match-day/:id/resume', (req, res) => answer(res, matchDay.resume(req.params.id)));

  if (!videos) return;
  // Its videos (server/matchVideos.js). Making and uploading are jobs: these only start or stop them.
  app.post('/api/match-day/:id/videos', (req, res) => answer(res, videos.make(req.params.id), { act: false }));
  app.post('/api/match-day/:id/videos/stop', (req, res) => answer(res, videos.stop(req.params.id), { act: false }));
  app.put('/api/match-day/:id/videos/text', (req, res) => answer(res, videos.setText(req.params.id, req.body), { act: false }));
  app.post('/api/match-day/:id/videos/upload', (req, res) => answer(res, videos.upload(req.params.id), { act: false }));
}
