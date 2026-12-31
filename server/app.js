import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { getAi } from '../src/ai/client.js';
import { proposeWordFixes } from '../src/ai/fixWords.js';
import { LANG_PATTERN, suggestMoments } from '../src/ai/suggest.js';
import { suggestHooks } from '../src/ai/suggestHook.js';
import { loadBrief } from '../src/brief/schema.js';
import { checkClip, cut, readClip, recheck, removeClip, rerender, savePostText, saveTranscript } from '../src/cut.js';
import { describeLayouts, LAYOUTS, overlayKind } from '../src/layout.js';
import { imageSize } from '../src/overlay.js';
import { partToVideo, savePart } from '../src/part.js';
import { probe } from '../src/probe.js';
import { formatClock, parseTime } from '../src/time.js';
import { getTranscriber } from '../src/transcribe/index.js';
import { combinedFile, readCombination } from '../src/combine/combination.js';
import { parseTermGroups } from '../src/chat/terms.js';
import { onVideoClock, readChat } from '../src/chat/chatStore.js';
import { addCardRoutes } from './cards.js';
import { addChatRoutes } from './chat.js';
import { addCombinationRoutes } from './combinations.js';
import { addCompilationRoutes } from './compilations.js';
import { HttpError } from './http.js';
import { createJobs } from './jobs.js';
import { createFinder } from '../src/marks/find.js';
import { createMarkDesk } from '../src/marks/marks.js';
import { createVideoMaker } from '../src/matchDay/video.js';
import { createRecorder } from '../src/record.js';
import { readSources } from '../src/sources.js';
import { addMarkRoutes } from './marks.js';
import { addRecordingRoutes } from './recordings.js';
import { addSourceRoutes } from './sources.js';
import { addSyncRoutes } from './sync.js';
import { addTeamRoutes } from './teams.js';
import { addMatchDayRoutes } from './matchDay.js';
import { addThumbnailRoutes, createMatchVideos } from './matchVideos.js';
import { createPhoneApp, phoneSettings } from './phone.js';
import { createMatchDay } from '../src/matchDay/desk.js';
import { ytDlp } from '../src/fetch.js';
import { readTeams } from '../src/teams.js';
import { readLibrary } from '../src/cards/clubs.js';
import { createGoogle } from '../src/youtube/google.js';
import { addYoutubeRoutes } from './youtube.js';

const VIDEO_TYPES = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi']);
// A clip's folder name: its hook turned into a slug, or clip-NNN. Letters,
// digits and dashes only, so it can never point outside the clips folder.
const CLIP_NAME = /^[\p{L}\p{N}][\p{L}\p{N}-]*$/u;

// A time may arrive as seconds or as text such as "1:30".
const time = z.union([z.number().nonnegative(), z.string().min(1)]).transform((value, ctx) => {
  if (typeof value === 'number') return value;
  try {
    return parseTime(value);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: error.message });
    return z.NEVER;
  }
});
const pixels = z.number().int().nonnegative();
const optionalText = z.string().trim().optional().transform((text) => text || undefined);

const cutRequest = z.strictObject({
  video: z.string().min(1),
  start: time,
  end: time,
  layout: z.enum(LAYOUTS).default('center'),
  cropX: pixels.optional(),
  cropWidth: pixels.optional(),
  cam: z.strictObject({ x: pixels, y: pixels, width: pixels, height: pixels }).optional(),
  game: z.strictObject({ x: pixels, y: pixels, width: pixels, height: pixels }).optional(),
  // An overlay image, named by its file in the overlays folder, and its settings.
  overlay: z.strictObject({
    name: z.string().min(1),
    width: z.number().int().optional(),
    position: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']).optional(),
    margin: z.number().int().optional(),
    offsetY: z.number().int().optional(),
  }).optional(),
  // Parts of the frame to hide for part of the clip; the engine checks them against the video.
  blurs: z.array(z.strictObject({
    x: pixels, y: pixels, width: pixels, height: pixels,
    start: z.number().min(0), end: z.number().min(0),
    style: z.enum(['blur', 'black']).default('blur'),
  })).max(20).default([]),
  trim: pixels.default(0),
  hook: optionalText,
  hookSeconds: z.number().min(0).default(2.5),
  // The channel tag; the engine checks its length.
  tag: optionalText,
  captions: z.boolean().default(true),
  censor: z.boolean().default(true),
  muffle: z.boolean().default(true),
  lang: z.string().trim().regex(LANG_PATTERN).default('en'),
  brief: optionalText,
  title: optionalText,
  description: optionalText,
});

const partRequest = z.strictObject({ video: z.string().min(1), start: time, end: time });

const hookRequest = z.strictObject({
  video: z.string().min(1),
  start: time,
  end: time,
  brief: optionalText,
  lang: z.string().trim().regex(LANG_PATTERN).default('en'),
  // The streamer's name, so a hook can say who; typed by the owner or taken from the sources list.
  streamer: z.string().trim().max(80).optional().transform((text) => text || undefined),
  // Whether to send counts of chat's reactions in the range (never its messages).
  chat: z.boolean().default(false),
});

const suggestRequest = z.strictObject({
  video: z.string().min(1),
  // Up to 20 moments a video since 2026-11-23, at the owner's request (10 before).
  count: z.number().int().min(1).max(20).default(5),
  brief: optionalText,
  lang: z.string().trim().regex(LANG_PATTERN).default('en'),
  // Optional steering; with neither, the request to the model is what it always was.
  terms: z.unknown().optional(),
  guidance: z.string().max(500).default(''),
  // Ask the model again even when an answer for the same inputs is kept.
  force: z.boolean().default(false),
  // Tell the model where the streamer's voice is much louder than usual (2026-11-23).
  loud: z.boolean().default(false),
});

/**
 * Build the dashboard's web server. It exposes the same engine as the
 * command line (src/) over HTTP, for a browser on this machine only.
 *
 * The browser names things; it never sends paths. A video is a file name in
 * `inDir`, a clip a folder name in `outDir`, a brief a file name in `briefsDir`.
 *
 * @param {object} options
 * @param {string} options.inDir       source videos
 * @param {string} options.outDir      clip folders
 * @param {string} options.briefsDir   brief files
 * @param {string} options.partsDir    plain parts of videos, kept apart from the clips
 * @param {string} [options.soundsDir]  audio files to put under cards; next to the data folder when not given
 * @param {string} [options.overlaysDir]  overlay images (PNG) for clips; next to the data folder when not given
 * @param {string} options.dataDir     saved matches, cards and compilations
 * @param {string} [options.recordingsDir]  live streams as they were recorded; next to the data folder when not given
 * @param {typeof import('../src/record.js').recordLive} [options.liveRecord]   how a live stream is recorded; replaced in tests
 * @param {string} [options.webDir]    built dashboard pages, if they exist
 * @param {string} options.toolVersion
 * @param {import('../src/transcribe/index.js').Transcriber} [options.transcriber]   replaced in tests
 * @param {import('../src/ai/client.js').Ai} [options.ai]   replaced in tests
 * @param {import('../src/fetch.js').Downloader} [options.downloader]   replaced in tests
 * @param {(address: string) => Promise<Buffer>} [options.pictureDownload]   replaced in tests
 * @param {string} [options.marksDir]   where the pictures and pieces for marking goals are kept for now; a folder of
 *   the system's own for this data folder when not given, emptied when the dashboard starts
 * @param {{ clientId?: string, clientSecret?: string, fetch?: typeof fetch, pause?: (ms: number) => Promise<void> }} [options.youtube]
 *   the owner's Google client for uploads, from .env; without it uploading says it is not set up.
 *   Tests give a stand-in `fetch`, so they never reach Google.
 * @param {number} [options.matchDayEvery]   how often the clock is looked at for the planned matches, in
 *   milliseconds; 0 for never, so a test starts nothing by itself
 * @param {{ host: string, login: string, key: string } | null} [options.phone]   who the phone's page answers, and under
 *   which name (server/phone.js); without it there is none
 * @param {object} [options.matchDayOptions]   its clock and free space, replaced in tests
 * @param {object} [options.videoOptions]   how a match's videos are built and waited for, replaced in tests
 * @param {number} [options.syncEvery]   how often to look whether the owner's data needs syncing, in
 *   milliseconds. 0, the default, never looks by itself: the real dashboard passes a minute.
 * @param {boolean} [options.syncAnyAddress]   for tests, which sync with a folder and not with GitHub
 */
export function createApp({ inDir, outDir, briefsDir, partsDir, dataDir, soundsDir = path.join(dataDir, '..', 'sounds'), overlaysDir = path.join(dataDir, '..', 'overlays'), recordingsDir = path.join(dataDir, '..', 'recordings'), liveRecord, webDir, toolVersion, transcriber, ai = getAi(), downloader, pictureDownload, marksDir, youtube = {}, syncEvery = 0, syncAnyAddress = false, matchDayEvery = 0, matchDayOptions = {}, videoOptions = {}, phone = null, phoneState = null }) {
  const app = express();
  const jobs = createJobs();

  app.disable('x-powered-by');
  app.use(onlyThisMachine);
  app.use(express.json({ limit: '2mb' }));

  // --- Source videos -------------------------------------------------------

  app.get('/api/videos', async (req, res) => {
    await mkdir(inDir, { recursive: true });
    const names = (await listDir(inDir)).filter((name) => isPlainName(name) && VIDEO_TYPES.has(extension(name)));
    const videos = await Promise.all(
      names.map(async (name) => {
        const info = await stat(path.join(inDir, name));
        return { name, size: info.size, modified: info.mtimeMs };
      }),
    );
    res.json(videos.sort((a, b) => a.name.localeCompare(b.name)));
  });

  // Facts about one video, and where each layout's window falls on it.
  app.get('/api/videos/:name', async (req, res) => {
    const file = await videoPath(req.params.name);
    const trim = Number(req.query.trim ?? 0);
    if (!Number.isInteger(trim) || trim < 0) throw new HttpError(400, 'trim must be a whole number of pixels.');
    const cropWidth = req.query.cropWidth === undefined ? undefined : Number(req.query.cropWidth);
    if (cropWidth !== undefined && (!Number.isInteger(cropWidth) || cropWidth < 0)) {
      throw new HttpError(400, 'cropWidth must be a whole number of pixels.');
    }
    const { path: _path, ...info } = await probe(file);
    res.json({ name: req.params.name, ...info, layouts: describeLayouts(info, trim, cropWidth) });
  });

  app.get('/media/in/:name', async (req, res) => {
    await videoPath(req.params.name);
    res.sendFile(req.params.name, { root: inDir });
  });

  // --- Overlays: PNG images the owner puts in the overlays folder ------------

  app.get('/api/overlays', async (req, res) => {
    await mkdir(overlaysDir, { recursive: true });
    const names = (await listDir(overlaysDir)).filter(isOverlayName).sort();
    res.json(await Promise.all(names.map(async (name) => {
      try {
        const size = await imageSize(path.join(overlaysDir, name));
        return { name, ...size, kind: overlayKind(size.width, size.height) };
      } catch (error) {
        return { name, error: error.message };
      }
    })));
  });

  app.get('/media/overlays/:name', async (req, res) => {
    await overlayPath(req.params.name);
    res.sendFile(req.params.name, { root: overlaysDir });
  });

  // --- Briefs --------------------------------------------------------------

  app.get('/api/briefs', async (req, res) => {
    const files = (await listDir(briefsDir)).filter((name) => isPlainName(name) && name.endsWith('.json')).sort();
    res.json(
      await Promise.all(
        files.map(async (file) => {
          try {
            const { brief } = await loadBrief(path.join(briefsDir, file));
            // A brief's overlay is shown on the cutting screen, so the page needs its picture's size.
            const overlaySize = brief.overlay ? await imageSize(brief.overlay.image).catch(() => null) : null;
            return { file, ok: true, brief, ...(brief.overlay ? { overlaySize } : {}) };
          } catch (error) {
            return { file, ok: false, error: error.message };
          }
        }),
      ),
    );
  });

  // --- Clips ---------------------------------------------------------------

  app.get('/api/clips', async (req, res) => {
    const names = (await listDir(outDir)).filter((name) => CLIP_NAME.test(name));
    const clips = await Promise.all(
      names.map(async (name) => {
        try {
          const { meta } = await readClip(path.join(outDir, name));
          const made = await stat(path.join(outDir, name));
          return {
            name,
            made: made.birthtimeMs || made.ctimeMs,
            source: path.basename(meta.source),
            start: meta.start,
            end: meta.end,
            layout: meta.layout,
            hook: meta.hook,
            seconds: meta.output?.seconds ?? null,
            brief: meta.brief?.id ?? null,
            failedChecks: meta.checks.filter((check) => !check.pass).length,
            rendered: meta.output !== null,
            createdAt: meta.createdAt,
          };
        } catch {
          return null; // not a clip folder, or one that is still being written
        }
      }),
    );
    // Newest first.
    res.json(clips.filter(Boolean).sort((a, b) => b.made - a.made || b.name.localeCompare(a.name)));
  });

  app.get('/api/clips/:name', async (req, res) => {
    const clipDir = clipPath(req.params.name);
    const { meta, postText, transcript } = await readClip(clipDir).catch((error) => {
      throw new HttpError(404, error.message);
    });
    // The clip keeps its address when it is rendered again, so the page asks
    // for it with this number attached to get the new picture.
    const version = await stat(path.join(clipDir, 'clip.mp4')).then((s) => Math.round(s.mtimeMs), () => null);
    res.json({ name: req.params.name, meta, postText, transcript, version });
  });

  // Deletes the clip's whole folder. Not while a clip is being made: the
  // folder could be the one in use.
  app.delete('/api/clips/:name', async (req, res) => {
    notWhileBusy();
    await removeClip(clipPath(req.params.name)).catch((error) => {
      throw new HttpError(404, error.message);
    });
    res.json({ ok: true });
  });

  app.get('/media/out/:name/clip.mp4', (req, res) => {
    clipPath(req.params.name);
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(req.params.name, 'clip.mp4'), { root: outDir, cacheControl: false });
  });

  app.get('/api/clips/:name/check', async (req, res) => {
    const briefFile = req.query.brief ? briefPath(String(req.query.brief)) : undefined;
    const { checks, brief } = await checkClip(clipPath(req.params.name), briefFile);
    res.json({ checks, brief: { id: brief.id, platforms: brief.platforms, manualChecks: brief.manualChecks } });
  });

  app.put('/api/clips/:name/transcript', async (req, res) => {
    notWhileBusy();
    await saveTranscript(clipPath(req.params.name), req.body);
    res.json({ ok: true });
  });

  app.put('/api/clips/:name/post', async (req, res) => {
    if (typeof req.body?.text !== 'string') throw new HttpError(400, 'Send { "text": "..." }.');
    notWhileBusy();
    await savePostText(clipPath(req.params.name), req.body.text);
    // The saved results follow the edit, so the clip list shows the right count.
    res.json({ ok: true, checks: await recheck(clipPath(req.params.name)) });
  });

  // --- Jobs: cutting and re-rendering --------------------------------------

  app.post('/api/cut', async (req, res) => {
    const parsed = cutRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const { video, brief, overlay: chosen, ...options } = parsed.data;
    const source = await videoPath(video);
    const briefFile = brief ? briefPath(brief) : undefined;
    // The browser names the overlay; the server finds it. The brief's own overlay wins in the engine.
    const overlay = chosen ? { ...chosen, name: undefined, image: await overlayPath(chosen.name) } : undefined;
    if (overlay) delete overlay.name;
    options.overlay = overlay;

    const job = jobs.add('cut', `${video} ${formatClock(options.start)}–${formatClock(options.end)}`, async (onStep) =>
      summary(await cut({ ...options, source, briefFile, outDir, toolVersion, transcriber, onStep })),
    );
    res.status(202).json(job);
  });

  app.post('/api/clips/:name/render', async (req, res) => {
    const clipDir = clipPath(req.params.name);
    await readClip(clipDir).catch((error) => {
      throw new HttpError(404, error.message);
    });
    const job = jobs.add('render', req.params.name, async (onStep) => summary(await rerender(clipDir, { onStep })));
    res.status(202).json(job);
  });

  // --- Parts: a time range of a video, saved as it is --------------------------

  // Deletes one video from the videos folder. Clips already cut from it stay.
  app.delete('/api/videos/:name', async (req, res) => {
    notWhileBusy();
    await rm(await videoPath(req.params.name));
    res.json({ ok: true });
  });

  app.get('/api/parts', async (req, res) => {
    const names = (await listDir(partsDir)).filter(isPartName);
    const parts = await Promise.all(
      names.map(async (name) => {
        const info = await stat(path.join(partsDir, name));
        return { name, size: info.size, made: info.birthtimeMs || info.ctimeMs };
      }),
    );
    res.json(parts.sort((a, b) => b.made - a.made));
  });

  app.post('/api/parts', async (req, res) => {
    const parsed = partRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const { video, start, end } = parsed.data;
    const source = await videoPath(video);
    const job = jobs.add('part', `${video} ${formatClock(start)}–${formatClock(end)}`, async () => {
      const { name, width, height, fps, seconds } = await savePart({ source, start, end, outDir: partsDir });
      return { name, width, height, fps, seconds };
    });
    res.status(202).json(job);
  });

  app.get('/media/parts/:name', async (req, res) => {
    await partPath(req.params.name);
    res.sendFile(req.params.name, { root: partsDir });
  });

  // Puts a part among the videos (a second name for the same file), so clips can be cut from it.
  app.post('/api/parts/:name/to-videos', async (req, res) => {
    await partPath(req.params.name);
    res.json(await partToVideo({ partsDir, inDir, name: req.params.name }).catch((error) => {
      throw new HttpError(400, error.message);
    }));
  });

  app.delete('/api/parts/:name', async (req, res) => {
    notWhileBusy();
    await rm(await partPath(req.params.name));
    res.json({ ok: true });
  });

  // --- AI suggestions --------------------------------------------------------

  // Whether the AI buttons can work, so the page can say why when they cannot.
  app.get('/api/ai', (req, res) => {
    res.json({ configured: ai.isConfigured(), service: ai.service, model: ai.model, help: ai.help });
  });

  // Proposes moments; cuts nothing. The person picks one and presses Cut.
  app.post('/api/suggest', async (req, res) => {
    const parsed = suggestRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const { video, brief, count, lang, guidance, force, loud } = parsed.data;
    let terms;
    try {
      terms = parseTermGroups(parsed.data.terms);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    const source = await videoPath(video);
    const loaded = brief ? (await loadBrief(briefPath(brief))).brief : null;

    const job = jobs.add('suggest', video, (onStep) =>
      suggestMoments({
        source, count, lang, brief: loaded, ai, onStep, terms, guidance, force, loud,
        cacheDir: path.join(outDir, '.cache'),
        transcriber: transcriber ?? getTranscriber(),
      }),
    );
    res.status(202).json(job);
  });

  // Proposes corrections to a clip's caption words; saves nothing.
  // Proposes hooks for the clip about to be cut; fills in nothing. The person clicks one.
  app.post('/api/suggest-hook', async (req, res) => {
    const parsed = hookRequest.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const { video, start, end, brief, lang, streamer, chat: withChat } = parsed.data;
    const source = await videoPath(video);
    const loaded = brief ? (await loadBrief(briefPath(brief))).brief : null;
    // The chat kept for this video, on its clock. Only counts of its reactions leave the machine.
    const saved = withChat ? await readChat(dataDir, video) : null;
    const chat = saved ? onVideoClock(saved) : null;
    const job = jobs.add('hook', video, async (onStep) => ({
      ...await suggestHooks({ source, start, end, lang, brief: loaded, streamer, chat, ai, onStep, cacheDir: path.join(outDir, '.cache'), transcriber: transcriber ?? getTranscriber() }),
      // The range they are for, so the page can say so when it shows them later.
      start, end,
    }));
    res.status(202).json(job);
  });

  app.post('/api/clips/:name/fix-words', async (req, res) => {
    const { meta, transcript } = await readClip(clipPath(req.params.name)).catch((error) => {
      throw new HttpError(404, error.message);
    });
    if (!transcript) throw new HttpError(400, 'This clip has no captions to fix.');
    // Names the brief already knows help the model spell them.
    const knownTerms = meta.brief ? [...Object.values(meta.brief.replacements), ...meta.brief.onScreenTextMustInclude] : [];
    res.json(await proposeWordFixes({ words: transcript.words, ai, knownTerms }));
  });

  // Everything in progress or recently finished, so a page that was reloaded
  // or moved to another screen can show what is still running.
  app.get('/api/jobs', (req, res) => res.json(jobs.list()));

  // Stops a job that is waiting or running. One that is running ends as soon as its program has.
  app.post('/api/jobs/:id/stop', (req, res) => {
    const job = jobs.stop(req.params.id);
    if (!job) throw new HttpError(404, 'No such job, or it has already finished.');
    res.json(job);
  });

  app.get('/api/jobs/:id', (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) throw new HttpError(404, 'No such job. Jobs are forgotten when the dashboard restarts.');
    res.json(job);
  });

  // --- Match cards (server/cards.js) -----------------------------------------

  // When a page of the dashboard last asked for something to draw: only a page can draw, and one in a
  // hidden tab asks once a minute.
  const page = { seen: 0 };
  const pageOpen = () => Date.now() - page.seen < 150_000;
  addCardRoutes(app, { dataDir, page });

  // --- Compilations (server/compilations.js) ---------------------------------

  // A video in a timeline is named by its folder and its name in that folder.
  async function resolveVideo(library, name) {
    if (library === 'in') return videoPath(name);
    if (library === 'parts') return partPath(name);
    if (library === 'clips') {
      const file = path.join(clipPath(name), 'clip.mp4');
      if (!(await stat(file).catch(() => null))?.isFile()) throw new HttpError(404, 'No such clip.');
      return file;
    }
    // A combined video is named by its combination, and is there once it has been generated.
    if (library === 'combined') {
      const combination = await readCombination(dataDir, name).catch(() => null);
      const file = combination ? combinedFile(dataDir, combination.id) : '';
      if (!file || !(await stat(file).catch(() => null))?.isFile()) throw new HttpError(404, 'No such combined video. Generate it on the Combine page first.');
      return file;
    }
    throw new HttpError(404, 'No such folder of videos.');
  }
  const isVideoName = (name) => isPlainName(name) && VIDEO_TYPES.has(extension(name));
  addCompilationRoutes(app, { dataDir, inDir, soundsDir, jobs, resolveVideo, isVideoName, ai });

  // --- Combinations (server/combinations.js) ---------------------------------

  addCombinationRoutes(app, { dataDir, jobs, resolveVideo });

  // --- Sources and fetching (server/sources.js) ------------------------------

  // Live streams being recorded (src/record.js). Not jobs: they run beside the queue.
  const recorder = createRecorder({ dir: recordingsDir, sources: () => readSources(dataDir), ...(downloader ? { downloader } : {}), ...(liveRecord ? { record: liveRecord } : {}) });
  addRecordingRoutes(app, { recorder, jobs });
  // Goal clips marked by hand (src/marks/), from the recordings or from stretches of finished streams.
  const desk = createMarkDesk({ recorder, outDir: inDir, tempDir: marksDir ?? path.join(os.tmpdir(), `clipper-marks-${createHash('sha256').update(path.resolve(dataDir)).digest('hex').slice(0, 12)}`) });
  const finder = createFinder({ desk, recorder });
  addMarkRoutes(app, { desk, finder, jobs, dataDir, ...(downloader ? { downloader } : {}) });
  addSourceRoutes(app, { dataDir, inDir, jobs, downloader, pictureDownload, cacheDir: path.join(outDir, '.cache'), transcriber: () => transcriber ?? getTranscriber() });
  addTeamRoutes(app, { dataDir });
  // Planned matches: their streams found, recorded and stopped by the clock (src/matchDay/).
  // The clubs list holds every logo (some 11 MB), and the names are wanted every few seconds in the
  // process that also passes the live streams on: it is read again only when it has changed.
  let named = { at: -1, names: [] };
  const clubNames = async () => {
    const at = (await stat(path.join(dataDir, 'clubs.json')).catch(() => null))?.mtimeMs ?? 0;
    if (at === 0 || at !== named.at) named = { at, names: (await readLibrary(dataDir)).clubs.map((club) => club.name) };
    return named.names;
  };
  const matchDay = createMatchDay({
    dataDir, recordingsDir, recorder, downloader: downloader ?? ytDlp(), sources: () => readSources(dataDir), teams: () => readTeams(dataDir),
    clubs: clubNames, ...matchDayOptions,
  });
  // --- Uploading to the owner's YouTube channels (server/youtube.js) -------------

  const uploading = addYoutubeRoutes(app, { dataDir, jobs, google: createGoogle(youtube), clipPath, pause: youtube.pause });

  // A planned match's videos, made and uploaded with only the phone (src/matchDay/video.js).
  const maker = createVideoMaker({ dataDir, inDir, soundsDir, finder, recorder, resolveVideo, pageOpen, ...videoOptions });
  addThumbnailRoutes(app, { dataDir, maker });
  const videos = createMatchVideos({ dataDir, jobs, maker, youtube: uploading, pageOpen });
  const matchDayRoutes = (to, { withVideos }) => addMatchDayRoutes(to, { matchDay, dataDir, videos: withVideos ? videos : null, clubs: async () => [...(await readTeams(dataDir)).map((team) => team.club), ...await clubNames()] });
  matchDayRoutes(app, { withVideos: true });
  // How the phone's page stands, for the dashboard alone.
  app.get('/api/phone', (req, res) => res.json(phoneState ?? { url: '', open: false, problem: '' }));
  // The same routes behind the phone's own door, and nothing else (server/phone.js). Those that make and
  // upload videos only where the owner has to sign in.
  const phoneApp = phone ? createPhoneApp({ ...phone, address: () => phoneState?.url ?? '', addRoutes: (to) => matchDayRoutes(to, { withVideos: Boolean(phoneSettings(phone).login) }), webDir }) : null;
  if (matchDayEvery > 0) matchDay.begin(matchDayEvery);
  addChatRoutes(app, { dataDir, outDir, inDir, jobs, videoPath, ai, ...(downloader ? { downloader } : {}) });

  // --- The owner's data that travels between machines (src/transfer/contents.js) ---

  const travelling = { data: dataDir, sounds: soundsDir, briefs: briefsDir, overlays: overlaysDir };

  // --- Sync with a private GitHub repository (server/sync.js) ---------------------

  addSyncRoutes(app, { folders: travelling, codeDir: path.join(import.meta.dirname, '..'), jobs, every: syncEvery, anyAddress: syncAnyAddress });

  // --- The pages themselves -------------------------------------------------

  app.use('/api', (req, res) => res.status(404).json({ error: 'No such address.' }));
  if (webDir) app.use(express.static(webDir));
  app.get('/', (req, res) => {
    res.status(503).type('text').send('The dashboard pages are not built yet. Run: npm run build');
  });

  // Errors from the engine are written for people, so they are passed on as they are.
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 400).json({ error: error.message });
  });

  // --- Helpers ---------------------------------------------------------------

  async function videoPath(name) {
    if (!isPlainName(name) || !VIDEO_TYPES.has(extension(name))) throw new HttpError(404, 'No such video.');
    const file = path.join(inDir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'No such video.');
    return file;
  }

  function clipPath(name) {
    if (!CLIP_NAME.test(name)) throw new HttpError(404, 'No such clip.');
    return path.join(outDir, name);
  }

  async function partPath(name) {
    if (!isPartName(name)) throw new HttpError(404, 'No such part.');
    const file = path.join(partsDir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'No such part.');
    return file;
  }

  async function overlayPath(name) {
    if (!isOverlayName(name)) throw new HttpError(404, 'No such overlay.');
    const file = path.join(overlaysDir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'No such overlay.');
    return file;
  }

  function briefPath(name) {
    if (!isPlainName(name) || !name.endsWith('.json')) throw new HttpError(404, 'No such brief.');
    return path.join(briefsDir, name);
  }

  function notWhileBusy() {
    if (jobs.busy()) throw new HttpError(409, 'A clip is being made right now. Try again when it has finished.');
  }

  return { app, jobs, recorder, matchDay, phoneApp };
}

/**
 * Refuse anything that is not this machine's own browser talking to this
 * server. Without it, a web page open in another tab could ask the dashboard
 * to cut or re-render clips: the browser would send the request, and only
 * these two headers show where it came from.
 */
function onlyThisMachine(req, res, next) {
  const port = req.socket.localPort;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host) || (origin && !hosts.map((host) => `http://${host}`).includes(origin))) {
    res.status(403).json({ error: 'The dashboard only answers its own page on this machine.' });
    return;
  }
  next();
}

/** What a finished job hands back to the page. */
function summary({ clipDir, meta, warnings, checks }) {
  return { clip: path.basename(clipDir), output: meta.output, warnings, checks };
}

/** A bare file name: no folders, not hidden. */
function isPlainName(name) {
  return typeof name === 'string' && name.length > 0 && name === path.basename(name) && !name.startsWith('.') && !name.includes('\\');
}

/** An overlay: a plain .png or .webp file name (both can be see-through). */
function isOverlayName(name) {
  return isPlainName(name) && ['.png', '.webp'].includes(extension(name));
}

/** A finished part: a plain .mp4 file name. Files still being written start with a dot. */
function isPartName(name) {
  return isPlainName(name) && extension(name) === '.mp4';
}

function extension(name) {
  return path.extname(name).toLowerCase();
}

async function listDir(dir) {
  return readdir(dir).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}
