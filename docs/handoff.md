# Handoff: where the work stands, for the next Claude Code session

Written on 2026-12-30, brought up to date on 2027-01-02 on the Windows 11 notebook. Read `CLAUDE.md` first: its rules hold everywhere. This file adds where the work stands and how the owner likes to work. **When it no longer describes the present, bring it up to date or delete it.**

## Where the work stands

The goal is a match day with little work by hand. The plan and its six steps are under "Next" in `docs/roadmap.md`; the reasons are in `docs/decisions.md`.

| Step | State on 2027-01-02 |
|---|---|
| 1. Teams page | Built, in use |
| 2. Match day page: finds and records a planned match's streams | Used on 2026-12-30 for two real matches at once, 16 streams. One stream came out in 8 files; why was not looked into |
| 3. The page on the phone, through ngrok | In use. The owner found its form for actions too small, and it was made larger (below) |
| 5, first half. "Make the draft video" from marked clips | Built. A video of one of the two matches was made and uploaded |
| The Windows 11 notebook | In use, with sync connected. `docs/always-on.md` has not been run |
| **4. Finding each streamer's reaction by itself** | **Built on 2026-12-31 as "Find the reactions", at the owner's word. Wrong on the second match (2027-01-02), mended the same day, then right in all 48 places** |
| **5, second half, and 6. The videos and their upload with only the phone** | **Built on 2026-12-31 as "Make the videos". The owner has made and uploaded (as private) the videos of two matches with it. Deleting recordings: not begun** |

## Built on 2026-12-31

Committed and pushed the same day, together with some changes from the day before (the notebook's install guide, `CLIPPER_DOWNLOADER_PYTHON` in `src/fetch.js`, two matches at once sorted into their own forms). The owner chose not to wait for a try on a real match.

1. **The phone's form has everything a card has**: assist, scores, kind of goal or red card, full time with scorers. What is left empty is counted from the goals and shown in grey (`standingsOf`).
2. **"Goal disallowed"** is a kind of goal, on the Cards page and the phone. It counts for nothing (`goalCounts` in `src/cards/config.js`) and is silent on "Automatic". It had a button of its own for a few minutes; the owner wanted only the option in the list.
3. **"Make the cards"** on the Match day page and the phone (`src/matchDay/cards.js`, `web/src/plannedCards.js`): the actions become one match on the Cards page, full time included. Making it again replaces that match and no other (the plan remembers which: `cards`), keeping what was set for the teams. The phone never gets the logos, so an open dashboard page draws the pictures.
4. **Ticks on the recordings list** of the Download page, to delete several with one question.
5. **Built, tested and switched off: planned matches going into the first empty of matches 1 to 3 by themselves** when their recording starts (`attachPlans` in `web/src/marksDraft.js`, `watchPlanned` in `web/src/matches.js`). The owner asked for it, then wondered about choosing by hand on the phone, and has not decided. To switch it on: call `watchPlanned()` and `stopWatchingPlanned()` in `web/src/App.vue` beside the other watchers, and say so in the hint beside the matches' switch on the Download page. Ask first.

**What was checked:** all the tests, and each page by hand in a browser on a copy with folders of its own, the last one with the owner's clubs and logos. The owner then made cards from their phone, and they were right in two finished videos. **Not checked:** entering actions while a match is on.

## "Make the videos", and what it still needs

One press on the Match day page or the phone (`src/matchDay/video.js`, `server/matchVideos.js`, `web/src/components/MatchVideos.vue`). The rules are in `CLAUDE.md`, the numbers in `docs/decisions.md`, "A match's videos with only the phone".

- **It worked from the owner's phone on 2026-12-31**, sign-in and private uploads included, on the match the clip finder was measured on: 21 of 22 clips right, the wrong one on the list of places to look at. The clips, cards and compilations of that try were deleted at the owner's word.
- **The second match, 2027-01-02** (Brighton - Manchester United, six goals, 8 streams): all 24 clips of the first run were wrong, since the goals were entered minutes after they happened. After the fix the owner ran it again and said the clips are right: 48, none missing. What was wrong and what was changed is in `docs/decisions.md`, "The second match".
- **Ask after the next match**, best one with streamers of both clubs, or one with a single goal (the case that can still go wrong): how many of the listed places were wrong, and which of the two videos was published.
- Offered for later, if missed: leaving one wrong clip out on the phone.

## The notebook

About 920 GB free, 64 GB of memory (Ubuntu gets 31), 20 processor threads, an NVIDIA RTX A500 with 4 GB. Clips are made on the card. Whether captions fit in its 4 GB is not known: the speech model has not been downloaded there. The copy that runs is the one in Ubuntu's home folder (`~/wlc-clipper`). It is not on all the time, and a match is recorded only while it is on, signed in and running. **Still to ask:** is it the one that is to stay on (`docs/always-on.md`)?

## Step 4, built, and what it still needs

It was measured on one match of 2026-12-30: 8 recordings of about two hours, and 24 clips, the same three moments (1:41, 24:30 and 66:31 on the match clock) marked by the owner in all 8. Each clip carries its mark inside the file (`goalTag` in `src/marks/sums.js`). The owner has deleted those recordings since; the clips are kept (below). Recordings and marks do not sync.

- **It is built** (2026-12-31): the button "Find the reactions" above the table of "Mark goals by hand". The code is `src/marks/find.js`, `react.js`, `loudness.js` and `reactProcess.js`; how it works, the numbers and what they are worth are in `docs/decisions.md`, "Finding each streamer's reaction"; its rules are in `CLAUDE.md`.
- **Ask how it went after the next match**: how many "Check" cells were right, and whether any sure one was far off. Best a match with streamers of both clubs.
- **Measuring again**: the scripts are in `~/clipper-measure` on the notebook, outside the project. They were written for the first match and need its recordings, so for another match they have to be given that one's recordings and places. `check1.mjs` listens to the recordings and compares one run with the marks, `check2.mjs` and then `rules.mjs` run the 115 cases (about a minute), `real.mjs` and then `ends.py` cut the clips into a temporary folder and compare them with the owner's by sound (`ends.py` needs numpy: run it with the project's `.venv/bin/python`). They read where each mark is from `truth.json`, made by `truth.py`. `halftime.mjs` moves each stream at half time; `variants.mjs` and `agree.mjs` compared the ways of handling that, from a copy of the code before it (`react-before-half-time.js`); `words.py` and `said.py` are the try with spoken words.
- **What there is to test against now:** the 8 recordings of the second match, as long as the owner keeps them (in `recordings/` on 2027-01-02; the clips cut from them are right, and the owner was asked to keep the recordings only until they had looked at those), and the 24 clips of the first, which are in `~/clips-marked-by-hand/` on the notebook since 2026-12-31, outside the project, with their checksums; the scripts read them there.
- **What failed before**, so it is not tried again as if new: listening for words such as "goal", reading the match timer off the picture, and guessing from one streamer's shout (wrong on about half the clips). Both are in `docs/decisions.md`.
- The owner gives each action's kind and time by hand, from the phone or the PC. The search is only for the moment in each stream near it. Every recorded streamer is shown for every action.
- `draftOf` in `src/compilation/draft.js` takes a plain list of actions with clips. Found reactions go into it once the owner has checked them.

## Settled by the owner

- Videos are streamers' reactions only, with no goal video beside them. Actions are goals, red cards, penalties, VAR and others.
- No paid football data.
- The owner looks before anything is **published**. For a match's two videos that look is in YouTube Studio, after they went up as private; for everything else it stays before the upload.
- 8 streamers for a match, 24 at once, up to three matches. From 5 minutes before kick-off until the match ends. The length of the video does not matter.
- The phone page may stay public for entering a match. Making and uploading videos from it need the Google sign-in, which the owner agreed to on 2026-12-31. Deleting from the phone would need it too.
- One thumbnail, as it is. A second one with faces was built and turned down: do not offer it again.

## Asked, and not answered yet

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
