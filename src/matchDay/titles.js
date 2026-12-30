// Is a live stream about this match? Told from its title alone, and when it began. A fan channel
// can be live during its club's match with a Q&A, or never stop being live at all (AFTV 24/7).
//
// The answer is one of three, and only the first is ever recorded without the owner saying so:
//   'match'    the title names this match
//   'unsure'   it may be: "LIVE WATCHALONG", or a title that says nothing
//   'other'    it is about something else
//
// No Node imports.

/** What people write for a club besides its name. Only what can hardly mean anything else: "United" and "FCB" are not here. */
const SHORT = {
  Barcelona: ['barca', 'fc barcelona'],
  'Real Madrid': ['madrid', 'rma'],
  'Manchester United': ['man united', 'man utd', 'man u', 'manchester utd', 'mufc'],
  'Manchester City': ['man city', 'mcfc'],
  Arsenal: ['afc arsenal', 'gunners'],
  Chelsea: ['cfc'],
  Liverpool: ['lfc'],
  'Tottenham Hotspur': ['tottenham', 'spurs', 'thfc'],
  'Paris Saint-Germain': ['psg', 'paris sg', 'paris saint germain'],
  'Bayern Munich': ['bayern', 'bayern munchen', 'fc bayern'],
  'Atlético Madrid': ['atletico', 'atleti', 'atletico de madrid'],
  'Athletic Club': ['athletic bilbao', 'bilbao'],
  'Borussia Dortmund': ['dortmund', 'bvb'],
  'Bayer Leverkusen': ['leverkusen'],
  'RB Leipzig': ['leipzig'],
  Inter: ['inter milan', 'internazionale'],
  Milan: ['ac milan'],
  Juventus: ['juve'],
  'Sporting CP': ['sporting lisbon', 'sporting'],
  'PSV Eindhoven': ['psv'],
  'Real Betis': ['betis'],
  'Real Sociedad': ['sociedad'],
  'Newcastle United': ['newcastle', 'nufc'],
  'Leeds United': ['leeds'],
  'Nottingham Forest': ['nottm forest', 'forest'],
  'Crystal Palace': ['palace'],
  'Aston Villa': ['villa', 'avfc'],
  'Ipswich Town': ['ipswich'],
  'Hull City': ['hull'],
  'Coventry City': ['coventry'],
  'Rayo Vallecano': ['rayo'],
  'Racing Santander': ['racing'],
  'Celta Vigo': ['celta'],
  'Deportivo Alavés': ['alaves'],
  'Shakhtar Donetsk': ['shakhtar'],
  'Slavia Prague': ['slavia'],
  'Club Brugge': ['brugge', 'bruges'],
  'Bodø/Glimt': ['bodo', 'glimt'],
};
/** Clubs whose name is also an ordinary word or place, so it says nothing about another match ("como" is "how" in Spanish). */
const WORDS = new Set(['Como', 'Lens', 'Viking', 'Sabah', 'Valencia', 'Racing Santander']);

/** "BARÇA vs. Getafe!" becomes " barca vs getafe ". Letters that do not come apart into a plain one are written out. */
export const plain = (text) => ` ${String(text ?? '').toLowerCase().replace(/ø/g, 'o').replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

const namesOf = (club) => [club, ...(SHORT[club] ?? [])].map(plain).filter((name) => name.trim()).sort((a, b) => b.length - a.length);

/** The club of the list that was typed, by its name or a short one ("barca"); what was typed when none is. */
export function clubNamed(typed, clubs) {
  const text = plain(typed);
  return clubs.find((club) => plain(club) === text) ?? clubs.find((club) => namesOf(club).includes(text)) ?? String(typed ?? '').trim();
}

/**
 * Which of `clubs` a title names. A longer name is taken out before a shorter one is looked for, so
 * "Atletico Madrid" is not also Real Madrid's "Madrid", nor "Inter Milan" also Milan.
 */
export function clubsIn(title, clubs) {
  let text = plain(title).replace(/ /g, '  ');
  const found = new Set();
  const names = [...new Set(clubs)].flatMap((club) => namesOf(club).map((name) => ({ club, name: name.replace(/ /g, '  ') })));
  for (const { club, name } of names.sort((a, b) => b.name.length - a.name.length)) {
    if (!text.includes(name)) continue;
    found.add(club);
    text = text.replaceAll(name, '  |  ');
  }
  return found;
}

const VERSUS = / (?:vs|v|versus|x|against) /;
const SCORED = /\p{L}\s+\d{1,2}\s*[-–:]\s*\d{1,2}\s+\p{L}/u;
const WATCHING = / (?:watch ?along|watch party|hate ?along|live reaction|live reactions|live commentary|matchday live|match day live) /;
const NOT_THE_MATCH = / (?:q a|q and a|qna|ama|preview|predictions?|press conference|podcast|transfers?|transfer news|post match|full time|debate|phone in|fan cam|career mode|ea fc|fc 2\d|fifa|women|womens|u ?1[789]|u ?2[0-3]|24 7) /;

/** A stream that had been live for longer than this at kick-off was not begun for the match. */
export const LONG_LIVE = 6 * 3600_000;

/**
 * @param {string} title
 * @param {object} match
 * @param {string} match.home
 * @param {string} match.away
 * @param {string[]} [match.clubs]    every club known, to notice a title about another match
 * @param {string | null} [match.started]   when the stream began, as an ISO time
 * @param {number} [match.kickoff]    in milliseconds
 * @returns {'match' | 'unsure' | 'other'}
 */
export function readTitle(title, { home, away, clubs = [], started = null, kickoff = 0 }) {
  const text = plain(title);
  const named = clubsIn(title, [home, away, ...clubs]);
  const both = named.has(home) && named.has(away);
  const elsewhere = [...named].some((club) => club !== home && club !== away && !WORDS.has(club));
  const off = NOT_THE_MATCH.test(text);
  if (!both) {
    if (off && !WATCHING.test(text)) return 'other';
    return elsewhere && (VERSUS.test(text) || SCORED.test(title)) ? 'other' : 'unsure';
  }
  if (off) return 'unsure';
  if (started && kickoff && kickoff - Date.parse(started) > LONG_LIVE) return 'unsure';
  return 'match';
}
