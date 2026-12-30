// The phone's own door: a second small server with the match pages and nothing else of the
// dashboard (docs/phone.md). It listens on this machine only; Tailscale's "serve" brings the
// owner's phone to it over the owner's private network.
//
// Three things are checked for every request. The Host has to be the name Tailscale gave this
// machine, and an Origin that same name, so no other web page can use it. And Tailscale has to say
// the request comes from the owner's account: it writes that header itself and takes out one that
// was sent. A program on this machine could write it, but such a program can use the dashboard anyway.
import express from 'express';
import path from 'node:path';

/**
 * @param {object} options
 * @param {string} options.host    the machine's name on the private network, "clipper.tail1234.ts.net"
 * @param {string} options.login   the owner's Tailscale login
 * @param {(app: express.Express) => void} options.addRoutes   puts the match day's routes in
 * @param {string} [options.webDir]   the built pages
 */
export function createPhoneApp({ host, login, addRoutes, webDir }) {
  const name = String(host ?? '').trim().toLowerCase();
  const owner = String(login ?? '').trim().toLowerCase();
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d{1,5})?$/.test(name)) throw new Error('CLIPPER_PHONE_HOST is not a machine\'s name. It looks like "clipper.tail1234.ts.net", without "https://".');
  if (!owner) throw new Error('CLIPPER_PHONE_LOGIN is missing: the account you sign in to Tailscale with.');

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const { origin } = req.headers;
    const isOwner = String(req.headers['tailscale-user-login'] ?? '').trim().toLowerCase() === owner;
    if (String(req.headers.host ?? '').toLowerCase() !== name || (origin && origin.toLowerCase() !== `https://${name}`) || !isOwner) {
      res.status(403).json({ error: 'This page answers only its owner, over Tailscale.' });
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
    app.get('/', (req, res) => res.sendFile('phone.html', { root: webDir }));
    app.use('/assets', express.static(path.join(webDir, 'assets')));
  }
  app.use((req, res) => res.status(404).type('text').send('No such page.'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 400).json({ error: error.message });
  });
  return app;
}
