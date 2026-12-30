// Title ideas for a compilation, written by the AI service from the facts of its match.
// Asked for by the owner on 2026-12-01: the ideas worked out on this machine read like "some
// standard 4 options", and the owner wanted the AI's imagination in them.
//
// The AI rules of this project hold: only text leaves the machine, and here it is the match
// as its cards tell it (the two clubs, the competition, the score, each goal's minute, scorer
// and kind, the red cards), what follows from those (`matchStory`), and how many streamers in
// the video support which club. Never a streamer's name, a channel, a file name or a
// picture. What comes back is untrusted: `tidyTitles` drops every title that says something
// the facts do not hold, the rest are only proposals for the owner to click, and errors about
// the service are written here.
import { z } from 'zod';
import { isSwear } from '../captions/mask.js';
import { GOAL_TYPES } from '../cards/config.js';
import { MAX_TITLE, matchStory } from '../compilation/description.js';

/** @typedef {import('./client.js').Ai} Ai */
/** @typedef {ReturnType<typeof import('../compilation/description.js').fansIn>} Fans */

/** How many titles are shown at most. */
export const TITLE_COUNT = 8;
// More are asked for than are shown, because some will not pass the checks.
const TITLE_ASKED = 14;

const answerSchema = z.object({ titles: z.array(z.string()) });

// Letters without their accents, so "Atletico" is found where the match says "Atlético".
const bare = (text) => text.normalize('NFD').replace(/\p{M}/gu, '');
// Words of a club's name that say nothing about which club it is.
const COMMON = new Set(['real', 'club', 'team', 'football']);
const plain = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The match as the model is told it, line by line. Everything in it comes from the match's
 * cards and from counts of the streamers' clubs.
 *
 * @param {{ home: string, away: string, competition?: string, cards?: object[] }} match
 * @param {Fans | null} [fans]
 * @returns {string[]}
 */
export function titleFacts(match, fans = null) {
  const story = matchStory(match);
  const { score } = story;
  if (!score) throw new Error('This match has no score yet, so there is nothing to write a title about. Add its goals or its full-time card first.');
  const club = { home: plain(match.home) || 'Home', away: plain(match.away) || 'Away' };
  const lines = [`Match: ${club.home} ${score.home}-${score.away} ${club.away}`];
  const short = ['home', 'away'].filter((side) => plain(match.short?.[side])).map((side) => `${plain(match.short[side])} for ${club[side]}`);
  if (short.length > 0) lines.push(`Short names that may be used: ${short.join(', ')}.`);
  if (plain(match.competition)) lines.push(`Competition: ${plain(match.competition)}`);
  lines.push(story.winner ? `Result: ${club[story.winner]} won by ${plural(story.margin, 'goal')}.` : `Result: a draw${story.total === 0 ? ' with no goals' : ''}.`);

  if (story.complete && story.goals.length > 0) {
    lines.push('Goals, in order (minute, scorer, the club the goal counted for, the score after it):');
    for (const goal of story.goals) {
      const kind = goal.kind === 'open-play' ? '' : `, ${GOAL_TYPES.find((type) => type.id === goal.kind)?.label.toLowerCase() ?? goal.kind}`;
      lines.push(`${goal.minute || '?'} ${plain(goal.scorer) || 'unknown scorer'} (${club[goal.side]}${kind}) ${goal.home}-${goal.away}`);
    }
  } else if (story.total > 0) {
    lines.push('The goals are not all known: say nothing about who scored, when, or who was ahead.');
  }
  for (const miss of story.missed) lines.push(`Penalty missed: ${plain(miss.scorer) || 'unknown player'} (${club[miss.side]}).`);
  for (const red of story.reds) lines.push(`Red card: ${plain(red.player) || 'unknown player'} (${club[red.side]})${red.minute ? `, ${red.minute}` : ''}.`);

  const yes = [];
  const no = [];
  const say = (holds, text) => (holds ? yes : no).push(text);
  if (story.comeback) yes.push(`a comeback: ${club[story.comeback.side]} were ${plural(story.comeback.down, 'goal')} behind and won`);
  else if (story.levelled?.down > 0) yes.push(`${club[story.levelled.side]} came back from ${plural(story.levelled.down, 'goal')} behind to draw`);
  else no.push('a comeback');
  if (story.late) yes.push(`a late ${story.late.kind} (${story.late.minute})`);
  else no.push('a late goal that decided the result');
  for (const one of story.scoredMore) yes.push(`${plain(one.scorer)} scored ${one.goals} (${one.goals >= 3 ? 'a hat-trick' : 'a brace'})`);
  if (!story.scoredMore.some((one) => one.goals >= 3)) no.push('a hat-trick');
  if (story.scoredMore.length === 0) no.push('a brace');
  say(story.reds.length > 0, 'a red card');
  say(story.ownGoals.length > 0, 'an own goal');
  say(story.penalties + story.missed.length > 0, 'a penalty');
  say(story.equalisers > 0, 'an equaliser');
  say(story.margin >= 3, 'a thrashing (a win by three goals or more)');
  if (yes.length > 0) lines.push(`True of this match: ${yes.join('; ')}.`);
  lines.push(`Not true of this match, so never say it: ${no.join('; ')}.`);

  if (fans?.known) {
    const parts = [`${plural(fans.home, 'fan')} of ${club.home}`, `${plural(fans.away, 'fan')} of ${club.away}`,
      ...fans.others.map((one) => `${plural(one.count, 'fan')} of ${plain(one.club)} (a club that did not play)`)];
    if (fans.unknown > 0) parts.push(`${fans.unknown} whose club is not known`);
    lines.push(`The fans reacting in the video: ${parts.join(', ')}.`);
  } else {
    lines.push('Whose fans react in the video is not known: write "fans", and never the fans of a named club.');
  }
  return lines;
}

function instructions() {
  return [
    'You write titles for a YouTube video in which football fans react, live on their own streams, to one match: their faces and shouts at every goal, cut together.',
    `Write ${TITLE_ASKED} different titles for the video of the match described below, the best first.`,
    `Each at most ${MAX_TITLE - 5} characters. About the first 60 show in most lists, so what makes someone click comes first.`,
    'Write them the way such titles are written: mostly capitals, loud, one emoji at most two, and the score written once exactly as given (or the winner\'s goals first).',
    'A title is about people and a feeling, not a report. Lead with whose fans feel what (crushed, smug, speechless, in tears: your own words, fitted to how big the result is), or with the one thing that happened that makes this match different from any other (the comeback, the late goal, the red card, the player who scored three).',
    'Make them different kinds: some from the losing side, some from the winning side, some about one moment, some setting the two sides against each other. Do not write fourteen versions of one sentence.',
    'Write a club\'s name exactly as the description writes it (or its short name, when one is listed): no other short form, and no nickname for a club or its fans.',
    'Only fans who are in the video may be named. A club with 0 fans in the video has no fans in a title. Fans of a club that did not play are watching somebody else\'s match: say so, and you may call them rivals only when they are listed.',
    'Every fact must be in the description below: no other player, minute, score, stadium, city, league position, earlier match, nickname or record. The feeling can be imagined; the facts cannot.',
    'Say nothing about where the match was played: not "home", "away" or a ground\'s name.',
    'Use a word like thrashing, comeback, late, hat-trick, brace, red card, penalty or equaliser only when the description lists it as true.',
    'No hashtags, no quotation marks around the title, no swear words or sexual words, and no < or >.',
  ].join('\n');
}

/**
 * Ask the AI service for titles for a compilation of one match.
 *
 * @param {object} options
 * @param {{ home: string, away: string, competition?: string, cards?: object[] }} options.match
 * @param {Fans | null} [options.fans]
 * @param {Ai} options.ai
 * @param {(step: string) => void} [options.onStep]
 * @returns {Promise<{ titles: string[], dropped: number, model: string, usage: { input: number, output: number } }>}
 *   `dropped`: how many of the model's titles said something the match does not hold
 */
export async function suggestTitles({ match, fans = null, ai, onStep = () => {} }) {
  if (!ai.isConfigured()) throw new Error(ai.help);
  const facts = titleFacts(match, fans);
  onStep('thinking');
  const { data, usage } = await ai.ask({ system: instructions(), user: facts.join('\n'), schema: answerSchema, schemaName: 'titles' });
  const { titles, refused } = sortTitles(data?.titles, match, fans);
  return { titles, dropped: refused, model: ai.model, usage };
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Words that say something happened, each with what must be true of the match for it.
const CLAIMS = [
  [/come\s?-?back|turn(ed)? (it )?around|from behind/, (story) => Boolean(story.comeback) || story.levelled?.down > 0, 'a comeback'],
  [/\blate\b|last[- ](minute|gasp|second)|stoppage|injury[- ]time|added time|at the death|dying (seconds|minutes)/, (story) => Boolean(story.late), 'a late goal'],
  [/red card|sent off|sending off|\bten men\b|dismiss/, (story) => story.reds.length > 0, 'a red card'],
  [/hat[- ]?trick|treble/, (story) => story.scoredMore.some((one) => one.goals >= 3), 'a hat-trick'],
  [/\bbrace\b|\bdouble\b|\btwice\b/, (story) => story.scoredMore.length > 0, 'a brace'],
  [/own[- ]goal/, (story) => story.ownGoals.length > 0, 'an own goal'],
  [/penalt|spot[- ]kick|from the spot/, (story) => story.penalties + story.missed.length > 0, 'a penalty'],
  [/equali[sz]|leveller/, (story) => story.equalisers > 0, 'an equaliser'],
  [/thrash|\brout|destroy|demoli|humiliat|batter|hammer|annihilat|embarrass|\bsmash|masterclass/, (story) => story.margin >= 3, 'a thrashing'],
  [/\bdraw\b|\bdraws\b|stalemate|points shared|share the points/, (story) => story.winner === null, 'a draw'],
  [/\bwin\b|\bwins\b|\bwon\b|victory|defeat|\bloss\b|\bbeat\b|\bbeats\b|\bbeaten\b/, (story) => story.winner !== null, 'a winner'],
  [/clean sheet|shut-?out/, (story) => Math.min(story.score.home, story.score.away) === 0, 'a clean sheet'],
  // Nothing in a match says where it was played, or what was at stake.
  [/\bhome\b|\baway\b|stadium|arena|on the road|fortress/, () => false, 'where it was played'],
  [/extra[- ]time|shoot-?out|aggregate|\bagg\b|\bderby\b|\bfinal\b|semi-?final|quarter-?final|knocked out|eliminat|relegat|\btitle\b|top of the|unbeaten|in a row|record/, () => false, 'something the match does not say'],
];

/**
 * Why a title cannot be offered, in a few words, or '' when it can. Checked against the
 * match: its length and characters, every score, minute and other number in it, the words
 * that claim an event, and whose fans it names.
 *
 * @param {string} title
 * @param {{ home: string, away: string, competition?: string, cards?: object[] }} match
 * @param {Fans | null} [fans]
 * @returns {string}
 */
export function titleProblem(title, match, fans = null) {
  const story = matchStory(match);
  if (!story.score) return 'the match has no score';
  if (!title) return 'empty';
  if (title.length > MAX_TITLE) return 'too long';
  if (/[<>#]/.test(title)) return 'a character a title cannot hold';
  if (title.split(/[^\p{L}\p{N}'’*-]+/u).some((word) => word && isSwear(word))) return 'a swear word';

  const clubs = { home: plain(match.home), away: plain(match.away) };
  // A club goes by its name or by the short name the owner gave it for the match.
  const called = (side) => [clubs[side], plain(match.short?.[side])].filter((name) => name.length > 1).map((name) => bare(name.toLowerCase()));
  // One word of its name names a club's fans too ("ATLETICO FANS"), unless the other club has that word as well.
  const wordsOf = (side) => bare(clubs[side].toLowerCase()).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3 && !COMMON.has(word));
  const partly = (side) => wordsOf(side).filter((word) => !wordsOf(side === 'home' ? 'away' : 'home').includes(word));
  const lower = ` ${bare(title.toLowerCase()).replace(/[’′]/g, "'")} `;
  const named = (name) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(?![\\p{L}\\p{N}])`, 'u').test(lower);
  if (![...called('home'), ...called('away')].some(named)) return 'neither club is named';

  // Whose fans: a club with nobody in the video has no fans in a title.
  const fansOf = (name) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(name)}(\\s+fc)?('s?)?\\s+(fans|supporters|faithful|fan\\b)`, 'u').test(lower);
  for (const side of ['home', 'away']) {
    if ([...called(side), ...partly(side)].some(fansOf) && !(fans?.known && fans[side] > 0)) return `it names ${clubs[side]} fans, and none is in the video`;
  }
  if (/rival|hater|neutral/.test(lower) && !(fans?.known && fans.others.length > 0)) return 'it names rivals, and none is in the video';

  // The names the match holds are taken out before words and numbers are looked at, so a club
  // called "Schalke 04" or a competition with "Final" in its name is not read as a claim.
  const people = (match.cards ?? []).flatMap((card) => [card.scorer, card.assist, card.player]);
  const names = [clubs.home, clubs.away, match.competition, match.short?.home, match.short?.away, ...(fans?.others ?? []).map((one) => one.club), ...people]
    .map((name) => bare(plain(name).toLowerCase())).filter((name) => name.length > 1).sort((a, b) => b.length - a.length);
  let rest = lower;
  for (const name of names) rest = rest.replaceAll(name, ' ');

  for (const [words, holds, what] of CLAIMS) {
    if (words.test(rest) && !holds(story)) return `it says ${what}`;
  }

  // Scores: the final one, or one the match stood at on the way, written either way round.
  const scores = new Set();
  for (const { home, away } of [story.score, ...story.goals]) scores.add(`${home}-${away}`).add(`${away}-${home}`);
  let wrong = '';
  rest = rest.replace(/(\d+)\s*[-–—:]\s*(\d+)/g, (all, a, b) => {
    if (!scores.has(`${a}-${b}`)) wrong = `a score the match never had (${a}-${b})`;
    return ' ';
  });
  if (wrong) return wrong;
  // Minutes: only those of a goal or a red card.
  const minutes = new Set([...story.goals, ...story.reds].flatMap((one) => [one.minute, one.minute.replace(/\+\d+/, '')]).filter(Boolean));
  rest = rest.replace(/(\d+(?:\s*\+\s*\d+)?)\s*(?:'|th\b|st\b|nd\b|rd\b|min)/g, (all, minute) => {
    if (!minutes.has(`${minute.replace(/\s/g, '')}'`)) wrong = `a minute the match does not hold (${minute})`;
    return ' ';
  });
  if (wrong) return wrong;
  // Any other number must count something the match has: its goals, a side's, a player's, or the men left after a red card.
  const counts = new Set([story.total, story.score.home, story.score.away, story.margin, ...story.scoredMore.map((one) => one.goals),
    ...(story.comeback ? [story.comeback.down] : []), ...(story.levelled?.down > 0 ? [story.levelled.down] : []), ...(story.reds.length > 0 ? [10] : [])].filter((count) => count > 0));
  for (const [number] of rest.matchAll(/\d+/g)) {
    if (!counts.has(Number(number))) return `a number the match does not hold (${number})`;
  }
  return '';
}

/**
 * What the model sent, made safe to show: each one line, without the quotation marks a model
 * likes to add, each once, and only those the match bears out (`titleProblem`).
 *
 * @param {unknown} raw
 * @param {{ home: string, away: string, competition?: string, cards?: object[] }} match
 * @param {Fans | null} [fans]
 * @returns {string[]}
 */
export function tidyTitles(raw, match, fans = null) {
  return sortTitles(raw, match, fans).titles;
}

/** The titles to show, and how many of the model's were refused for what they say (not the repeats, nor those past the eighth). */
function sortTitles(raw, match, fans) {
  const titles = [];
  const seen = new Set();
  let refused = 0;
  for (const item of (Array.isArray(raw) ? raw : []).slice(0, TITLE_ASKED)) {
    const title = plain(String(item ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ')).replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    if (titleProblem(title, match, fans) !== '') refused += 1;
    else if (titles.length < TITLE_COUNT) titles.push(title);
  }
  return { titles, refused };
}
