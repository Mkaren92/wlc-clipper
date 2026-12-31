// The draft of a match's video from its marked clips (src/compilation/draft.js).
import { describe, expect, it } from 'vitest';
import { parseMatch } from '../src/cards/match.js';
import { cardsGaps, cardsProblem, draftOf, draftProblem, fillFromNames, forMatch, matchFromActions, minuteOf, readScore, standingsOf } from '../src/compilation/draft.js';
import { parseTimeline } from '../src/compilation/timeline.js';

const clip = (source) => ({ file: `${source}_aaaaaaaaaaa_mark-h1-21m08s.mp4`, source, credit: source.toUpperCase() });
const action = (time, seconds, half, more) => ({ name: time, time, seconds, half, kind: 'goal', team: 'home', who: 'Scorer', label: '', clips: [], missing: [], ...more });
const teams = [{ club: 'Arsenal', streamers: ['ann', 'both'] }, { club: 'Fulham', streamers: ['fred', 'both'] }];
const sources = [{ id: 'fan', clubs: ['Fulham'] }, { id: 'none', clubs: [] }];
const icon = 'data:image/png;base64,iVBORw0KGgo=';
const library = {
  leagues: [{ id: 'pl', name: 'Premier League' }, { id: 'cl', name: 'Champions League' }],
  clubs: [{ name: 'Fulham', league: 'pl', colour: '#ffffff', icon: '' }, { name: 'Arsenal', league: 'cl', colour: '#111111', icon: '' }, { name: 'Arsenal', league: 'pl', colour: '#ee0000', icon }],
};
const cardsOf = ({ match }) => match.cards.map((card) => [card.type, card.minute, card.added, card.homeScore, card.awayScore]);

describe('the draft of a video', () => {
  it('writes a minute as football does', () => {
    expect(minuteOf('21:08')).toEqual({ minute: 22, added: null });
    expect(minuteOf('21:00')).toEqual({ minute: 21, added: null });
    expect(minuteOf('0:30')).toEqual({ minute: 1, added: null });
    expect(minuteOf('45+2')).toEqual({ minute: 45, added: 2 });
    expect(minuteOf('45+1:40')).toEqual({ minute: 45, added: 2 });
    expect(minuteOf('46:40', 'first')).toEqual({ minute: 45, added: 2 });
    expect(minuteOf('46:40', 'second')).toEqual({ minute: 47, added: null });
    expect(minuteOf('90+3:10')).toEqual({ minute: 90, added: 4 });
  });

  it('puts the actions in the order of the match, and counts only goals that went in', () => {
    const draft = draftOf({ home: 'Fulham', away: 'Arsenal', actions: [
      action('46:10', 2770, 'second', { team: 'away' }),
      action('80:00', 4800, 'second', { kind: 'red', team: 'home', type: 'second-yellow' }),
      action('45+2', 2820, 'first'),
      action('70:00', 4200, 'second', { type: 'penalty-miss' }),
      action('71:00', 4260, 'second', { type: 'disallowed', team: 'away', label: '11' }),
      action('60:00', 3600, 'second', { kind: 'penalty' }),
      action('62:00', 3720, 'second', { kind: 'var', team: null }),
    ] });
    expect(cardsOf(draft)).toEqual([
      ['goal', 45, 2, 1, 0], ['goal', 47, null, 1, 1], ['penalty', 60, null, 1, 1], ['var', 62, null, 1, 1], ['goal', 70, null, 1, 1], ['goal', 71, null, 1, 1], ['red', 80, null, 1, 1],
      ['fulltime', undefined, undefined, 1, 1],
    ]);
    expect(draft.match.cards[6]).toMatchObject({ redType: 'second-yellow' });
    expect(draft.match.cards.at(-1)).toMatchObject({ homeScorers: ["Scorer 45+2'"], awayScorers: ["Scorer 47'"] });
  });

  it('takes the rest of a card as it was entered, and counts on from a score that was given', () => {
    const draft = draftOf({ home: 'Fulham', away: 'Arsenal', actions: [
      action('10:00', 600, 'first', { assist: ' Rice ' }),
      action('12:00', 720, 'first', { kind: 'var', team: null, score: { home: 0, away: 0 } }), // the goal was cancelled
      action('20:00', 1200, 'first', { team: 'away', type: 'own-goal', assist: 'Nobody' }),
      action('30:00', 1800, 'first', { kind: 'red', showScore: true }),
    ] });
    expect(cardsOf(draft).map((card) => card.slice(3))).toEqual([[1, 0], [0, 0], [0, 1], [0, 1], [0, 1]]);
    expect(draft.match.cards.map((card) => card.assist ?? card.showScore)).toEqual(['Rice', undefined, '', true, undefined]);
    expect(draft.notes.some((note) => /full-time card says/.test(note))).toBe(false);
  });

  it('makes the full-time card from the goals, or as the owner said it', () => {
    const actions = [action('10:00', 600, 'first')];
    const last = (fullTime) => { const draft = draftOf({ home: 'Fulham', away: 'Arsenal', actions, fullTime }); return { ...draft, card: draft.match.cards.at(-1) }; };
    expect(last(null).card).toMatchObject({ homeScore: 1, awayScore: 0, homeScorers: ["Scorer 10'"], awayScorers: [] });
    expect(last({ kind: 'fulltime' }).card).toMatchObject({ homeScore: 1, awayScore: 0, homeScorers: ["Scorer 10'"] });
    const said = last({ score: { home: 2, away: 1 }, scorers: { home: ["Bassey 12', 80'"], away: ["Saka 90'"] } });
    expect(said.card).toMatchObject({ homeScore: 2, awayScore: 1, homeScorers: ["Bassey 12', 80'"], awayScorers: ["Saka 90'"] });
    expect(said.score).toEqual({ home: 2, away: 1 });
    expect(said.notes).toContain('The full-time card says 2–1, and the last action leaves the match at 1–0. Is that right?');
    expect(parseMatch({ ...said.match, id: 'fulham-vs-arsenal' }).cards).toHaveLength(2);
  });

  it('says how a match stands while its actions are being entered', () => {
    const one = (id, more) => ({ id, kind: 'goal', team: 'home', time: '', note: '', at: 1, ...more });
    const { after, score, scorers } = standingsOf([
      one('late', { at: 50, note: 'Late' }), // no time yet: after those that have one
      one('second', { time: '46:10', team: 'away', note: 'Saka', at: 40 }),
      one('added', { time: '45+2:00', note: 'Bassey', type: 'penalty', at: 60 }),
      one('missed', { time: '50:00', type: 'penalty-miss' }),
      one('side', { team: null, at: 70 }),
      one('end', { kind: 'fulltime', team: null, score: { home: 9, away: 9 } }),
    ]);
    expect([...after]).toEqual([['added', { home: 1, away: 0 }], ['second', { home: 1, away: 1 }], ['missed', { home: 1, away: 1 }], ['late', { home: 2, away: 1 }], ['side', { home: 2, away: 1 }]]);
    expect(score).toEqual({ home: 2, away: 1 });
    expect(scorers.away).toEqual(["Saka 47'"]);
    expect(scorers.home).toHaveLength(2);
    expect(scorers.home).toEqual(expect.arrayContaining(["Bassey 45+2' (pen)", 'Late']));
    expect(standingsOf([])).toMatchObject({ score: { home: 0, away: 0 }, scorers: { home: [], away: [] } });
  });

  it('makes a match of what was entered, and keeps what was set for its teams when made again', () => {
    const entered = (id, kind, time, more) => ({ id, kind, time, team: 'home', note: '', at: 1, ...more });
    const actions = [
      entered('xred00001', 'red', '90+5', { team: 'away', note: 'Late', type: 'straight', at: 9 }),
      entered('xgoal0001', 'goal', '12:10', { note: 'Smith', assist: 'Jones' }),
      entered('xgoal0002', 'goal', '30:00', { team: 'away', note: 'Never', type: 'disallowed' }),
      entered('xpen00001', 'penalty', '', { note: 'Brown', at: 5 }),
      entered('xvar00001', 'var', '50:00', { team: null, note: 'No goal' }),
      entered('xother001', 'other', '51:00'),
    ];
    const made = matchFromActions({ home: 'Fulham', away: 'Arsenal', actions, library });
    expect(made.cards.map((card) => [card.id, card.type, card.minute ?? null, card.added ?? null, card.homeScore, card.awayScore])).toEqual([
      ['xgoal0001', 'goal', 13, null, 1, 0], ['xgoal0002', 'goal', 30, null, 1, 0], ['xvar00001', 'var', 50, null, 1, 0],
      ['xred00001', 'red', 90, 5, 1, 0], ['xpen00001', 'penalty', null, null, 1, 0], ['fulltime', 'fulltime', null, null, 1, 0],
    ]);
    expect(made.cards.at(-1).homeScorers).toEqual(["Smith 13'"]);
    expect(made).toMatchObject({ competition: 'Premier League', icons: { away: icon } });
    const before = parseMatch({ ...made, id: 'one', away: 'The Arsenal', competition: 'Cup', short: { home: 'FUL', away: 'ARS' }, colours: { home: '#123456', away: '#654321' }, cards: [] });
    const end = entered('xend00001', 'fulltime', '', { score: { home: 2, away: 0 }, scorers: { home: ['By hand'], away: [] } });
    const again = matchFromActions({ home: 'Fulham', away: 'Arsenal', actions: [...actions, end], library, before });
    expect(again).toMatchObject({ away: 'The Arsenal', competition: 'Cup', short: { home: 'FUL' }, colours: { home: '#123456', away: '#654321' }, icons: { away: icon } });
    const noLogo = { ...before, icons: { home: '', away: '' } };
    expect(matchFromActions({ home: 'Fulham', away: 'Arsenal', actions, library, before: noLogo })).toMatchObject({ colours: { home: '#123456', away: '#ee0000' }, icons: { away: icon } }); // given a logo in the list since
    expect(again.cards.at(-1)).toMatchObject({ id: 'fulltime', homeScore: 2, homeScorers: ['By hand'] });
    expect(() => parseMatch({ ...again, id: 'one' })).not.toThrow();
    expect(cardsProblem([entered('xother001', 'other', '5')])).toMatch(/has a card/);
    expect(cardsProblem([entered('xgoal0001', 'goal', '5', { team: null })])).toBe('Choose the team first: Goal 5.');
    expect(cardsProblem([end])).toBe('');
    expect(cardsGaps(actions)).toEqual(['No minute on the card: Penalty won.', '“Other” has no card.']);
  });

  it("puts the action's team's streamers first, in the order of the Teams page, then fans, then the rest", () => {
    const clips = ['none', 'fan', 'fred', 'both', 'ann'].map(clip);
    const order = (team) => draftOf({ home: 'Fulham', away: 'Arsenal', teams, sources, actions: [action('21:08', 1268, 'first', { team, clips })] })
      .items.filter((item) => item.kind === 'video').map((item) => item.credit);
    expect(order('away')).toEqual(['ANN', 'BOTH', 'FRED', 'FAN', 'NONE']);
    expect(order('home')).toEqual(['FRED', 'BOTH', 'ANN', 'FAN', 'NONE']);
  });

  it('is a match and a timeline that can be saved, with the clubs filled in', () => {
    const { match, items, clips } = draftOf({ home: 'Fulham', away: ' Arsenal ', teams, sources, library, actions: [action('21:08', 1268, 'first', { clips: [clip('ann')] }), action('60:00', 3600, 'second', { kind: 'var', team: null })] });
    expect(parseMatch({ ...match, id: 'fulham-vs-arsenal' })).toMatchObject({ away: 'Arsenal', competition: 'Premier League', colours: { home: '#ffffff', away: '#ee0000' }, icons: { home: '', away: icon } });
    const saved = parseTimeline({ id: 'x', name: 'Fulham v Arsenal', items: forMatch(items, 'fulham-vs-arsenal') });
    expect(saved.items.map((item) => item.kind)).toEqual(['card', 'video', 'card', 'card']);
    expect(new Set([...saved.items, ...match.cards].map((one) => one.id)).size).toBe(saved.items.length + match.cards.length);
    expect(clips).toBe(1);
  });

  it('leaves the competition empty when the clubs meet in two', () => {
    const both = { ...library, clubs: [...library.clubs, { name: 'Fulham', league: 'cl', colour: '#ffffff', icon: '' }] };
    expect(draftOf({ home: 'Fulham', away: 'Arsenal', library: both, actions: [action('21:08', 1268, 'first')] }).match.competition).toBe('');
  });

  it('says what the owner should look at', () => {
    const { notes, match, items } = draftOf({ home: 'Fulham', away: 'Arsenal', library, actions: [
      action('21:08', 1268, 'first', { who: '', label: '01', clips: [clip('ann')], missing: ['Fred'] }),
      action('30:00', 1800, 'first', { kind: 'other', team: null, clips: [clip('ann'), clip('fred')] }),
      action('50:00', 3000, 'second', { clips: [{ ...clip('gone'), credit: '', source: null }] }),
      action('55:00', 3300, 'second'),
    ] });
    const text = notes.join('\n');
    expect(text).toMatch(/21:08: its clips are named 0–1, and the goals here make it 1–0/);
    expect(text).toMatch(/21:08: no clip from Fred/);
    expect(text).toMatch(/30:00: there is no card for “Other”, so its 2 clips are left out/);
    expect(text).toMatch(/gone_\S+ has no credit/);
    expect(text).toMatch(/55:00: no clips yet, only its card/);
    expect(text).toMatch(/No name on the card at 21:08\./);
    expect(text).toMatch(/Fulham has no logo/);
    // No "Unknown" on the last card, and the score still counts the goal.
    expect(match.cards.at(-1)).toMatchObject({ homeScore: 3, homeScorers: ["Scorer 50', 55'"] });
    expect(items.filter((item) => item.kind === 'video')).toHaveLength(2);
  });

  it('is refused until it is known what happened, and when a compilation could not hold it', () => {
    const one = (more) => draftProblem({ home: 'A', away: 'B', actions: [action('21:08', 1268, 'first', more)] });
    expect(draftProblem({ home: 'A', away: '', actions: [] })).toMatch(/both teams/);
    expect(draftProblem({ home: 'A', away: 'a', actions: [] })).toMatch(/the same/);
    expect(one({ kind: '' })).toBe('Say what happened at 21:08.');
    expect(one({ team: null })).toBe('Choose the team at 21:08.');
    expect(one({ kind: 'var', team: null })).toBe('');
    expect(one({ kind: 'other', team: null })).toMatch(/None/);
    expect(() => draftOf({ home: 'A', away: 'B', actions: [action('21:08', 1268, 'first', { clips: Array.from({ length: 199 }, () => clip('ann')) })] })).toThrow(/201 cards and clips/);
  });

  it('reads goals from clips named by the score after them, and changes nothing that was said', () => {
    expect([readScore('10'), readScore('2-1'), readScore('2 : 1'), readScore('Goal 1'), readScore('100')]).toEqual([{ home: 1, away: 0 }, { home: 2, away: 1 }, { home: 2, away: 1 }, null, null]);
    const unsaid = (time, seconds, half, label, more) => action(time, seconds, half, { kind: '', team: null, label, ...more });
    const filled = fillFromNames([
      unsaid('70:00', 4200, 'second', '21'), unsaid('21:08', 1268, 'first', '10'), unsaid('50:00', 3000, 'second', '11'),
      unsaid('60:00', 3600, 'second', 'red card'), unsaid('80:00', 4800, 'second', '41'), unsaid('85:00', 5100, 'second', '31', { kind: 'var' }),
    ]);
    expect(filled.map((one) => [one.time, one.kind, one.team])).toEqual([
      ['21:08', 'goal', 'home'], ['50:00', 'goal', 'away'], ['60:00', '', null], ['70:00', 'goal', 'home'], ['80:00', '', null], ['85:00', 'var', null],
    ]);
  });
});
