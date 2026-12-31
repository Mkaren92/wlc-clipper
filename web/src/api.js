// Every call the pages make to the server (server/app.js).

/**
 * The phone's page comes through ngrok (server/ngrok.js). There, an answer that sends the browser to
 * the sign-in is not followed, and ngrok's own notice is not wanted in place of an answer.
 */
export const through = { phone: false };

async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
  // A picture is sent as it is; everything else as JSON.
  const isPicture = body instanceof Blob;
  const response = await fetch(path, {
    method,
    signal,
    ...(through.phone ? { redirect: 'manual' } : {}),
    headers: { ...headers, ...(through.phone ? { 'ngrok-skip-browser-warning': '1' } : {}), ...(body === undefined ? {} : { 'Content-Type': isPicture ? body.type || 'image/png' : 'application/json' }) },
    body: body === undefined ? undefined : isPicture ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? `The server answered ${response.status}.`), {
    status: response.status,
    // Refused by the dashboard itself, for a reason that will not pass. Anything else may work the next time.
    refused: [400, 404, 409].includes(response.status) && Boolean(data.error),
  });
  return data;
}

const enc = encodeURIComponent;

export const api = {
  videos: () => request('/api/videos'),
  deleteVideo: (name) => request(`/api/videos/${enc(name)}`, { method: 'DELETE' }),
  video: (name, trim = 0, cropWidth) =>
    request(`/api/videos/${enc(name)}?trim=${trim}${cropWidth ? `&cropWidth=${cropWidth}` : ''}`),
  videoUrl: (name) => `/media/in/${enc(name)}`,
  briefs: () => request('/api/briefs'),
  clips: () => request('/api/clips'),
  clip: (name) => request(`/api/clips/${enc(name)}`),
  clipUrl: (name, version) => `/media/out/${enc(name)}/clip.mp4?v=${version}`,
  check: (name) => request(`/api/clips/${enc(name)}/check`),
  deleteClip: (name) => request(`/api/clips/${enc(name)}`, { method: 'DELETE' }),
  cut: (options) => request('/api/cut', { method: 'POST', body: options }),
  // Leagues and clubs. Every change answers with the whole list.
  clubs: () => request('/api/clubs'),
  addLeague: (name) => request('/api/leagues', { method: 'POST', body: { name } }),
  renameLeague: (id, name) => request(`/api/leagues/${enc(id)}`, { method: 'PUT', body: { name } }),
  deleteLeague: (id) => request(`/api/leagues/${enc(id)}`, { method: 'DELETE' }),
  addClub: (club) => request('/api/clubs', { method: 'POST', body: club }),
  saveClub: (id, changes) => request(`/api/clubs/${enc(id)}`, { method: 'PUT', body: changes }),
  deleteClub: (id) => request(`/api/clubs/${enc(id)}`, { method: 'DELETE' }),
  matches: () => request('/api/matches'),
  createMatch: (match) => request('/api/matches', { method: 'POST', body: match }),
  saveMatch: (match) => request(`/api/matches/${enc(match.id)}`, { method: 'PUT', body: match }),
  deleteMatch: (id) => request(`/api/matches/${enc(id)}`, { method: 'DELETE' }),
  undrawnMatches: () => request('/api/matches/undrawn'),
  cardsDrawn: (id, at) => request(`/api/matches/${enc(id)}/drawn`, { method: 'PUT', body: { at } }),
  saveCardPng: (matchId, cardId, size, png, part = 'card') =>
    request(`/api/matches/${enc(matchId)}/cards/${enc(cardId)}/png/${size}${part === 'card' ? '' : `?part=${part}`}`, { method: 'PUT', body: png }),
  cardPngUrl: (matchId, cardId, size) => `/media/cards/${enc(matchId)}/${enc(cardId)}/${size}`,
  compilations: () => request('/api/compilations'),
  createCompilation: (timeline) => request('/api/compilations', { method: 'POST', body: timeline }),
  saveCompilation: (timeline) => request(`/api/compilations/${enc(timeline.id)}`, { method: 'PUT', body: timeline }),
  deleteCompilation: (id) => request(`/api/compilations/${enc(id)}`, { method: 'DELETE' }),
  // Two videos side by side, made into one (the Combine page).
  combinations: () => request('/api/combinations'),
  createCombination: (combination) => request('/api/combinations', { method: 'POST', body: combination }),
  saveCombination: (combination) => request(`/api/combinations/${enc(combination.id)}`, { method: 'PUT', body: combination }),
  deleteCombination: (id) => request(`/api/combinations/${enc(id)}`, { method: 'DELETE' }),
  generateCombination: (id) => request(`/api/combinations/${enc(id)}/generate`, { method: 'POST' }),
  combinedUrl: (id, version) => `/media/combinations/${enc(id)}/combined.mp4?v=${version}`,
  sounds: () => request('/api/sounds'),
  // Where a card's sound can be heard from; null for "none". `auto` is the sound "auto" stands for on that card.
  soundUrl(choice, auto) {
    const sound = choice === 'auto' ? auto : choice;
    return sound.startsWith('file:') ? `/media/sounds/file/${enc(sound.slice(5))}` : null;
  },
  generate: (id) => request(`/api/compilations/${enc(id)}/generate`, { method: 'POST' }),
  titleIdeas: (matchId, credits) => request('/api/title-ideas', { method: 'POST', body: { matchId, credits } }),
  finalUrl: (id, version) => `/media/compilations/${enc(id)}/final.mp4?v=${version}`,
  videoInfo: (library, name) => request(`/api/library/${library}/${enc(name)}`),
  // Copies a file chosen in the browser into the videos folder.
  async upload(file) {
    const response = await fetch(`/api/uploads/${enc(file.name)}`, { method: 'PUT', body: file });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
    return data;
  },
  // Sync with a private GitHub repository.
  sync: () => request('/api/sync'),
  syncLook: (address) => request('/api/sync/look', { method: 'POST', body: { address } }),
  syncConnect: (address, wins) => request('/api/sync/connect', { method: 'POST', body: { address, wins } }),
  syncNow: () => request('/api/sync/now', { method: 'POST' }),
  syncSeen: () => request('/api/sync/seen', { method: 'POST' }),
  syncOff: () => request('/api/sync', { method: 'DELETE' }),
  sources: () => request('/api/sources'),
  // `version` is the mark the list came with; the server refuses the save when the list has changed since.
  saveSources: (sources, version) => request('/api/sources', { method: 'PUT', body: sources, headers: version ? { 'X-List-Version': version } : {} }),
  // Changes to one saved channel, which leave every other channel as it is on the server.
  setSourceClubs: (id, clubs) => request(`/api/sources/${enc(id)}/clubs`, { method: 'PUT', body: { clubs } }),
  setSourceFavourite: (id, favourite) => request(`/api/sources/${enc(id)}/favourite`, { method: 'PUT', body: { favourite } }),
  deleteSource: (id) => request(`/api/sources/${enc(id)}`, { method: 'DELETE' }),
  // Which channels are live: the last answer, and asking YouTube again.
  live: () => request('/api/sources/live'),
  // Planned matches (server/matchDay.js). Every request answers with all of them as they stand.
  matchDay: () => request('/api/match-day'),
  phone: () => request('/api/phone'),
  matchDayNames: () => request('/api/match-day/names'),
  putAction: (id, action, body) => request(`/api/match-day/${enc(id)}/actions/${enc(action)}`, { method: 'PUT', body }),
  removeAction: (id, action) => request(`/api/match-day/${enc(id)}/actions/${enc(action)}`, { method: 'DELETE' }),
  makeCards: (id) => request(`/api/match-day/${enc(id)}/cards`, { method: 'POST' }),
  // A match's videos (server/matchVideos.js): made, given their text and uploaded, with only the phone at hand.
  makeVideos: (id) => request(`/api/match-day/${enc(id)}/videos`, { method: 'POST' }),
  stopVideos: (id) => request(`/api/match-day/${enc(id)}/videos/stop`, { method: 'POST' }),
  setVideoText: (id, change) => request(`/api/match-day/${enc(id)}/videos/text`, { method: 'PUT', body: change }),
  uploadVideos: (id) => request(`/api/match-day/${enc(id)}/videos/upload`, { method: 'POST' }),
  undrawnVideos: () => request('/api/match-videos/undrawn'),
  saveThumbnail: (id, picture) => request(`/api/match-videos/${enc(id)}/thumbnail`, { method: 'PUT', body: picture }),
  planMatch: (plan) => request('/api/match-day', { method: 'POST', body: plan }),
  deletePlan: (id) => request(`/api/match-day/${enc(id)}`, { method: 'DELETE' }),
  setPlanCount: (id, count) => request(`/api/match-day/${enc(id)}/count`, { method: 'PUT', body: { count } }),
  pickStream: (id, source, pick) => request(`/api/match-day/${enc(id)}/picks/${enc(source)}`, { method: 'PUT', body: { pick } }),
  addPlanStreamer: (id, source) => request(`/api/match-day/${enc(id)}/streamers`, { method: 'POST', body: { id: source } }),
  addPlanLink: (id, url) => request(`/api/match-day/${enc(id)}/links`, { method: 'POST', body: { url } }),
  removePlanLink: (id, videoId) => request(`/api/match-day/${enc(id)}/links/${enc(videoId)}`, { method: 'DELETE' }),
  removePlanStreamer: (id, source) => request(`/api/match-day/${enc(id)}/streamers/${enc(source)}`, { method: 'DELETE' }),
  lookForStreams: (id) => request(`/api/match-day/${enc(id)}/look`, { method: 'POST' }),
  endMatch: (id) => request(`/api/match-day/${enc(id)}/end`, { method: 'POST' }),
  resumeMatch: (id) => request(`/api/match-day/${enc(id)}/resume`, { method: 'POST' }),
  // The teams to record and their streamers, in order. Every change answers with the whole list.
  // `before` is what to stand before, or null for the end.
  teams: () => request('/api/teams'),
  addTeam: (club) => request('/api/teams', { method: 'POST', body: { club } }),
  deleteTeam: (club) => request(`/api/teams/${enc(club)}`, { method: 'DELETE' }),
  moveTeam: (club, before) => request(`/api/teams/${enc(club)}/place`, { method: 'PUT', body: { before } }),
  setTeamMatches: (club, matches) => request(`/api/teams/${enc(club)}/matches`, { method: 'PUT', body: { matches } }),
  addStreamer: (club, id) => request(`/api/teams/${enc(club)}/streamers`, { method: 'POST', body: { id } }),
  removeStreamer: (club, id) => request(`/api/teams/${enc(club)}/streamers/${enc(id)}`, { method: 'DELETE' }),
  moveStreamer: (club, id, before) => request(`/api/teams/${enc(club)}/streamers/${enc(id)}/place`, { method: 'PUT', body: { before } }),
  checkLive: () => request('/api/sources/live', { method: 'POST' }),
  syncSource: (source) => request('/api/sources/sync', { method: 'POST', body: source }),
  fetchPictures: () => request('/api/sources/pictures', { method: 'POST' }),
  sourcePictureUrl: (id, version) => `/media/source-pictures/${enc(id)}?v=${version}`,
  fetchVideo: (options) => request('/api/fetch', { method: 'POST', body: options }),
  // Live streams being recorded, and those that were.
  // Uploading to the owner's YouTube channels (the Upload page).
  youtube: () => request('/api/youtube'),
  // A link, not a call: the browser opens Google's sign-in page from it, in a tab of its own.
  youtubeConnectUrl: '/api/youtube/connect',
  youtubeDisconnect: (id) => request(`/api/youtube/channels/${enc(id)}`, { method: 'DELETE' }),
  youtubeCategories: (channel) => request(`/api/youtube/categories?channel=${enc(channel)}`),
  youtubeLanguages: (channel) => request(`/api/youtube/languages?channel=${enc(channel)}`),
  // What the phone's uploads go by.
  youtubeUsual: (usual) => request('/api/youtube/usual', { method: 'PUT', body: usual }),
  youtubeUpload: (options) => request('/api/youtube/upload', { method: 'POST', body: options }),
  youtubeCheck: (videoId) => request(`/api/youtube/uploads/${enc(videoId)}/check`, { method: 'POST' }),
  youtubeForgetUpload: (videoId) => request(`/api/youtube/uploads/${enc(videoId)}`, { method: 'DELETE' }),
  recordings: () => request('/api/recordings'),
  startRecording: (url) => request('/api/recordings', { method: 'POST', body: { url } }),
  stopRecording: (id) => request(`/api/recordings/${enc(id)}/stop`, { method: 'POST' }),
  deleteRecording: (id) => request(`/api/recordings/${enc(id)}`, { method: 'DELETE' }),
  parts: () => request('/api/parts'),
  partUrl: (name) => `/media/parts/${enc(name)}`,
  savePart: (options) => request('/api/parts', { method: 'POST', body: options }),
  deletePart: (name) => request(`/api/parts/${enc(name)}`, { method: 'DELETE' }),
  // Puts a part among the videos, so clips can be cut from it. Answers { video, linked, already }.
  partToVideo: (name) => request(`/api/parts/${enc(name)}/to-videos`, { method: 'POST' }),
  ai: () => request('/api/ai'),
  suggest: (options) => request('/api/suggest', { method: 'POST', body: options }),
  suggestHook: (options) => request('/api/suggest-hook', { method: 'POST', body: options }),
  // Overlay images: PNG files in the overlays folder, named, never given as paths.
  overlays: () => request('/api/overlays'),
  // A video's chat, for suggested moments. Detection runs in the page; these bring a chat in and keep it.
  chat: (video) => request(`/api/chat/${enc(video)}`),
  keptTranscript: (video, lang) => request(`/api/transcript/${enc(video)}?lang=${enc(lang)}`),
  fetchChat: (video, options) => request(`/api/chat/${enc(video)}/fetch`, { method: 'POST', body: options }),
  // A chat file goes as it is, as text: it can be larger than an ordinary request.
  importChat: async (video, name, text, offset) => {
    const response = await fetch(`/api/chat/${enc(video)}/import?name=${enc(name)}${Number.isFinite(offset) ? `&offset=${offset}` : ''}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: text });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
    return data;
  },
  // A Twitch stream's chat file, for clips from that stream's chat. The file is sent as it is.
  importStreamChat: async (url, name, file) => {
    const response = await fetch(`/api/stream-chat?url=${enc(url)}&name=${enc(name)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: file });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
    return data;
  },
  setChatOffset: (video, offset) => request(`/api/chat/${enc(video)}/offset`, { method: 'PUT', body: { offset } }),
  deleteChat: (video) => request(`/api/chat/${enc(video)}`, { method: 'DELETE' }),
  checkChat: (video, options) => request(`/api/chat/${enc(video)}/check`, { method: 'POST', body: options }),
  clipsFromChat: (options) => request('/api/chat-clips', { method: 'POST', body: options }),
  // Goal clips marked by hand (server/marks.js). A source is `rec` and a recording's id, or `win` and a stretch's id.
  markSource: (kind, id) => request(`/api/marks/source/${enc(kind)}/${enc(id)}`),
  markFrameUrl: (kind, id, at) => `/api/marks/frame/${enc(kind)}/${enc(id)}/${at}`,
  markPiece: (options) => request('/api/marks/piece', { method: 'POST', body: options }),
  markPieceUrl: (name) => `/media/marks/${enc(name)}`,
  markWindow: (options) => request('/api/marks/window', { method: 'POST', body: options }),
  markFind: (options) => request('/api/marks/find', { method: 'POST', body: options }),
  markClip: (options) => request('/api/marks/clip', { method: 'POST', body: options }),
  fixWords: (name) => request(`/api/clips/${enc(name)}/fix-words`, { method: 'POST' }),
  render: (name) => request(`/api/clips/${enc(name)}/render`, { method: 'POST' }),
  // Given up after ten seconds and asked again by whoever asked: one answer that never came stopped
  // the looking for good, and an upload's bar stayed where it was to the end (2026-12-22).
  jobs: () => request('/api/jobs', { signal: AbortSignal.timeout(10_000) }),
  stopJob: (id) => request(`/api/jobs/${enc(id)}/stop`, { method: 'POST' }),
  saveTranscript: (name, transcript) => request(`/api/clips/${enc(name)}/transcript`, { method: 'PUT', body: transcript }),
  savePost: (name, text) => request(`/api/clips/${enc(name)}/post`, { method: 'PUT', body: { text } }),
};
