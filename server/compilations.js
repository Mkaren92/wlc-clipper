// Compilations: a timeline of videos and cards, rendered into one video
// (src/compilation/).
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { buildCompilation } from '../src/compilation/build.js';
import { z } from 'zod';
import { suggestTitles } from '../src/ai/suggestTitle.js';
import { isId, readMatch } from '../src/cards/match.js';
import { buildDescription, fansIn } from '../src/compilation/description.js';
import { automaticSounds, isSoundFileName, listSoundFiles, soundSeconds } from '../src/compilation/sounds.js';
import { compilationDir, deleteCompilation, itemsAsRead, listCompilations, newCompilationId, readTimeline, saveTimeline } from '../src/compilation/timeline.js';
import { probe } from '../src/probe.js';
import { creditPictures } from '../src/pictures.js';
import { creditLinks, readSources } from '../src/sources.js';
import { HttpError } from './http.js';

/**
 * @param {import('express').Express} app
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.inDir
 * @param {string} options.soundsDir   audio files the owner may put under a card
 * @param {ReturnType<import('./jobs.js').createJobs>} options.jobs
 * @param {(library: string, name: string) => Promise<string>} options.resolveVideo
 *   turns a video's folder and name into a path, or throws a 404
 * @param {(name: string) => boolean} options.isVideoName
 */
export function addCompilationRoutes(app, { dataDir, inDir, soundsDir, jobs, resolveVideo, isVideoName, ai }) {
  const asHttp = (error) => {
    throw new HttpError(/^No such/.test(error.message) ? 404 : 400, error.message);
  };
  const readText = (file) => readFile(file, 'utf8').catch(() => null);

  /** A timeline with what was last generated from it, if anything. */
  async function withResult(timeline) {
    const dir = compilationDir(dataDir, timeline.id);
    const final = await stat(path.join(dir, 'final.mp4')).catch(() => null);
    return {
      ...timeline,
      // The file keeps its address when generated again; the page adds this number to get the new one.
      final: final ? { version: Math.round(final.mtimeMs), size: final.size } : null,
      description: final ? await readText(path.join(dir, 'description.txt')) : null,
      // What the chapter times were worked out from when the video was last made: each item's
      // real length, and the timeline as it was. The page writes the description from it as the
      // owner types, and says when the timeline has changed since.
      made: final ? await readMade(dir) : null,
    };
  }

  const readMade = async (dir) => {
    try {
      const made = JSON.parse(await readFile(path.join(dir, 'made.json'), 'utf8'));
      // The timeline it was made from is read as timelines are read today, so a field added since
      // (a card's goal video, 2026-12-09) does not make every older video look out of date.
      return Array.isArray(made?.items) && Array.isArray(made?.from) ? { ...made, from: itemsAsRead(made.from) } : null;
    } catch {
      return null; // a video made before this was kept: its chapters come back with the next Generate
    }
  };

  // The page gets `final`, `description` and `made` with a timeline and sends the whole
  // thing back when saving; those three are not part of what is stored.
  const timelineFrom = ({ final: _final, description: _description, made: _made, ...timeline } = {}) => timeline;

  /** description.txt follows the owner's own text: it is written again when a made compilation is saved. */
  async function refreshDescription(timeline) {
    const dir = compilationDir(dataDir, timeline.id);
    const made = await readMade(dir);
    if (!made) return;
    await writeFile(path.join(dir, 'description.txt'), buildDescription(made.items, creditLinks(await readSources(dataDir)), timeline.post));
  }

  app.get('/api/compilations', async (req, res) => {
    res.json(await Promise.all((await listCompilations(dataDir)).map(withResult)));
  });

  app.post('/api/compilations', async (req, res) => {
    const name = String(req.body?.name ?? '').trim() || 'Compilation';
    const id = await newCompilationId(dataDir, name);
    res.status(201).json(await withResult(await saveTimeline(dataDir, { ...timelineFrom(req.body), id, name }).catch(asHttp)));
  });

  app.get('/api/compilations/:id', async (req, res) => {
    res.json(await withResult(await readTimeline(dataDir, req.params.id).catch(asHttp)));
  });

  app.put('/api/compilations/:id', async (req, res) => {
    await readTimeline(dataDir, req.params.id).catch(asHttp);
    const saved = await saveTimeline(dataDir, { ...timelineFrom(req.body), id: req.params.id }).catch(asHttp);
    await refreshDescription(saved);
    res.json(await withResult(saved));
  });

  app.delete('/api/compilations/:id', async (req, res) => {
    if (jobs.busy()) throw new HttpError(409, 'A video is being made right now. Try again when it has finished.');
    await deleteCompilation(dataDir, req.params.id).catch(asHttp);
    res.json({ ok: true });
  });

  // Renders the saved timeline. Each item's state is reported as it goes.
  app.post('/api/compilations/:id/generate', async (req, res) => {
    const timeline = await readTimeline(dataDir, req.params.id).catch(asHttp);
    const job = jobs.add('compile', timeline.name, async (onStep) => {
      const sources = await readSources(dataDir);
      const states = timeline.items.map(() => 'waiting');
      onStep('items', { items: states });
      const built = await buildCompilation({
        timeline, dataDir, resolveVideo, soundsDir,
        links: creditLinks(sources),
        pictures: await creditPictures(dataDir, sources),
        onProgress: (progress) => {
          if (progress.joining) return onStep('joining', { items: [...states] });
          states[progress.index] = progress.status;
          onStep('items', { items: [...states] });
        },
      });
      return { compilation: timeline.id, seconds: built.seconds, items: built.items };
    }, timeline.id);
    res.status(202).json(job);
  });

  // Title ideas from the AI service, for the match of a compilation. The page names the match
  // and the streamers credited on its timeline; the facts are read here, from the saved match
  // and the saved channels list, and only the match's facts and counts of the streamers' clubs
  // go out, never a streamer's name. Proposals only: nothing is saved.
  const titlesRequest = z.strictObject({
    matchId: z.string().refine(isId, 'this is not a match'),
    credits: z.array(z.string().trim().min(1).max(80)).max(60).default([]),
  });
  app.post('/api/title-ideas', async (req, res) => {
    const parsed = titlesRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const match = await readMatch(dataDir, parsed.data.matchId).catch(asHttp);
    if (!ai.isConfigured()) throw new HttpError(400, ai.help);
    const sources = await readSources(dataDir);
    const clubsOf = (credit) => sources.find((source) => source.name.toLowerCase() === credit.toLowerCase())?.clubs ?? [];
    const credits = [...new Map(parsed.data.credits.map((credit) => [credit.toLowerCase(), credit])).values()];
    const fans = fansIn(match, credits.map(clubsOf));
    const job = jobs.add('titles', `${match.home} v ${match.away}`, (onStep) => suggestTitles({ match, fans, ai, onStep }));
    res.status(202).json(job);
  });

  app.get('/media/compilations/:id/final.mp4', async (req, res) => {
    const timeline = await readTimeline(dataDir, req.params.id).catch(asHttp);
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(compilationDir(dataDir, timeline.id), 'final.mp4'), { cacheControl: false }, (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: 'This compilation has not been generated yet.' });
    });
  });

  // The sounds a card can have: the owner's files, what
  // "Automatic" stands for on each kind of card, and how long each sound
  // plays, since a card with no length of its own lasts as long as its sound.
  app.get('/api/sounds', async (req, res) => {
    // Made here so the owner finds the folder to put files in.
    await mkdir(soundsDir, { recursive: true });
    const files = await listSoundFiles(soundsDir);
    const lengths = {};
    for (const name of files) lengths[`file:${name}`] = await soundSeconds(path.join(soundsDir, name));
    res.json({
      files,
      automatic: await automaticSounds(soundsDir),
      lengths,
    });
  });

  // For hearing a sound before generating.
  app.get('/media/sounds/file/:name', async (req, res) => {
    const name = req.params.name;
    const info = isSoundFileName(name) ? await stat(path.join(soundsDir, name)).catch(() => null) : null;
    if (!info?.isFile()) throw new HttpError(404, 'No such sound.');
    res.sendFile(name, { root: soundsDir });
  });

  // Length and size of a video in one of the folders, for the timeline's running total.
  app.get('/api/library/:library/:name', async (req, res) => {
    const file = await resolveVideo(req.params.library, req.params.name);
    const { path: _path, ...info } = await probe(file);
    res.json(info);
  });

  // A file chosen in the browser arrives as a copy, since a page cannot tell
  // the server where the original is. It is streamed straight into the videos
  // folder, however large, and takes that much disk space.
  app.put('/api/uploads/:name', async (req, res) => {
    const name = req.params.name;
    if (!isVideoName(name)) throw new HttpError(400, 'Only video files can be added: .mp4, .mov, .mkv, .webm, .m4v or .avi.');
    const size = Number(req.headers['content-length']);
    if (!Number.isFinite(size) || size <= 0) throw new HttpError(411, 'The upload must say how large it is.');
    const file = path.join(inDir, name);
    const existing = await stat(file).catch(() => null);
    // The same file again (same name, same size) is not copied a second time.
    if (existing?.size === size) {
      req.resume();
      return res.json({ name, copied: false });
    }
    if (existing) throw new HttpError(409, `A different video named ${name} is already in the videos folder. Rename one of them.`);
    const disk = await statfs(inDir).catch(() => null);
    if (disk && disk.bavail * disk.bsize < size + 200_000_000) {
      throw new HttpError(507, `There is not enough free disk space to copy ${name} (${(size / 1e9).toFixed(1)} GB).`);
    }
    const partial = path.join(inDir, `.${name}.uploading`);
    try {
      await pipeline(req, createWriteStream(partial));
      await rename(partial, file);
    } finally {
      await rm(partial, { force: true });
    }
    res.status(201).json({ name, copied: true });
  });
}
