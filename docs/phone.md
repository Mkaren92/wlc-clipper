# The match day page on your phone

What it gives you: planning a match, choosing its streams, entering goals, cards, penalties, VAR and full time as they happen, making the match's cards from them, and saying that the match has ended. With a Google sign-in also: making the match's videos and uploading them as private. Nothing else of the dashboard can be reached from the phone.

How it gets there: ngrok gives the page a public web address. The dashboard starts ngrok itself and ends it when it is closed. The phone needs no app and no VPN, and a sign-in only if you turn it on.

**Whoever has the address can use the page**: plan matches, start recordings of your channels, change what was entered, make a match's cards again, end a match. That is your choice of 2026-12-30, to keep it simple. Do not share the address; a Google sign-in can be added at any time (below).

Tried on 2026-12-30 with a demo copy, on your phone over mobile data, and on 2026-12-31 with the dashboard in WSL on Windows: the Google sign-in, a match's two videos made from the phone, and both uploaded as private.

## Once

1. **An ngrok account and the program** (on the work PC this is done). Make a free account on https://ngrok.com and install ngrok where the dashboard runs (on Windows with WSL: inside WSL, by the Linux steps): https://ngrok.com/download. Then connect them, with the token from https://dashboard.ngrok.com/get-started/your-authtoken (it is a password: only in this command, never in a chat):

   ```bash
   ngrok config add-authtoken YOUR_TOKEN
   ```
2. **Turn it on**, and start the dashboard again when nothing is being recorded:

   ```bash
   cd "/home/karen/Projects/WLC clipper"
   printf '\nCLIPPER_PHONE=on\n' >> .env
   ```
3. **Open the address** that the Match day page now shows after "On your phone:", and press "Visit Site" on ngrok's notice.

### An address that stays the same

Without this, ngrok gives another address each time the dashboard starts. Copy your free one from https://dashboard.ngrok.com/domains (create it there if the list is empty), and add the page to the phone's home screen:

```bash
printf 'CLIPPER_PHONE_HOST=%s\n' 'something.ngrok-free.app' >> .env
```

Use it on one computer at a time: the one that records.

### A Google sign-in, which the videos need

With this line only that account gets in, and the page has "Make the videos" and "Upload both as private". Without it those two are not there, because anyone with the address could use them. The sign-in lasts a month, or until a week passes without a visit.

```bash
printf 'CLIPPER_PHONE_LOGIN=%s\n' 'you@gmail.com' >> .env
```

1. Put your own account in that line, and start the dashboard again when nothing is being recorded.
2. Open the page's address on the phone. Google asks for the account; then the page opens as before.
3. Open the **Upload** page once on the PC and choose the channel, the category and the language. The phone's uploads go by that choice.

## A video with only the phone

1. During the match enter each goal, card and penalty with its **time on the match clock**: the clips are looked for by it. Entering it some minutes later is fine.
2. Press "The match has ended" and wait two minutes, until the recordings have stopped.
3. Press **Make the videos**. It takes some minutes; the page may be closed meanwhile.
4. Read the titles, change them if you like, and press **Upload both as private**.
5. Look at the listed places of the full video in YouTube Studio. Publish one of the two there and delete the other.

At home the notebook has to be on and awake, with the dashboard running **and its page open in the browser**: that page draws the cards and the thumbnails. A page in a tab the browser has put to sleep draws nothing. The surest way is to leave it as the tab on the screen. In Edge you can also add `http://127.0.0.1:4517` under Settings, "System and performance", Performance, "Never put these sites to sleep" (some versions call it "Always keep these sites active"). That comes from Microsoft's page and was not tried here.

**Never point ngrok at port 4517**: that is the whole dashboard.

## The free plan's limits

20,000 requests and 1 GB a month. The page asks every 15 seconds while it is on the screen, so that is about 80 hours of looking at it.

## When it does not work

The Match day page on the computer says what ngrok's trouble is, with its code.

| What you see on the phone | What it is |
| --- | --- |
| A white screen | The network blocks ngrok's notice, as the office's firewall does. Use mobile data. A firewall that blocks it is there on purpose: ask whoever runs that network before using ngrok on it. |
| "ERR_NGROK_3200", the address is offline | The dashboard is not running, or its Match day page says why ngrok is not. |
| "ERR_NGROK_8012", or 502 | ngrok runs but the dashboard does not. |
| 403 after signing in | Another Google account than the one in `.env`, or it is written differently there. Open the address with `/ngrok/logout` at its end and sign in again. |
| "This page answers only its owner." | The address is an old one, or not exactly the one in `.env`. |
| "No answer from the dashboard" on the page | No connection, or the sign-in has run out: "Load the page again". What you tapped is kept. |

## During a match

Tap "Goal" when it happens: the moment is kept at once. Everything else on its card can be filled in after. "Make the cards", under the actions, puts them on the Cards page; their pictures are drawn once the dashboard is open in the PC's browser. Without a connection it says "not sent yet", and goes by itself when the connection is back and the page is open.
