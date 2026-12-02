// The text that goes under a compilation where it is posted: chapter times, the
// fan channels in the video, where the goal footage came from, a call to action,
// hashtags. Parts of it are worked out (the chapters, the channels, ideas for
// hashtags and titles) and parts are the owner's standing text, kept with the
// compilation (`post` in its timeline).
//
// Nothing here reads a file or the network, so the Compilations page uses the
// same functions to show the text as the engine uses to write description.txt.
import { goalType, minuteLabel, redType } from '../cards/config.js';

/** The longest title YouTube takes. */
export const MAX_TITLE = 100;
/** YouTube ignores every hashtag of a video that has more than this many. */
export const MAX_HASHTAGS = 60;
/** The longest description YouTube takes, counted in bytes: an emoji or a letter outside the Latin alphabet is more than one. */
export const MAX_DESCRIPTION_BYTES = 5000;
/** How many characters YouTube takes in a video's tags, the commas between them counted. */
export const MAX_TAGS_LENGTH = 500;
/** YouTube shows chapters only for at least this many, each at least this long. */
export const MIN_CHAPTERS = 3;
export const MIN_CHAPTER_SECONDS = 10;

/**
 * The owner's own text for a video's page, as a new compilation starts with it. The standing
 * sentences are neutral ones written for this tool; the owner makes them theirs once, and a
 * new compilation then starts from the last one's.
 *
 * @typedef {{ title: string, fanText: string, footageText: string, footage: string, callToAction: string, keywords: string, hashtags: string, music: string, tags: string }} Post
 */
export const DEFAULT_POST = {
  title: '',
  fanText: 'These are the fan channels in this video. Go and subscribe to them!',
  footageText: 'The goal footage is credited to the sources I could find. If any of it is yours, tell me and I will put the credit right.',
  footage: '',
  callToAction: 'Like the video and subscribe for more!',
  keywords: '',
  hashtags: '',
  music: '',
  // For the "Tags" box of the upload form, not for the description.
  tags: '',
};
/** The parts of the owner's text that stay the same from video to video. */
export const STANDING_POST = ['fanText', 'footageText', 'callToAction', 'keywords', 'music'];

const RULE = '----------------';

/**
 * A team as a chapter names it: the short name the owner gave it for the match (GER), or its
 * full name. No short name is ever guessed: a wrong one would go public.
 */
export function teamShort(match, side) {
  return (match.short?.[side] ?? '').trim() || (side === 'away' ? match.away : match.home) || (side === 'away' ? 'Away' : 'Home');
}

/**
 * The chapter title for a card: "GER 1-0 NED" for a goal, with the teams' short names when the
 * match has them, and the taker, team and minute before the score for a missed penalty. A VAR
 * check is "VAR REACTION", what was decided and the minute, before the score.
 *
 * @param {{ home: string, away: string, short?: { home: string, away: string } }} match
 * @param {object} card
 */
export function cardTitle(match, card) {
  const score = `${teamShort(match, 'home')} ${card.homeScore ?? 0}-${card.awayScore ?? 0} ${teamShort(match, 'away')}`;
  if (card.type === 'goal' && goalType(card.goalType).missed) {
    const minute = minuteLabel(card.minute, card.added);
    return `PENALTY MISSED ${card.scorer || 'Unknown'} (${teamShort(match, card.team)}${minute ? `, ${minute}` : ''}), ${score}`;
  }
  if (card.type === 'goal') return score;
  if (card.type === 'red') {
    const minute = minuteLabel(card.minute, card.added);
    return `RED CARD ${card.player || 'Unknown'} (${teamShort(match, card.team)}${minute ? `, ${minute}` : ''}, ${redType(card.redType).label.toLowerCase()})`;
  }
  if (card.type === 'penalty') {
    const minute = minuteLabel(card.minute, card.added);
    return `PENALTY WON ${card.player || 'Unknown'} (${teamShort(match, card.team)}${minute ? `, ${minute}` : ''}), ${score}`;
  }
  if (card.type === 'var') {
    const minute = minuteLabel(card.minute, card.added);
    return `VAR REACTION${card.decision ? ` ${card.decision}` : ''}${minute ? ` (${minute})` : ''}, ${score}`;
  }
  return `FULL TIME ${score}`;
}

/** A chapter time as YouTube's own examples write it: 00:00, 12:34, 1:02:03. Whole seconds, rounded down. */
export function chapterTime(seconds) {
  const whole = Math.floor(seconds + 1e-6);
  const s = String(whole % 60).padStart(2, '0');
  const m = String(Math.floor(whole / 60) % 60).padStart(2, '0');
  const h = Math.floor(whole / 3600);
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
}

/**
 * Where each chapter starts. A chapter starts at each card. YouTube wants the first one at
 * 00:00, so when the video does not open with a card, one named "START" is added there.
 *
 * @param {{ kind: 'video' | 'card', seconds: number, title?: string }[]} items  in order, with the length each really came out at
 * @returns {{ at: number, title: string, seconds: number }[]} `seconds` is how long the chapter lasts
 */
export function chaptersOf(items) {
  const chapters = [];
  let at = 0;
  for (const item of items) {
    if (item.kind === 'card') chapters.push({ at, title: item.title || 'Card' });
    at += item.seconds;
  }
  if (chapters.length === 0 || Math.floor(chapters[0].at) > 0) chapters.unshift({ at: 0, title: 'START' });
  return chapters.map((chapter, i) => ({ ...chapter, seconds: (chapters[i + 1]?.at ?? at) - chapter.at }));
}

/**
 * Why YouTube would not show these chapters, in plain words, or '' when it would.
 * Its rules: the first at 00:00, at least three, each ten seconds or longer.
 */
export function chapterProblem(chapters) {
  if (chapters.length < MIN_CHAPTERS) return `YouTube shows chapters only when there are at least ${MIN_CHAPTERS}; this video has ${chapters.length}.`;
  const short = chapters.find((chapter) => chapter.seconds < MIN_CHAPTER_SECONDS - 0.01);
  if (short) return `YouTube shows chapters only when each lasts at least ${MIN_CHAPTER_SECONDS} seconds; "${short.title}" lasts ${Math.max(0, Math.round(short.seconds))}.`;
  return '';
}

/** Every credited streamer once, in the order they first appear. */
export function creditsOf(items) {
  const credits = [];
  for (const item of items) {
    const name = item.kind === 'video' ? (item.credit ?? '').trim() : '';
    if (name && !credits.some((known) => known.toLowerCase() === name.toLowerCase())) credits.push(name);
  }
  return credits;
}

/** The lines of a typed box that have something in them. */
const linesOf = (text) => String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);

/**
 * The whole text for under the video. A part with nothing in it is left out, with its heading.
 *
 * @param {{ kind: 'video' | 'card', seconds: number, credit?: string, title?: string }[]} items
 *   in order, with the length each one really came out at; none yet, before the video was first made
 * @param {Record<string, string>} [links]   a channel's address for a credited name, by the name in lower case
 * @param {Partial<Post>} [post]             the owner's own text
 * @param {string[]} [credits]               the streamers to list, when they are not to be taken from `items`:
 *   the page gives the timeline's own, so the list is right before the video is made and after it changes
 * @returns {string}
 */
export function buildDescription(items, links = {}, post = {}, credits = creditsOf(items)) {
  const own = { ...DEFAULT_POST, ...post };
  const parts = [];

  if (items.length > 0) parts.push(['TIMESTAMP', ...chaptersOf(items).map((chapter) => `${chapterTime(chapter.at)} ${chapter.title}`)]);

  // A channel is written as its address, which YouTube shows as the channel's name; a credit
  // that is not a channel in the sources list goes by its name alone.
  if (credits.length > 0) {
    parts.push(['FAN CHANNELS IN THE VIDEO 🎥', ...linesOf(own.fanText), '', ...credits.map((name) => links[name.toLowerCase()] ?? name)]);
  }

  const footage = linesOf(own.footage);
  if (footage.length > 0) parts.push(['SOURCE GOAL FOOTAGE 🎥', ...linesOf(own.footageText), '', ...footage]);

  const call = [...linesOf(own.callToAction), ...linesOf(own.title)];
  if (call.length > 0) parts.push(call);

  const last = [linesOf(own.keywords), linesOf(own.hashtags), linesOf(own.music)].filter((lines) => lines.length > 0);
  if (last.length > 0) parts.push(last.flatMap((lines, i) => (i === 0 ? lines : ['', ...lines])));

  return parts.length > 0 ? `${parts.map((lines) => lines.join('\n')).join(`\n\n${RULE}\n`)}\n` : '';
}

/** How many hashtags a text holds. */
export function countHashtags(text) {
  return (String(text ?? '').match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
}

/** A word or a name as a hashtag: its letters and digits run together, each word with a capital. */
function hashtag(text) {
  const words = String(text ?? '').normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length > 0 ? `#${words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('')}` : '';
}

/**
 * Hashtags worked out from a match, for the owner to change: the two clubs, the competition,
 * the fixture, and a few about fans reacting. YouTube shows up to three of a video's hashtags
 * by its title, so the clubs and the competition come first.
 *
 * @param {{ home: string, away: string, competition?: string }} match
 * @returns {string}
 */
export function suggestHashtags(match) {
  const tags = [
    hashtag(match.home), hashtag(match.away), hashtag(match.competition),
    match.home && match.away ? `${hashtag(match.home)}Vs${hashtag(match.away).slice(1)}` : '',
    '#FanReactions', '#FootballFans', '#MatchReactions', '#Football',
    match.home ? `${hashtag(match.home)}Fans` : '', match.away ? `${hashtag(match.away)}Fans` : '',
  ].filter(Boolean);
  return [...new Set(tags)].join(' ');
}

/** The tags in a typed box: split at commas and line ends, each once whatever its capitals. */
export function tagsOf(text) {
  const seen = new Set();
  return String(text ?? '').split(/[,\n]/).map((tag) => tag.trim()).filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()));
}

/**
 * Tags for the "Tags" box of YouTube's upload form, worked out from the match for the owner to
 * change: what somebody might type to find the video. The fixture both ways round, each club
 * with "fans" and "reaction", the competition, the score, the streamers in the video, then a
 * few general ones. They are plain words in lower case, the most telling first, and the list
 * stops before it would pass YouTube's limit.
 *
 * @param {{ home: string, away: string, competition?: string }} match
 * @param {{ home: number, away: number } | null} score
 * @param {string[]} [streamers]  the channels credited in the video
 * @returns {string[]}
 */
export function suggestTags(match, score, streamers = []) {
  const plain = (text) => String(text ?? '').normalize('NFC').replace(/[,<>"]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const [home, away, competition] = [plain(match.home), plain(match.away), plain(match.competition)];
  const both = home && away;
  const tags = [
    both && `${home} vs ${away}`, both && `${away} vs ${home}`,
    both && score && `${home} ${score.home}-${score.away} ${away}`,
    both && `${home} ${away} fan reactions`,
    home && `${home} fans`, away && `${away} fans`,
    home && `${home} fan reactions`, away && `${away} fan reactions`,
    home && `${home} reaction`, away && `${away} reaction`,
    home, away, competition, competition && `${competition} reactions`,
    'fan reactions', 'football fans react', 'match reactions', 'watchalong', 'watchalong reactions', 'goal reactions', 'football',
    ...streamers.map(plain),
  ].filter(Boolean);
  const kept = [];
  let length = 0;
  for (const tag of tagsOf(tags.join(','))) {
    // YouTube counts the commas between tags, and two more characters for a tag with a space in it.
    const cost = tag.length + (tag.includes(' ') ? 2 : 0) + (kept.length > 0 ? 1 : 0);
    if (length + cost > MAX_TAGS_LENGTH) break;
    kept.push(tag);
    length += cost;
  }
  return kept;
}

/** How much of YouTube's room for tags a typed box takes: the commas counted, and two more for each tag with a space in it. */
export function tagsLength(text) {
  const tags = tagsOf(text);
  return tags.reduce((sum, tag) => sum + tag.length + (tag.includes(' ') ? 2 : 0), 0) + Math.max(0, tags.length - 1);
}

/** The match's score: its full-time card's, else its last goal's, else none yet. */
function finalScore(match) {
  const cards = match.cards ?? [];
  // Without a full-time card, the goal with the most goals on it is the last one, whatever order the cards are in.
  const goals = cards.filter((card) => card.type === 'goal' && !goalType(card.goalType).missed);
  const total = (card) => (card.homeScore ?? 0) + (card.awayScore ?? 0);
  const last = cards.findLast((card) => card.type === 'fulltime') ?? goals.reduce((most, card) => (most && total(most) >= total(card) ? most : card), null);
  return last ? { home: last.homeScore ?? 0, away: last.awayScore ?? 0 } : null;
}

/** From this minute on, a goal that decides the result is a late one. */
export const LATE_MINUTE = 85;

/**
 * What happened in a match, worked out from its cards, so that a title claims only what the
 * cards say. What needs every goal (who came from behind, a late winner, who scored twice) is
 * said only when the match has a goal card for every goal of its score (`complete`): with one
 * missing, the order of the goals is not known, and nothing is guessed.
 *
 * @param {{ home: string, away: string, cards?: object[] }} match
 * @param {{ home: number, away: number } | null} [score]   the match's score, when the caller has it
 * @returns {{
 *   score: { home: number, away: number } | null, winner: 'home' | 'away' | null, margin: number, total: number, complete: boolean,
 *   goals: { side: 'home' | 'away', scorer: string, minute: string, kind: string, home: number, away: number }[],
 *   comeback: { side: 'home' | 'away', down: number } | null,
 *   levelled: { side: 'home' | 'away', down: number } | null,
 *   late: { side: 'home' | 'away', scorer: string, minute: string, kind: 'winner' | 'equaliser' } | null,
 *   scoredMore: { side: 'home' | 'away', scorer: string, goals: number }[],
 *   equalisers: number, penalties: number,
 *   ownGoals: { side: 'home' | 'away', scorer: string }[], missed: { side: 'home' | 'away', scorer: string }[],
 *   reds: { side: 'home' | 'away', player: string, minute: string }[],
 * }}
 *   `comeback`: the winner was behind, by `down` goals at most; `levelled`: in a draw, the side that
 *   scored last, and how far behind it had been; `scoredMore`: who scored two or more.
 */
export function matchStory(match, score = finalScore(match)) {
  const cards = match.cards ?? [];
  const story = {
    score, winner: null, margin: 0, total: 0, complete: false, goals: [], comeback: null, levelled: null, late: null,
    scoredMore: [], equalisers: 0, penalties: 0, ownGoals: [], missed: [],
    reds: cards.filter((card) => card.type === 'red').map((card) => ({ side: card.team, player: card.player ?? '', minute: minuteLabel(card.minute, card.added) })),
  };
  story.missed = cards.filter((card) => card.type === 'goal' && goalType(card.goalType).missed).map((card) => ({ side: card.team, scorer: card.scorer ?? '' }));
  if (!score) return story;
  story.winner = score.home > score.away ? 'home' : score.away > score.home ? 'away' : null;
  story.margin = Math.abs(score.home - score.away);
  story.total = score.home + score.away;

  // Each goal card carries the score after it, which is what puts the goals in order.
  const scored = cards
    .filter((card) => card.type === 'goal' && !goalType(card.goalType).missed)
    .map((card) => ({ card, home: card.homeScore ?? 0, away: card.awayScore ?? 0 }))
    .sort((a, b) => (a.home + a.away) - (b.home + b.away));
  // Every goal is there when the scores go up one at a time, to the right team, to the final score.
  const inStep = scored.every(({ card, home, away }, i) => {
    const before = i === 0 ? { home: 0, away: 0 } : scored[i - 1];
    return home === before.home + (card.team === 'home' ? 1 : 0) && away === before.away + (card.team === 'away' ? 1 : 0);
  });
  const last = scored.at(-1);
  story.complete = inStep && (last ? last.home === score.home && last.away === score.away : story.total === 0);
  if (!story.complete) return story;

  const other = (side) => (side === 'home' ? 'away' : 'home');
  story.goals = scored.map(({ card, home, away }) => ({ side: card.team, scorer: card.scorer ?? '', minute: minuteLabel(card.minute, card.added), kind: card.goalType, home, away }));
  story.equalisers = story.goals.filter((goal) => goal.home === goal.away).length;
  story.penalties = story.goals.filter((goal) => goal.kind === 'penalty').length;
  story.ownGoals = story.goals.filter((goal) => goal.kind === 'own-goal').map(({ side, scorer }) => ({ side, scorer }));
  // How far behind a side was at its worst.
  const down = (side) => Math.max(0, ...story.goals.map((goal) => goal[other(side)] - goal[side]));
  if (story.winner && down(story.winner) > 0) story.comeback = { side: story.winner, down: down(story.winner) };
  if (!story.winner && last) story.levelled = { side: last.card.team, down: down(last.card.team) };

  const counts = new Map();
  for (const goal of story.goals) {
    // An own goal is nobody's brace.
    if (goal.kind === 'own-goal' || !goal.scorer) continue;
    const key = `${goal.side}\n${goal.scorer.toLowerCase()}`;
    counts.set(key, { side: goal.side, scorer: goal.scorer, goals: (counts.get(key)?.goals ?? 0) + 1 });
  }
  story.scoredMore = [...counts.values()].filter((one) => one.goals >= 2).sort((a, b) => b.goals - a.goals);

  // A late goal counts only when it decided the result: the winner by one goal, or the equaliser.
  const decided = last && (last.card.minute ?? 0) >= LATE_MINUTE && (story.winner ? story.margin === 1 && last.card.team === story.winner : true);
  if (decided) story.late = { side: last.card.team, scorer: last.card.scorer ?? '', minute: minuteLabel(last.card.minute, last.card.added), kind: story.winner ? 'winner' : 'equaliser' };
  return story;
}

/**
 * Whose fans are in a video: each credited streamer counted by the club marked for them on the
 * Sources page. A club is matched to a team of the match by its name, capitals aside, and never
 * by a guess: a streamer with no club is `unknown`, and one whose club is not playing is listed
 * under that club's name.
 *
 * @param {{ home: string, away: string }} match
 * @param {string[][]} streamers   for each streamer credited in the video, the clubs marked for them ([] for none)
 * @returns {{ home: number, away: number, others: { club: string, count: number }[], unknown: number, known: boolean }}
 *   `known`: at least one streamer has a club, so the counts say something
 */
export function fansIn(match, streamers = []) {
  const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase() && String(a ?? '').trim() !== '';
  const fans = { home: 0, away: 0, others: [], unknown: 0, known: false };
  for (const clubs of streamers) {
    const marked = (clubs ?? []).map((club) => String(club ?? '').trim()).filter(Boolean);
    if (marked.length === 0) fans.unknown += 1;
    else if (marked.some((club) => same(club, match.home))) fans.home += 1;
    else if (marked.some((club) => same(club, match.away))) fans.away += 1;
    else {
      const found = fans.others.find((one) => same(one.club, marked[0]));
      if (found) found.count += 1;
      else fans.others.push({ club: marked[0], count: 1 });
    }
  }
  fans.known = fans.home + fans.away + fans.others.length > 0;
  return fans;
}

// How fans feel, by what happened to their club. Plain words with a face each; which one a
// match gets follows from the match (`chosen`), so two videos do not read the same.
const FEEL = {
  lostBig: ['HUMILIATED 😳', 'IN MELTDOWN 🤬', 'DEVASTATED 😭', 'SPEECHLESS 😶', 'IN AGONY 😱'],
  lostTwo: ['FUMING 🤬', 'FURIOUS 😡', 'MISERABLE 😖', 'STUNNED 😧'],
  lostOne: ['GUTTED 💔', 'HEARTBROKEN 💔', 'DEJECTED 😔', 'CRUSHED 😩'],
  wonBig: ['IN DREAMLAND 🤩', 'GO WILD 🔥', 'ECSTATIC 😍', 'BUZZING 🤩'],
  wonTwo: ['BUZZING 😎', 'GO WILD 🎉', 'DELIGHTED 😁', 'ALL SMILES 😁'],
  wonOne: ['RELIEVED 😅', 'ERUPT 🔥', 'OVER THE MOON 🌙', 'CELEBRATE 🎉'],
  levelled: ['RELIEVED 😅', 'ERUPT 🔥', 'CAN\'T BELIEVE IT 😳'],
  pegged: ['FUMING 🤬', 'STUNNED 😧', 'GUTTED 💔'],
  drew: ['FRUSTRATED 😤', 'SALTY 🧂', 'CAN\'T BELIEVE IT 😳'],
  goalless: ['BORED 😴', 'FRUSTRATED 😤'],
  watching: ['CAN\'T BELIEVE IT 😳', 'STUNNED 😲', 'SPEECHLESS 😶'],
};
// What a win is called by its size, and the word that joins it to the loser ("rout of", "win over").
const RESULT = { big: ['THRASHING OF', 'ROUT OF', 'DEMOLITION OF'], two: ['WIN OVER'], one: ['NARROW WIN OVER', 'WIN OVER'] };

/** A number that follows from a text, so a choice among words is the same every time for the same match. */
function seedOf(text) {
  let seed = 7;
  for (const letter of text) seed = (seed * 31 + letter.codePointAt(0)) % 1_000_003;
  return seed;
}

/** How many title ideas are offered at most. */
export const MAX_TITLE_IDEAS = 10;

/**
 * Ideas for the video's title, worked out from the match and true to it: nobody is
 * "humiliated" by a draw or a one-goal game, a comeback is one only when the goals say so, and
 * a club's fans are named only when the video has a streamer marked as one of them. They are
 * starting points in the shapes such videos often have (whose fans feel what, or what happened,
 * then the score and what kind of video it is); the owner picks one and makes it theirs.
 * Nothing is sent anywhere to make them.
 *
 * @param {{ home: string, away: string, competition?: string, cards?: object[] }} match
 * @param {{ home: number, away: number } | null} score  the match's score, or null when it has none yet
 * @param {ReturnType<typeof fansIn> | null} [fans]   whose fans are in the video; without it no club's fans are named
 * @returns {string[]}
 */
export function titleIdeas(match, score, fans = null) {
  const name = { home: match.home || 'Home', away: match.away || 'Away' };
  const NAME = { home: name.home.toUpperCase(), away: name.away.toUpperCase() };
  if (!score) return [`${NAME.home} v ${NAME.away} 🔥 FANS REACT LIVE | MATCH REACTIONS`, `${NAME.home} vs ${NAME.away}: EVERY FAN REACTION | WATCHALONG REACTIONS`];

  const story = matchStory(match, score);
  const line = `${name.home} ${score.home}-${score.away} ${name.away}`;
  const competition = String(match.competition ?? '').trim().toUpperCase();
  const seed = seedOf(`${line}|${competition}`);
  let turn = 0;
  // Each choice takes the next word of its list, starting where this match starts.
  const chosen = (list) => list[(seed + (turn += 1)) % list.length];
  const has = (side) => Boolean(fans?.known) && fans[side] > 0;
  const others = fans?.known ? fans.others : [];
  const other = (side) => (side === 'home' ? 'away' : 'home');
  // What kind of video it is, with the competition when it fits in the title.
  const ending = (start) => {
    const full = `${start} | ${competition} FAN REACTIONS`;
    return competition && full.length <= MAX_TITLE ? full : `${start} | FAN REACTIONS`;
  };
  const ideas = [];
  const add = (idea) => {
    if (idea.length <= MAX_TITLE && !ideas.includes(idea)) ideas.push(idea);
  };

  const { winner, margin } = story;
  const loser = winner ? other(winner) : null;
  const [won, lost] = [Math.max(score.home, score.away), Math.min(score.home, score.away)];
  const size = margin >= 3 ? 'Big' : margin === 2 ? 'Two' : 'One';
  const [result, over] = winner ? chosen(RESULT[size.toLowerCase()]).split(/ (?=\S+$)/) : ['', ''];
  /** How a side's fans feel about this result. */
  const feeling = (side) => {
    if (winner) return chosen(FEEL[`${side === winner ? 'won' : 'lost'}${size}`]);
    if (story.total === 0) return chosen(FEEL.goalless);
    if (story.levelled) return chosen(story.levelled.side === side ? FEEL.levelled : FEEL.pegged);
    return chosen(FEEL.drew);
  };
  const scorer = (one) => one.scorer.toUpperCase();

  // 1. Whose fans feel what: the losing side first, which is the louder video.
  for (const side of winner ? [loser, winner] : ['home', 'away']) {
    if (has(side)) add(ending(`${NAME[side]} FANS ${feeling(side)} REACTIONS TO ${line}`));
  }
  if (has('home') && has('away')) {
    const [first, second] = winner ? [loser, winner] : ['home', 'away'];
    const after = winner ? `${won}-${lost} ${result}` : `${score.home}-${score.away} DRAW`;
    add(`${NAME[first]} FANS ${feeling(first)} ${NAME[second]} FANS ${feeling(second)} AFTER ${after} | REACTIONS`);
  }
  // Fans of a club that is not playing: said to be watching, and no more than that.
  for (const { club } of others) {
    const what = winner ? `${NAME[winner]}'S ${won}-${lost} ${result}` : line;
    add(ending(`${club.toUpperCase()} FANS ${chosen(FEEL.watching)} WATCHING ${what}`));
  }

  // 2. What happened, when the goals say so.
  const fansOf = (side) => (side && has(side) ? `${NAME[side]} FANS` : 'FANS');
  if (story.comeback) {
    const { side, down } = story.comeback;
    add(`${NAME[side]} COME BACK FROM ${down} DOWN TO WIN ${won}-${lost} 😱 ${fansOf(other(side))} ${has(other(side)) ? feeling(other(side)) : 'CAN\'T BELIEVE IT'} | REACTIONS`);
  }
  if (story.late) {
    const { side, minute, kind } = story.late;
    const who = story.late.scorer && !story.ownGoals.some((own) => own.scorer === story.late.scorer) ? `${scorer(story.late)} ` : '';
    add(`${minute} ${kind.toUpperCase()}! 😱 ${who}SENDS ${fansOf(side)} WILD | ${line} REACTIONS`);
  }
  const most = story.scoredMore[0];
  if (most) {
    const feat = most.goals >= 3 ? 'HAT-TRICK' : 'BRACE';
    add(`${scorer(most)} ${feat}! 🔥 ${fansOf(most.side)} REACT TO ${line} | FAN REACTIONS`);
  }
  const red = story.reds[0];
  if (red) add(`RED CARD${red.player ? ` FOR ${red.player.toUpperCase()}` : ''}! 🟥 ${fansOf(red.side)} REACT TO ${line} | FAN REACTIONS`);
  const own = story.ownGoals[0];
  if (own) add(`${own.scorer ? `${scorer(own)} ` : ''}OWN GOAL 😬 FANS REACT TO ${line} | FAN REACTIONS`);
  const miss = story.missed[0];
  if (miss) add(`${miss.scorer ? `${scorer(miss)} MISSES A PENALTY` : 'PENALTY MISSED'} 😱 ${fansOf(miss.side)} REACT TO ${line} | FAN REACTIONS`);

  // 3. The result alone, which is true whoever is in the video.
  if (winner) add(ending(`FANS REACT TO ${NAME[winner]}'S ${won}-${lost} ${result} ${over} ${NAME[loser]} ${margin >= 3 ? '🔥' : '😱'}`));
  else add(ending(`${story.total > 0 ? 'WHAT A GAME' : 'NOTHING BETWEEN THEM'} 😱 FANS REACT TO ${line}`));
  if (story.total >= 5 && margin <= 1) add(`${story.total}-GOAL THRILLER 🤯 FANS REACT TO ${line} | FAN REACTIONS`);
  add(`${line}: EVERY FAN REACTION${story.total > 0 ? ' TO EVERY GOAL' : ''} | WATCHALONG REACTIONS`);
  add(`${line} | FAN REACTIONS`);
  return ideas.slice(0, MAX_TITLE_IDEAS);
}
