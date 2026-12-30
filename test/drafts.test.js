// What the Cards, Combine and Compilations pages keep of work that is not saved yet.
import { describe, expect, it } from 'vitest';
import { createDrafts } from '../web/src/drafts.js';

const text = ({ made: _made, ...own }) => JSON.stringify(own);
const a = { id: 'a', name: 'A', made: null };
const b = { id: 'b', name: 'B', made: null };

describe('work that is not saved yet', () => {
  it('stays when another one is opened, and when the open one is opened again', () => {
    const drafts = createDrafts(text, { held: ['made'] });
    drafts.open(a);
    expect([drafts.unsaved.value, drafts.waiting()]).toEqual([false, false]);
    drafts.current.value.name = 'A, changed';
    drafts.open(a);
    expect(drafts.current.value.name).toBe('A, changed');
    drafts.open(b);
    expect([drafts.unsaved.value, drafts.waiting(), Object.keys(drafts.kept)]).toEqual([false, true, ['a']]);
    // Back again, with what the server made of it meanwhile.
    drafts.open({ ...a, made: 'video 2' });
    expect(drafts.current.value).toEqual({ id: 'a', name: 'A, changed', made: 'video 2' });
    expect([drafts.unsaved.value, Object.keys(drafts.kept)]).toEqual([true, []]);
    drafts.current.value.name = 'A';
    expect(drafts.unsaved.value).toBe(false);
    expect(a.name).toBe('A'); // the list's own is never changed
  });

  it('keeps every new one that was typed in, and none that was left empty', () => {
    const drafts = createDrafts(text);
    drafts.openNew({ id: null, name: '' });
    drafts.openNew({ id: null, name: '' });
    expect(drafts.waiting()).toBe(false);
    drafts.current.value.name = 'one';
    drafts.openNew({ id: null, name: 'a copy' }, { worthKeeping: true });
    drafts.open(a);
    expect(drafts.waitingNew().map(([, value]) => value.name)).toEqual(['one', 'a copy']);
    drafts.resume(drafts.waitingNew()[0][0]);
    expect([drafts.current.value.name, drafts.isNew(), drafts.waitingNew().length]).toEqual(['one', true, 1]);
    drafts.close();
    expect([drafts.current.value, drafts.waitingNew().length]).toEqual([null, 1]);
  });

  it('keeps what was typed while a save was on its way', () => {
    const drafts = createDrafts(text, { held: ['made'] });
    drafts.open(a);
    drafts.current.value.name = 'first';
    const editing = drafts.current.value;
    const sent = text(editing);
    editing.name = 'first and more';
    expect(drafts.settle(editing, sent, { id: 'a', name: 'first', made: 'm' })).toBe(true);
    expect(drafts.current.value).toEqual({ id: 'a', name: 'first and more', made: 'm' });
    expect(drafts.unsaved.value).toBe(true);
    // Nothing typed: what the server made of it is shown, and all is saved.
    expect(drafts.settle(drafts.current.value, text(drafts.current.value), { id: 'a', name: 'tidied', made: 'm' })).toBe(false);
    expect([drafts.current.value.name, drafts.unsaved.value]).toEqual(['tidied', false]);
  });

  it('settles one that was left while it was being saved, and gives a new one its id', () => {
    const drafts = createDrafts(text);
    drafts.openNew({ id: null, name: 'new' }, { worthKeeping: true });
    const editing = drafts.current.value;
    const sent = text(editing);
    drafts.open(b);
    drafts.settle(editing, sent, { id: 'n', name: 'new' });
    expect([drafts.waiting(), drafts.current.value.id]).toEqual([false, 'b']);
    // Changed after it was sent, then left.
    drafts.openNew({ id: null, name: 'other' }, { worthKeeping: true });
    const second = drafts.current.value;
    const was = text(second);
    second.name = 'other, changed';
    drafts.open(b);
    drafts.settle(second, was, { id: 'o', name: 'other' });
    expect([drafts.waitingNew(), Object.keys(drafts.kept)]).toEqual([[], ['o']]);
    drafts.open({ id: 'o', name: 'other' });
    expect(drafts.current.value).toEqual({ id: 'o', name: 'other, changed' });
  });

  it('leaves the open one as it stands after a save where the page asks for that', () => {
    const drafts = createDrafts(text, { held: ['made'], inPlace: true });
    drafts.open(a);
    const editing = drafts.current.value;
    editing.name = 'X';
    drafts.settle(editing, text(editing), { id: 'a', name: 'X', made: 'new' });
    expect(drafts.current.value).toBe(editing);
    expect([editing.made, drafts.unsaved.value]).toEqual(['new', false]);
  });

  it('forgets a deleted one, and shows the one a notice asked for, then the last one open, then the first', () => {
    const drafts = createDrafts(text);
    expect(drafts.pick([])).toBeNull();
    expect(drafts.pick([a, b]).id).toBe('a');
    drafts.open(b);
    expect(drafts.pick([a, b]).id).toBe('b');
    drafts.wanted.value = 'a';
    expect(drafts.pick([a, b]).id).toBe('a');
    expect(drafts.pick([a, b]).id).toBe('b');
    drafts.current.value.name = 'changed';
    drafts.open(a);
    drafts.remove('b');
    expect([drafts.waiting(), drafts.current.value.id]).toEqual([false, 'a']);
    drafts.remove('a');
    expect([drafts.current.value, drafts.pick([b]).id]).toEqual([null, 'b']);
  });
});
