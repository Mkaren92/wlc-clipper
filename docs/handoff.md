# Handoff: for the Claude Code session on another computer

Written on 2026-12-30 on the work PC, for the session on the home notebook (or the home PC) that goes on from here. That session does not have the conversation or the notes this was written from. Read `CLAUDE.md` first: its rules hold everywhere. This file adds where the work stands and how the owner likes to work. **When it no longer describes the present, bring it up to date or delete it.**

## Where the work stands

The goal is a match day with little work by hand. The plan and its six steps are under "Next" in `docs/roadmap.md`; the reasons are in `docs/decisions.md`.

| Step | State on 2026-12-30 |
|---|---|
| 1. Teams page | Built |
| 2. Match day page: finds and records a planned match's streams | Built, not yet used on a real match |
| 3. The page on the phone, through ngrok | Built, public by the owner's choice. A demo was opened on the owner's phone. Off until `CLIPPER_PHONE=on` |
| The notebook that stays on | Guide written (`docs/always-on.md`), Windows steps never run |
| 5, first half. "Make the draft video" from marked clips | Built, tried only with made-up clips |
| **4. Finding each streamer's reaction by itself** | **Next. Discuss with the owner before building** |
| 5, second half, and 6. No button; review on the phone, upload, delete recordings | After 4 |

## First, on the notebook

1. If the tool is not installed: `docs/install-windows.md`, then sync on the "My data" page (`docs/home-pc.md`), then `docs/always-on.md` with its test. **None of the Windows steps has been run by anyone.** Correct the guides from what really happens there, and note which steps have now been run.
2. Find out what this computer has: free disk, an NVIDIA card or not, memory. Three matches at once need about 60 GB and up to 24 recordings.
3. It is not on all the time: at weekends yes, on other days maybe not. A match is recorded only if it is on, signed in and running.

## Then, step 4

On the evening of 2026-12-30 the owner planned to record a match by hand with several streamers, mark its goals, and keep the recordings. Recordings and marks do not sync: the work has to happen on the computer that has them. The marks are in that computer's browser; each clip also carries its mark inside the file (`goalTag` in `src/marks/sums.js`).

- **Ask first:** how did it go, which computer has the recordings, and how did the draft video look on real clips?
- **Then measure, before building anything.** The idea is to compare how loud all the streams are at the same time of day: a goal makes them all loud together, and one streamer's own shout does not. It is an idea and nothing more. The owner's marks are the right answers to compare with. Count what it misses and what it finds where nothing happened, and show the owner the numbers.
- **What failed before**, so it is not tried again as if new: reading the match timer off the picture, and guessing from one streamer's shout (wrong on about half the clips). Both are in `docs/decisions.md`.
- The owner gives each action's kind and time by hand, from the phone or the PC. The search is only for the moment in each stream near it. Every recorded streamer is shown for every action.
- `draftOf` in `src/compilation/draft.js` takes a plain list of actions with clips, so found reactions can go into it as marked ones do.

## Settled by the owner

- Videos are streamers' reactions only, with no goal video beside them. Actions are goals, red cards, penalties, VAR and others.
- No paid football data.
- One look by the owner before anything is uploaded stays, later from the phone.
- 8 streamers for a match, 24 at once, up to three matches. From 5 minutes before kick-off until the match ends. The length of the video does not matter.
- The phone page is public, with no sign-in, to keep it simple. Raise a sign-in again only before the phone can upload or delete.
- One thumbnail, as it is. A second one with faces was built and turned down: do not offer it again.

## Asked, and not answered yet

- Is stopping two minutes after "The match has ended" right?
- Should planned matches and their actions sync between computers? They do not now.
- Recordings deleted after the upload: only once YouTube has finished processing the video? (Claude's proposal.)
- Three choices in the draft video, told to the owner: 21:08 on the clock is written 22', clips of "Other" are left out, and the competition stays empty when two clubs share more than one league.

## How the owner likes to work

- **Short and simple.** Plain words, one clear next step, commands ready to copy. The simplest thing that works, before anything clever.
- **No long silences.** Say when something is a big job, give a line at each step, and stop and ask when something goes wrong.
- **Never lose what they typed or marked.** It happened once, with half an hour of work. Save at once, and never say "reload" without saying what would be lost.
- During a change only the tests that cover it; all of them once, before a push. The two halves side by side take about three minutes: `npx vitest run --shard=1/2 --maxWorkers=4` and `--shard=2/2`.
- Commit and push only when they say so. Ask before installing or downloading.
- They are a JavaScript developer and read the code.
- "Pull and learn" means: check that nothing is uncommitted, `git pull --ff-only`, `npm install` if the packages changed, read what changed in the docs, and tell them shortly what is new, what is not verified and what waits for them.
- They often ask Claude to start the dashboard. It then ends with that Claude session, and so do its recordings: say so. Before a restart, look at `/api/recordings` and `/api/jobs`, and ask if anything runs. On the notebook the dashboard has a window of its own (`scripts/always-on.sh`): do not start a second one.
