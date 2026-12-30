// The rows of the Sources page against the list the server holds (web/src/sourcesRows.js).
import { describe, expect, it } from 'vitest';
import { takeList } from '../web/src/sourcesRows.js';

const channel = (id, change = {}) => ({ id, name: `Channel ${id}`, url: `https://www.youtube.com/@${id}`, status: 'agreed', note: '', clubs: [], favourite: false, ...change });
const copy = (value) => JSON.parse(JSON.stringify(value));

describe('the Sources page after the saved list changed', () => {
  it('takes what came from elsewhere, so its next whole save cannot write the old list back', () => {
    const before = [channel('a'), channel('b')];
    const rows = copy(before);
    // A star set on this page, and meanwhile a club and a new channel from the other PC.
    rows[0].favourite = true;
    const fresh = [channel('a', { favourite: true }), channel('b', { clubs: ['Porto'] }), channel('c')];
    expect(takeList(rows, before, fresh)).toEqual(fresh);
  });

  it('keeps what is typed and not saved, thing by thing, and rows that are new here', () => {
    const before = [channel('a'), channel('b')];
    const rows = [...copy(before), channel('new', { name: '' })];
    rows[0].name = 'Typed';
    const row = rows[0];
    const shown = takeList(rows, before, [channel('a', { clubs: ['Porto'] }), channel('b')]);
    expect(shown).toEqual([channel('a', { name: 'Typed', clubs: ['Porto'] }), channel('b'), channel('new', { name: '' })]);
    expect(shown[0]).toBe(row); // the same row, so the box being typed in is not made again
  });

  it('takes a channel removed elsewhere off the page, unless something was typed in it', () => {
    const before = [channel('a'), channel('b'), channel('c')];
    const rows = copy(before);
    rows[2].url = 'https://www.youtube.com/@corrected';
    expect(takeList(rows, before, [channel('a')]).map((row) => row.id)).toEqual(['a', 'c']);
  });

  it('is word for word the saved list when nothing was typed, so the page says nothing is unsaved', () => {
    const before = [channel('a')];
    // A row whose keys are in another order, as one added on the page and then synced has.
    const rows = [{ favourite: false, clubs: [], id: 'a', url: before[0].url, name: 'Channel a', status: 'agreed', note: '' }];
    const fresh = [channel('a', { note: 'said yes' })];
    expect(JSON.stringify(takeList(rows, before, fresh))).toBe(JSON.stringify(fresh));
  });
});
