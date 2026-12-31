// Draws the pictures of matches made on the Match day page (src/matchDay/cards.js), whatever page is
// open: the phone cannot, since it does not get the clubs' logos. One made while no dashboard page
// was open is drawn when the next one is. The thumbnails of the videos made there are drawn here too.
import { reactive } from 'vue';
import { api } from './api.js';
import { THUMBNAIL_SIZE } from '../../src/cards/config.js';
import { cardPng, saveCardPictures } from './cardPng.js';
import { thumbnailOf } from './thumbnail.js';

/** The match drawn last, for the Cards page to show it as it is now. */
export const drawnCards = reactive({ match: '', at: 0 });

let busy = false;
async function draw({ match, at }) {
  await saveCardPictures(match);
  // Made again, or saved on the Cards page, while it was being drawn: the next look draws that one.
  const now = (await api.undrawnMatches()).find((one) => one.match.id === match.id);
  if (now?.at !== at || JSON.stringify(now.match) !== JSON.stringify(match)) return;
  await api.cardsDrawn(match.id, at);
  Object.assign(drawnCards, { match: match.id, at });
}
/** How often each thumbnail was tried: one that cannot be drawn is not tried for ever. */
const tried = new Map();
async function drawThumbnails() {
  const waiting = (await api.undrawnVideos()).filter((one) => (tried.get(one.id) ?? 0) < 3);
  if (waiting.length === 0) return;
  const [matches, { sources, pictures = {} }] = await Promise.all([api.matches(), api.sources()]);
  for (const timeline of waiting) {
    tried.set(timeline.id, (tried.get(timeline.id) ?? 0) + 1);
    const svg = await thumbnailOf(timeline, { matches, sources, pictures });
    if (svg) await api.saveThumbnail(timeline.id, await cardPng(svg, THUMBNAIL_SIZE.width, THUMBNAIL_SIZE.height, 'image/jpeg'));
  }
}
async function look() {
  if (busy) return;
  busy = true;
  // The dashboard may be restarting, or a match may just have been deleted: the next look will do.
  for (const one of await api.undrawnMatches().catch(() => [])) await draw(one).catch(() => {});
  await drawThumbnails().catch(() => {});
  busy = false;
}

let timer = null;
/** Call once, when the dashboard starts. */
export function watchPlannedCards() {
  look();
  timer = setInterval(look, 10_000);
}
export const stopWatchingPlannedCards = () => clearInterval(timer);
