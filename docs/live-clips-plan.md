# Plan: clips while the match is still on

> Since 2026-12-13 the clips are no longer found by the streamer's timer: "Clips at a match time" and `src/timer/`, named below, were replaced by "Mark goals by hand" (`src/marks/`; see `docs/decisions.md`).
>
> Status (2026-12-02): way A, recording each stream, was built on 2026-11-30 as "Record live streams" on the Download page (`src/record.js`; see the rules in `CLAUDE.md`). Way B was not built. What follows is the plan as written before that, kept for its reasoning and measurements.

Written 2026-11-29, at the owner's request, after the streams of one match sat in YouTube's "still preparing" state (`post_live`), three of them for longer than the 45 minutes they were watched, while another channel had its reaction up 46 minutes after the match. Nothing here is built or chosen. Two ways are planned side by side, A (record each stream whole) and B (fetch each goal's part while the stream is live), so the owner can choose; a mix of the two is at the end.

Both would change rules the owner set (see "Rules that change"). Neither is started before the owner picks one and Phase 0 has been run on a real match.

## Where the time goes today

1. The match ends; the streams end a few minutes after.
2. YouTube turns each stream into an ordinary video. Seen on 2026-11-29 (streams of 1 h 43 min to 2 h 46 min, looked at once a little before 21:30, then at 21:32 and every 20 minutes): Football Carnage was still live at the first look, being prepared at 21:32 and ready at 21:53, so within about half an hour of ending; Papillon was already being prepared at the first look and ready only at 22:14; URKG, Prince Ali and Barca Reacts were being prepared at the first look and still were at 22:15, when the checks stopped. The exact end of each stream was not recorded.
3. Only then can "Clips at a match time" work, which took 209 s for three streams and three goals.

Step 2 is the wait both plans remove. Neither touches the timer reading, the naming or the checks, which stay as they are.

## What is already there and is reused

- Finding a moment by the streamer's on-screen timer (`src/timer/`): `agreedOffset`, the two halves, the box fitting, the check of every part and the one correction. All of it works on any video file, so it works on a recording or on a part of a live stream.
- `fetchVideo` (`src/fetch.js`): the agreed-channel check, the made name with the owner's label, `removeHiddenLeadIn`, the disk-space check.
- The page section "Clips at a match time": links, actions with time, half and label, the draft kept in the browser.
- The downloader is yt-dlp 2026.10.21. Free disk on this PC: 227 GB of 251 GB.

## Plan A: record each stream whole, cut when the match ends

### How it would work for the owner

1. Before kickoff (or any time during the match), the owner pastes the links into "Clips at a match time" and presses **Start recording**.
2. Each stream is recorded on this PC from its own start. The page shows each one: recording, how many minutes, how large, or why it stopped.
3. The owner types the goals as they happen, as today.
4. **Get N clips** works at any moment, even during the match: the clips are cut from the recordings on disk, so nothing waits for YouTube. With the match over, it takes about as long as the timer reading, under a minute a stream.
5. The owner presses **Delete the recordings** when done, or they are deleted after the clips are made (the owner's choice; see open questions).

### How it would be built

- A new `src/record.js`: start one recording per stream with the downloader's `--live-from-start` (from the stream's beginning, which YouTube keeps reachable while it is live) or plain live recording from the moment it is started, through `run()`, so Stop works. The checked link goes after `--`, the agreed channel is checked from the stream's own data, as for `fetch`.
- Recordings go to a new git-ignored folder (`recordings/`), not `in/`, named by the tool like every fetched file. They never travel and are not in "My data".
- **Not a job.** The rule "one job at a time" would make six recordings block every cut for three hours. Recordings would run beside the jobs, kept in the server's memory like the live check, with their own Stop. Cutting the clips stays a job.
- "Clips at a match time" gets one more source for a stream: a recording on disk instead of a YouTube download. Probes and parts are then cut locally with ffmpeg, which is far faster than fetching.
- The disk check stops a recording before the disk is full, and says so on the page.
- What is recorded is the same picture the tool fetches today (up to 1080p, `FORMAT` in `src/fetch.js`).

### Cost

| | Per stream | Six streams | Twelve streams (the page's limit) |
|---|---|---|---|
| Download speed while live, 1080p (about 4–8 Mbit/s each) | 4–8 Mbit/s | 25–50 Mbit/s | 50–100 Mbit/s |
| Disk for a 2.5-hour stream at 1080p | about 5–9 GB | 30–55 GB | 60–110 GB |
| Same at 720p | about 2–4 GB | 12–25 GB | 25–50 GB |

These are estimates from YouTube's usual bitrates, not measured here; Phase 0 measures them. (Earlier, in conversation, "1–3 GB a stream" was said; that was too low for 1080p and a stream of two and a half hours.)

- The PC and the dashboard must be on for the whole match.
- **The account.** Six to twelve downloads of two to three hours on the YouTube sign-in, every match, is the heavy use that gets an account flagged. Phase 0 checks whether a live stream can be recorded without the sign-in.

### What Plan A is good at

- It does not depend on the streamer allowing rewinding (YouTube's "DVR"): recording from the moment it starts works on any live stream.
- Every second of every stream is on disk, so a goal typed wrong, or a moment found later (a save, a fight), can be cut again at once.
- After the match, nothing depends on YouTube at all.

### What can go wrong

- A recording that stops halfway (network, PC asleep): the part before is kept; the page says where the gap is. Whether the downloader can pick up again is part of Phase 0.
- A stream recorded from the moment it was added, without `--live-from-start`, misses what came before. Goals before that need YouTube's finished video, as today.
- Whether a recording can be read while it is still being written decides whether clips can be cut during the match (step 4). Phase 0 checks it.

## Plan B: fetch each goal's part while the stream is live

### How it would work for the owner

1. Before or during the match, the owner pastes the links and presses **Follow the match**. The tool looks each stream up once and reads its timer from the live stream.
2. When a goal goes in, the owner adds the action (time, half, label) as today.
3. About a minute later (once the 25 seconds after the goal have been streamed, plus a margin), the tool fetches that action's 30 seconds from every stream, checks the timer inside each part, and corrects once if it is out, exactly as today. The clips land in `in/` during the match.
4. The page shows each action on each stream: waiting for the moment, fetching, done (checked, not read, off), or why not.
5. Streams that ended and are still being prepared are fetched the same way, if Phase 0 shows that works; otherwise they are skipped as now and asked again later.

### How it would be built

- `fetchVideo` gains a way to take a range of a live stream (one more path beside the relay and Twitch's playlist), used only by this feature. The live check that refuses a live stream stays for every other use.
- The stream's own second (since it began) is what the timer's offset is counted in, as today. On a live stream the length is not known yet, only "how long it has been live", so `lookAmong` and the checks of a time outside the stream use that instead.
- The first half's offset is found once, early in the first half; the second half's once the second half has started (at the first second-half action, or a few minutes after the owner marks half time). The probes are the same 5-second parts, from the live stream.
- Each action is one job: all the streams' parts of that goal, one after another. Jobs stay one at a time, which is enough: about 6–12 parts a goal.
- What the owner typed stays a draft in the browser, as now. What was fetched for which action is kept in the result, so a reload shows it; whether the tool should also remember the actions on the server for the length of the match is an open question.

### Cost

- About 30–40 seconds of video per stream per goal, plus a few 5-second probes per half: the same as today, only earlier. Bandwidth, disk and the use of the sign-in stay where they are now.
- The PC and the dashboard must be on while goals are typed, not for the whole match.

### What Plan B is good at

- The clips of a goal arrive minutes after the goal, before the match is over. The owner can be editing the first goal while the second is being played.
- Nothing large is kept, and the account is used about as much as today.

### What can go wrong

- **A streamer can switch rewinding off.** Then only the last few seconds of that stream can be reached, and a goal's part cannot be taken a minute later. That stream falls back to "ask again once YouTube has prepared it", as today, or to Plan A for that stream alone (see the mix).
- **The downloader may not take a range of a live stream quickly.** If it insists on reading from the start (as it did for a past stream's playlist on 2026-11-28: some 18 minutes to reach 59:15), Plan B is too slow and only Plan A is left. This is the first thing Phase 0 measures.
- A goal typed before its moment has been streamed is simply waited for; a goal typed long after (more than YouTube keeps reachable, usually hours) behaves like today.

## The mix

Plan B for every stream that allows rewinding, and Plan A (recording from the moment the stream is added) for a stream that does not. The page would say which way each stream is followed. It is the most work, but it keeps the account's use low and still covers every stream.

## Phase 0: measurements on one real match, before anything is built

One live stream of an agreed channel, during a match, at the owner's word, with no change to the tool (a script in a scratch folder, files outside `in/`, deleted afterwards). Each result goes into `docs/decisions.md`.

For Plan B:

1. Can the downloader take a 30-second range of a live stream, 20 minutes back (`--download-sections` with `--live-from-start`, or ffmpeg on the live playlist with `-ss` before `-i`)? How long does it take, and how much does it download?
2. How far back is reachable (5 minutes, an hour, the whole stream)?
3. Does the range count from the stream's start, so the timer's offset is the same number later in the finished video?
4. Do the picture and sound start together after `removeHiddenLeadIn`? (Measured with the timer: the check of the part says it.)
5. The same three questions on a stream that ended and is still `post_live`.
6. Does it work without the sign-in?

For Plan A:

7. Record 15 minutes: the real Mbit/s, MB a minute and processor load at 1080p and 720p.
8. Can ffmpeg read the recording while it is still being written (cut a part from minute 5 at minute 10)?
9. What happens when the recording is stopped and started again, or the network drops for a minute?
10. Does it work without the sign-in?

The test stream must be from a channel marked agreed in the sources list. The owner says when a match is on.

## Rules that change (the owner's to decide)

From `CLAUDE.md`:

- "A stream that is live, upcoming or only just ended is refused before anything is downloaded." Plan B would allow a range of a live (and maybe `post_live`) stream for "Clips at a match time" only; Plan A would allow recording a whole live stream. The reason for the rule (the downloader recording without end) is met by a fixed range (B) or by Stop, a disk limit and a length limit (A).
- "`fetch` is the one way video comes in from outside, and it stays narrow." Plan A adds a second way in (recordings), or a new kind of fetch. The agreed-channel check would hold for both.
- "Clips at a match time": "A stream that is not ready yet ... is skipped, not failed." Under B, a live stream is no longer skipped; an upcoming one still is.
- "Keep repeated questions about the channels off the sign-in": Plan A's long recordings would be on it unless Phase 0 shows they are not needed.
- "Whole videos ... at most 3 hours" (`MAX_WHOLE_SECONDS`): a recording would need its own limit.

## Rough size of the work, after Phase 0

- Plan B: one more range path in `src/fetch.js`, a "follow the match" mode in `src/timer/timerClips.js`, the page's live view, tests with a made-up live stream. About the size of "Clips at a match time" itself.
- Plan A: `src/record.js`, recordings beside the jobs with their own Stop and disk limit, a recording as a source in `timerClips.js`, the page's recording view, tests. Somewhat larger than B, mostly because recordings run beside the jobs.
- The mix: both, plus choosing per stream.

## Open questions for the owner

1. A, B or the mix?
2. A: record at 1080p or 720p? Delete recordings straight after the clips are made, or keep them until the owner deletes them (for a moment found later)?
3. B: how long after a goal to fetch it (one minute is the plan; a longer wait gives the streamer's reaction more time to be streamed, but the part is only 25 seconds after anyway)?
4. B: should the actions of the match being followed survive a dashboard restart (kept on the server for the match), or is the browser draft enough?
5. Twitch: both plans are planned for YouTube. A Twitch live stream is refused today too ("never a live stream"); add it later, or not at all?
