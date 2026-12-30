// The teams whose matches are recorded, and each one's streamers in order (src/teams.js). Every
// request changes one thing in the list on disk and answers with the whole list.
import { addStreamer, addTeam, moveStreamer, moveTeam, readTeams, removeStreamer, removeTeam, setTeamMatches } from '../src/teams.js';
import { HttpError } from './http.js';

/**
 * @param {import('express').Express} app
 * @param {{ dataDir: string }} options
 */
export function addTeamRoutes(app, { dataDir }) {
  const answer = async (res, change) => {
    const teams = await change.catch((error) => {
      throw new HttpError(/^No such/.test(error.message) ? 404 : 400, error.message);
    });
    res.json({ teams });
  };
  /** The place to move to: a name to stand before, or null for the end. */
  const before = (req) => {
    const place = req.body?.before;
    if (place !== null && typeof place !== 'string') throw new HttpError(400, 'Say what to move it before, or null for the end.');
    return place;
  };

  app.get('/api/teams', async (req, res) => res.json({ teams: await readTeams(dataDir) }));
  app.post('/api/teams', (req, res) => answer(res, addTeam(dataDir, req.body?.club)));
  app.delete('/api/teams/:club', (req, res) => answer(res, removeTeam(dataDir, req.params.club)));
  app.put('/api/teams/:club/place', (req, res) => answer(res, moveTeam(dataDir, req.params.club, before(req))));
  app.put('/api/teams/:club/matches', (req, res) => answer(res, setTeamMatches(dataDir, req.params.club, req.body?.matches)));
  app.post('/api/teams/:club/streamers', (req, res) => answer(res, addStreamer(dataDir, req.params.club, req.body?.id)));
  app.delete('/api/teams/:club/streamers/:id', (req, res) => answer(res, removeStreamer(dataDir, req.params.club, req.params.id)));
  app.put('/api/teams/:club/streamers/:id/place', (req, res) => answer(res, moveStreamer(dataDir, req.params.club, req.params.id, before(req))));
}
