// Clips from a finished stream's chat: the whole request the Download page makes.
//
// 1. Look the stream up, by the rules of `fetch`: one YouTube or Twitch video, from an
//    agreed channel, finished, with a chat replay.
// 2. Fetch only its chat (or use the one kept from before). A Twitch stream's chat is
//    the file the owner imported (importStreamChat): Twitch does not let the tool read it.
// 3. Read the top comments, for the moments viewers point to (YouTube only: Twitch has none).
// 4. Choose the moments: chat's reactions and the comments (pick.js).
// 5. Download only those parts of the video, through the ordinary fetch.
import { fetchVideo, ytDlp } from '../fetch.js';
import { videoLink } from '../fetchLink.js';
import { isStopped } from '../run.js';
import { agreedSourceOf } from '../sources.js';
import { addSuggested, keptTwitchChat, partsInFolder, readSuggested, streamChat } from './chatStore.js';
import { CLIP_DEFAULTS, expandWords, pickChatMoments } from './pick.js';

/**
 * @param {object} options
 * @param {string} options.url
 * @param {string} [options.words]    words separated by commas, or nothing
 * @param {number} [options.count]
 * @param {number} [options.before]
 * @param {number} [options.after]
 * @param {boolean} [options.skipSuggested]   leave out the parts of this stream already suggested
 * @param {import('../sources.js').Source[]} options.sources
 * @param {string} options.outDir    the videos folder
 * @param {string} options.dataDir
 * @param {import('../fetch.js').Downloader} [options.downloader]
 * @param {(step: string, detail?: unknown) => void} [options.onStep]
 */
export async function clipsFromChat({ url, words = '', count = CLIP_DEFAULTS.count, before = CLIP_DEFAULTS.before, after = CLIP_DEFAULTS.after, skipSuggested = false, sources, outDir, dataDir, downloader = ytDlp(), onStep = () => {} }) {
  if (!Number.isInteger(count) || count < 1 || count > CLIP_DEFAULTS.maxCount) throw new Error(`Ask for 1 to ${CLIP_DEFAULTS.maxCount} clips.`);
  for (const seconds of [before, after]) {
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 120) throw new Error('The seconds before and after must each be between 1 and 120.');
  }
  const checked = videoLink(url);
  const link = checked.url;
  const twitch = checked.site === 'twitch';
  const site = twitch ? 'Twitch' : 'YouTube';
  // A Twitch stream's chat must be imported first; this is said before anything is asked of Twitch.
  const imported = twitch ? await keptTwitchChat(dataDir, checked.id) : null;
  if (twitch && !imported) throw new Error("Twitch does not let this tool read a stream's chat. Save the chat with TwitchDownloader (as JSON) and choose the file next to the link.");
  const groups = expandWords(words);
  if (!(await downloader.isInstalled())) throw new Error('The downloader is not installed. Run "npm run setup" to install it.');

  onStep('looking');
  const info = await downloader.info(link);
  const source = agreedSourceOf(sources, info);
  if (!source) {
    throw new Error(`This video is from "${info.channel}", which is not in your sources list. Only a channel you added there can be fetched from.`);
  }
  if (info.live === 'is_live') throw new Error('This stream is live right now. Its chat replay is there once it has ended.');
  if (info.live === 'is_upcoming') throw new Error('This stream has not started yet.');
  if (info.live === 'post_live') throw new Error(`This stream has only just ended and ${site} is still preparing it. Try again later.`);
  if (!twitch && !info.chat) {
    throw new Error('This video has no chat replay, so there is nothing to read explosions from. Only a finished live stream keeps its chat; an uploaded video (an edited reaction, say) has comments but no chat.');
  }
  if (!(info.duration > 0)) throw new Error(`${site} did not say how long this stream is.`);

  onStep('chat');
  // The stream's id as it is in file names and the record of suggested parts.
  const videoId = checked.fileId;
  const messages = imported ?? await streamChat({ dataDir, videoId, url: link, downloader });

  // Viewers' own pointers to moments. Without them the clips come from the chat alone.
  onStep('comments');
  const comments = !twitch && downloader.comments
    ? await downloader.comments(link).catch((error) => {
      if (isStopped()) throw error;
      return [];
    })
    : [];

  onStep('finding');
  // Parts already given: the record, and parts of this stream already in the videos folder
  // (fetched before the record existed, or another way).
  const found = skipSuggested ? [...await readSuggested(dataDir, videoId), ...await partsInFolder(outDir, videoId)] : [];
  // The same part can be in both; it is counted once (names round the times a little).
  const skip = found.filter((part, i) => !found.slice(0, i).some((other) => Math.abs(other.start - part.start) < 1 && Math.abs(other.end - part.end) < 1));
  const moments = pickChatMoments(messages, { duration: info.duration, groups, comments, count, before, after, skip });
  if (moments.length === 0 && skip.length > 0) {
    throw new Error(`No new moments: the ${skip.length} parts already suggested for this stream cover every explosion left. Untick "Skip parts already suggested" to see them again, or try other words.`);
  }
  if (moments.length === 0) throw new Error(`The chat never clearly exploded: ${messages.length} messages, spread evenly. Try another stream.`);

  // Each part is an ordinary fetch, with the stream looked up once for all of them.
  const once = { ...downloader, info: async () => info };
  const clips = [];
  for (const [index, moment] of moments.entries()) {
    onStep('fetching', { done: index, total: moments.length });
    try {
      const fetched = await fetchVideo({ url: link, start: moment.start, end: moment.end, sources, outDir, downloader: once });
      clips.push({ ...moment, name: fetched.name, seconds: fetched.seconds, early: fetched.early, slow: fetched.slow });
      // Recorded as each one arrives, whether or not such parts are skipped this time, so ticking
      // the box next time works, also after this job was stopped half way. A part that failed to
      // download was never seen, so it can be offered again.
      await addSuggested(dataDir, videoId, [moment]);
    } catch (error) {
      // One part that fails does not cost the others; a stop ends them all.
      if (isStopped()) throw error;
      clips.push({ ...moment, error: error.message });
    }
  }
  return {
    videoId, title: info.title, channel: source.name, messages: messages.length, comments: comments.length,
    words: groups.map((group) => group.label), asked: count, skipped: skip.length,
    matched: clips.filter((clip) => clip.matched).length, clips,
  };
}
