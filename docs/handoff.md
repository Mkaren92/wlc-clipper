# Handoff: where the work stands, for the next Claude Code session

Written on 2026-12-30, brought up to date on 2026-12-31 on the Windows 11 notebook. Read `CLAUDE.md` first: its rules hold everywhere. This file adds where the work stands and how the owner likes to work. **When it no longer describes the present, bring it up to date or delete it.**

## Where the work stands

The goal is a match day with little work by hand. The plan and its six steps are under "Next" in `docs/roadmap.md`; the reasons are in `docs/decisions.md`.

| Step | State on 2026-12-31 |
|---|---|
| 1. Teams page | Built, in use |
| 2. Match day page: finds and records a planned match's streams | Used on 2026-12-30 for two real matches at once, 16 streams. One stream came out in 8 files; why was not looked into |
| 3. The page on the phone, through ngrok | In use. The owner found its form for actions too small, and it was made larger (below) |
| 5, first half. "Make the draft video" from marked clips | Built. A video of one of the two matches was made and uploaded |
| The Windows 11 notebook | In use, with sync connected. `docs/always-on.md` has not been run |
| **4. Finding each streamer's reaction by itself** | **Built on 2026-12-31 as "Find the reactions", at the owner's word. Measured on one match only** |
| 5, second half, and 6. No button; review on the phone, upload, delete recordings | Not begun. The owner says what comes next (below) |

## Built on 2026-12-31

Committed and pushed the same day, together with some changes from the day before (the notebook's install guide, `CLIPPER_DOWNLOADER_PYTHON` in `src/fetch.js`, two matches at once sorted into their own forms). The owner chose not to wait for a try on a real match.

1. **The phone's form has everything a card has**: assist, scores, kind of goal or red card, full time with scorers. What is left empty is counted from the goals and shown in grey (`standingsOf`).
2. **"Goal disallowed"** is a kind of goal, on the Cards page and the phone. It counts for nothing (`goalCounts` in `src/cards/config.js`) and is silent on "Automatic". It had a button of its own for a few minutes; the owner wanted only the option in the list.
3. **"Make the cards"** on the Match day page and the phone (`src/matchDay/cards.js`, `web/src/plannedCards.js`): the actions become one match on the Cards page, full time included. Making it again replaces that match and no other (the plan remembers which: `cards`), keeping what was set for the teams. The phone never gets the logos, so an open dashboard page draws the pictures.
4. **Ticks on the recordings list** of the Download page, to delete several with one question.
5. **Built, tested and switched off: planned matches going into the first empty of matches 1 to 3 by themselves** when their recording starts (`attachPlans` in `web/src/marksDraft.js`, `watchPlanned` in `web/src/matches.js`). The owner asked for it, then wondered about choosing by hand on the phone, and has not decided. To switch it on: call `watchPlanned()` and `stopWatchingPlanned()` in `web/src/App.vue` beside the other watchers, and say so in the hint beside the matches' switch on the Download page. Ask first.

**What was checked:** all the tests, and each page by hand in a browser on a copy with folders of its own, the last one with the owner's clubs and logos. **Not checked:** a real phone, a whole real match, and those cards in a finished video. Ask how "Make the cards" went after the owner's next match.

## The notebook

About 920 GB free, 64 GB of memory (Ubuntu gets 31), 20 processor threads, an NVIDIA RTX A500 with 4 GB. Clips are made on the card. Whether captions fit in its 4 GB is not known: the speech model has not been downloaded there. The copy that runs is the one in Ubuntu's home folder (`~/wlc-clipper`). It is not on all the time, and a match is recorded only while it is on, signed in and running. **Still to ask:** is it the one that is to stay on (`docs/always-on.md`)?

## Step 4, built, and what it still needs

The owner kept one match of 2026-12-30 for this, on the notebook: 8 recordings of about two hours, each in one piece (25 GB), and 24 clips, the same three moments (1:41, 24:30 and 66:31 on the match clock) marked in all 8. Each clip carries its mark inside the file (`goalTag` in `src/marks/sums.js`); where each mark is in its recording is only in that computer's browser, in the match's form on the Download page. The owner was asked to delete none of it, and not to clear that form, until this is measured. Recordings and marks do not sync.

- **It is built** (2026-12-31): the button "Find the reactions" above the table of "Mark goals by hand". The code is `src/marks/find.js`, `react.js`, `loudness.js` and `reactProcess.js`; how it works, the numbers and what they are worth are in `docs/decisions.md`, "Finding each streamer's reaction"; its rules are in `CLAUDE.md`.
- **Ask how it went after the next match**: how many "Check" cells were right, and whether any sure one was far off. Best a match with streamers of both clubs.
- **Measuring again**: the scripts are in `~/clipper-measure` on the notebook, outside the project. `check1.mjs` listens to the recordings and compares one run with the marks, `check2.mjs` and then `rules.mjs` run the 115 cases (about a minute), `real.mjs` and then `ends.py` cut the clips into a temporary folder and compare them with the owner's by sound (`ends.py` needs numpy: run it with the project's `.venv/bin/python`). They read where each mark is from `truth.json`, made by `truth.py`. `halftime.mjs` moves each stream at half time; `variants.mjs` and `agree.mjs` compared the ways of handling that, from a copy of the code before it (`react-before-half-time.js`); `words.py` and `said.py` are the try with spoken words.
- **Keep the 8 recordings and 24 clips** until a second match is marked: they are the only answers to test against.
- **What failed before**, so it is not tried again as if new: listening for words such as "goal", reading the match timer off the picture, and guessing from one streamer's shout (wrong on about half the clips). Both are in `docs/decisions.md`.
- The owner gives each action's kind and time by hand, from the phone or the PC. The search is only for the moment in each stream near it. Every recorded streamer is shown for every action.
- `draftOf` in `src/compilation/draft.js` takes a plain list of actions with clips. Found reactions go into it once the owner has checked them.

## Settled by the owner

- Videos are streamers' reactions only, with no goal video beside them. Actions are goals, red cards, penalties, VAR and others.
- No paid football data.
- One look by the owner before anything is uploaded stays, later from the phone.
- 8 streamers for a match, 24 at once, up to three matches. From 5 minutes before kick-off until the match ends. The length of the video does not matter.
- The phone page is public, with no sign-in, to keep it simple. Raise a sign-in again only before the phone can upload or delete.
- One thumbnail, as it is. A second one with faces was built and turned down: do not offer it again.

## Asked, and not answered yet

- **What comes next is the owner's to say** (their word on 2026-12-31). They noted that a video cannot be published with only the phone. Proposed, not answered: a sign-in for the phone's page first (it is public, and uploading must not be), then checking the found clips on the phone (the marks are kept in the dashboard's browser and would have to move to the server), then making the video from it, then uploading as private.
- Is stopping two minutes after "The match has ended" right?
- Should planned matches and their actions sync between computers? They do not now.
- Recordings deleted after the upload: only once YouTube has finished processing the video? (Claude's proposal.)
- Planned matches into matches 1 to 3 by themselves, or chosen by hand on the phone? (Built and off, above.)
- Should "Make the draft video" use the match made with "Make the cards"? It makes a second match with the same cards now.
- Should a goal cancelled by VAR stop counting? Choosing "Goal disallowed" as its kind does that now.
- Three choices in the draft video, told to the owner: 21:08 on the clock is written 22', clips of "Other" are left out, and the competition stays empty when two clubs share more than one league.

## How the owner likes to work

- **Short and simple.** Plain words, one clear next step, commands ready to copy. The simplest thing that works, before anything clever.
- **No long silences.** Say when something is a big job, give a line at each step, and stop and ask when something goes wrong.
- **Never lose what they typed or marked.** It happened once, with half an hour of work. Save at once, and never say "reload" without saying what would be lost.
- During a change only the tests that cover it; all of them once, before a push. The two halves side by side take about three minutes: `npx vitest run --shard=1/2 --maxWorkers=4` and `--shard=2/2`.
- They try things on a real match themselves. Say plainly what was not tried, and what to look at.
- Say what you are about to do before using their own browser. Ask in plain text, not in a dialog with choices.
- Commit and push only when they say so. Ask before installing or downloading.
- They are a JavaScript developer and read the code.
- "Pull and learn" means: check that nothing is uncommitted, `git pull --ff-only`, `npm install` if the packages changed, read what changed in the docs, and tell them shortly what is new, what is not verified and what waits for them.
- They often ask Claude to start the dashboard. It then ends with that Claude session, and so do its recordings: say so. Before a restart, look at `/api/recordings` and `/api/jobs`, and ask if anything runs. On the notebook the dashboard has a window of its own (`scripts/always-on.sh`): do not start a second one.
