// The phone's own door: a second small server with the match pages and nothing else of the
// dashboard (docs/phone.md). It listens on this machine only; ngrok (server/ngrok.js) brings the
// phone's requests to it from a web address.
//
// That address is public, and whoever knows it gets the match day page: the owner chose that over a
// sign-in, to keep it simple (2026-12-30). A Google sign-in can be put in front of it by one setting.
// Three things are checked for every request all the same. The key: a secret only
// this tool and its own ngrok settings know, which ngrok writes in. A visitor who sends one too only
// spoils it: the two arrive joined, and match nothing. The account, where a sign-in is asked for: the one Google
// confirmed has to be the owner's. And the name in Host and Origin, so no other web page can use it.
import { timingSafeEqual } from 'node:crypto';
import express from 'express';

/** The headers ngrok writes for this server. */
export const KEY_HEADER = 'x-clipper-key';
export const USER_HEADER = 'x-clipper-user';

/** Who ngrok says it is when nobody is asked to sign in. */
export const NOBODY_ASKED = 'phone';

/**
 * The two settings as they are used, or why they cannot be. Both may be empty: no address means
 * ngrok gives one at each start, no login means nobody is asked to sign in. The login also goes into ngrok's
 * rules, so it may hold only what an email address is made of.
 *
 * @returns {{ host: string, login: string }}
 */
export function phoneSettings({ host, login }) {
  const name = String(host ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
  const owner = String(login ?? '').trim();
  if (name && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name)) throw new Error('CLIPPER_PHONE_HOST in .env is not a web address. It looks like "something.ngrok-free.app".');
  if (owner && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(owner)) throw new Error('CLIPPER_PHONE_LOGIN in .env is not an email address: it is the Google account you sign in with on the phone.');
  return { host: name, login: owner };
}

const same = (a, b) => {
  const [one, two] = [Buffer.from(String(a ?? '')), Buffer.from(b)];
  return one.length === two.length && timingSafeEqual(one, two);
};

/**
 * @param {object} options
 * @param {string} [options.host]    the page's address without https://
 * @param {string} [options.login]   the owner's Google account
 * @param {() => string} [options.address]   the address ngrok gave, for when `host` is not set
 * @param {string} options.key     the secret ngrok writes in (server/ngrok.js)
 * @param {(app: express.Express) => void} options.addRoutes   puts the match day's routes in
 * @param {string} [options.webDir]   the built pages
 */
export function createPhoneApp({ host, login, key, address = () => '', addRoutes, webDir }) {
  const settings = phoneSettings({ host, login });
  if (String(key ?? '').length < 32) throw new Error('The phone\'s page needs a key.');

  const user = (settings.login || NOBODY_ASKED).toLowerCase();

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const { origin } = req.headers;
    const isOwner = String(req.headers[USER_HEADER] ?? '').trim().toLowerCase() === user;
    const name = settings.host || address().replace(/^https:\/\//, '');
    if (!same(req.headers[KEY_HEADER], key) || !isOwner || !name || String(req.headers.host ?? '').toLowerCase() !== name || (origin && origin.toLowerCase() !== `https://${name}`)) {
      res.status(403).json({ error: 'This page answers only its owner.' });
      return;
    }
    // Nothing may show the page inside itself and lead the owner's taps onto it.
    res.set('Content-Security-Policy', "frame-ancestors 'none'");
    next();
  });
  app.use(express.json({ limit: '50kb' }));
  addRoutes(app);
  app.use('/api', (req, res) => res.status(404).json({ error: 'No such address.' }));
  if (webDir) {
    // One file with everything in it (web/phone.config.js).
    app.get('/', (req, res) => res.sendFile('phone.html', { root: webDir }));
  }
  app.use((req, res) => res.status(404).type('text').send('No such page.'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 400).json({ error: error.message });
  });
  return app;
}
