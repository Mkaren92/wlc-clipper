// What is kept on this machine for uploads to YouTube: the channels the owner connected,
// and a record of what was uploaded where.
//
// data/youtube-channels.json holds each channel's refresh token, which is a password: with
// it (and the client secret) videos can be uploaded to that channel. So the file is kept at
// mode 600, never leaves this machine (sync's acceptEntry refuses it, and a test checks), and
// nothing here hands a token to anything but the code that asks Google.
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CHANNEL_ID, LANGUAGE, VIDEO_ID } from './google.js';

const CHANNELS_FILE = 'youtube-channels.json';
const UPLOADS_FILE = 'youtube-uploads.json';
const USUAL_FILE = 'youtube-usual.json';
/** How many uploads the record keeps, newest first. */
const KEEP_UPLOADS = 300;

const channelSchema = z.strictObject({
  id: z.string().regex(CHANNEL_ID),
  title: z.string().min(1).max(80),
  handle: z.string().max(40).default(''),
  refreshToken: z.string().min(1).max(4000),
  connectedAt: z.string().max(40),
});
const channelsSchema = z.strictObject({ channels: z.array(channelSchema).max(50) });

const uploadSchema = z.strictObject({
  kind: z.enum(['clip', 'compilation']),
  name: z.string().min(1).max(200),
  // A number that changes when the file is made again, so a new render is not "already uploaded".
  version: z.number(),
  channelId: z.string().regex(CHANNEL_ID),
  channelTitle: z.string().max(80),
  videoId: z.string().regex(VIDEO_ID),
  title: z.string().max(100),
  privacy: z.enum(['private', 'unlisted', 'public']),
  publishAt: z.string().max(40).nullable(),
  uploadedAt: z.string().max(40),
  thumbnail: z.enum(['none', 'set', 'refused']).default('none'),
});

// What was chosen last on the Upload page. The phone has no such choice, so what is uploaded from
// there goes by it. No password in it, and it stays on this machine with the channels it names.
const usualSchema = z.strictObject({
  channel: z.string().regex(CHANNEL_ID),
  categoryId: z.string().regex(/^\d{1,3}$/).nullable().default(null),
  language: z.string().regex(LANGUAGE).nullable().default(null),
});

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${path.basename(file)} could not be read.`);
  }
}

/** Write a file whole or not at all, readable by the owner only. */
async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.writing`;
  await writeFile(partial, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await chmod(partial, 0o600);
  await rename(partial, file);
}

async function readChannels(dataDir) {
  const data = await readJson(path.join(dataDir, CHANNELS_FILE));
  if (data === null) return [];
  const parsed = channelsSchema.safeParse(data);
  // Never say what the file holds: it is tokens.
  if (!parsed.success) throw new Error(`data/${CHANNELS_FILE} is not in the shape the tool wrote it in. Move it away and connect the channels again.`);
  return parsed.data.channels;
}

/**
 * The connected channels, without their tokens: this is what the page gets.
 *
 * @returns {Promise<{ id: string, title: string, handle: string, connectedAt: string }[]>}
 */
export async function connectedChannels(dataDir) {
  return (await readChannels(dataDir)).map(({ refreshToken: _refreshToken, ...channel }) => channel);
}

/** A channel's refresh token, for asking Google; null when the channel is not connected. */
export async function refreshTokenOf(dataDir, channelId) {
  return (await readChannels(dataDir)).find((channel) => channel.id === channelId)?.refreshToken ?? null;
}

/** Keep a channel that was just connected. Connecting one again replaces its token. */
export async function saveChannel(dataDir, { id, title, handle, refreshToken }) {
  const channel = channelSchema.parse({ id, title, handle, refreshToken, connectedAt: new Date().toISOString() });
  const others = (await readChannels(dataDir)).filter((known) => known.id !== id);
  await writeJson(path.join(dataDir, CHANNELS_FILE), { channels: [...others, channel] });
  const { refreshToken: _refreshToken, ...shown } = channel;
  return shown;
}

/** Forget a channel on this machine. Returns whether it was connected. */
export async function forgetChannel(dataDir, channelId) {
  const channels = await readChannels(dataDir);
  const kept = channels.filter((channel) => channel.id !== channelId);
  if (kept.length === channels.length) return false;
  await writeJson(path.join(dataDir, CHANNELS_FILE), { channels: kept });
  return true;
}

/**
 * What was uploaded from this machine, newest first. A record that cannot be read is an
 * empty one: it only serves to show links and to warn before the same file goes up twice.
 *
 * @returns {Promise<z.infer<typeof uploadSchema>[]>}
 */
export async function readUploads(dataDir) {
  const data = await readJson(path.join(dataDir, UPLOADS_FILE)).catch(() => null);
  if (!Array.isArray(data)) return [];
  return data.map((entry) => uploadSchema.safeParse(entry)).filter((parsed) => parsed.success).map((parsed) => parsed.data);
}

/** Write an upload down, or change the one already written for that video (its thumbnail's outcome). */
export async function recordUpload(dataDir, entry) {
  const upload = uploadSchema.parse(entry);
  const others = (await readUploads(dataDir)).filter((known) => known.videoId !== upload.videoId);
  await writeJson(path.join(dataDir, UPLOADS_FILE), [upload, ...others].slice(0, KEEP_UPLOADS));
  return upload;
}

/**
 * Take one upload off the record on this machine (asked for on 2026-12-13). The video stays on
 * YouTube; only this list forgets it, and with it the warning before that file goes up again.
 * Returns whether it was there.
 */
export async function forgetUpload(dataDir, videoId) {
  const uploads = await readUploads(dataDir);
  const kept = uploads.filter((upload) => upload.videoId !== videoId);
  if (kept.length === uploads.length) return false;
  await writeJson(path.join(dataDir, UPLOADS_FILE), kept);
  return true;
}

/**
 * Where a video sent from the phone goes: the channel, category and language chosen last on the Upload
 * page. With none chosen, the one channel there is, and English, which that page starts with too.
 *
 * @returns {Promise<{ channel: { id: string, title: string }, categoryId: string | null, language: string | null } | null>}
 */
export async function usualUpload(dataDir) {
  const channels = await connectedChannels(dataDir);
  const read = usualSchema.safeParse(await readJson(path.join(dataDir, USUAL_FILE)).catch(() => null));
  const chosen = read.success && channels.find((channel) => channel.id === read.data.channel);
  if (chosen) return { ...read.data, channel: chosen };
  return channels.length === 1 ? { channel: channels[0], categoryId: null, language: 'en' } : null;
}

export async function saveUsualUpload(dataDir, usual) {
  const read = usualSchema.safeParse(usual);
  if (!read.success) throw new Error('That is not a channel, a category and a language.');
  await writeJson(path.join(dataDir, USUAL_FILE), read.data);
}
