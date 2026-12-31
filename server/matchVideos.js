// A planned match's videos over HTTP (src/matchDay/video.js): make them, change their text, upload them.
// Asked for on 2026-12-31, for a match whose video is published with only the phone.
//
// On the phone these are there only behind the Google sign-in (server/app.js): they make and upload
// videos, and without a sign-in anyone with the address could. An upload from here is always private.
import express from 'express';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { countHashtags, MAX_HASHTAGS, MAX_TITLE } from '../src/compilation/description.js';
import { compilationDir, readTimeline, saveTimeline } from '../src/compilation/timeline.js';
import { markOf } from '../src/matchDay/cards.js';
import { readPlans } from '../src/matchDay/plans.js';
import { saveThumbnail, thumbnailFile, whyNoVideo } from '../src/matchDay/video.js';
import { isThumbnail } from '../src/youtube/upload.js';
import { readUploads, usualUpload } from '../src/youtube/store.js';
import { refreshDescription } from './compilations.js';
import { HttpError } from './http.js';

const going = (job) => job?.finishedAt === null;
const newest = (jobs) => jobs.reduce((last, job) => (!last || job.createdAt >= last.createdAt ? job : last), null);
/** What the page needs of a job. */
const brief = (job) => job && { status: job.status, step: job.step, detail: job.detail, error: job.note ?? job.error, createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt };

/**
 * @param {object} options
 * @param {string} options.dataDir
 * @param {ReturnType<import('./jobs.js').createJobs>} options.jobs
 * @param {ReturnType<import('../src/matchDay/video.js').createVideoMaker>} options.maker
 * @param {{ configured: boolean, startUploads: (asked: object[]) => Promise<object[]> }} options.youtube   (server/youtube.js)
 * @param {() => boolean} options.pageOpen
 */
export function createMatchVideos({ dataDir, jobs, maker, youtube, pageOpen }) {
  const makingOf = (id) => newest(jobs.list().filter((job) => job.kind === 'match-video' && job.about === id));
  const uploadOf = (compilation) => newest(jobs.list().filter((job) => job.kind === 'upload' && job.uploading?.startsWith(`compilation/${compilation}/`)));

  async function planOf(id) {
    const plan = (await readPlans(dataDir)).find((one) => one.id === id);
    if (!plan) throw new HttpError(404, 'No such planned match.');
    return plan;
  }

  /** One made video as it is now, or null when its compilation has been deleted. */
  async function stateOf({ which, compilation, seconds, clips, checks }, uploads) {
    const timeline = await readTimeline(dataDir, compilation).catch(() => null);
    const file = timeline && await stat(path.join(compilationDir(dataDir, compilation), 'final.mp4')).catch(() => null);
    if (!file) return null;
    const upload = uploads.find((one) => one.kind === 'compilation' && one.name === compilation && one.version === Math.round(file.mtimeMs));
    return {
      which, id: compilation, seconds, clips, checks, title: timeline.post.title, hashtags: timeline.post.hashtags,
      thumbnail: await stat(thumbnailFile(dataDir, compilation)).then(() => true, () => false),
      upload: upload ? { videoId: upload.videoId, channel: upload.channelTitle, uploadedAt: upload.uploadedAt, thumbnail: upload.thumbnail } : null,
      sending: brief(uploadOf(compilation)),
    };
  }

  /** The match day as `view` gives it, with how the videos of each match stand. */
  async function withVideos(day) {
    const [stored, uploads, usual] = await Promise.all([readPlans(dataDir), readUploads(dataDir), youtube.configured ? usualUpload(dataDir) : null]);
    const page = pageOpen();
    return {
      ...day,
      videos: { page, channel: usual?.channel.title ?? null },
      plans: await Promise.all(day.plans.map(async (plan) => {
        const { videos } = stored.find((one) => one.id === plan.id) ?? {};
        return {
          ...plan,
          videos: {
            wait: whyNoVideo({ actions: plan.actions, files: plan.files, drawn: Boolean(plan.cards && !plan.cards.changed && plan.cards.drawn), page }),
            job: brief(makingOf(plan.id)),
            at: videos?.at ?? null, changed: Boolean(videos) && videos.of !== markOf(plan.actions), missing: videos?.missing ?? [],
            made: (await Promise.all((videos?.made ?? []).map((one) => stateOf(one, uploads)))).filter(Boolean),
          },
        };
      })),
    };
  }

  async function make(id) {
    const plan = await planOf(id);
    if (going(makingOf(id))) throw new HttpError(409, 'The videos of this match are being made already.');
    jobs.add('match-video', `${plan.home} v ${plan.away}`, (onStep) => maker.make(id, onStep), id);
  }

  /** Stop what goes on for this match, and nothing else that the dashboard does. */
  async function stop(id) {
    const { videos } = await planOf(id);
    const mine = [makingOf(id), ...(videos?.made ?? []).map((one) => uploadOf(one.compilation))].filter(going);
    if (mine.length === 0) throw new HttpError(409, 'It has finished already.');
    for (const job of mine) jobs.stop(job.id);
  }

  /** The title of one of the two, or the hashtags of both. */
  async function setText(id, { which, title, hashtags } = {}) {
    const { videos } = await planOf(id);
    const change = {};
    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim()) throw new HttpError(400, 'The video needs a title.');
      if (title.trim().length > MAX_TITLE) throw new HttpError(400, `YouTube takes at most ${MAX_TITLE} characters in a title.`);
      change.title = title.trim();
    }
    if (hashtags !== undefined) {
      if (typeof hashtags !== 'string' || hashtags.length > 2000 || countHashtags(hashtags) > MAX_HASHTAGS) throw new HttpError(400, `YouTube takes at most ${MAX_HASHTAGS} hashtags.`);
      change.hashtags = hashtags.trim();
    }
    if (/[<>]/.test(Object.values(change).join(''))) throw new HttpError(400, 'YouTube does not accept < or > in a title or a description.');
    const those = (videos?.made ?? []).filter((one) => change.title === undefined || one.which === which);
    if (those.length === 0 || Object.keys(change).length === 0) throw new HttpError(404, 'No such video.');
    for (const { compilation } of those) {
      const timeline = await readTimeline(dataDir, compilation).catch((error) => { throw new HttpError(404, error.message); });
      await refreshDescription(dataDir, await saveTimeline(dataDir, { ...timeline, post: { ...timeline.post, ...change } }));
    }
  }

  /** Upload the match's videos that are not on YouTube yet, each as private. */
  async function upload(id) {
    const { videos } = await planOf(id);
    if (going(makingOf(id))) throw new HttpError(409, 'The videos are being made right now. Upload them when they are ready.');
    const usual = await usualUpload(dataDir);
    if (!usual) throw new HttpError(400, 'No channel is chosen for this. Choose it once on the Upload page of the dashboard.');
    const uploads = await readUploads(dataDir);
    const waiting = (await Promise.all((videos?.made ?? []).map((one) => stateOf(one, uploads)))).filter((one) => one && !one.upload && !going(one.sending));
    if (waiting.length === 0) throw new HttpError(409, 'There is nothing left to upload: the videos are on YouTube or on their way.');
    await youtube.startUploads(await Promise.all(waiting.map(async (one) => ({
      kind: 'compilation', name: one.id, channel: usual.channel.id, privacy: 'private', categoryId: usual.categoryId, language: usual.language,
      thumbnail: await readFile(thumbnailFile(dataDir, one.id), 'base64').catch(() => null),
    }))));
  }

  return { withVideos, make, stop, setText, upload, isMaking: (id) => going(makingOf(id)) };
}

/** What the dashboard's own page asks for, to draw it (web/src/plannedCards.js). Never on the phone: a timeline is more than names. */
export function addThumbnailRoutes(app, { dataDir, maker }) {
  app.get('/api/match-videos/undrawn', async (req, res) => res.json(await maker.undrawn()));
  app.put('/api/match-videos/:id/thumbnail', express.raw({ type: 'image/jpeg', limit: '3mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !isThumbnail(req.body)) throw new HttpError(400, 'The thumbnail must be a JPG picture.');
    await saveThumbnail(dataDir, req.params.id, req.body).catch((error) => {
      throw new HttpError(404, error.message);
    });
    res.json({ ok: true });
  });
}
