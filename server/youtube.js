// Uploading the owner's clips and compilations to the owner's own YouTube channels
// (src/youtube/). Asked for on 2026-12-01.
//
// A channel is connected once, by signing in on Google's own page; an upload is a job, so it
// shows in the side column and can be stopped. Nothing is uploaded without the owner pressing
// Upload for that one video.
import { randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { parsePostText } from '../src/brief/postText.js';
import { tagsOf } from '../src/compilation/description.js';
import { compilationDir, readTimeline } from '../src/compilation/timeline.js';
import { readClip } from '../src/cut.js';
import { STOPPED, stopSignalHere } from '../src/run.js';
import { CHANNEL_ID, GoogleError, LANGUAGE, proofPair, VIDEO_ID } from '../src/youtube/google.js';
import { connectedChannels, forgetChannel, forgetUpload, readUploads, recordUpload, refreshTokenOf, saveChannel, saveUsualUpload } from '../src/youtube/store.js';
import { checkDetails, isThumbnail, MAX_THUMBNAIL_BYTES, PRIVACIES, setThumbnail, uploadVideo } from '../src/youtube/upload.js';
import { HttpError } from './http.js';

// A sign-in that was started must come back within this long.
const SIGN_IN_MINUTES = 10;

const uploadRequest = z.strictObject({
  kind: z.enum(['clip', 'compilation']),
  // A clip's folder name, or a compilation's id. Never a path.
  name: z.string().min(1).max(200),
  channel: z.string().regex(CHANNEL_ID),
  privacy: z.enum(PRIVACIES).default('private'),
  publishAt: z.string().max(40).nullable().default(null),
  madeForKids: z.boolean().default(false),
  categoryId: z.string().regex(/^\d{1,3}$/).nullable().default(null),
  // The language of the video's text and speech; null sends none.
  language: z.string().regex(LANGUAGE).nullable().default(null),
  // A title and description typed on the Upload page. A clip that has a post.txt is uploaded with
  // what that file says, whatever is sent here. A compilation's own text is used when these are left out.
  title: z.string().max(300).optional(),
  description: z.string().max(20000).optional(),
  // A compilation's thumbnail, drawn by the page: a JPG as base64. It is never saved.
  thumbnail: z.string().max(Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]*={0,2}$/).nullable().default(null),
  // Upload a file that already went to this channel, on purpose.
  again: z.boolean().default(false),
});

/** The small page shown in the tab that came back from Google. It never repeats anything it was sent. */
const answerPage = (heading, text) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark light">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>WLC Clipper</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem}</style></head>
<body><h1>${heading}</h1><p>${text}</p><p>You can close this tab and go back to the dashboard.</p></body></html>
`;

/**
 * @param {import('express').Express} app
 * @param {object} options
 * @param {string} options.dataDir
 * @param {ReturnType<import('./jobs.js').createJobs>} options.jobs
 * @param {import('../src/youtube/google.js').Google} options.google
 * @param {(name: string) => string} options.clipPath   a clip's folder from its name, or a 404
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.pause]   replaced in tests
 */
export function addYoutubeRoutes(app, { dataDir, jobs, google, clipPath, pause }) {
  /** Sign-ins that were started and have not come back: state -> { verifier, redirect, until }. */
  const pending = new Map();
  /** Access tokens in use, by channel. They last about an hour and are never written down. */
  const tokens = new Map();
  /** YouTube's categories, asked once. */
  let categories = null;
  /** YouTube's languages, asked once. */
  let languages = null;

  const redirectOf = (req) => `http://127.0.0.1:${req.socket.localPort}/api/youtube/callback`;
  const needConfigured = () => {
    if (!google.configured) throw new HttpError(400, 'YouTube upload is not set up yet: YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not in .env.');
  };

  /** A valid access token for a connected channel; `refused` is one Google has just turned down. */
  async function tokenFor(channelId, refused) {
    const kept = tokens.get(channelId);
    if (kept && kept.accessToken !== refused && kept.expiresAt > Date.now()) return kept.accessToken;
    const refreshToken = await refreshTokenOf(dataDir, channelId);
    if (!refreshToken) throw new Error('This channel is not connected on this computer. Connect it on the Upload page.');
    const fresh = await google.refresh(refreshToken);
    tokens.set(channelId, fresh);
    return fresh.accessToken;
  }

  async function channelOf(channelId) {
    const channel = (await connectedChannels(dataDir)).find((known) => known.id === channelId);
    if (!channel) throw new HttpError(404, 'This channel is not connected on this computer. Connect it first.');
    return channel;
  }

  /**
   * The file to upload and the text that goes with it, read from disk as it is now.
   *
   * @returns {Promise<{ file: string, version: number, size: number, label: string, title: string, description: string, tags: string[] }>}
   */
  async function sourceOf(request) {
    if (request.kind === 'clip') {
      const clipDir = clipPath(request.name);
      const { postText } = await readClip(clipDir).catch((error) => {
        throw new HttpError(404, error.message);
      });
      const file = path.join(clipDir, 'clip.mp4');
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) throw new HttpError(404, 'This clip has not been rendered yet.');
      // post.txt is the one copy of a clip's text, and the owner edits it: it is read here, at
      // upload time, so what goes to YouTube is what the checks read, the brief's disclosure included.
      const post = postText === null ? null : parsePostText(postText);
      return {
        file, version: Math.round(info.mtimeMs), size: info.size, label: request.name,
        title: post ? post.title : request.title ?? '',
        description: post ? [post.description, post.hashtags.join(' ')].filter(Boolean).join('\n\n') : request.description ?? '',
        tags: [],
      };
    }
    const timeline = await readTimeline(dataDir, request.name).catch((error) => {
      throw new HttpError(/^No such/.test(error.message) ? 404 : 400, error.message);
    });
    const dir = compilationDir(dataDir, timeline.id);
    const file = path.join(dir, 'final.mp4');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'This compilation has not been generated yet.');
    return {
      file, version: Math.round(info.mtimeMs), size: info.size, label: timeline.name,
      // What the owner changed on the Upload page goes with this upload only; the compilation keeps its own.
      title: request.title ?? timeline.post.title,
      description: request.description ?? await readFile(path.join(dir, 'description.txt'), 'utf8').catch(() => ''),
      tags: tagsOf(timeline.post.tags),
    };
  }

  const detailsOf = (request, source) => {
    try {
      return checkDetails({
        title: source.title, description: source.description, tags: source.tags, categoryId: request.categoryId, language: request.language,
        privacy: request.privacy, publishAt: request.publishAt, madeForKids: request.madeForKids,
      });
    } catch (error) {
      throw new HttpError(400, error.message);
    }
  };

  // How uploading stands: whether it is set up, the address to give Google, the connected
  // channels (never their tokens) and what was uploaded from this computer.
  app.get('/api/youtube', async (req, res) => {
    res.json({
      configured: google.configured,
      redirect: redirectOf(req),
      channels: await connectedChannels(dataDir),
      uploads: await readUploads(dataDir),
    });
  });

  // Connecting a channel starts here: the browser is sent to Google's sign-in page, in a tab
  // of its own. A link is used and not a button's request, so the browser does not block the tab.
  app.get('/api/youtube/connect', (req, res) => {
    if (!google.configured) {
      return res.status(400).type('html').send(answerPage('Not set up yet', 'YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not in .env. The Upload page says how to get them.'));
    }
    for (const [state, sign] of pending) if (sign.until < Date.now()) pending.delete(state);
    const state = randomBytes(32).toString('base64url');
    const { verifier, challenge } = proofPair();
    const redirect = redirectOf(req);
    pending.set(state, { verifier, redirect, until: Date.now() + SIGN_IN_MINUTES * 60_000 });
    res.redirect(302, google.signInAddress({ redirect, state, challenge }));
  });

  // Google sends the browser back here. Only a sign-in started above, within ten minutes and
  // not used before, is finished: without that check any page could send a made-up answer.
  app.get('/api/youtube/callback', async (req, res) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const sign = pending.get(state);
    pending.delete(state);
    res.set('Cache-Control', 'no-store').type('html');
    if (!sign || sign.until < Date.now()) {
      return res.status(400).send(answerPage('Not connected', 'This sign-in was not started from the dashboard, or it took longer than ten minutes. Press “Connect a channel” on the Upload page again.'));
    }
    if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 2000) {
      return res.status(400).send(answerPage('Not connected', 'Google did not allow it: the sign-in was closed or refused. Press “Connect a channel” on the Upload page to try again.'));
    }
    try {
      const signed = await google.exchange({ code: req.query.code, redirect: sign.redirect, verifier: sign.verifier });
      const channel = await google.myChannel(signed.accessToken);
      await saveChannel(dataDir, { ...channel, refreshToken: signed.refreshToken });
      tokens.set(channel.id, { accessToken: signed.accessToken, expiresAt: signed.expiresAt });
      res.send(answerPage('Connected', 'The channel is connected for uploads from this computer.'));
    } catch (error) {
      // Our own words only: nothing Google or the browser sent is repeated on this page.
      res.status(400).send(answerPage('Not connected', error instanceof GoogleError ? escapeHtml(error.message) : 'The channel could not be saved on this computer.'));
    }
  });

  // Forgets a channel on this computer. Google is not told to withdraw the permission: that
  // would also end it on the owner's other computer, which signed in to the same project.
  app.delete('/api/youtube/channels/:id', async (req, res) => {
    if (!CHANNEL_ID.test(req.params.id)) throw new HttpError(404, 'No such channel.');
    if (jobs.busy()) throw new HttpError(409, 'Something is being made or uploaded right now. Try again when it has finished.');
    tokens.delete(req.params.id);
    if (!(await forgetChannel(dataDir, req.params.id))) throw new HttpError(404, 'This channel is not connected.');
    res.json({ ok: true, channels: await connectedChannels(dataDir) });
  });

  // YouTube's own list of categories, asked once with a connected channel's sign-in.
  app.get('/api/youtube/categories', async (req, res) => {
    needConfigured();
    const channel = await channelOf(String(req.query.channel ?? ''));
    categories ??= await tokenFor(channel.id).then((token) => google.categories(token)).catch((error) => {
      throw new HttpError(502, error.message);
    });
    res.json(categories);
  });

  // YouTube's own list of languages, asked once with a connected channel's sign-in.
  app.get('/api/youtube/languages', async (req, res) => {
    needConfigured();
    const channel = await channelOf(String(req.query.channel ?? ''));
    languages ??= await tokenFor(channel.id).then((token) => google.languages(token)).catch((error) => {
      throw new HttpError(502, error.message);
    });
    res.json(languages);
  });

  // What was chosen last on the Upload page: a video sent from the phone goes by it.
  app.put('/api/youtube/usual', async (req, res) => {
    await channelOf(String(req.body?.channel ?? ''));
    await saveUsualUpload(dataDir, req.body).catch((error) => {
      throw new HttpError(400, error.message);
    });
    res.json({ ok: true });
  });

  /**
   * Check what is asked for one upload, and give back what starts it.
   *
   * @returns {Promise<() => object>} starts the upload, and gives its job
   */
  async function prepareUpload(asked) {
    needConfigured();
    const parsed = uploadRequest.safeParse(asked);
    if (!parsed.success) throw new HttpError(400, z.prettifyError(parsed.error));
    const request = parsed.data;
    const channel = await channelOf(request.channel);
    // Everything is checked now, so a mistake is said at once and not after waiting in the queue.
    const source = await sourceOf(request);
    detailsOf(request, source);
    const image = request.thumbnail ? Buffer.from(request.thumbnail, 'base64') : null;
    if (image && (request.kind !== 'compilation' || !isThumbnail(image))) throw new HttpError(400, 'The thumbnail must be a JPG picture for a compilation.');

    const sameFile = (upload) => upload.kind === request.kind && upload.name === request.name && upload.version === source.version && upload.channelId === channel.id;
    const busyWithIt = jobs.list().some((job) => job.kind === 'upload' && job.finishedAt === null && job.uploading === `${request.kind}/${request.name}/${channel.id}`);
    if (busyWithIt) throw new HttpError(409, 'This video is already being uploaded to that channel.');
    if (!request.again && (await readUploads(dataDir)).some(sameFile)) {
      throw new HttpError(409, 'This video was already uploaded to that channel. Tick “Upload it again” if you want a second copy there.');
    }

    const send = async (onStep, job) => {
      const signal = stopSignalHere();
      // Read again now: the job may have waited behind others, and the text may have been edited.
      const now = await sourceOf(request);
      // A publish time that has passed while waiting would publish the video at once.
      const details = detailsOf(request, now);
      const token = (refused) => tokenFor(channel.id, refused);
      onStep('uploading', { sent: 0, size: now.size });
      const video = await uploadVideo({
        google, token, file: now.file, details, signal, ...(pause ? { pause } : {}),
        onProgress: (sent, size) => onStep('uploading', { sent, size }),
      }).catch((error) => {
        // Stopped with the whole file sent and no answer yet: the video may be on the channel,
        // and nothing of it is written down here.
        if (error.mayStand) job.note = 'The whole file had already been sent, so the video may be on the channel. Look in YouTube Studio before uploading it again.';
        throw error;
      });
      // Written down the moment the video exists, before anything else can go wrong or be stopped.
      const entry = {
        kind: request.kind, name: request.name, version: now.version, channelId: channel.id, channelTitle: channel.title,
        videoId: video.videoId, title: details.title, privacy: details.publishAt ? 'private' : details.privacy,
        publishAt: details.publishAt, uploadedAt: new Date().toISOString(), thumbnail: 'none',
      };
      await recordUpload(dataDir, entry);

      let thumbnailError = null;
      if (image) {
        onStep('thumbnail');
        try {
          await setThumbnail({ google, token, videoId: video.videoId, image, signal });
          entry.thumbnail = 'set';
        } catch (error) {
          if (error.message === STOPPED) throw error;
          // The video stands; only the picture was not taken.
          entry.thumbnail = 'refused';
          thumbnailError = error.message;
        }
        await recordUpload(dataDir, entry);
      }
      return { ...entry, thumbnailError };
    };
    return () => {
      const job = jobs.add('upload', source.label, (onStep) => send(onStep, job));
      job.uploading = `${request.kind}/${request.name}/${channel.id}`;
      return job;
    };
  }

  /** Start the uploads asked for, one after another. None is started when one of them cannot be. */
  async function startUploads(asked) {
    const ready = [];
    for (const one of asked) ready.push(await prepareUpload(one));
    return ready.map((start) => start());
  }

  // Uploads one clip or one generated compilation to one connected channel.
  app.post('/api/youtube/upload', async (req, res) => {
    const [job] = await startUploads([req.body]);
    res.status(202).json(job);
  });

  // Asks YouTube how an uploaded video stands: an upload that arrived can still be turned
  // down afterwards, and a scheduled one goes public by itself.
  app.post('/api/youtube/uploads/:videoId/check', async (req, res) => {
    needConfigured();
    if (!VIDEO_ID.test(req.params.videoId)) throw new HttpError(404, 'No such upload.');
    const upload = (await readUploads(dataDir)).find((known) => known.videoId === req.params.videoId);
    if (!upload) throw new HttpError(404, 'This video was not uploaded from this computer.');
    await channelOf(upload.channelId);
    const state = await tokenFor(upload.channelId).then((token) => google.videoState(token, upload.videoId)).catch((error) => {
      throw new HttpError(502, error.message);
    });
    res.json(state);
  });

  // Takes one upload off the list on this computer. The video stays on YouTube: nothing is sent
  // to Google. Refused while a job runs, since an upload writes this record as it finishes.
  app.delete('/api/youtube/uploads/:videoId', async (req, res) => {
    if (!VIDEO_ID.test(req.params.videoId)) throw new HttpError(404, 'No such upload.');
    if (jobs.busy()) throw new HttpError(409, 'Something is being made or uploaded right now. Try again when it has finished.');
    if (!(await forgetUpload(dataDir, req.params.videoId))) throw new HttpError(404, 'This video is not on the list.');
    res.json({ ok: true, uploads: await readUploads(dataDir) });
  });

  return { configured: google.configured, startUploads };
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
