// Uploading to YouTube (src/youtube/, server/youtube.js), against a stand-in for Google.
// Nothing here reaches Google: every request goes to the function below.
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { saveTimeline } from '../src/compilation/timeline.js';
import { run, STOPPED } from '../src/run.js';
import { acceptEntry } from '../src/transfer/contents.js';
import { createGoogle, GoogleError, SCOPES } from '../src/youtube/google.js';
import { connectedChannels, readUploads, recordUpload, refreshTokenOf, saveChannel } from '../src/youtube/store.js';
import { checkDetails, isThumbnail, setThumbnail, uploadVideo, videoResource } from '../src/youtube/upload.js';

const CHANNEL = 'UCabcdefghijklmnopqrstuv';
const CLIENT = { clientId: '1234567890-abc.apps.googleusercontent.com', clientSecret: 'made-up-secret' };
const KB = 1024;
const PIECE = 256 * KB;
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);

/** Plays Google: the token address, a channel, the resumable upload and the thumbnail. */
function fakeGoogle() {
  const state = {
    calls: [], sessions: new Map(), videos: [], thumbnails: [],
    scope: SCOPES.join(' '), refreshToken: 'refresh-1', tokenError: null,
    lose: [],          // numbers of the piece answers to lose (the bytes still arrive)
    forget: false,     // answer the next piece as if the session were gone
    refuse: null,      // { status, reason } for the next request that opens a session
    refuseThumbnail: false,
    hold: false,       // keep a piece's answer back until the request is stopped
    holdAnswer: false, // the same, but the bytes have arrived
    tokens: 0,         // access tokens handed out; `ended` holds those no longer accepted
    ended: new Set(),
    deaf: 0,           // how many pieces to answer with 308 without having taken them
    late: 0,           // how many times to say 308 with every byte there, before naming the video
    location: null,    // a session address to hand out in place of the real one
    pieces: 0,
  };
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const refused = (status, reason) => json(status, { error: { code: status, message: 'GOOGLE SAYS: a secret detail', errors: [{ reason }] } });
  const videoOf = (session) => ({ id: session.videoId, status: { privacyStatus: session.resource.status.privacyStatus, publishAt: session.resource.status.publishAt } });

  state.fetch = async (address, { method = 'GET', headers = {}, body, redirect, signal } = {}) => {
    const url = new URL(address);
    state.calls.push({ method, url: url.href, headers, redirect });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(body);
      state.lastForm = Object.fromEntries(form);
      if (state.tokenError) return json(400, { error: state.tokenError, error_description: 'GOOGLE SAYS: a secret detail' });
      if (form.get('grant_type') === 'authorization_code') {
        return json(200, { access_token: 'access-0', expires_in: 3600, scope: state.scope, ...(state.refreshToken ? { refresh_token: state.refreshToken } : {}) });
      }
      state.tokens += 1;
      return json(200, { access_token: state.ended.size > 0 ? `access-${state.ended.size + 1}` : 'access-1', expires_in: 3600 });
    }
    if (state.ended.has(String(headers.Authorization ?? '').replace('Bearer ', ''))) return refused(401, 'authError');
    if (url.pathname === '/youtube/v3/channels') {
      return json(200, { items: [{ id: CHANNEL, snippet: { title: 'My  <b>Channel</b>\n', customUrl: '@mychannel' } }] });
    }
    if (url.pathname === '/youtube/v3/videoCategories') {
      return json(200, { items: [{ id: '17', snippet: { title: 'Sports', assignable: true } }, { id: '18', snippet: { title: 'Short Movies', assignable: false } }, { id: 'x', snippet: { title: 'Bad', assignable: true } }] });
    }
    if (url.pathname === '/youtube/v3/i18nLanguages') {
      return json(200, { items: [{ id: 'pt-BR', snippet: { hl: 'pt-BR', name: 'Portuguese (Brazil)' } }, { id: 'en', snippet: { hl: 'en', name: 'English' } }, { id: 'x y', snippet: { hl: 'not a code!', name: 'Bad' } }] });
    }
    if (url.pathname === '/youtube/v3/videos' && method === 'GET') {
      const known = state.videos.some((video) => video.videoId === url.searchParams.get('id'));
      return json(200, { items: known ? [{ status: { uploadStatus: 'processed', privacyStatus: 'private', publishAt: '2030-01-01T10:00:00Z' } }] : [] });
    }
    if (url.pathname === '/upload/youtube/v3/thumbnails/set') {
      if (state.refuseThumbnail) return refused(403, 'forbidden');
      state.thumbnails.push({ videoId: url.searchParams.get('videoId'), bytes: Buffer.from(body), type: headers['Content-Type'] });
      return json(200, {});
    }
    if (url.pathname === '/upload/youtube/v3/videos' && method === 'POST') {
      if (state.refuse) {
        const { status, reason, always } = state.refuse;
        if (!always) state.refuse = null;
        return refused(status, reason);
      }
      const id = `s${state.sessions.size + 1}`;
      state.sessions.set(id, { resource: JSON.parse(body), size: Number(headers['X-Upload-Content-Length']), bytes: Buffer.alloc(0), videoId: null });
      return new Response('', { status: 200, headers: { location: state.location ?? `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}` } });
    }
    if (url.pathname === '/upload/youtube/v3/videos' && method === 'PUT') {
      const session = state.sessions.get(url.searchParams.get('upload_id'));
      const range = headers['Content-Range'];
      const progress = () => new Response(null, { status: 308, headers: session.bytes.length > 0 ? { range: `bytes=0-${session.bytes.length - 1}` } : {} });
      const answer = () => {
        if (session.videoId && state.late > 0) {
          state.late -= 1;
          return progress();
        }
        return session.videoId ? json(201, videoOf(session)) : progress();
      };
      if (/^bytes \*\//.test(range)) return answer();
      if (state.deaf > 0) {
        state.deaf -= 1;
        return progress();
      }
      if (state.forget) {
        state.forget = false;
        return refused(404, 'notFound');
      }
      if (state.hold) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true }));
      }
      const [, first, last, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range).map(Number);
      // Pieces must follow one another exactly, and say the whole size truly.
      if (first !== session.bytes.length || total !== session.size || last - first + 1 !== body.length) return refused(400, 'invalidRange');
      session.bytes = Buffer.concat([session.bytes, Buffer.from(body)]);
      if (session.bytes.length === session.size) {
        session.videoId = `video${String(state.videos.length + 1).padStart(6, '0')}`;
        state.videos.push({ videoId: session.videoId, resource: session.resource, bytes: session.bytes });
      }
      state.pieces += 1;
      if (state.lose.includes(state.pieces)) throw new TypeError('fetch failed');
      if (state.holdAnswer && session.videoId) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')), { once: true }));
      }
      return answer();
    }
    return refused(404, 'notFound');
  };
  return state;
}

const DETAILS = { title: 'A title', description: 'Words', tags: ['one', 'two words'], categoryId: null, privacy: 'private', publishAt: null, madeForKids: false };
const noPause = async () => {};

let dir;
let file;
let content;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'clipper-youtube-'));
  file = path.join(dir, 'video.mp4');
  // Not a whole number of pieces, so the last one is shorter.
  content = Buffer.from(Array.from({ length: 700 * KB }, (_, i) => (i * 7 + (i >> 9)) % 251));
  await writeFile(file, content);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('what YouTube is told about a video', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');

  it('always says who can see it, and makes a video with a publish time private', () => {
    expect(videoResource(checkDetails(DETAILS, now)).status).toEqual({ privacyStatus: 'private', selfDeclaredMadeForKids: false });
    expect(videoResource(checkDetails({ ...DETAILS, privacy: 'unlisted' }, now)).status.privacyStatus).toBe('unlisted');
    const timed = checkDetails({ ...DETAILS, publishAt: '2026-12-02T18:30:00+04:00' }, now);
    expect(videoResource(timed).status).toEqual({ privacyStatus: 'private', publishAt: '2026-12-02T14:30:00.000Z', selfDeclaredMadeForKids: false });
    expect(videoResource(timed).snippet).toEqual({ title: 'A title', description: 'Words', tags: ['one', 'two words'] });
    expect(videoResource(checkDetails({ ...DETAILS, tags: [], categoryId: '17' }, now)).snippet).toEqual({ title: 'A title', description: 'Words', categoryId: '17' });
    // One language says both what the text is written in and what is spoken; none sends neither.
    expect(videoResource(checkDetails({ ...DETAILS, tags: [], language: 'en' }, now)).snippet).toEqual({ title: 'A title', description: 'Words', defaultLanguage: 'en', defaultAudioLanguage: 'en' });
    expect(videoResource(checkDetails({ ...DETAILS, tags: [], language: 'pt-BR' }, now)).snippet.defaultAudioLanguage).toBe('pt-BR');
    expect(() => checkDetails({ ...DETAILS, language: 'English, please' }, now)).toThrow(/not a language/);
  });

  it('refuses a publish time that has passed or is too near, and one on a video that is not private', () => {
    expect(() => checkDetails({ ...DETAILS, publishAt: '2026-12-01T11:00:00Z' }, now)).toThrow(/at least 5 minutes/);
    expect(() => checkDetails({ ...DETAILS, publishAt: '2026-12-01T12:04:00Z' }, now)).toThrow(/at least 5 minutes/);
    expect(() => checkDetails({ ...DETAILS, publishAt: '2026-12-01T13:00:00Z', privacy: 'public' }, now)).toThrow(/only on a private video/);
    expect(() => checkDetails({ ...DETAILS, publishAt: 'tomorrow-ish' }, now)).toThrow(/not a date/);
    expect(() => checkDetails({ ...DETAILS, publishAt: '2029-12-01T13:00:00Z' }, now)).toThrow(/two years/);
  });

  it('holds the text to YouTube\'s limits', () => {
    expect(() => checkDetails({ ...DETAILS, title: '  ' })).toThrow(/needs a title/);
    expect(() => checkDetails({ ...DETAILS, title: 'x'.repeat(101) })).toThrow(/at most 100/);
    expect(() => checkDetails({ ...DETAILS, title: 'a <b> title' })).toThrow(/< or >/);
    expect(() => checkDetails({ ...DETAILS, description: 'é'.repeat(2501) })).toThrow(/at most 5000/);
    expect(() => checkDetails({ ...DETAILS, description: 'go -> here' })).toThrow(/< or >/);
    expect(() => checkDetails({ ...DETAILS, tags: Array.from({ length: 60 }, (_, i) => `tag number ${i}`) })).toThrow(/tags are too long/);
    expect(() => checkDetails({ ...DETAILS, privacy: 'everyone' })).toThrow(/private, unlisted or public/);
    expect(() => checkDetails({ ...DETAILS, categoryId: '17; drop' })).toThrow(/categories/);
    expect(checkDetails({ ...DETAILS, title: '  A   title ' }).title).toBe('A title');
  });
});

describe('uploading a file', () => {
  const upload = (fake, more = {}) => uploadVideo({
    google: createGoogle({ ...CLIENT, fetch: fake.fetch }), token: async () => 'access-1', file, details: checkDetails(DETAILS), piece: PIECE, pause: noPause, ...more,
  });

  it('sends the file in pieces that follow one another, and never follows a redirect', async () => {
    const fake = fakeGoogle();
    const progress = [];
    const video = await upload(fake, { onProgress: (sent, size) => progress.push([sent, size]) });
    expect(video).toEqual({ videoId: 'video000001', privacy: 'private', publishAt: null });
    expect(fake.videos).toHaveLength(1);
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
    expect(fake.videos[0].resource).toEqual({ snippet: { title: 'A title', description: 'Words', tags: ['one', 'two words'] }, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } });
    const pieces = fake.calls.filter((call) => call.method === 'PUT').map((call) => call.headers['Content-Range']);
    expect(pieces).toEqual([`bytes 0-${PIECE - 1}/${content.length}`, `bytes ${PIECE}-${2 * PIECE - 1}/${content.length}`, `bytes ${2 * PIECE}-${content.length - 1}/${content.length}`]);
    expect(fake.calls.every((call) => call.redirect === 'manual' && call.headers.Authorization === 'Bearer access-1')).toBe(true);
    expect(progress).toEqual([[0, content.length], [PIECE, content.length], [2 * PIECE, content.length], [content.length, content.length]]);
  });

  it('asks how far the session got after a lost answer, and goes on from there', async () => {
    const fake = fakeGoogle();
    fake.lose = [2];
    await upload(fake);
    expect(fake.videos).toHaveLength(1);
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
    expect(fake.sessions.size).toBe(1);
    const ranges = fake.calls.filter((call) => call.method === 'PUT').map((call) => call.headers['Content-Range']);
    // The second piece arrived although its answer was lost, so it is not sent twice.
    expect(ranges).toEqual([`bytes 0-${PIECE - 1}/${content.length}`, `bytes ${PIECE}-${2 * PIECE - 1}/${content.length}`, `bytes */${content.length}`, `bytes ${2 * PIECE}-${content.length - 1}/${content.length}`]);
  });

  it('does not upload a second copy when the answer to the last piece is lost', async () => {
    const fake = fakeGoogle();
    fake.lose = [3];
    const video = await upload(fake);
    expect(video.videoId).toBe('video000001');
    expect(fake.videos).toHaveLength(1);
    expect(fake.sessions.size).toBe(1);
  });

  it('starts again from the first byte only when Google no longer knows the session, and only once', async () => {
    const fake = fakeGoogle();
    fake.forget = true;
    await upload(fake);
    expect(fake.sessions.size).toBe(2);
    expect(fake.videos).toHaveLength(1);
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
  });

  it('goes on in the same session when the sign-in for an hour ends early', async () => {
    const fake = fakeGoogle();
    const asked = [];
    let access = 'access-1';
    const token = async (refused) => {
      asked.push(refused);
      if (refused === access) access = 'access-2';
      return access;
    };
    // Ends after the first piece.
    await upload(fake, { token, onProgress: (sent) => sent === PIECE && fake.ended.add('access-1') });
    expect(fake.videos).toHaveLength(1);
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
    expect(fake.sessions.size).toBe(1);
    expect(asked.filter(Boolean)).toEqual(['access-1']);
    // A channel Google no longer accepts at all still fails, after one new token.
    fake.ended.add('access-2');
    await expect(upload(fake, { token: async (refused) => (refused ? 'access-2' : 'access-1') })).rejects.toThrow(/Connect the channel again/);
  });

  it('gives up on a session that takes pieces and never gets further', async () => {
    const fake = fakeGoogle();
    fake.deaf = 3;
    await upload(fake);
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
    // For good: it used to send the same piece again without end.
    const stuck = fakeGoogle();
    stuck.deaf = 1000;
    await expect(upload(stuck)).rejects.toThrow(/kept breaking/);
    expect(stuck.calls.filter((call) => call.method === 'PUT').length).toBeLessThan(20);
  });

  it('asks again when every byte is there and the video is not named yet, and sends no piece past the end', async () => {
    const fake = fakeGoogle();
    fake.late = 2;
    expect((await upload(fake)).videoId).toBe('video000001');
    const ranges = fake.calls.filter((call) => call.method === 'PUT').map((call) => call.headers['Content-Range']);
    expect(ranges.slice(-3)).toEqual([`bytes ${2 * PIECE}-${content.length - 1}/${content.length}`, `bytes */${content.length}`, `bytes */${content.length}`]);
    expect(fake.videos).toHaveLength(1);
  });

  it('says a stopped upload may stand when the whole file had been sent', async () => {
    const fake = fakeGoogle();
    fake.holdAnswer = true;
    const stopper = new AbortController();
    const running = upload(fake, { signal: stopper.signal, onProgress: (sent) => sent === 2 * PIECE && setTimeout(() => stopper.abort(), 50) });
    await expect(running).rejects.toMatchObject({ message: STOPPED, mayStand: true });
    fake.holdAnswer = false;
    fake.hold = true;
    const early = new AbortController();
    setTimeout(() => early.abort(), 30);
    await expect(upload(fake, { signal: early.signal })).rejects.toMatchObject({ message: STOPPED, mayStand: false });
  });

  it('gives up when the connection keeps breaking, without opening another session', async () => {
    const fake = fakeGoogle();
    const real = fake.fetch;
    fake.fetch = async (address, options) => {
      if (options.method === 'PUT') {
        fake.calls.push({ method: 'PUT' });
        throw new TypeError('fetch failed');
      }
      return real(address, options);
    };
    await expect(upload(fake)).rejects.toThrow(/kept breaking/);
    expect(fake.sessions.size).toBe(1);
    expect(fake.videos).toHaveLength(0);
  });

  it('says what went wrong in its own words, never in Google\'s', async () => {
    const fake = fakeGoogle();
    fake.refuse = { status: 403, reason: 'quotaExceeded' };
    const error = await upload(fake).catch((e) => e);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error.message).toMatch(/allowance of the YouTube API/);
    fake.refuse = { status: 400, reason: 'somethingNew' };
    const other = await upload(fake).catch((e) => e);
    expect(other.message).toBe('YouTube refused the request (400, somethingNew).');
    fake.refuse = { status: 401, reason: '', always: true }; // once is asked again, with a new token
    expect((await upload(fake).catch((e) => e)).message).toMatch(/Connect the channel again/);
    for (const e of [error, other]) expect(e.message).not.toMatch(/GOOGLE SAYS|secret/);
  });

  it('sends the sign-in only to Google\'s upload address', async () => {
    for (const location of ['https://evil.example/upload/youtube/v3/videos?upload_id=s1', 'http://www.googleapis.com/upload/youtube/v3/videos?upload_id=s1', 'https://www.googleapis.com/drive/v3/files', 'not an address']) {
      const fake = fakeGoogle();
      fake.location = location;
      await expect(upload(fake)).rejects.toThrow(location === 'not an address' ? /gave no address/ : /not its own upload address/);
      expect(fake.calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    }
    const google = createGoogle({ ...CLIENT, fetch: async () => new Response('{}') });
    await expect(google.ask('https://evil.example/x')).rejects.toThrow(/not an address of Google/);
    await expect(google.ask('https://user@www.googleapis.com/x')).rejects.toThrow(/not an address of Google/);
    await expect(google.ask('http://www.googleapis.com/x')).rejects.toThrow(/not an address of Google/);
  });

  it('stops when told to, in the middle of a piece', async () => {
    const fake = fakeGoogle();
    fake.hold = true;
    const stopper = new AbortController();
    const running = upload(fake, { signal: stopper.signal });
    setTimeout(() => stopper.abort(), 30);
    await expect(running).rejects.toThrow(STOPPED);
    expect(fake.videos).toHaveLength(0);
  });

  it('takes only a small JPG as a thumbnail', async () => {
    const fake = fakeGoogle();
    const google = createGoogle({ ...CLIENT, fetch: fake.fetch });
    expect(isThumbnail(JPG)).toBe(true);
    expect(isThumbnail(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'.repeat(10)))).toBe(false);
    expect(isThumbnail(Buffer.concat([JPG, Buffer.alloc(1_500_000)]))).toBe(false);
    await setThumbnail({ google, token: async () => 'access-1', videoId: 'video000001', image: JPG });
    expect(fake.thumbnails).toEqual([{ videoId: 'video000001', bytes: JPG, type: 'image/jpeg' }]);
    await expect(setThumbnail({ google, token: async () => 'access-1', videoId: '../x', image: JPG })).rejects.toThrow(/not a thumbnail/);
    fake.refuseThumbnail = true;
    await expect(setThumbnail({ google, token: async () => 'access-1', videoId: 'video000001', image: JPG })).rejects.toThrow('YouTube does not allow this for the channel.');
  });
});

describe('signing a channel in', () => {
  it('asks for uploading and reading only, with a refresh token every time', () => {
    const address = new URL(createGoogle(CLIENT).signInAddress({ redirect: 'http://127.0.0.1:4517/api/youtube/callback', state: 'st', challenge: 'ch' }));
    expect(address.origin + address.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(address.searchParams)).toEqual({
      client_id: CLIENT.clientId, redirect_uri: 'http://127.0.0.1:4517/api/youtube/callback', response_type: 'code',
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline', prompt: 'consent select_account', state: 'st', code_challenge: 'ch', code_challenge_method: 'S256',
    });
    // The secret is never in an address the browser opens.
    expect(address.href).not.toContain(CLIENT.clientSecret);
  });

  it('is not set up without a client id and secret of the right shape', () => {
    expect(createGoogle().configured).toBe(false);
    expect(createGoogle({ clientId: 'something', clientSecret: 'made-up-secret' }).configured).toBe(false);
    expect(createGoogle({ clientId: CLIENT.clientId, clientSecret: '' }).configured).toBe(false);
    expect(createGoogle(CLIENT).configured).toBe(true);
  });

  it('refuses a sign-in without the upload permission or without a refresh token', async () => {
    const fake = fakeGoogle();
    const google = createGoogle({ ...CLIENT, fetch: fake.fetch });
    const ask = () => google.exchange({ code: 'c', redirect: 'http://127.0.0.1:1/api/youtube/callback', verifier: 'v' });
    expect(await ask()).toMatchObject({ refreshToken: 'refresh-1', accessToken: 'access-0' });
    expect(fake.lastForm).toMatchObject({ code: 'c', code_verifier: 'v', grant_type: 'authorization_code', client_secret: CLIENT.clientSecret });
    fake.scope = SCOPES[1];
    await expect(ask()).rejects.toThrow(/leave every box ticked/);
    fake.scope = SCOPES.join(' ');
    // An answer that does not say what was allowed is taken; the upload itself would tell.
    fake.scope = '';
    expect(await ask()).toMatchObject({ refreshToken: 'refresh-1' });
    fake.scope = SCOPES.join(' ');
    fake.refreshToken = null;
    await expect(ask()).rejects.toThrow(/no refresh token/);
    fake.tokenError = 'invalid_grant';
    const error = await google.refresh('refresh-1').catch((e) => e);
    expect(error.message).toMatch(/Connect the channel again/);
    expect(error.message).not.toMatch(/GOOGLE SAYS/);
  });

  it('reads a channel\'s name as one plain line, and only the categories a video can have', async () => {
    const google = createGoogle({ ...CLIENT, fetch: fakeGoogle().fetch });
    expect(await google.myChannel('access-1')).toEqual({ id: CHANNEL, title: 'My b Channel /b', handle: '@mychannel' });
    expect(await google.categories('access-1')).toEqual([{ id: '17', title: 'Sports' }]);
    expect(await google.languages('access-1')).toEqual([{ id: 'en', name: 'English' }, { id: 'pt-BR', name: 'Portuguese (Brazil)' }]);
  });
});

describe('what is kept on this machine', () => {
  it('keeps the sign-ins in a file only the owner can read, and never hands a token to the page', async () => {
    const dataDir = path.join(dir, 'kept');
    const shown = await saveChannel(dataDir, { id: CHANNEL, title: 'My Channel', handle: '@mychannel', refreshToken: 'refresh-1' });
    expect(shown).not.toHaveProperty('refreshToken');
    expect((await stat(path.join(dataDir, 'youtube-channels.json'))).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await connectedChannels(dataDir))).not.toContain('refresh-1');
    expect(await refreshTokenOf(dataDir, CHANNEL)).toBe('refresh-1');
    // Connecting the same channel again replaces its token and does not list it twice.
    await saveChannel(dataDir, { id: CHANNEL, title: 'My Channel', handle: '', refreshToken: 'refresh-2' });
    expect(await connectedChannels(dataDir)).toHaveLength(1);
    expect(await refreshTokenOf(dataDir, CHANNEL)).toBe('refresh-2');
  });

  it('never lets the sign-ins or the record travel with the owner\'s data', () => {
    expect(acceptEntry('data/youtube-channels.json')).toBe(false);
    expect(acceptEntry('data/youtube-uploads.json')).toBe(false);
  });

  it('keeps one line for each uploaded video, newest first', async () => {
    const dataDir = path.join(dir, 'record');
    const entry = { kind: 'clip', name: 'a-clip', version: 1, channelId: CHANNEL, channelTitle: 'My Channel', videoId: 'video000001', title: 'T', privacy: 'private', publishAt: null, uploadedAt: '2026-12-01T12:00:00.000Z', thumbnail: 'none' };
    await recordUpload(dataDir, entry);
    await recordUpload(dataDir, { ...entry, videoId: 'video000002', name: 'b-clip' });
    await recordUpload(dataDir, { ...entry, thumbnail: 'set' });
    expect((await readUploads(dataDir)).map((upload) => [upload.videoId, upload.thumbnail])).toEqual([['video000001', 'set'], ['video000002', 'none']]);
  });
});

describe('the upload routes', () => {
  let server;
  let base;
  let jobs;
  let fake;
  let dataDir;
  let outDir;

  const api = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(base + pathname, {
      method, redirect: 'manual',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      // a page, not JSON
    }
    return { status: response.status, data, headers: response.headers };
  };
  const finished = async (started) => {
    expect(started.status).toBe(202);
    await jobs.idle();
    return (await api(`/api/jobs/${started.data.id}`)).data;
  };
  /** Start a sign-in and come back from Google with a code, as the browser would. */
  const connect = async () => {
    const start = await api('/api/youtube/connect');
    expect(start.status).toBe(302);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    return api(`/api/youtube/callback?state=${state}&code=the-code`);
  };

  beforeAll(async () => {
    const root = path.join(dir, 'app');
    dataDir = path.join(root, 'data');
    outDir = path.join(root, 'out');
    for (const name of ['in', 'out', 'briefs', 'parts', 'data']) await mkdir(path.join(root, name), { recursive: true });
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '1', '-pix_fmt', 'yuv420p', path.join(root, 'in', 'game.mp4')]);
    // A compilation that has been generated: its video, and the description written with it.
    await saveTimeline(dataDir, { id: 'derby', name: 'The derby', preset: 'landscape', items: [], post: { title: 'Fans react to the derby', tags: 'derby, fan reactions' } });
    await writeFile(path.join(dataDir, 'compilations', 'derby', 'final.mp4'), content);
    await writeFile(path.join(dataDir, 'compilations', 'derby', 'description.txt'), '0:00 Kick-off\n\n#derby\n');
    await saveTimeline(dataDir, { id: 'not-made', name: 'Not made', preset: 'landscape', items: [] });

    fake = fakeGoogle();
    const built = createApp({
      inDir: path.join(root, 'in'), outDir, briefsDir: path.join(root, 'briefs'), partsDir: path.join(root, 'parts'), dataDir, toolVersion: 'test',
      youtube: { ...CLIENT, fetch: (...args) => fake.fetch(...args), pause: noPause },
    });
    jobs = built.jobs;
    server = built.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 60_000);

  afterAll(async () => {
    await jobs.idle();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    Object.assign(fake, { lose: [], forget: false, refuse: null, refuseThumbnail: false, hold: false, location: null, tokenError: null });
  });

  it('says it is not set up when .env has no client', async () => {
    const bare = createApp({ inDir: outDir, outDir, briefsDir: outDir, partsDir: outDir, dataDir: path.join(dir, 'bare'), toolVersion: 'test' });
    const listening = bare.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => listening.once('listening', resolve));
    const at = `http://127.0.0.1:${listening.address().port}`;
    expect(await (await fetch(`${at}/api/youtube`)).json()).toEqual({ configured: false, redirect: `${at}/api/youtube/callback`, channels: [], uploads: [] });
    expect((await fetch(`${at}/api/youtube/connect`, { redirect: 'manual' })).status).toBe(400);
    expect((await fetch(`${at}/api/youtube/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(400);
    await new Promise((resolve) => listening.close(resolve));
  });

  it('connects a channel only through a sign-in it started itself, once', async () => {
    expect((await api('/api/youtube')).data).toMatchObject({ configured: true, redirect: `${base}/api/youtube/callback`, channels: [] });
    // An answer nobody asked for, as another web page could send.
    const forged = await api('/api/youtube/callback?state=made-up&code=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    expect(forged.status).toBe(400);
    expect(forged.data).not.toContain('script');
    expect((await api('/api/youtube')).data.channels).toEqual([]);

    const start = await api('/api/youtube/connect');
    const address = new URL(start.headers.get('location'));
    expect(address.hostname).toBe('accounts.google.com');
    expect(address.searchParams.get('redirect_uri')).toBe(`${base}/api/youtube/callback`);
    const state = address.searchParams.get('state');
    // Refused on Google's page: no code comes back, and the sign-in cannot be used again.
    expect((await api(`/api/youtube/callback?state=${state}&error=access_denied`)).status).toBe(400);
    expect((await api(`/api/youtube/callback?state=${state}&code=the-code`)).status).toBe(400);

    const done = await connect();
    expect(done.status).toBe(200);
    expect(done.data).toContain('Connected');
    expect(done.data).not.toContain('the-code');
    expect(fake.lastForm).toMatchObject({ code: 'the-code', redirect_uri: `${base}/api/youtube/callback` });
    const { channels } = (await api('/api/youtube')).data;
    expect(channels).toMatchObject([{ id: CHANNEL, title: 'My b Channel /b', handle: '@mychannel' }]);
    expect(JSON.stringify(channels)).not.toContain('refresh');
    expect((await stat(path.join(dataDir, 'youtube-channels.json'))).mode & 0o777).toBe(0o600);
    expect((await api(`/api/youtube/categories?channel=${CHANNEL}`)).data).toEqual([{ id: '17', title: 'Sports' }]);
    expect((await api(`/api/youtube/languages?channel=${CHANNEL}`)).data).toEqual([{ id: 'en', name: 'English' }, { id: 'pt-BR', name: 'Portuguese (Brazil)' }]);
  });

  it('uploads a generated compilation with its title, description, tags and thumbnail', async () => {
    const body = { kind: 'compilation', name: 'derby', channel: CHANNEL, categoryId: '17', thumbnail: JPG.toString('base64') };
    const job = await finished(await api('/api/youtube/upload', { method: 'POST', body }));
    expect(job).toMatchObject({ kind: 'upload', label: 'The derby', status: 'done', result: { videoId: 'video000001', privacy: 'private', publishAt: null, thumbnail: 'set', thumbnailError: null } });
    expect(fake.videos[0].bytes.equals(content)).toBe(true);
    expect(fake.videos[0].resource).toEqual({
      snippet: { title: 'Fans react to the derby', description: '0:00 Kick-off\n\n#derby', tags: ['derby', 'fan reactions'], categoryId: '17' },
      status: { privacyStatus: 'private', selfDeclaredMadeForKids: false },
    });
    expect(fake.thumbnails).toMatchObject([{ videoId: 'video000001', type: 'image/jpeg' }]);
    expect((await api('/api/youtube')).data.uploads).toMatchObject([{ kind: 'compilation', name: 'derby', channelId: CHANNEL, videoId: 'video000001', title: 'Fans react to the derby', thumbnail: 'set' }]);

    // The same file to the same channel again is refused, unless that is asked for.
    const twice = await api('/api/youtube/upload', { method: 'POST', body });
    expect(twice.status).toBe(409);
    expect(twice.data.error).toMatch(/already uploaded/);
    expect(fake.videos).toHaveLength(1);
    expect((await finished(await api('/api/youtube/upload', { method: 'POST', body: { ...body, again: true, thumbnail: null } }))).status).toBe('done');
    expect(fake.videos).toHaveLength(2);
    expect((await api('/api/youtube/uploads/video000001/check', { method: 'POST' })).data).toEqual({ upload: 'processed', rejected: null, failed: null, privacy: 'private', publishAt: '2030-01-01T10:00:00Z' });
    expect((await api('/api/youtube/uploads/video999999/check', { method: 'POST' })).status).toBe(404);

    // An upload can be taken off the list on this computer; nothing is sent to Google for it.
    const asked = fake.calls.length;
    const before = (await api('/api/youtube')).data.uploads.map((upload) => upload.videoId);
    expect(before).toContain('video000001');
    const removed = await api('/api/youtube/uploads/video000001', { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(removed.data.uploads.map((upload) => upload.videoId)).toEqual(before.filter((id) => id !== 'video000001'));
    expect((await api('/api/youtube')).data.uploads.map((upload) => upload.videoId)).not.toContain('video000001');
    expect(fake.calls).toHaveLength(asked);
    expect((await api('/api/youtube/uploads/video000001', { method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/youtube/uploads/not-an-id!', { method: 'DELETE' })).status).toBe(404);
  });

  it('uploads a compilation with a title and description changed on the page, and leaves the compilation as it was', async () => {
    const job = await finished(await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true, title: 'A title for this channel', description: 'Other words' } }));
    expect(job.result).toMatchObject({ title: 'A title for this channel' });
    expect(fake.videos.at(-1).resource.snippet).toEqual({ title: 'A title for this channel', description: 'Other words', tags: ['derby', 'fan reactions'] });
    expect((await api('/api/compilations/derby')).data).toMatchObject({ post: { title: 'Fans react to the derby' }, description: '0:00 Kick-off\n\n#derby\n' });
    // A changed text is held to YouTube's limits like any other.
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true, title: '' } })).data.error).toMatch(/needs a title/);
  });

  it('keeps the video when YouTube refuses the thumbnail, and says so apart', async () => {
    fake.refuseThumbnail = true;
    const job = await finished(await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true, thumbnail: JPG.toString('base64') } }));
    expect(job).toMatchObject({ status: 'done', result: { thumbnail: 'refused', thumbnailError: 'YouTube does not allow this for the channel.' } });
    expect((await api('/api/youtube')).data.uploads[0]).toMatchObject({ videoId: job.result.videoId, thumbnail: 'refused' });
  });

  it('refuses what cannot be uploaded before anything is sent', async () => {
    const sent = fake.calls.length;
    const post = (body) => api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true, ...body } });
    expect((await post({ publishAt: '2020-01-01T10:00:00Z' })).data.error).toMatch(/at least 5 minutes/);
    expect((await post({ publishAt: new Date(Date.now() + 3600_000).toISOString(), privacy: 'public' })).data.error).toMatch(/only on a private video/);
    expect((await post({ name: 'not-made' })).status).toBe(404);
    expect((await post({ name: '../../etc' })).status).toBe(404);
    expect((await post({ channel: 'UCzzzzzzzzzzzzzzzzzzzzzz' })).status).toBe(404);
    expect((await post({ thumbnail: Buffer.from('not a picture at all, but long enough to be looked at as one, which it is not, by any means, at all, truly').toString('base64') })).status).toBe(400);
    expect((await post({ path: '/etc/passwd' })).status).toBe(400);
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'clip', name: 'no-such-clip', channel: CHANNEL } })).status).toBe(404);
    expect(fake.calls.length).toBe(sent);
  });

  it('sets a publish time on a private video', async () => {
    const publishAt = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();
    const job = await finished(await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true, publishAt } }));
    expect(job.result).toMatchObject({ privacy: 'private', publishAt });
    expect(fake.videos.at(-1).resource.status).toEqual({ privacyStatus: 'private', publishAt, selfDeclaredMadeForKids: false });
  });

  it('uploads a clip with the text of its post.txt, as it is on disk when the upload starts', async () => {
    const cut = await api('/api/cut', { method: 'POST', body: { video: 'game.mp4', start: 0, end: 1, captions: false, title: 'First title', description: 'About the clip' } });
    expect(cut.status).toBe(202);
    await jobs.idle();
    const { clip } = (await api(`/api/jobs/${cut.data.id}`)).data.result;
    // The owner edits post.txt by hand; what is typed in the request does not replace it.
    await writeFile(path.join(outDir, clip, 'post.txt'), 'The real title\n\nAbout the clip\n\n#ad #football\n');
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'clip', name: clip, channel: CHANNEL, language: 'en; x' } })).status).toBe(400);
    const job = await finished(await api('/api/youtube/upload', { method: 'POST', body: { kind: 'clip', name: clip, channel: CHANNEL, privacy: 'unlisted', language: 'en', title: 'Typed in the request' } }));
    expect(job).toMatchObject({ status: 'done', label: clip, result: { privacy: 'unlisted', thumbnail: 'none' } });
    const sent = fake.videos.at(-1);
    expect(sent.resource).toEqual({ snippet: { title: 'The real title', description: 'About the clip\n\n#ad #football', defaultLanguage: 'en', defaultAudioLanguage: 'en' }, status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false } });
    expect(sent.bytes.equals(await readFile(path.join(outDir, clip, 'clip.mp4')))).toBe(true);
    // A thumbnail is only for a compilation.
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'clip', name: clip, channel: CHANNEL, again: true, thumbnail: JPG.toString('base64') } })).status).toBe(400);
  }, 60_000);

  it('stops an upload from the job list, and writes nothing down for it', async () => {
    const before = (await api('/api/youtube')).data.uploads.length;
    const videos = fake.videos.length;
    fake.hold = true;
    const started = await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true } });
    // The same video cannot be queued twice while it is on its way.
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true } })).status).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await api(`/api/jobs/${started.data.id}/stop`, { method: 'POST' })).status).toBe(200);
    await jobs.idle();
    expect((await api(`/api/jobs/${started.data.id}`)).data).toMatchObject({ status: 'stopped', error: STOPPED });
    expect((await api(`/api/jobs/${started.data.id}`)).data.note).toMatch(/may be on the channel/);
    expect(fake.videos.length).toBe(videos);
    expect((await api('/api/youtube')).data.uploads.length).toBe(before);
  });

  it('says to connect again when Google no longer accepts a channel\'s sign-in', async () => {
    // A new server has no access token in memory, so it must ask Google for one.
    const again = createApp({ inDir: outDir, outDir, briefsDir: outDir, partsDir: outDir, dataDir, toolVersion: 'test', youtube: { ...CLIENT, fetch: (...args) => fake.fetch(...args), pause: noPause } });
    const listening = again.app.listen(0, '127.0.0.1');
    await new Promise((resolve) => listening.once('listening', resolve));
    fake.tokenError = 'invalid_grant';
    const started = await (await fetch(`http://127.0.0.1:${listening.address().port}/api/youtube/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'compilation', name: 'derby', channel: CHANNEL, again: true }) })).json();
    await again.jobs.idle();
    expect(again.jobs.get(started.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/Connect the channel again/) });
    await new Promise((resolve) => listening.close(resolve));
  });

  it('forgets a channel on this machine without asking Google to withdraw anything', async () => {
    const asked = fake.calls.length;
    expect((await api('/api/youtube/channels/not-a-channel', { method: 'DELETE' })).status).toBe(404);
    expect((await api(`/api/youtube/channels/${CHANNEL}`, { method: 'DELETE' })).data).toEqual({ ok: true, channels: [] });
    expect(fake.calls.length).toBe(asked);
    expect(await refreshTokenOf(dataDir, CHANNEL)).toBe(null);
    expect((await api('/api/youtube/upload', { method: 'POST', body: { kind: 'compilation', name: 'derby', channel: CHANNEL, again: true } })).status).toBe(404);
    // What was uploaded stays written down.
    expect((await api('/api/youtube')).data.uploads.length).toBeGreaterThan(0);
  });
});
