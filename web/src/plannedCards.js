// Draws the pictures of matches made on the Match day page (src/matchDay/cards.js), whatever page is
// open: the phone cannot, since it does not get the clubs' logos. One made while no dashboard page
// was open is drawn when the next one is.
import { reactive } from 'vue';
import { api } from './api.js';
import { saveCardPictures } from './cardPng.js';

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
async function look() {
  if (busy) return;
  busy = true;
  // The dashboard may be restarting, or a match may just have been deleted: the next look will do.
  for (const one of await api.undrawnMatches().catch(() => [])) await draw(one).catch(() => {});
  busy = false;
}

let timer = null;
/** Call once, when the dashboard starts. */
export function watchPlannedCards() {
  look();
  timer = setInterval(look, 10_000);
}
export const stopWatchingPlannedCards = () => clearInterval(timer);
