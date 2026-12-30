// ngrok for the phone's page (server/phone.js): the dashboard starts it, with its rules, and ends
// it. It is never started by hand, so it cannot run without them or on the wrong port.
//
// The rules are carried out by ngrok's servers: write in the two headers the page asks for and,
// where the owner wants a sign-in, first sign in with Google and turn away every other account.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { run, withStop } from '../src/run.js';
import { KEY_HEADER, NOBODY_ASKED, USER_HEADER } from './phone.js';

const folder = (dataDir) => path.join(dataDir, 'phone');

/** The secret between ngrok's rules and the phone's page, made once. It never leaves `data/phone`, except to ngrok. */
export async function phoneKey(dataDir) {
  const file = path.join(folder(dataDir), 'key');
  const kept = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (/^[0-9a-f]{64}$/.test(kept)) return kept;
  const key = randomBytes(32).toString('hex');
  await writePrivate(file, key);
  return key;
}
async function writePrivate(file, text) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.new`, text, { mode: 0o600 });
  await rename(`${file}.new`, file);
}

/** ngrok's rules for the page. `login` and `key` hold no quotes (phoneSettings, phoneKey). */
export function phoneRules({ login, key }) {
  if (!login) return { on_http_request: [{ actions: [{ type: 'add-headers', config: { headers: { [KEY_HEADER]: key, [USER_HEADER]: NOBODY_ASKED } } }] }] };
  return {
    on_http_request: [
      // Signed in for a month, or until a week passes without a visit: a sign-in in the middle of a match costs a goal.
      { actions: [{ type: 'oauth', config: { provider: 'google', max_session_duration: '720h', idle_session_timeout: '168h' } }] },
      { expressions: [`!(actions.ngrok.oauth.identity.email in ['${login}'])`], actions: [{ type: 'deny', config: { status_code: 403 } }] },
      // Added beside what a visitor sent under these names, not in its place (taking headers out is a
      // paid feature, ERR_NGROK_2263): the two then arrive as "theirs, ours", which the page refuses.
      { actions: [{ type: 'add-headers', config: { headers: { [KEY_HEADER]: key, [USER_HEADER]: '${actions.ngrok.oauth.identity.email}' } } }] },
    ],
  };
}

const AGAIN = 30_000;

/**
 * Start ngrok and keep it going until `close`. How it stands is written into `state`, which the
 * Match day page shows: `{ url, open, problem }`.
 *
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.host    '' for an address of ngrok's choosing, another one at each start
 * @param {string} options.login   '' for no sign-in
 * @param {string} options.key
 * @param {number} options.port   where the phone's server listens
 * @param {{ url: string, open: boolean, problem: string }} options.state
 * @param {typeof run} [options.start]   replaced in tests
 * @param {number} [options.again]
 */
export async function openTunnel({ dataDir, host, login, key, port, state, start = run, again = AGAIN }) {
  const rules = path.join(folder(dataDir), 'rules.json');
  await writePrivate(rules, JSON.stringify(phoneRules({ login, key }), null, 2));
  const stop = new AbortController();
  const args = ['http', `127.0.0.1:${port}`, ...(host ? ['--url', `https://${host}`] : []), '--traffic-policy-file', rules, '--inspect=false', '--log', 'stdout', '--log-format', 'json'];
  const read = (line) => {
    if (/"msg":"started tunnel"/.test(line)) Object.assign(state, { open: true, problem: '', url: /"url":"(https:\/\/[a-z0-9.-]+)"/.exec(line)?.[1] ?? state.url });
    const code = /ERR_NGROK_\d+/.exec(line)?.[0];
    if (code) Object.assign(state, { open: false, problem: explain(code) });
  };
  const loop = async () => {
    while (!stop.signal.aborted) {
      try {
        await withStop(stop.signal, () => start('ngrok', args, { onLine: read }));
      } catch (error) {
        // ngrok's own words can repeat the owner's token: only its code is passed on.
        const code = /ERR_NGROK_\d+/.exec(error.message)?.[0];
        if (code) state.problem = explain(code);
        else if (/was not found on the PATH/.test(error.message)) state.problem = 'ngrok is not installed on this computer.';
        else state.problem ||= 'ngrok stopped. It is started again every half a minute.';
      }
      state.open = false;
      if (!host) state.url = '';
      if (stop.signal.aborted) return;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, again);
        stop.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  };
  const ended = loop();
  return { close: () => { stop.abort(); return ended; } };
}

function explain(code) {
  const number = code.replace('ERR_NGROK_', '');
  const known = {
    4018: 'ngrok has no account on this computer yet: run "ngrok config add-authtoken" with the token from its site.',
    105: 'ngrok does not accept the token on this computer.', 107: 'ngrok does not accept the token on this computer.',
    334: 'The phone\'s address is in use by another ngrok, on this computer or another one.',
    2263: 'ngrok says a rule is not in the free plan.',
    320: 'The address in CLIPPER_PHONE_HOST is not one of your ngrok account.', 319: 'The address in CLIPPER_PHONE_HOST is not one of your ngrok account.',
  }[number];
  return `${known ?? 'ngrok could not open the page.'} (${code}, https://ngrok.com/docs/errors/${code.toLowerCase()})`;
}
