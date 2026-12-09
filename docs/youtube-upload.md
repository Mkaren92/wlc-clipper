# Uploading to YouTube: setting it up

The **Upload** page of the dashboard sends a finished clip or a generated compilation to one of your own YouTube channels. YouTube takes uploads from a tool only through a Google Cloud project that belongs to you. Setting one up is free and takes about ten minutes, once. After that each channel is connected once on each computer.

Written 2026-12-01. **Steps 1 to 5 were written from Google's documentation and were not run**: nobody but you can sign in to your Google account. The names of pages and buttons in Google Cloud change now and then; if one is not where this says, look for the nearest name. Steps 6 to 8 are this tool's own and were tried against a stand-in for Google, not against Google itself, so the first private upload is the real test.

## What you need

- A Google account to own the project. It need not be the one that owns the channels.
- The dashboard's address. It is `http://127.0.0.1:4517` unless you start it on another port.

## 1. Make a project

1. Open https://console.cloud.google.com/ and sign in.
2. At the top, open the project list and choose **New project**. Give it any name (for example "clipper upload") and create it.
3. Make sure the new project is the one selected at the top.

## 2. Switch on the YouTube API

1. Open **APIs & Services**, then **Library**.
2. Search for **YouTube Data API v3**, open it and press **Enable**.

## 3. Set up the sign-in screen

1. Open **APIs & Services**, then **OAuth consent screen** (Google also calls this "Google Auth Platform").
2. Give an app name (any, it is shown to you when you sign in) and your email address.
3. For the audience, choose **External**.
4. Finish the form.

## 4. Publish the app

This step is easy to miss, and without it uploading stops working after a week.

1. On the same pages, open **Audience**.
2. Under "Publishing status" it says **Testing**. Press **Publish app** and confirm, so it says **In production**.

Google asks for the **Branding** page to be filled in first: the app name, your email as the user support email, and your email again as the developer contact. Leave the logo, the home page, the privacy policy, the terms of service and the authorised domains empty (a logo makes Google ask for a brand review, and `127.0.0.1` is refused as a home page). On 2026-12-10, on the owner's project, "Publish app" stayed disabled even with the branding saved; others report the same on Google's forum, with no fix given. If that happens, the project stays in "Testing" and each channel has to be connected again every 7 days.

Why: while a project is in "Testing", Google ends every sign-in after 7 days, and each channel would have to be connected again every week. "In production" does not make anything public: only someone who has your client id and secret can use it. You do not need to ask Google to verify the app. Unverified, it works for up to 100 accounts, and Google shows a warning when you sign in (step 7).

## 5. Create the client

1. Open **Clients** (or **Credentials**), then **Create client** (or **Create credentials**, **OAuth client ID**).
2. Application type: **Web application**.
3. Under **Authorised redirect URIs**, add exactly this address:

   ```
   http://127.0.0.1:4517/api/youtube/callback
   ```

   The Upload page shows the address with a Copy button, and it is the one to trust: if you start the dashboard on another port, the number in it changes, and that address must be added too.
4. Create it. Google shows a **Client ID** and a **Client secret**. Keep the page open for the next step.

## 6. Put the id and the secret in `.env`

The secret is a password. Type it only into the file `.env` in the project folder, which is never sent to GitHub and never synced. Do not paste it into a chat, a brief or any other file.

```bash
cd ~/wlc-clipper
printf 'YOUTUBE_CLIENT_ID=%s\n' 'paste-the-client-id-here' >> .env
printf 'YOUTUBE_CLIENT_SECRET=%s\n' 'paste-the-client-secret-here' >> .env
chmod 600 .env
```

Mind the two arrows (`>>`): they add a line to the file. One arrow would replace the whole file, and an AI key already in it would be gone.

The file `.env.example` in the project folder shows the two lines with nothing filled in. On a computer that has no `.env` yet you can start from it instead: copy it, then type the two values after each `=` in an editor.

```bash
cd ~/wlc-clipper
cp -n .env.example .env
nano .env
chmod 600 .env
```

`-n` leaves an `.env` that is already there alone. Use one way or the other, not both, so each line is in the file once.

Then stop the dashboard with Ctrl+C (not while something is being made or recorded) and start it again:

```bash
cd ~/wlc-clipper
npm run dashboard
```

To check that both lines are there without showing them:

```bash
cd ~/wlc-clipper
grep -c '^YOUTUBE_CLIENT_ID=' .env
grep -c '^YOUTUBE_CLIENT_SECRET=' .env
```

Each should print `1`.

## 7. Connect a channel

1. Open the **Upload** page and press **Connect a channel**. Google's page opens in a new tab.
2. Choose the Google account, and then the channel if the account has more than one.
3. Google warns that it has not verified the app. That is your own project: choose **Advanced**, then **Go to (the app's name)**.
4. Leave both boxes ticked (upload videos, and view your YouTube account) and continue. With a box unticked the channel is not connected.
5. The tab says "Connected". Close it and go back to the dashboard: the channel is in the list.

For a second channel, press **Connect a channel** again and choose the other one.

## 8. On the other computer

The same project serves both computers. On the other PC, put the same two lines in its `.env` (step 6) and connect each channel there too (step 7). A channel's sign-in is kept only on the computer it was made on (`data/youtube-channels.json`), never in "My data".

## What the tool may do on a channel

It asks for two permissions and nothing more. The first is uploading videos, which includes setting a video's thumbnail. The second Google calls "View your YouTube account": it lets a tool read everything about the account, and this tool uses it for these things only: the channel's name, YouTube's lists of categories and languages, and how an uploaded video stands. Neither permission lets it delete or change videos that are already there.

## Limits, as Google's pages said on 2026-12-01

- 100 uploads a day for a project.
- A video's title up to 100 characters, its description up to 5000 bytes, neither with `<` or `>`.
- A thumbnail only from a channel that is verified by phone (YouTube Studio, Settings, Channel, Feature eligibility). Without that the video is still uploaded and the page says the picture was not taken.
- A publish time only on a private video: it stays private until then, and YouTube makes it public by itself.

## If something goes wrong

- **"redirect_uri_mismatch" on Google's page.** The address in step 5 is not exactly the one the Upload page shows. Copy it from the page and add it to the client.
- **"Google no longer accepts this channel's sign-in."** Connect the channel again. This happens every 7 days if step 4 was skipped, after six months without an upload, or when you took the permission away in your Google account.
- **The video has no chapters on its timeline, though the description lists them.** YouTube shows chapters only for a channel that has "Advanced features" (YouTube Studio, Settings, Channel, Feature eligibility). A new channel gets them by verifying with an ID or a video where YouTube offers that, or by itself once the channel has enough history; YouTube's help page says an active channel usually has that within two months. Until then links in a description are not clickable either. The list must also qualify by itself: the first chapter at 00:00, at least three, each ten seconds or longer (the Compilations page says when it does not). Read from YouTube's help pages on 2026-12-01; found on the owner's new channel the same day.
- **"Today's allowance of the YouTube API is used up."** It starts again at midnight, Pacific time.
- **To take a permission away at Google:** your Google account, Security, "Third-party access" (or "Your connections to third-party apps and services"), then remove the app. "Disconnect" on the Upload page only forgets the channel on that computer.
