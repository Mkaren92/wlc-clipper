// Talking to Google, for uploading the owner's own videos to the owner's own YouTube channels.
//
// This is the one place that sends a request to Google. It uses Google's official ways: the
// OAuth sign-in for a channel, and the YouTube Data API. It is not the downloader's sign-in
// (data/youtube-cookies.txt), and it never uses that file.
//
// Three things are secrets here and are never written to a log, a message or the page: the
// client secret (from .env), a channel's refresh token (kept by store.js) and the short-lived
// access token made from it. Google's own error text is never passed on either: a failure is
// turned into a message written here, from the short reason word Google gives.
import { createHash, randomBytes } from 'node:crypto';
import { STOPPED } from '../run.js';

/**
 * What a channel is asked to allow: uploading videos (and setting a thumbnail), and reading
 * the channel's own name and a video's state. Never the full `youtube` scope, which can delete.
 */
export const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

const SIGN_IN = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
export const API = 'https://www.googleapis.com/youtube/v3';
export const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
// The only hosts a request is ever sent to. The sign-in page is opened by the browser, not here.
const HOSTS = new Set(['oauth2.googleapis.com', 'www.googleapis.com']);

/** A channel's id, as YouTube writes it. */
export const CHANNEL_ID = /^UC[\w-]{22}$/;
/** A language as YouTube names it: "en", "pt-BR", "zh-Hans-CN". */
export const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
/** A video's id. */
export const VIDEO_ID = /^[\w-]{11}$/;
const CLIENT_ID = /^[\w.-]{10,200}\.apps\.googleusercontent\.com$/;

const MESSAGES = {
  network: 'Google could not be reached. Check the internet connection and try again.',
  invalid_grant: 'Google no longer accepts this channel\'s sign-in. Connect the channel again on the Upload page.',
  invalid_client: 'Google does not accept the client id and secret in .env. Compare them with the ones on the Google Cloud page.',
  unauthorized_client: 'Google does not accept the client id and secret in .env. Compare them with the ones on the Google Cloud page.',
  authError: 'Google no longer accepts this channel\'s sign-in. Connect the channel again on the Upload page.',
  accessNotConfigured: 'The "YouTube Data API v3" is not switched on in your Google Cloud project. Switch it on there and try again.',
  quotaExceeded: 'Today\'s allowance of the YouTube API for your Google project is used up. It starts again at midnight, Pacific time.',
  dailyLimitExceeded: 'Today\'s allowance of the YouTube API for your Google project is used up. It starts again at midnight, Pacific time.',
  rateLimitExceeded: 'YouTube is being asked too fast. Wait a minute and try again.',
  userRateLimitExceeded: 'YouTube is being asked too fast. Wait a minute and try again.',
  uploadLimitExceeded: 'This channel has uploaded as many videos as YouTube allows for now. Try again in a day.',
  uploadRateLimitExceeded: 'Too many pictures were sent to this channel in a short time. Try again later.',
  youtubeSignupRequired: 'This Google account has no YouTube channel.',
  forbidden: 'YouTube does not allow this for the channel.',
  insufficientPermissions: 'The channel did not allow uploading. Connect it again and leave every box ticked on Google\'s page.',
  invalidTitle: 'YouTube does not accept this title.',
  invalidDescription: 'YouTube does not accept this description.',
  invalidTags: 'YouTube does not accept these tags.',
  invalidCategoryId: 'YouTube does not accept this category.',
  invalidLanguage: 'YouTube does not accept this language. Choose "Not set" and upload again.',
  defaultLanguageNotSet: 'YouTube does not accept this language. Choose "Not set" and upload again.',
  invalidPublishAt: 'YouTube does not accept this publish time.',
  invalidVideoMetadata: 'YouTube does not accept the video\'s title, description or settings.',
  invalidImage: 'YouTube does not accept this picture as a thumbnail.',
  videoNotFound: 'YouTube does not know this video. It may have been deleted there.',
  // Answers that came, but not in the shape the tool expects. Each has its own words, so a report says which.
  noRefreshToken: 'Google signed the channel in but gave no lasting sign-in (no refresh token), so it is not connected. Take the app away under "Third-party access" in your Google account and connect again.',
  noAccessToken: 'Google answered the sign-in without an access token.',
  unreadable: 'Google\'s answer could not be read (it was not JSON).',
  noSession: 'YouTube accepted the upload\'s start but gave no address to send the file to.',
  strangeSession: 'YouTube gave an address to send the file to that is not its own upload address, so nothing was sent there.',
};

/** A failure answered by Google, or on the way to it, in our own words. */
export class GoogleError extends Error {
  /**
   * @param {number} status  the HTTP status, 0 when there was no answer
   * @param {string} reason  Google's short reason word, '' when it gave none
   */
  constructor(status, reason) {
    super(MESSAGES[reason] ?? (status === 401
      ? MESSAGES.authError
      : `YouTube refused the request (${[status || 'no answer', reason].filter(Boolean).join(', ')}).`));
    // Not named `status`: the server reads that off an error as the answer's own status.
    this.httpStatus = status;
    this.reason = reason;
  }
}

/** The short reason word in a failed answer. Only a plain word is kept; the rest of the answer is dropped. */
async function reasonOf(response) {
  try {
    const body = await response.json();
    const reason = typeof body?.error === 'string' ? body.error : body?.error?.errors?.[0]?.reason;
    return typeof reason === 'string' && /^[A-Za-z_]{1,60}$/.test(reason) ? reason : '';
  } catch {
    return '';
  }
}

/** A new secret for one sign-in (PKCE): what is kept here, and what is shown to Google first. */
export function proofPair() {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/**
 * @param {object} [options]
 * @param {string} [options.clientId]      the OAuth client of the owner's Google Cloud project
 * @param {string} [options.clientSecret]
 * @param {typeof fetch} [options.fetch]   replaced in tests, which never reach Google
 */
export function createGoogle({ clientId = '', clientSecret = '', fetch: send = globalThis.fetch } = {}) {
  const configured = CLIENT_ID.test(clientId) && clientSecret.length >= 8;

  /**
   * Send one request to Google. A redirect is never followed (an upload answers 308 on purpose),
   * and nothing is sent anywhere but Google's two API hosts.
   *
   * @param {string} address
   * @param {{ method?: string, headers?: Record<string, string>, body?: string | Buffer | URLSearchParams, signal?: AbortSignal }} [options]
   * @returns {Promise<Response>}
   */
  async function ask(address, { method = 'GET', headers = {}, body, signal } = {}) {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !HOSTS.has(url.hostname) || url.username || url.password || url.port) {
      throw new Error('This is not an address of Google\'s, so nothing was sent to it.');
    }
    if (signal?.aborted) throw new Error(STOPPED);
    try {
      return await send(url.href, { method, headers, body, signal, redirect: 'manual' });
    } catch {
      if (signal?.aborted) throw new Error(STOPPED);
      throw new GoogleError(0, 'network');
    }
  }

  /** What went wrong, from an answer that is not the one hoped for. */
  const failure = async (response) => new GoogleError(response.status, await reasonOf(response));

  /** Ask and read the answer as JSON; anything but 200 is a failure. */
  async function askJson(address, options) {
    const response = await ask(address, options);
    if (response.status !== 200) throw await failure(response);
    return response.json().catch(() => {
      throw new GoogleError(200, 'unreadable');
    });
  }

  const bearer = (accessToken) => ({ Authorization: `Bearer ${accessToken}` });
  const form = (fields) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const tokens = (answer) => ({
    accessToken: String(answer.access_token ?? ''),
    // A minute is taken off, so a token is never used in its last moments.
    expiresAt: Date.now() + Math.max(0, Number(answer.expires_in ?? 0) - 60) * 1000,
  });

  return {
    configured,
    ask,
    failure,
    bearer,

    /**
     * The address of Google's sign-in page for connecting a channel. The owner's browser opens it.
     * `consent` makes Google hand out a refresh token every time, and `select_account` lets
     * the owner choose which account and channel, so a second channel can be connected.
     */
    signInAddress({ redirect, state, challenge }) {
      return `${SIGN_IN}?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirect,
        response_type: 'code',
        scope: SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent select_account',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`;
    },

    /** Turn the code Google sent back into the channel's tokens. */
    async exchange({ code, redirect, verifier }) {
      const answer = await askJson(TOKEN, form({
        client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier,
        grant_type: 'authorization_code', redirect_uri: redirect,
      }));
      // Google lets a person untick single boxes on its page, and says in `scope` what was allowed.
      // An answer that does not say is not refused here: the upload itself then tells.
      const granted = String(answer.scope ?? '').split(/\s+/).filter(Boolean);
      if (granted.length > 0 && !SCOPES.every((scope) => granted.includes(scope))) throw new GoogleError(403, 'insufficientPermissions');
      if (!answer.access_token) throw new GoogleError(200, 'noAccessToken');
      if (typeof answer.refresh_token !== 'string' || !answer.refresh_token) throw new GoogleError(200, 'noRefreshToken');
      return { refreshToken: answer.refresh_token, ...tokens(answer) };
    },

    /** A fresh access token from a channel's refresh token. */
    async refresh(refreshToken) {
      const answer = await askJson(TOKEN, form({
        client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken,
      }));
      if (!answer.access_token) throw new GoogleError(200, 'noAccessToken');
      return tokens(answer);
    },

    /** Which channel a sign-in is for. Its name and handle are outside text: one plain line each. */
    async myChannel(accessToken) {
      const answer = await askJson(`${API}/channels?part=snippet&mine=true`, { headers: bearer(accessToken) });
      const channel = answer.items?.[0];
      if (!channel || !CHANNEL_ID.test(channel.id ?? '')) throw new GoogleError(404, 'youtubeSignupRequired');
      const handle = plainLine(channel.snippet?.customUrl, 40);
      return { id: channel.id, title: plainLine(channel.snippet?.title, 80) || channel.id, handle: /^@[\w.-]+$/.test(handle) ? handle : '' };
    },

    /** The categories a video can be put in, as YouTube names them. */
    async categories(accessToken) {
      const answer = await askJson(`${API}/videoCategories?part=snippet&regionCode=US&hl=en`, { headers: bearer(accessToken) });
      return (answer.items ?? [])
        .filter((item) => item?.snippet?.assignable === true && /^\d{1,3}$/.test(item.id ?? ''))
        .map((item) => ({ id: item.id, title: plainLine(item.snippet.title, 40) }))
        .filter((category) => category.title);
    },

    /** The languages a video can be said to be in: YouTube's own list, by name. */
    async languages(accessToken) {
      const answer = await askJson(`${API}/i18nLanguages?part=snippet&hl=en`, { headers: bearer(accessToken) });
      return (answer.items ?? [])
        .map((item) => ({ id: String(item?.snippet?.hl ?? item?.id ?? ''), name: plainLine(item?.snippet?.name, 40) }))
        .filter((language) => LANGUAGE.test(language.id) && language.name)
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    /** How a video stands on YouTube now: whether it was accepted, and who can see it. */
    async videoState(accessToken, videoId) {
      const answer = await askJson(`${API}/videos?part=status&id=${encodeURIComponent(videoId)}`, { headers: bearer(accessToken) });
      const status = answer.items?.[0]?.status;
      if (!status) throw new GoogleError(404, 'videoNotFound');
      return {
        upload: word(status.uploadStatus),
        rejected: word(status.rejectionReason),
        failed: word(status.failureReason),
        privacy: word(status.privacyStatus),
        publishAt: isDate(status.publishAt) ? status.publishAt : null,
      };
    },
  };
}

/** @typedef {ReturnType<typeof createGoogle>} Google */

/** Outside text made one plain line of at most `max` characters. */
export function plainLine(text, max) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const word = (value) => (typeof value === 'string' && /^[A-Za-z]{1,40}$/.test(value) ? value : null);
const isDate = (value) => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
