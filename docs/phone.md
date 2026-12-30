# The match day page on your phone

What it gives you: planning a match, choosing its streams, entering goals, cards, penalties and VAR as they happen, and saying that the match has ended. Nothing else of the dashboard can be reached from the phone.

How it gets there: Tailscale makes a private network of your own devices. The dashboard still listens only on its own computer; Tailscale, on that computer, hands your phone's requests to it. The page answers only your own Tailscale account.

**These steps were written from Tailscale's documentation on 2026-12-30 and have not been run.** The dashboard's side was tested with a stand-in. If a step looks different, stop there and ask.

## Once

1. **Give the computer a plain name.** Its name is written into a public list of web certificates in step 4, so do not use your own name or the channel's: something like `clipper`.
2. **Install Tailscale** on the computer that runs the dashboard and on the phone (https://tailscale.com/download), and sign in on both with the same account.
   - On Windows with WSL, install it in Windows only, not inside WSL: that is Tailscale's own advice.
3. **Give the computer its name in Tailscale**: on https://login.tailscale.com/admin/machines, open the menu beside it and choose to edit its name. Its full name looks like `clipper.tail1234.ts.net`.
4. **Turn on the web address.** On https://login.tailscale.com/admin/dns turn on MagicDNS and HTTPS certificates.
5. **Tell the dashboard.** In the project's folder, add these two lines to `.env` with your own values (the first without `https://`):

   ```
   CLIPPER_PHONE_HOST=clipper.tail1234.ts.net
   CLIPPER_PHONE_LOGIN=the account you sign in to Tailscale with
   ```

   Start the dashboard again, when nothing is being recorded. It should also print `The phone's page: https://...`.
6. **Connect the two.** On Windows in PowerShell, on Linux in a terminal (there it may need `sudo`):

   ```
   tailscale serve --bg 4519
   ```

   It stays on after a restart. `tailscale serve status` shows it; `tailscale serve reset` turns it off.

   **Never use `tailscale funnel`**: it opens a page to the whole internet. The dashboard would refuse such visitors, but there is no reason to let them knock.
7. **On the phone**, with Tailscale on, open `https://` and the full name. Add it to the home screen from the browser's menu.

## When it does not work

| What you see | What it is |
| --- | --- |
| The page cannot be found | Tailscale is off on the phone or on the computer, or the name is wrong. |
| An error from Tailscale (502) | The dashboard is not running, or it did not print the phone's line. On Windows with WSL it can also be that Windows does not reach into WSL: open http://127.0.0.1:4519 in a browser on Windows. "This page answers only its owner" means that it does reach it. Whether Tailscale's `serve` on Windows reaches a program inside WSL is not in its documentation. If it does not, ask before installing Tailscale inside WSL as well. |
| "This page answers only its owner, over Tailscale." | One of the two lines in `.env` is not what Tailscale has: the full name, or the account (as the admin page writes it). |

## During a match

Tap "Goal" when it happens: the moment is kept at once. The team and the time on the match clock can be filled in after. Without a connection it says "not sent yet", and goes by itself when the connection is back and the page is open.
