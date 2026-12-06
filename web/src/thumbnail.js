// What a compilation's YouTube thumbnail is drawn from. The Compilations page shows and exports
// it, and the Upload page sends the same picture with the video, so both read it here.
import { thumbnail } from '../../src/cards/templates.js';
import { api } from './api.js';

/** The match the thumbnail shows: the match of the first card in the timeline, or null. */
export function thumbnailMatch(items, matches) {
  for (const item of items ?? []) {
    const found = item.kind === 'card' ? matches.find((match) => match.id === item.matchId) : null;
    if (found) return found;
  }
  return null;
}

/**
 * The streamers credited on a timeline's videos, in order, each once. `face` names the
 * channel's picture (its channel and the number that changes with the picture), '' without one.
 *
 * @param {object[]} items
 * @param {{ id: string, name: string }[]} sources   the channels list
 * @param {Record<string, number>} pictures          channel id -> the number that changes with its picture
 */
export function creditedStreamers(items, sources, pictures) {
  const seen = new Set();
  const list = [];
  for (const item of items ?? []) {
    const name = item.kind === 'video' ? (item.credit ?? '').trim() : '';
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const source = sources.find((one) => one.name.toLowerCase() === name.toLowerCase()) ?? null;
    const version = source ? pictures[source.id] : null;
    list.push({ name: source?.name ?? name, id: source?.id, version, face: source && version ? `${source.id}:${version}` : '' });
  }
  return list;
}

/** A channel's picture as text. A picture drawn from SVG cannot load one from an address, so it is written into the SVG. */
export async function facePicture(id, version) {
  const blob = await (await fetch(api.sourcePictureUrl(id, version))).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * The thumbnail of a timeline as SVG, with the streamers' pictures written in; '' when the
 * timeline has no card, and so no match to show.
 */
export async function thumbnailOf(timeline, { matches, sources, pictures }) {
  const match = thumbnailMatch(timeline?.items, matches);
  if (!match) return '';
  const streamers = [];
  for (const { name, id, version, face } of creditedStreamers(timeline.items, sources, pictures)) {
    // Without its picture the streamer is drawn as a letter.
    streamers.push({ name, picture: face ? await facePicture(id, version).catch(() => '') : '' });
  }
  return thumbnail({ match, streamers, outline: timeline.outline });
}
