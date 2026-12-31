// What the server is working on, kept in one place so every screen shows the
// same thing and it survives moving between screens or reloading the page.
import { reactive } from 'vue';
import { api } from './api.js';
import { videoStep } from './videoSteps.js';

const STEP_NAMES = {
  transcribing: 'transcribing the speech',
  rendering: 'rendering',
  items: 'making the segments',
  looking: 'looking the video up',
  fetching: 'downloading the part',
  chat: 'downloading the chat replay',
  finding: 'finding the best moments',
  comments: 'reading the comments',
  'fetching-slow': 'downloading the part the slow way',
  pictures: 'asking YouTube and Twitch',
  tidying: 'preparing the video',
  joining: 'joining them',
  checking: 'checking the result',
  thinking: 'waiting for the AI service',
  listening: 'measuring where the voice gets loud',
  comparing: 'comparing the streams',
  uploading: 'sending the video to YouTube',
  thumbnail: 'setting the thumbnail',
};

export const jobs = reactive({
  /** Every job the server remembers, oldest first. */
  list: [],
  /** Moments last suggested for each video, by file name. */
  suggestions: {},
  /** What the AI said of a video's chat moments: file name -> { "start-end": { ai, needsReview } }. */
  chatChecks: {},
  /** Hooks last suggested for each video, with the range they were asked for: { hooks, used, start, end }. */
  hooks: {},
  // What the suggested-moments list shows, per video, for the marks above the timeline.
  momentMarks: {},
  /** Suggestions already sent for cutting, by file name: a list of "start-end" keys. */
  cutMoments: {},
  /** Finished jobs the person has closed the notice for. */
  dismissed: [],
  now: Date.now(),
});

// Jobs this page watched while they ran. Only these get a "ready" notice, so
// a reload does not bring back notices for clips made hours ago.
const watched = new Set();
// Callers waiting for a particular job: id -> { resolve, reject }.
const waiting = new Map();
// Finished jobs whose results were already put in the lists above. Done once for each: putting
// them in again on every look made everything that follows a list run again, about once a second.
const taken = new Set();
let timer = null;
// Looks can overlap (one is due while a job is being started). Only the newest one's answer is
// used, so an older one that comes back late cannot take a just started job off the list.
let latest = 0;

export const isActive = (job) => job.status === 'queued' || job.status === 'running';

/**
 * Follow a job that was just started. The promise settles when it finishes,
 * but the job is shown in the side column whether or not anyone still waits.
 *
 * @returns {Promise<any>} the job's result
 */
export function track(job) {
  watched.add(job.id);
  if (!jobs.list.some((known) => known.id === job.id)) jobs.list.push(job);
  const done = new Promise((resolve, reject) => waiting.set(job.id, { resolve, reject }));
  refresh();
  return done;
}

/** Ask the server what it is doing. Keeps asking while anything is running. */
export async function refresh() {
  clearTimeout(timer);
  const mine = ++latest;
  let list;
  try {
    list = await api.jobs();
  } catch {
    // The server may be restarting; try again shortly.
    if (mine === latest) timer = setTimeout(refresh, 2000);
    return;
  }
  if (mine !== latest) return;
  jobs.list = list;
  jobs.now = Date.now();
  // A job someone waits for that the server no longer knows: the dashboard was started again.
  for (const [id, waiter] of waiting) {
    if (list.some((job) => job.id === id)) continue;
    waiting.delete(id);
    waiter.reject(new Error('The dashboard was started again before this finished. Start it once more.'));
  }

  for (const job of jobs.list) {
    if (isActive(job)) {
      watched.add(job.id);
      continue;
    }
    if (job.status === 'done' && !taken.has(job.id)) {
      taken.add(job.id);
      if (job.kind === 'suggest') jobs.suggestions[job.label] = job.result.moments;
      if (job.kind === 'hook') jobs.hooks[job.label] = job.result;
      if (job.kind === 'chat-check' && !job.result.error) {
        const checks = (jobs.chatChecks[job.label] ??= {});
        job.result.windows.forEach((window, i) => (checks[`${window.start}-${window.end}`] = job.result.results[i]));
      }
    }
    const waiter = waiting.get(job.id);
    if (waiter) {
      waiting.delete(job.id);
      if (job.status === 'done') waiter.resolve(job.result);
      else waiter.reject(new Error(job.error));
    }
  }
  if (jobs.list.some(isActive)) timer = setTimeout(refresh, 800);
}

/** Jobs to show under "Activity" in the side column: everything running, and watched jobs that just finished. */
export function visibleJobs() {
  return jobs.list.filter((job) => isActive(job) || (watched.has(job.id) && !jobs.dismissed.includes(job.id)));
}

/** One line saying what a job is and how far along it is. */
export function describe(job) {
  const what = {
    cut: `Cutting ${job.label}`,
    part: `Saving part of ${job.label}`,
    compile: `Generating ${job.label}`,
    combine: `Combining ${job.label}`,
    fetch: `Fetching ${job.label}`,
    pictures: 'Updating the channels\' pictures and subscribers',
    channel: `Looking up ${job.label}`,
    render: `Rendering ${job.label} again`,
    suggest: `Finding moments in ${job.label}`,
    transcript: `Transcribing ${job.label} for suggestions`,
    hook: `Writing hooks for ${job.label}`,
    titles: `Writing titles for ${job.label}`,
    chat: `Fetching the chat of ${job.label}`,
    'chat-check': `Checking the chat moments of ${job.label}`,
    'chat-clips': `Getting ${job.label}`,
    'mark-window': `Downloading ${job.label}`,
    'mark-clip': `Cutting ${job.label}`,
    'mark-find': `Finding ${job.label}`,
    'match-video': `Making the videos of ${job.label}`,
    upload: `Uploading ${job.label} to YouTube`,
  }[job.kind] ?? job.label;
  if (job.status === 'queued') return `${what}: waiting for the job before it`;
  if (job.status === 'running') {
    const seconds = Math.max(0, Math.round((jobs.now - (job.startedAt ?? job.createdAt)) / 1000));
    if (job.kind === 'match-video') return `${what}: ${videoStep(job)}… ${seconds} s`;
    // A job that makes several parts says which one it is on.
    // An upload says how much of the file has gone.
    const sent = job.step === 'uploading' && job.detail?.size ? `${Math.floor((job.detail.sent / job.detail.size) * 100)}% sent` : null;
    const of = job.detail?.total ? `${Math.min(job.detail.done + 1, job.detail.total)} of ${job.detail.total}` : '';
    const finding = job.kind === 'mark-find' && of ? `${job.step === 'clips' ? 'cutting clip' : 'listening to recording'} ${of}` : null;
    const which = sent ?? finding ?? (job.detail?.total ? `downloading clip ${Math.min(job.detail.done + 1, job.detail.total)} of ${job.detail.total}` : null);
    // One that goes through several streams says which stream too.
    const where = job.detail?.streams > 1 ? ` (stream ${job.detail.stream} of ${job.detail.streams})` : '';
    return `${what}: ${which ?? STEP_NAMES[job.step] ?? (job.kind === 'part' || job.kind === 'combine' ? 'encoding' : 'starting')}${where}… ${seconds} s`;
  }
  if (job.status === 'stopped') return `${what}: stopped.${job.note ? ` ${job.note}` : ''}`;
  if (job.status === 'failed') return `${what} failed. ${job.error}`;
  return {
    cut: `${job.result.clip} is ready.`,
    part: `${job.result.name} is saved.`,
    compile: `${job.label} is ready.`,
    combine: `${job.label} is combined. It is in Compilations, under “Add videos”.`,
    pictures: `${job.result?.fetched?.length ?? 0} ${job.result?.fetched?.length === 1 ? 'channel' : 'channels'} updated.${job.result?.failed?.length ? ` Not fetched: ${job.result.failed.map((one) => `${one.name} (${one.error})`).join('; ')}` : ''}`,
    channel: `${job.result?.source?.name} is in your channels.${job.result?.pictureError ? ` Its picture was not fetched: ${job.result.pictureError}` : ''}`,
    fetch: `${job.result?.name} is in your videos.${job.result?.early > 0.05 ? ` It starts ${job.result.early.toFixed(1)} s before the time you asked.` : ''}`,
    render: `${job.label} was rendered again.`,
    suggest: `Suggestions for ${job.label} are ready.`,
    transcript: job.result?.skipped ? `${job.label} was not transcribed: ${job.result.skipped}` : `${job.label} is transcribed: "Suggest moments" will start at once.`,
    hook: `Hooks for ${job.label} are ready.`,
    titles: `Titles for ${job.label} are ready.`,
    chat: `The chat of ${job.label} is in: ${job.result?.messages ?? 0} messages.`,
    'chat-clips': `${job.result?.clips?.filter((clip) => clip.name).length ?? 0} clips are in your videos${job.result?.words?.length ? `, ${job.result.matched} with your words` : ''}.`,
    'chat-check': job.result?.error ? `The chat check for ${job.label} did not work: ${job.result.error}` : `The chat moments of ${job.label} are checked.`,
    upload: `${job.label} is on YouTube, on ${job.result?.channelTitle}${job.result?.publishAt ? ', private until its publish time' : ` (${job.result?.privacy})`}.${job.result?.thumbnail === 'refused' ? ` Its thumbnail was not taken: ${job.result.thumbnailError}` : ''}`,
    'match-video': `The videos of ${job.label} are ready on the Match day page.`,
    'mark-window': `${job.label} is ready to look through on the Download page.`,
    'mark-find': `${job.result?.cells?.filter((cell) => cell.clip).length ?? 0} reactions found and cut, for you to look at on the Download page.`,
    'mark-clip': `${job.result?.name} is in your videos${job.result?.replaced ? ', in place of the one made before' : ''}.`,
  }[job.kind];
}
