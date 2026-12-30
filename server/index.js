// Starts the dashboard: npm run dashboard
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/env.js';
import { createApp } from './app.js';
import { openTunnel, phoneKey } from './ngrok.js';
import { phoneSettings } from './phone.js';

loadEnv();

const root = fileURLToPath(new URL('..', import.meta.url));
// Relative paths in briefs (an end-card image) are looked up from here.
process.chdir(root);

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const port = Number(process.env.CLIPPER_PORT ?? 4517);
const webDir = path.join(root, 'web', 'dist');

// The phone's page, for the match days (docs/phone.md): only with its line in .env. A mistake there
// is said, and the dashboard goes on without the page.
const phonePort = Number(process.env.CLIPPER_PHONE_PORT || 4519);
const dataDir = path.join(root, 'data');
const phoneState = { url: '', open: false, problem: '' };
let phone = null;
if (/^(?:on|yes|true|1)$/i.test(process.env.CLIPPER_PHONE ?? '') || process.env.CLIPPER_PHONE_HOST) {
  try {
    phone = { ...phoneSettings({ host: process.env.CLIPPER_PHONE_HOST, login: process.env.CLIPPER_PHONE_LOGIN }), key: await phoneKey(dataDir) };
    if (phone.host) phoneState.url = `https://${phone.host}`;
  } catch (error) {
    phoneState.problem = error.message;
    console.error(`The phone's page is off: ${error.message}`);
  }
}

const { app, recorder, matchDay, phoneApp } = createApp({
  phone,
  phoneState,
  inDir: path.join(root, 'in'),
  outDir: path.join(root, 'out'),
  briefsDir: path.join(root, 'briefs'),
  partsDir: path.join(root, 'parts'),
  soundsDir: path.join(root, 'sounds'),
  overlaysDir: path.join(root, 'overlays'),
  recordingsDir: path.join(root, 'recordings'),
  dataDir,
  webDir: existsSync(webDir) ? webDir : undefined,
  toolVersion: pkg.version,
  // The owner's own Google client, for uploading to their YouTube channels. Read here and
  // nowhere else, like the AI key; without the two lines in .env the Upload page says so.
  youtube: { clientId: process.env.YOUTUBE_CLIENT_ID ?? '', clientSecret: process.env.YOUTUBE_CLIENT_SECRET ?? '' },
  // Once connected to a data repository, look every minute whether anything needs syncing.
  syncEvery: 60_000,
  // Planned matches are recorded by the clock, whether or not a page is open.
  matchDayEvery: 20_000,
});

// 127.0.0.1 keeps the dashboard off the network: only this machine can reach it.
// Express hands a failure to start (such as a port in use) to this callback.
app.listen(port, '127.0.0.1', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Choose another: CLIPPER_PORT=4600 npm run dashboard`);
    process.exit(1);
  }
  if (error) {
    console.error(error.message);
    process.exit(1);
  }
  console.log(`WLC Clipper dashboard: http://127.0.0.1:${port}`);
  console.log('Press Ctrl+C to stop.');
});

// On this machine only as well: ngrok runs here too, and hands the phone's requests on. The
// dashboard goes on without it.
let tunnel = null;
phoneApp?.listen(phonePort, '127.0.0.1', async (error) => {
  if (error) {
    phoneState.problem = error.code === 'EADDRINUSE' ? `Port ${phonePort} is in use. CLIPPER_PHONE_PORT in .env chooses another.` : error.message;
    console.error(`The phone's page could not be started: ${phoneState.problem}`);
    return;
  }
  tunnel = await openTunnel({ dataDir, ...phone, port: phonePort, state: phoneState });
  console.log('The phone\'s page is being opened: its address is on the Match day page.');
});

// Work that failed with nobody waiting for it is said here and the dashboard goes on. Node would
// end the process for it, and every live recording is read through this process.
process.on('unhandledRejection', (reason) => {
  console.error('Something failed in the background:', String(reason?.message ?? reason).split('\n')[0]);
});

// A live stream being recorded is a program of its own, and one left behind when the dashboard
// goes would record on with nobody to stop it. So they are ended first.
// SIGHUP is a closed terminal window.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, async () => {
    matchDay.close();
    tunnel?.close();
    await recorder.stopAll().catch(() => {});
    process.exit(0);
  });
}
