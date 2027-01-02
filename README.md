# WLC Clipper

A tool that turns a local video file and a time range into a finished vertical clip: 1080×1920, 30 fps, with burned-in captions, an optional hook line, and the on-screen text and hashtags a campaign brief requires.

You can use it two ways, and mix them freely:

- **From the command line**, with `node src/cli.js` (see [Commands](#commands)).
- **From a dashboard in your browser**, with `npm run dashboard` (see [Dashboard](#dashboard)).

Optionally, an AI service can suggest which moments to clip and fix caption mistakes (see [AI help](#ai-help)).

The dashboard also has pages for building a longer video out of several pieces: [match cards and compilations](#match-cards-and-compilations), and [Combine](#combine-two-videos), which puts two videos side by side. A [My data](#my-data-moving-to-another-computer) page carries your channels, teams, clubs, logos, sounds and briefs to another computer.

It works on files on your disk and it posts nothing by itself. The one thing it sends out is a video you choose, to one of your own YouTube channels, when you press Upload for it (see [Uploading to YouTube](#uploading-to-youtube)). Video comes in from outside in two ways, both only from a channel in your sources list, where you add only channels that have agreed: [`fetch`](#sources-and-fetching), which takes part of a YouTube video or a Twitch past broadcast, or a whole one up to 3 hours, and [recording a live stream](#recording-live-streams) on YouTube as it plays. The Sources page also looks up those channels' profile pictures and subscriber (on Twitch, follower) counts, and shows which of them are live.

## Requirements

- Node.js 22.12 or later
- `ffmpeg` and `ffprobe` on the PATH, built with libass (check: `ffmpeg -filters | grep subtitles`)
- Python 3 with the venv module, only for captions and for fetching from YouTube or Twitch (on Ubuntu: `sudo apt install python3-venv`)

It has only been run on Linux, and since 2026-12-30 on a Windows 11 notebook inside WSL. **On Windows**, follow [docs/install-windows.md](docs/install-windows.md), a step-by-step guide from an empty computer to a first clip.

## Setup

```bash
npm install
npm run setup
```

`npm run setup` creates a `.venv` folder in the project and installs two things into it: faster-whisper, which turns speech into text for captions, and yt-dlp, the downloader behind [`fetch`](#sources-and-fetching). The speech model for captions (about 1.6 GB) is downloaded to `~/.cache/huggingface` the first time a clip is transcribed; a smaller one (about 460 MB) the first time a whole video is, for "Suggested moments". Captions use the larger model because the small one loses a voice under loud game sound; `CLIPPER_CAPTION_MODEL=small` in `.env` goes back to the small, faster one.

On a PC with an NVIDIA graphics card (one that `nvidia-smi` finds), it also installs NVIDIA's libraries for it (about 2 GB). Transcripts then run on the card: on a GTX 1660 Ti, a whole 38-minute video for "Suggest moments" took 52 seconds instead of about 4 minutes, and a 60-second clip's captions with the larger model about 9 seconds instead of 80 (the whole clip 28 seconds instead of 99). Without a card, or if the card fails, they run on the processor as before. To keep the card out of it, set `CLIPPER_TRANSCRIBE_DEVICE=cpu`.

Running it again leaves faster-whisper and the NVIDIA libraries as they are and brings yt-dlp up to date.

**A newer Python for the downloader.** Since December 2026 new versions of yt-dlp need Python 3.11, and Ubuntu 22.04 has 3.10, so there `npm run setup` stops at an older one. When downloads begin to fail because of it, give the downloader a Python of its own; the captions keep theirs:

```bash
cd ~/wlc-clipper
sudo apt install python3.11 python3.11-venv
python3.11 -m venv .venv-downloader
.venv-downloader/bin/python -m pip install --upgrade yt-dlp yt-dlp-ejs
echo "CLIPPER_DOWNLOADER_PYTHON=$PWD/.venv-downloader/bin/python" >> .env
```

Then start the dashboard again. `npm run setup` does not update that one: run the fourth line again for a newer yt-dlp.

Without the setup step the tool still works: clips are made without captions and a warning says why, and fetching is switched off.

## Quick start

```bash
# Look at a video
node src/cli.js probe in/video.mp4

# Make a 30-second clip with captions and a hook line
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 --hook "He did NOT expect that"

# Watch it
xdg-open out/he-did-not-expect-that/clip.mp4
```

Run `npm link` once if you would rather type `clipper` than `node src/cli.js`. It adds the command to your global npm setup.

Put your source videos in a folder named `in/` (it is git-ignored, and the dashboard creates it if it is missing). `xdg-open` is the Linux command for opening a file; use your system's own on another platform.

## Dashboard

The same tool with a page in your browser, for choosing the range and the crop by looking at the video.

```bash
npm run dashboard
```

Then open http://127.0.0.1:4517. Stop it with Ctrl+C.

- **Cut:** pick a video in the left column. It plays on the left and stays in view while you set the range, the layout, the text and the brief on the right. Drag the bright window over the video to place the crop (for the facecam layout, two boxes: the yellow one over the webcam, with any shape or 16:9, 4:3 or 1:1 under "Webcam shape", and the blue one over the content shown below it; each is moved and resized on its own). With the center layout, the "Show more of the picture" slider makes the crop wider, for a person who moves out of the narrow column. The bar at the bottom of the screen always shows what will be made, anything that is in the way, and "Cut the clip". Swear words in the captions and the hook are drawn as `F*CK` and muffled in the voice; two boxes under "Text" turn either off for the clip.
- **Keys for the player:** Space plays and pauses, the left and right arrows move one second (a tenth with Shift), J and L move five seconds back and on (there are −5 s and +5 s buttons too), I sets the start, O sets the end, and P plays the range. They do nothing while you are typing in a box, and they go by the key's place on the keyboard, so they work on a keyboard set to another alphabet.
- **Activity:** while a clip is being cut, rendered again, fetched, combined, or searched for moments, the left column says what is happening and at which step, under "Activity". It is there on every page and after a reload. You can start another cut meanwhile; it waits its turn. When something is ready, it offers "Open". A finished cut does not take you to the clip: the screen stays on the video you are watching, with the range and settings as you left them, so you can go on looking for the next part; the clip is in the Clips list, and "Open" shows it. Anything waiting or running has a **Stop** button: the work ends within a few seconds, what it was making is thrown away, and the next job in line starts. Nothing that was already finished is touched.
- **Deleting a video:** each video in the left column has a trash icon. It asks once, then deletes the file from `in/`. Clips already cut from it stay, but can no longer be rendered again, because rendering reads the source. A compilation that uses the video will not build until the item is taken out. It is not possible while a clip is being made.
- **Deleting a clip:** each clip in the left column has a trash icon. It asks once, then deletes the clip's whole folder: the video, the post text and the working files. This cannot be undone. It is not possible while a clip is being made.
- **Deleting several at once:** every video, clip and part in the left column has a tick box, and each list has an "All" box above it. Tick what should go and press "Delete 3 videos" (the button counts them); it asks once for all of them, then deletes them one after another. If it is stopped part way, for example because a job is running, it says how many were deleted and leaves the rest ticked.
- **Clip:** watch the result, download it, see each brief rule as passed or failed, copy the post text, and fix caption words by typing over them. "Save words and render again" rebuilds the clip. What you typed and did not save is still there after looking at another clip or page.
- **Download:** paste a YouTube or Twitch link from one of your channels and bring a part of the video, or the whole of it, into `in/`; or paste a finished live stream and get the moments its chat exploded as clips (see [Sources and fetching](#sources-and-fetching)).
- **Upload:** send a finished clip or a generated compilation to one of your own YouTube channels: private, unlisted, public, or private until a time you set (see [Uploading to YouTube](#uploading-to-youtube)).
- **My data:** keeps what you chose to carry the same on every computer through a private GitHub repository of yours, by itself (see [My data](#my-data-moving-to-another-computer)).
- **Unsaved changes:** the card, combine, compilation and sources pages show "Changes not saved" until you save, and their Save button stays in view. Nothing is lost by going to another page or opening another match or compilation: what you changed is kept, and the list and the left column say "not saved". "Discard changes" puts back what was saved. Only closing or reloading the browser's tab loses it, and the browser asks first.

Only this computer can reach the dashboard; it is not visible on your network.

It uses port 4517, so it runs alongside other local projects on the usual ports (3000, 8000, 8080). Start it in its own terminal and leave that open. If 4517 is taken, pick another port and open that address instead:

```bash
CLIPPER_PORT=4600 npm run dashboard
```

`npm run dashboard` builds the pages each time it starts, which takes a second or two. While a clip renders, ffmpeg uses every CPU core for about a minute.

### Colours

The dashboard has one look, a dark one. Its colours come from a palette of five: the page, a tint, a highlight, a primary colour and the text colour. (Two light palettes and a chooser in the left column were removed on 2026-11-24.)

To change the look, change the five values of `PALETTE` in `web/src/theme.js`:

```js
export const PALETTE = { background: '#0d1b24', surface: '#16303d', highlight: '#bbeb95', primary: '#6fd3e6', ink: '#e9f8f8' };
```

Everything else (borders, quiet text, hover colours, the text on buttons) is worked out from those five, and moved where needed so that text stays readable. A light page works too. The tint may be a strong colour: it is thinned with the page colour until text reads on it. The highlight marks step numbers, counts and "this one". Results (passed, failed, waiting) are always green, red and amber, whatever the palette, so an orange highlight does not make "passed" look like a warning. `npm test` checks the palette for readable contrast.

Three things keep their own colours whatever the palette: match cards, which use the teams' colours, the crop window drawn over the video, which has to show on any footage, and the black behind a video player.

The Clips page and the command line do the same things and share the same `out/` and `parts/` folders, so you can mix them. The Cards, Combine and Compilations pages exist only in the dashboard, and so does the sources list; fetching works from both.

## Match cards and compilations

These dashboard pages are for "goal reaction" compilations: streamers' reaction clips, with a card between them that says what just happened in the match. A third page, [Combine](#combine-two-videos), puts a reaction and the goal itself side by side. Open them with the buttons at the top left of the dashboard.

### Cards

1. Press "New match". Choose a league and then the home and away club from your list (see [Leagues and clubs](#leagues-and-clubs)): that fills in each team's name, colour and logo, and the competition. Or type the two teams and pick their colours yourself. You can change anything for this match afterwards, and optionally add a date. These are shared by every card of the match.
2. Optionally add a club icon for each team: a picture from your own computer, which is shrunk and kept with the match. The tool does not fetch crests. Icons are shown on every card; a team without one gets its first letter on its colour.
3. Add cards:
   - **Goal:** scoring team, scorer, assist, minute (with added time, such as 45+2), goal type, and the score after the goal. The assist is left out for a penalty and an own goal. The card shows both clubs' icons with the score between them (under them on the tall card). Goal type **Penalty missed** makes the same card titled "PENALTY MISSED" for the penalty taker, on the colour of the team that missed: leave the score as it stands. A missed penalty is not listed among the full-time scorers, and its sound on "Automatic" in a compilation is silence. Goal type **Goal disallowed** is for a goal the fans cheered and the referee did not give, with VAR or without: the card is titled "GOAL DISALLOWED", and like a missed penalty it counts in neither the score nor the scorers and is silent on "Automatic".
   - **Red card:** player, team, minute, straight red or second yellow, and optionally the score. With the score it shows both clubs' icons, without it only the player's club.
   - **VAR reaction:** what VAR decided, in your own words (optional, for example "Goal disallowed"; keep it to a few words, a long line is drawn small), the minute, and the score the match stands at. The card is titled "VAR REACTION" on the cards' lime, with both clubs' icons and the score. It belongs to neither team, and it counts for nothing in the final score or the scorers: a goal that VAR cancelled still counts if it has a goal card of its own, unless that card's goal type is "Goal disallowed".
   - **Penalty won:** the player who won the penalty, the team it was given to, the minute, and the score before the kick. The card is titled "PENALTY WON" on that team's colour, with the team's name under the player and both clubs' icons with the score, that team's name lit. It counts for nothing in the final score or the scorers; the penalty itself, scored or missed, is a goal card of its own.
   - **Full time:** the final score between the two clubs' icons, and each club's scorers under it. The lists are filled in from the goal cards; you can edit them, and "Fill from the goal cards" refreshes them.
4. The preview on the right updates as you type, in either size.
5. "Save match and cards" stores the match and a picture of each card in both sizes, which is what a compilation uses. "Export PNG" downloads one card at 1920×1080 or 1080×1920.

Every match and every card has a trash icon. It asks once, then deletes for good. Deleting a card of a saved match takes effect straight away, without pressing Save; deleting a match removes its cards and their pictures with it.

Cards are text with team colours as plain blocks, on the dark green of your channel's artwork, mown in stripes like the pitch of its banner, with its white and its lime ("FULL TIME" is lime). Those colours are the lines at the top of `src/cards/templates.js`. The only pictures are the club icons you add yourself: no league logos or photos, and nothing fetched. A match saved before 2026-11-25 keeps its older card pictures until you open it and press "Save match and cards" once; then generate the compilation again (that match's cards are made again, the videos are reused). Club crests belong to the clubs, so whether to use one is your call. Cards are drawn with the font bundled in `assets/fonts`, so they look the same on every machine.

To add a goal type, add a line to `GOAL_TYPES` in `src/cards/config.js`.

### Leagues and clubs

"Leagues and clubs", at the top of the Cards page, is your own list of teams to choose from when you start a match.

- **It starts with four leagues**, each club with a name and a main colour. La Liga and the Premier League hold the twenty clubs of the 2026–27 season. "Europe" holds 22 leading clubs of Italy, France, Germany and Portugal. "Champions League" holds the 36 clubs of the 2026–27 league phase. It is a starting point: clubs go up and down every year, and the colours are approximate.
- **A club in two leagues is two entries**, for example Real Madrid in La Liga and in the Champions League. A logo or colour changed on one is not changed on the other.
- **A list you already have is not changed by an update of the tool.** The starting list is written out once, the first time, and is yours from then on.
- **A club is a name, a colour and a logo.** The logo is a picture you add from your own computer; none comes with the list and the tool fetches none. Club crests belong to the clubs, so using one is your call.
- **Add a league** with "New league", for example "Countries" for national teams, and add clubs to whichever league is chosen. Rename or recolour a club by changing it in place, and delete with the trash icon. Deleting a league deletes its clubs.
- **Changes are saved as you make them**, in `data/clubs.json`.
- **A match keeps its own copy** of what it took from a club. Changing or deleting a club later does not change matches you already made.

### Compilations

1. Press "New compilation", name it, and choose the size: 1920×1080 or 1080×1920, both 30 fps.
2. Add videos. Anything already in the project (`in/`, your parts, your clips, and the videos made on the [Combine page](#combine-two-videos)) is added without copying: open "Videos", "Parts", "Clips" or "Combined", tick as many as you want, and press "Add to the timeline". They go to the end of the timeline in the order you ticked them (a number beside each shows its place), and ticks stay when you open another of the four lists. Typing part of a name narrows the list, "Tick all shown" takes everything it shows, and a video the timeline already holds is marked. You can also choose files from your computer or drop them on the page; those are copied into `in/`, so they take that much more disk space.
3. Add cards from a saved match. A card plays a sound while it is shown (see [Sounds under cards](#sounds-under-cards)). On a goal card the logo of the club that scored, and on a red card the logo of the player's club, leans to the right and to the left three times as the card appears, and then stands straight (see [The leaning logo](#the-leaning-logo)).
4. Put the items in order by dragging them, or with "Up" and "Down". For each video you can set a start and end in seconds, [a second video shown beside it](#a-second-video-beside-a-reaction), and a credit, the streamer, chosen from the channels on the [Sources page](#sources-and-fetching). The channel's picture and name are shown in the bottom left corner for the whole clip, on a dark plate with a pale edge and a soft shadow so they stand out on any footage. A channel with no picture yet shows its name only; press sync on its row in Sources to get the picture. For each card you choose its sound and, if you want, how long it is shown (by default, as long as its sound), and [the goal's own video](#the-goals-own-video-set-once-on-a-card) for every video under it. The total length is shown under the list.
5. Press "Generate the video". Each item shows its progress. When it is done the video plays on the page, with a download link.

Next to the video, `description.txt` holds the text for the video's page: see [The YouTube title and description](#the-youtube-title-and-description).

Each compilation in the list has a trash icon, which deletes it with its final video and description after asking once. The trash icon on a timeline item only takes that item out of the timeline.

#### A second video beside a reaction

A video in the timeline can have another video shown beside it, for a streamer's reaction with the goal they are reacting to. Tick "Show another video beside it" on the reaction, choose the other video, and set its start and end if you want only part of it.

- **While the second video runs, the screen is split**, and each video fills its half with the middle of its picture. In a wide compilation the reaction is on the left half and the second video on the right: the middle 50% of each. In a tall compilation the second video is on top and the reaction below.
- **When the second video ends, the reaction fills the screen**, on the very next frame. The reaction plays through without a break; only how it is shown changes. A 10-second reaction with a 5-second goal gives 5 seconds split and 5 seconds full.
- **Sound:** the reaction's sound runs throughout at its usual level. For the second video's sound there are three choices under "Its sound": quiet, under the reaction (about 70–30, and what a new one starts with); as loud as the reaction (about 50–50); or off.
- **Both are cropped to their middle** in the split, so a streamer who sits to one side, or a goal near the edge of the picture, is partly cut off there. To choose the part shown, the side, or how the two line up, use the [Combine page](#combine-two-videos) instead.
- A second video longer than the reaction is cut off when the reaction ends.

#### The goal's own video, set once on a card

When every reaction under a goal card should have the goal itself beside it, set it once, on the card, and not on each video:

1. On the card in the timeline, tick "Show the goal's video beside every video under this card, lined up on the goal", and choose the goal's video (any video in the project).
2. Play it in the small player, stop on the moment of the goal, and press **The goal is here**. "−1 frame" and "+1 frame" move it a frame at a time, and the second can also be typed in "The goal is at (seconds)".
3. "Shown until (seconds after the goal)" says how long the goal's video stays; it starts at 10. "The streamer's part of the screen" says how the screen is shared: half and half (as a new card starts), 2/3 for the streamer and 1/3 for the goal, or 3/4 and 1/4. The slider under the player chooses which part of the goal's picture shows in its part, and the player, in that part's shape, shows it.

Every video under the card, up to the next card, then gets the goal's video beside it by itself. Videos added under the card later get it too. Nothing is looked up: the tool uses the second you gave.

4. **Each clip from "Mark goals by hand" has its goal where you marked it**, by itself: the clip keeps your mark inside its file, and the clip's row shows it ("goal at 5.37 s: where you marked it in "Mark goals by hand""). So for a match marked by hand, the goal on the card is the only thing to mark in the compilation. A clip without a kept mark (cut before 2026-12-13, or made another way) has its goal 20 seconds before its end, where "Mark goals by hand" puts it (25 seconds for clips from the old "Clips at a match time"), shown as "the usual place". Change it only where the streamer reacts somewhere else: play the clip in the row's small player, stop on the first shout or jump, and press **The streamer sees the goal here** ("−1 frame" and "+1 frame" move it a frame; press the button again after), or type the second in "Goal at (s)". The goal in the goal's video is put on that moment. "Back to my first mark" (or "Back to the usual place") forgets your change.

- **Why the usual place counts from the end, and not 5 seconds after the start.** A clip from "Mark goals by hand" ends exactly 20 seconds after your mark, but it begins up to a second or two before the 5 seconds asked for (on a keyframe), so only its end is a fixed place. That moment is where you marked the goal in that stream, so the usual place is normally right to within a tenth of a second; the kept mark is exact. For a clip made another way the usual place means nothing, and the mark is needed.
- **The kept mark is in the file**, as its comment (`wlc-clipper goal 5.37`). It goes with the file if you rename it. Marking the goal again in "Mark goals by hand" makes the clip again with the new mark.
- **A clip plays from its first second**, so clips are as long as their files: about 25 seconds for a clip marked by hand, 30 to 35 for one from the old timer reading.
- **When the goal's video has less before the goal than the clip has** (say 3 seconds, and the clip has 5), the clip begins later, with the goal video's first frame. The row says by how much. Type a start on the clip, or use a goal video with more before the goal, to change that.
- **One video without it:** untick "Show the goal's video beside it" on that video. A video with a second video of its own keeps that one.
- The split screen, the sound choices and what happens when the goal's video ends are the same as for a second video above, except that the card can give the streamer more than half (2/3 or 3/4: in a wide compilation 1280 or 1440 of its 1920 pixels, in a tall one 1280 or 1440 of its 1920 rows, with the goal on top). The streamer's picture is always the middle of its picture.
- Generate refuses, naming the card, while a card's goal video has no second set.

It works on any card (a red card's foul, a penalty won), not only on a goal.

Both videos are files already in the project: put the goal footage in `in/` like any other video.

#### The YouTube title and description

Under the thumbnail on the Compilations page is the text for the video's page, written as you type and saved with the compilation ("Save"). "Copy" beside the title and beside the description puts each on the clipboard.

The description has these parts, in this order, with a line of dashes between them. A part with nothing in it is left out.

| Part | Where it comes from |
|------|---------------------|
| **TIMESTAMP**: a chapter for each card, such as `00:00 BAR 1-0 RMA` | Worked out when the video is generated, from the lengths it really has. A goal is the score after it, a red card the player and his club, a VAR reaction what was decided, the minute and the score, a penalty won the player, his club and the minute, then the score, full time the final score. |
| **FAN CHANNELS IN THE VIDEO**: your sentence, then the channels | The channels are worked out: every streamer credited in the timeline, once, in order, as the channel's address from Sources (YouTube shows an address as the channel's name). A credit that is not a channel in Sources goes by its name alone. The sentence is yours. |
| **SOURCE GOAL FOOTAGE**: your sentence, then the sources | Typed, one source a line. The tool does not know where a goal clip came from. With no sources the whole part is left out. |
| The call to action, then the title | Typed. |
| A keywords line, the hashtags, a music credit | Typed. "Add from the match" adds hashtags worked out from the match (the two clubs, the competition, the fixture and a few about fans reacting) to what is in the box, never over it. |

The description is counted in bytes, as YouTube counts it (5000 at most; an emoji or a letter outside the Latin alphabet is more than one).

- **The chapter times need a generate.** Before the video is first made the description has none, and the page says so. When you change the timeline afterwards, the page says the times may be wrong until you generate again; generating again reuses every segment that did not change.
- **YouTube shows chapters only** when the first is at 00:00, there are at least three, and each lasts at least 10 seconds. The page tells you when your list would not qualify (a full-time card at the very end makes a last chapter of a few seconds). The channel must also have "Advanced features" in YouTube Studio (Settings, Channel, Feature eligibility), which a new channel does not have yet.
- **Short team names.** For chapters like `BAR 1-0 RMA`, type a short name for each team on the Cards page, under the team names. Left empty, the full names are used; the tool never guesses one.
- **Title.** YouTube takes up to 100 characters, and the page counts them. "Title ideas" lists up to ten starting points worked out on your computer from the match's cards (nothing is sent anywhere): how big the result was, a comeback, a late winner or equaliser, a brace or hat-trick, a red card. A club's fans are named only when a streamer in the video has that club marked on the Sources page, so mark each streamer's club there; the page says who it counted. **Ask the AI for more** sends the AI service the match as its cards tell it (clubs, competition, score, each goal's minute and scorer, red cards) and how many fans of which club are in the video, never a streamer's name, and lists up to eight titles. Each one is checked against the match first, and one that names a score, minute or event the match does not hold is left out. A player's name or a nickname is not checked, so read a title before you use it. Click one, then make it yours.
- **Hashtags.** YouTube shows up to three of them by the title and ignores all of them when a video has more than 60; the page counts them.
- **Tags, for the upload form.** A box of its own, not part of the description: YouTube's upload form has a "Tags" box under "Show more". "Add from the match" adds tags worked out from the match, the score and the streamers credited (the fixture both ways round, each club with "fans" and "reaction", the competition, a few general ones), as many as fit in the 500 characters YouTube takes, and "Copy" puts them on the clipboard. YouTube itself says tags matter little and help most for names people often misspell; the title, the thumbnail and the description matter more.
- **The sentences that are the same under every video** (the two sentences, the call to action, the keywords line, the music credit) are typed once: a new compilation starts with those of the compilation that is open. They are kept with the compilation, on this computer; compilations do not travel.

#### The YouTube thumbnail

Under the timeline on the Compilations page is a picture for the video's page on YouTube. It is not part of the video and, apart from the two outline ticks, needs no saving; "JPG 1280×720" downloads it (the size YouTube asks for, far under its 2 MB limit).

- **The two halves** are the clubs' own bright colours, the home club on the left, each with its logo zoomed in, blurred and faint inside it. A club without an icon has its colour alone.
- **In front** are both logos, the club names and the score, like the full-time card without its title and scorers. The names are black or white, whichever reads on the club's colour.
- **A white outline round a logo**, for a logo in its own club's colour that disappears into its half (Liverpool's red bird on red). Under the thumbnail, tick "White outline round …'s logo" for that club: the logo gets a white edge that follows its shape, with a soft dark shadow under it. Both are off unless ticked. The ticks are saved with the compilation (Save or Generate), so the Upload page sends the same picture. A club without an icon has nothing to outline.
- **Above the score it says "FAN REACTIONS"**, so a viewer sees at once that the video is fans reacting and not the match itself. It is drawn like the score: white words with a thin dark edge on a see-through dark plate. The words are the same on every thumbnail.
- **The match is the one of the timeline's first card.** The score is that match's full-time card's, or the one after its last goal; with neither it shows "V". To change the score, change the card on the Cards page.
- **Across the top are the streamers' pictures**: each channel's round picture in a white ring, without its name (the name stays on the credit in the video). They are the credits of the videos in the timeline, in that order, each once. The pictures keep one size whether there is one streamer or several; when a line is full they go on to the next, and with very many they all get a little smaller so the last one still shows. A credit that is not a channel in Sources has no picture and is shown as a dark disc with its first letter. Change a credit and the thumbnail follows.

#### The leaning logo

In a compilation, a goal card's logo of the scoring club (for an own goal, the club given the goal) and a red card's logo of the sent-off player's club move: 0.4 seconds after the card appears the logo leans 10 degrees to the right, then 10 degrees to the left, three times, each time taking 0.6 seconds, and then stands straight for the rest of the card. The other logo, the words and the score stay still. A club without an icon leans its letter on its colour. A penalty won card leans the logo of the club given the penalty, the same way. The full-time card and the VAR reaction card do not move.

- **Save the match once first.** The movement needs two more pictures of the card, which the card maker saves with the others: open **Cards**, choose the match and press "Save match and cards". A match saved before the leaning logo existed has none, and its cards are shown still until then, with no error.
- **It is only in the video.** The preview on the Cards page and the exported PNG show the card at rest.
- **A short card leans faster**, so all three still fit; a card shorter than about 1.3 seconds does not lean.
- **To change it**, the four numbers are `LOGO_SWING` in `src/cards/config.js`: the degrees, how many times, the seconds each takes, and the wait before it starts. Generate the compilation again afterwards.

#### Sounds under cards

A card in a compilation can have a sound under it, and is then shown exactly as long as that sound plays. The sounds are your own files; the tool has none of its own (it once made three, a computer voice and two tones, which were removed on 2026-11-24). A card with no sound is silent and shown for 3 seconds. On each card in the timeline you can choose a sound or "No sound", and "Listen" plays it before you generate.

- **Your own sounds, the easy way:** put a file named `goal`, `red`, `var`, `penalty` or `fulltime` in the project's `sounds/` folder (for example `goal.mp3`, a recording of yourself shouting it). Every card of that kind left on "Automatic" then uses it, with nothing to choose. A missed penalty and a disallowed goal are goal cards but stay silent on "Automatic"; choose a sound on the card if you want one.
- **Your own sounds, card by card:** any other audio file in `sounds/` (`.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.opus`, `.flac`) can be chosen on a card after a reload. Use only sounds you are allowed to use. The folder is not part of the repository.
- **No video behind a card.** Until 2026-11-25 a video file in `sounds/` could play behind a card (it was built for the intro card, which is gone too: a compilation now starts straight with a goal or a red card). A compilation saved with a video as a card's sound still opens; generating it stops at that card and says to choose another sound.
- **The card's length follows the sound.** Leave "Shown for" empty and the card lasts as long as its sound, or 3 seconds with no sound. Type a number to fix the length yourself: a longer sound is then faded out as the card ends, and after a shorter one the rest of the card is silent. The sound never carries on into the next clip.
- **Loudness is levelled**, a little under the clips, so a quiet file and a loud one come out alike.
- **Compilations made before this** get the automatic sounds the next time you press "Generate the video". Their cards keep the 3 seconds they were saved with; empty the "Shown for" box to make a card follow its sound.

Everything is kept in `data/`: matches in `data/matches`, and each compilation in `data/compilations/<name>` with its `timeline.json`, `final.mp4` and `description.txt`. A compilation can be reopened, changed and generated again. Only the items you changed are made again, so a second run is quick, and a run that failed carries on from where it stopped.

Clips of any size and frame rate can be mixed. Each is fitted inside the chosen size with black bars where needed, and its loudness is levelled so that clips from different streams sit together.

## Combine two videos

The Combine page puts two videos side by side, such as a streamer's reaction and the goal being reacted to, and makes one video of them. You line them up by watching, not by typing numbers blind.

1. Press "New combination", name it, and choose the size: wide (left and right) or tall (top and bottom).
2. Choose the left video and the right video from your videos, parts and clips.
3. Mark one as the **main video**. It sets the length of the result, and it gets the whole screen once the other video has ended.
4. Set where each video starts with its slider; the preview shows that frame at once. Press "Play both" to watch and hear them together, and nudge a start by 0.1 s or 1 s until they are in step. "Ends at" cuts a video short.

   **Or line them up exactly with sync marks.** Under each video is a player of its own, with its sound: play it, pause on the moment (the goal in the goal clip, the shout in the reaction), step a frame at a time if needed, and press **"Mark this frame"**. Starting one of these players pauses the combined preview and the other player; "Go to the mark" shows the marked frame again. With both marked, the other video plays from its start and the main video's start is set so the two marks come at the same instant: everything of the main video before the other's first frame is left out, and after the other ends the main video carries on full screen. The preview says where the marks meet ("Go to the marks" jumps there), the main video's start is locked while both marks are set, and a mark can be moved a frame either way or cleared. If the main video has too little before its mark, the page says how many seconds are missing. Make the main video the reaction, and give it more before and after the goal than the goal clip has.
5. Choose the part of each video that shows while the screen is split: zoom in, and move left or right, up or down. This is how a streamer who sits off-centre is brought into view.
6. Choose how the screen is shared while it is split: equal (50–50), or the main video larger (60–40 or 70–30).
7. Choose the sound: the main video in front with the other quieter (about 70 to 30), both about the same, or only the main video. The balance in the preview is only rough.
8. Press "Make the combined video". It plays on the page when it is done.

The preview and the finished video are worked out by the same code, so what you see is what is made. "Swap sides" puts the two videos the other way round.

To use a combined video, open Compilations and add it from the "Combined" list under "Add videos". It is then an ordinary item: it can have a credit, a start and an end. If you change a combination afterwards, make its video again; the list marks one whose settings have changed since it was made.

Each combination is kept in `data/combinations/<name>` with its settings and `combined.mp4`.

## Sources and fetching

The Sources page keeps the list of channels you take clips from: a name and the channel's address for each. Add a channel only once it has agreed to let you use its videos; being in the list is what allows fetching from it.

"Update pictures and subscribers" fetches the profile picture of every channel in the saved list from YouTube or Twitch and keeps each as a small round picture in `data/source-pictures/`. It also reads each channel's subscriber count, shown at the end of its row (hover over it for the full number and the day it was read). YouTube gives that number rounded, and not at all for a channel that hides it; the page then says so. The page shows them next to the names, and a compilation draws a channel's picture beside its name wherever it is credited. Press it again after adding a channel, or when a channel changes its picture; a compilation generated afterwards uses the new one. `description.txt` is plain text, so it has no pictures. The trash icon on a row asks once and then removes the channel at once, with its picture and subscriber count; videos already fetched from it stay.

The list is shown with your favourites first, then the channels that are live, then the most subscribers first, and each row has a small arrow icon that opens the channel on YouTube in a new tab.

**Favourites.** Press the star on a channel's row to make it a favourite: it is then listed before every channel that is not one, whatever its count. Press the star again to take it off. It is saved the moment you press it, and it travels with the channels list to your other PC.

The page also shows **who is live**. A channel that is broadcasting on YouTube is marked LIVE and moved to the top of the list; the mark opens the stream, and hovering over it shows when it started, how many are watching and its title. The Sources button in the left column shows the number of live channels on every page. YouTube is asked when the dashboard is opened and then every five minutes while it is on screen, and "Check who is live" asks at once. A part of a stream can be fetched only after it has ended.

Under **"Supports"** on a channel's row you can mark the club the streamer supports, chosen from your own [leagues and clubs](#leagues-and-clubs). Click the cell, type to find a club, and click it: it is saved at once and shows as a small logo on the row. Choosing another club changes it, and choosing the same one again takes it off. A club that is in two leagues is listed once.

To add a channel quickly, press "Add a channel", paste only its address, and press the round arrows on its row. The channel's name, picture and subscriber count (on Twitch, followers) are filled in from YouTube or Twitch and the channel is saved to the list. A name you typed yourself is kept, so on a channel you already have the button only refreshes the picture and the count. Change the name afterwards if you want another spelling, and press "Save the list".

The **Download** page (its own button in the left column) brings a part of a YouTube video, or the whole of one, into `in/`. Paste the link, give "From" and "To" or tick "Whole video", and press Download. With **"Transcribe it for “Suggest moments” straight after"** ticked (the default, remembered in your browser), the video's transcript is made right after the download, as its own job in Activity that can be stopped, so "Suggest moments" starts at once when you open the video. Videos over 3 hours are skipped, since suggestions do not take them. The page checks the link and the length while you type, says so if the link is a stream one of your channels is broadcasting right now, and shows the progress with a Stop button. When it is done it names the file and offers "Open it to cut". Under "You can download from" it lists the channels in your list. The rules:

- **Only from a channel in your list.** The channel is read from the video itself, so a link to anyone else's video is refused.
- **A part of up to 3 hours (20 minutes until 2026-11-21), or the whole video of up to 3 hours.** For a part you give a start and an end. For a whole video the length is read from YouTube or Twitch, and a video over 3 hours, or one whose length the site does not give, is refused before anything is downloaded. A whole video is large (a 19½-minute one was 280 MB; a three-hour watchalong may be 2 to 3 GB), so delete it once it is clipped. "Suggest moments" works on videos up to 3 hours (60 minutes until 2026-11-23).
- **Quick.** 20 minutes came down in about 16 seconds on a 100 Mbit/s line, and a whole video of about an hour and a half in about 20 seconds. The tool asks YouTube for the video in small slices, a few at a time, which YouTube sends at full speed; asked for in one go, YouTube sends it at little more than playback speed. The tool takes the plain video files YouTube offers rather than its playlists of small pieces, which cannot be sped up this way: on one past stream that made a 41-second part at 59:15 take 10 seconds instead of about 18 minutes. If that ever stops working, the tool falls back to the slow way by itself, and says so: the progress line reads "the slow way", and the page shows why when it is done.
- **Up to 1080p, with the picture exactly as YouTube sends it.** A video can only be cut without loss at certain frames, so the part starts up to a few seconds before the time you gave; the tool says by how much. Set the exact start when you cut.
- **Links to one video only**: a YouTube video, or a Twitch past broadcast (`https://www.twitch.tv/videos/...`). Playlists, channel links and Twitch clips are refused.
- **Not from a stream that is still live.** A live stream can only be recorded as it happens; a part cannot be cut out of it. Wait until the stream has ended and plays as an ordinary video, or record it while it is live: see "Recording live streams" below. A stream that has only just ended is refused too, until YouTube has finished preparing it.

The file is named after the channel, the video and the range, such as `channel-name_<video id>_1h02m00s-1h05m00s.mp4`; a whole video is named from 0 to its length, such as `channel-name_<video id>_0m00s-1h31m10s.mp4`. It then works like any other video in `in/`. When you add it to a compilation, its credit is filled in with the channel's name, and `description.txt` lists that channel's link next to the credit.

**Your own name for the file.** On the Download page, "Your own name for the file (optional)" puts a name of yours in front of that name, so you can tell your downloads apart wherever videos are listed: typing `barca first goal` gives `barca-first-goal channel-name_<video id>_1h02m00s-1h05m00s.mp4`. Letters and digits are kept (of any alphabet), anything else becomes a dash, and it is cut at 40 characters. The tool's own part of the name stays as it is, after one space, so the credit, the chat and the skipping of parts already downloaded still work. The link, the times and this name stay in their boxes after a download, until you leave the page.

### Teams

The "Teams" page holds the clubs whose matches you record, the most important first. Choose a club under "Add a team", and move it with the arrows. Beside each one, say whether every match counts or only those in the Champions League.

Click a team to choose its streamers and put them in order. They come from your sources, that club's fans listed first; a streamer can be in several teams and need not be a fan. Twitch channels are left out, since only YouTube streams can be recorded. Every change is saved at once in `data/teams.json`, and removing a channel on the Sources page takes it out of the teams.

The [Match day](#match-day) page records matches from these lists. "Champions League only" is a note for yourself so far: you plan each match by hand, so nothing reads it.

### Match day

Plan a match and the dashboard records its streams by itself. Give the two teams and the kick-off, for any match, also one of clubs that are not on the Teams page.

1. **From 30 minutes before kick-off** it asks YouTube which of the match's streamers are live, and reads each stream's title: "this match" (both teams are named), "not sure" (a plain "LIVE WATCHALONG", a preview, a stream that has been live for more than six hours), or "something else" (a Q&A, another match).
2. **It chooses 8**, or the number you set (up to 24), by the order on the Teams page. When both clubs are on that page, half come from each list; a streamer in both counts once. Only streams marked "this match" are chosen. Tick one it is not sure of to have it recorded, untick one to leave it out, add a streamer to this match, or paste a stream's link.
3. **Five minutes before kick-off** it starts recording. Until two minutes before kick-off a place is kept for a higher streamer who is not live yet; then the next one takes it. Places still empty are filled for half an hour more. A streamer whose stream ends and who comes back with a new one about this match is recorded again.
4. **At the final whistle press "The match has ended".** The recordings stop two minutes later, so a streamer who is behind is not cut off. Nothing knows the end by itself: without the button a recording goes on until its stream ends or 3 hours have passed.

**What happened in the match** is entered on the same page, best while it happens: tap "Goal", "Red card", "Penalty won", "VAR", "Other" or "Full time", and the moment is kept at once. The rest can be filled in after, and is everything the card has on the Cards page: the team, the time on the match clock (minute 45, + added 2), the player, the assist, the kind of goal or red card, the score, and the scorers at full time. A score or a list of scorers left empty is counted from the goals; the numbers in grey are what the card will say. The actions go into "Mark goals by hand" together with the match's streams. Entering one minutes after it happened is fine: its clips are found by its time on the match clock.

**Make the cards**, under the actions, turns them into one match on the [Cards page](#cards), with a full-time card at the end whether you entered full time or not. The teams' colours and logos come from your clubs list. What is still missing is listed (a card with no minute or no player can be made all the same; a goal, red card or penalty with no team cannot), and "Other" has no card. Entered or changed something since? The page says so, and "Make the cards again" replaces that match's cards, with anything you changed in them on the Cards page; what you set there for the teams (colours, logos, short names, competition, date) stays. No other match is touched. The button works from the phone too, but the pictures are drawn by the dashboard in the PC's browser: made while it is closed, they are drawn when it is opened next.

**Make the videos**, under the cards, does the rest in one go, for a day when you have only the phone. It needs the match's streams **recorded** on this computer, ended, and at least 5 of them, and each action's time on the match clock. It finds the reactions, cuts the clips, makes the cards if they are not made yet, and makes two new compilations:

- **Full video:** every clip it is sure or almost sure of. **Safe video:** only the sure ones. When all clips are as sure as each other there is one video. With 5 or 6 streams nothing is sure, so there is only the full one.
- **The almost sure clips can be wrong**, and nobody has looked at them: the page lists where each one is in the full video (3:06, 3:57), so you look at those places. On the first match it was measured on, almost sure clips were right 95% of the time with 8 streams, 90% with 7 and about 80% with 5 or 6. On the second (2027-01-02, 8 streams, six goals) all 14 were right, and so were the 34 sure ones.
- **With only one action in a match, look at its clips too, also the sure ones.** A louder moment near it, such as a big chance missed, can be taken for it and still be called sure.
- A streamer with no clip is skipped. A goal keeps its card without clips; another card without one is left out. What is missing is listed. A clip you marked by hand before is used as it is.
- The title, hashtags, tags and description are filled in, with your usual sentences from the compilation you saved last. The two videos get different titles, so you can tell them apart. Title and hashtags can be changed there; the rest on the Compilations page.
- **Upload both as private** sends them to the channel, category and language chosen last on the [Upload page](#uploading-to-youtube), with their thumbnails. Never as anything but private. Then publish the one you like in YouTube Studio and delete the other there: the tool cannot delete a video on YouTube.
- "Make the videos again" makes two more; the ones before stay on the Compilations page.

For 8 streams and three moments it took under four minutes on a notebook with 20 threads, and for 8 streams and six goals a little over seven, with other matches being recorded meanwhile. The dashboard's page has to be open in the PC's browser meanwhile, since only that can draw the cards and the thumbnails.

**On your phone:** the Match day page, and only that page, can be opened from your phone through ngrok. It takes one line in `.env`. Whoever has the address can use that page, except for the videos: those are there only when the page asks for a Google sign-in. [docs/phone.md](docs/phone.md) has the steps. An action entered without a connection is kept on the phone and sent when the connection is back.

The page can be closed, but the dashboard has to be running and the computer awake. [docs/always-on.md](docs/always-on.md) sets a computer up for that. At most 24 streams are recorded for planned matches at once, the most important team's match first. If the dashboard is started again in the middle of a match, its recordings go on in new files. The page warns when the next day's matches may not fit on the disk. Plans stay on the computer they were made on (`data/match-plans.json`), so that two computers never record the same match. The recordings are ordinary ones: they are on the Download page. To mark its goals, press "Match 1", "2" or "3" on the planned match, which puts its streams into that match of "Mark goals by hand". With two matches at once each keeps to its own, and a streamer recorded for both is in both.

### Recording live streams

For a match that is on now, when you want each streamer's clip of a goal minutes after it and not hours after the stream has ended. It is the "Record live streams" section of the Download page.

1. Before kickoff, paste the links of the streams that are live, one on each line, and press "Record". "Add the channels live now" fills in the channels of your list that are broadcasting on YouTube.
2. Each stream is recorded as it plays, onto this computer, into the folder `recordings/`. The list under the button shows each recording's state, how long it has run and how large it is.
3. While they record, use "Mark goals by hand" below with the same links ("Use the streams that are recorded" fills them in; those of a [planned match](#match-day) go into that match's own form): add each goal as it happens, find it in each recording and mark it. The clips are cut out of the recordings.

- **A recording ends by itself**: when the stream ends, when you press Stop, after 3 hours, or when less than 1.5 GB of disk is left. What was recorded is kept until you delete it. To delete several, tick them (or "All") and press "Delete 3 recordings"; it asks once, and one that is still recording cannot be ticked.
- **It holds only what was shown after it began.** Start before kickoff. A stream cannot be joined late and caught up (not built).
- **About 2.5 GB for two hours** at 1080p (16 to 21 MB a minute on the two streams measured). At most 30 streams at once (30 for two hours is about 72 GB; thirty at once have not been tried, so watch the "behind" mark on each), and none is started with less than 4 GB free; a recording is ended when less than 1.5 GB is left. "Mark goals by hand" takes up to 20 streams for a match too.
- **How far behind.** Each row says how far the recording has fallen behind its stream, when it has: yellow from a minute, red from five. A recording far behind cannot give the clip of a goal until it has caught up to it; when several are, stop one you need less, so the others get more of the internet line. Streams set to YouTube's low latency (1-second pieces) used to fall behind by themselves, because ffmpeg read their hour-long list of pieces (about 5 MB) every second; since 2026-12-13 that list is asked for compressed (about 70 KB), and since 2026-12-16 the next pieces of a stream are fetched several at once, before they are needed, which read such a stream 14 times as fast as it plays instead of 3. A recording that is still more than a minute behind and has not been catching up for two minutes is started again by itself, in a new file that begins where the old one ends (at most six times for one stream, and not while most recordings are behind, which means the internet line is full).
- **It does not wait in the queue.** A recording is not a job: cuts, downloads and clips go on while it runs.
- **Do not close or restart the dashboard while it records.** The recordings end with it. What they had is kept and can still be cut from; the list then says "the dashboard was closed".
- **A recording that breaks off goes on by itself**, in a new file, while YouTube says the stream is still live. A connection that drops for a few seconds is waited out (since 2026-12-16); a longer break ends the recording, and the old row then says "the connection was lost: it goes on in a new recording" and a new row is recording. The new file begins a little before the old one ended, so nothing between them is lost (up to about ten minutes back). If YouTube cannot be asked just then, because your connection is still down, it is asked again for about seven minutes (the row says "trying to go on", and Stop ends the trying) before the row says "it broke off and could not be started again"; then paste the link and press Record once more. Clips are looked for in every file of the stream.
- **Keep the computer awake during a match.** A computer that goes to sleep records nothing while it sleeps. When it wakes, the recordings go on by themselves, but what was missed is gone beyond the last ten minutes or so. Turn sleep off for the evening (on Windows: Settings, System, Power, "put my device to sleep: Never"), and hibernation too if it is set. On a laptop, closing the lid puts it to sleep as well unless it is set to do nothing.
- **Only a YouTube stream that is live right now, from a channel in your list.** The same rule as a download: the channel is read from the stream itself. Twitch is not recorded.
- **The file is a transport stream** (`.ts`), the one kind that can be read while it is still being written. It does not play in the browser and is not among your videos; it is there to cut clips from.

First tried on 2026-11-30 on two streams of channels in the list, for a few minutes each: 1080p, no gaps in picture or sound, and a clip cut from a recording while it was still running in under a second. Three streams were also recorded at once from the page for a minute or two, by the owner. Since then it has recorded whole matches, nineteen streams at once on 2026-12-12. That evening several fell 20 minutes behind on a full internet line, because each recording downloaded every quality of its stream's sound; since 2026-12-13 it takes only the sound that goes with the picture it keeps, which brings each recording down to about what it saves. On 2026-12-16 one low-latency stream of six fell 20 minutes behind on an idle line; streams have been read several pieces at once since that night (recorded that way over a whole match twice, thirteen streams on 2026-12-19 and fourteen on 2026-12-20, none was ever more than 44 seconds behind).

### Mark goals by hand

The next section of the Download page is for a match that several of your channels watched: you find each goal in each stream once, by eye, and the tool cuts every streamer's clip of it.

1. Give the links of the streams, one in each row (up to 20; several links pasted at once go a row each). A stream you **record** (see above) is looked through in its recording; "Use the streams that are recorded" fills them in. A **finished stream** that was not recorded can be used too (below). For **matches at the same time**, "Match 1", "Match 2" and "Match 3" switch between three forms, each with its own links and goals; they are the same switch as in "Record live streams", so a stream recorded while Match 2 is chosen goes into Match 2's links by itself.
2. For each goal, penalty or red card, press "Add an action" and give its time on the match clock (`21:08`, or `45+2` for added time) and a text for the start of the files' names, such as the score after it (`1-0`).
3. The table under it has a row for each action and a column for each stream. Press **Mark** in a cell. A strip of pictures of that stream opens (one a minute in a recording); click the one nearest the goal, and a two-minute piece around it plays in the player. The picture of the moment in the player has a coloured frame that follows the player; the place where the goal probably is (see below) has a dashed one. Find the moment of the goal (the buttons step 5, 1 and 0.2 seconds back and forth), and press **The goal is here**.
4. The clip is cut from 5 seconds before your mark to 20 seconds after, into your videos, and the cell shows a tick with where you marked. "Next" moves to the next stream of the same goal.

**Find the reactions**, the button above the table, does much of steps 3 and 4 by itself for streams that were **recorded** here. It listens to the recordings, works out how far each streamer is behind the others, and finds where each one reacts to each action. Give all the actions with their times first, then press it. Eight recordings of two hours take about half a minute the first time and less after that.

- Where it is sure, the clip is cut and the cell says **Check**, in yellow. Press it: the player starts 5 seconds before the moment. Press **It is right** if the streamer sees the goal there, or stop on the right moment and press **The goal is here**. "Next" goes to the next one to check or to mark.
- Where it is not sure, the cell still says **Mark**, and opens near the place it would look.
- **A clip it found does not go into the draft video before you have checked it.** It can be wrong: on the first match it was measured on, 8 streams and three moments, about half of the moments were "sure" and all of those were within 5 seconds of the mark made by hand; with 7 of the streams, 95 in 100 were.
- **It needs about 7 recorded streams** to be sure of anything, or 5 in a stream where you have marked a goal yourself. With fewer it only shows where to look. A stream that follows several matches at once is where it is wrong most often.
- **It needs to know when the match was played**: from the [Match day](#match-day) page if you planned it there, else mark one goal by hand first.
- **The times on the match clock matter.** One that is 15 seconds wrong makes one in seven of the "sure" ones wrong. When you entered the action does not matter.
- **More actions make it surer.** With only one in the match, a louder moment near it can be taken for it and still be called sure, so look at those with care.
- **A streamer who pauses at half-time** goes on with another delay, 35 seconds behind instead of 15 for example. The tool looks twice, once with the delay from before and once as if it had changed, and is only sure where both give the same moment. So it leaves such a goal for you to mark; a goal marked in the first half does not help it there.
- Your own marks are never changed, and a clip you marked yourself is never replaced. Every goal you mark helps it with the others: press the button again after a few.
- It works during a match too, but is surer once a good part of the half is recorded.

- **The next goal opens near where it should be.** Once a goal is marked in a stream, the next goal of that stream opens at the place worked out from the two times on the match clock (and the usual length of half-time between the halves). The **first** goal of a recording opens near its place too, once a goal is marked in any other recording of the match: recordings run side by side, so the same goal is in all of them at about the same time of day. Only the very first goal you mark in a match has nothing to go by, and you choose its picture yourself. It is only arithmetic: you still look and mark where the goal really is.
- **The half, and added time.** A time before 45:00 is in the first half and a time from 45:00 on in the second. For a goal in the time added to the first half, type it as football writes it: `45+2` or `45+1:40`; that says it is the first half. Typed as `47:00`, the row says it is taken as the second half and has a button, "It was added time of the 1st half". `90+3` works the same for the second half. The half only goes into the clip's name and the guess of where the next goal is; the clip is cut where you marked.
- **A recording that has not reached the goal yet.** The panel says how far it holds, and a clip whose last second is not recorded yet is refused with how long to wait; it is never cut short. A recording far behind its stream (see above) can take a while.
- **A finished stream that was not recorded.** Type the place in the stream where the goal is, roughly (`1:02:30`), and press "Download 10 minutes around it". Those ten minutes are downloaded like any download (only channels in your list, only finished streams), and the strip and the player then open at the place you typed. Only that stretch and the clip are taken.
- **The names.** `1-0 channel-name_<video id>_mark-h1-21m08s.mp4`: your text, the channel, the stream, the half and the time you typed for the action. Marking the same goal of the same stream again makes its clip again, in place of the old one.
- **What you type, and where you marked, is kept** in your browser as you type it, for every match, until you press its "Clear match" button, so a reload during a match loses nothing.
- **Pictures and pieces are made on this computer** and kept only for a while in a temporary folder; nothing is sent anywhere.

**Make the draft video**, under the table, puts a match's clips in order by itself. Give the two teams and say what happened at each action: a goal, a red card, a penalty or a VAR check, for which team, and the scorer or player. What you entered on the Match day page is filled in, with its assist, its score and the full time where you gave them, and a goal whose files are named by the score after it (`10`, then `11`) is recognised. Then press "Make the draft":

- Each action gets its card, in the order of the match, with the score counted from the goals unless you gave one; the full-time card comes last. A goal at 21:08 on the clock is written as 22', as football does; a time typed without seconds is taken as the minute itself.
- Every streamer's clip goes under its card with their credit. The streamers of the action's team come first (for a goal, the side it counts for), in the order of the Teams page, then the other team's, then the rest.
- It is a **new** match on the Cards page and a **new** compilation, saved at once; nothing you made before is changed. That holds for the match made with "Make the cards" too: the draft makes its own. "Open it" shows it. Nothing is rendered until you press "Generate the video" there.
- Clips that "Find the reactions" cut and you have not checked yet are left out; the page says how many. ("Make the videos" on the [Match day](#match-day) page is the one that uses clips nobody has checked.)
- What needs a look is listed: a streamer with no clip of an action, a card with no name, a club with no logo, a score that does not agree with the clips' names. "Other" has no card, so its clips are left out.

If you mark more goals later, make the draft again and delete the older one.

Until 2026-12-13 this section read the match timer off each streamer's picture and cut the clips by itself ("Clips at a match time"). On the evening of 2026-12-12 it read a half-time line as the timer, took a goal of the second half from the first half's added time, and could not follow a streamer whose timer restarts at 00:00, so it was replaced by marking by hand. Clips it made before still work in compilations.

### Clips from a stream's chat

**Clips from a stream's chat**, the third section of the Download page, works the other way round: paste the link of a **finished live stream**, optionally a few words (`goal, penalty`), and how many clips you want (6), and press "Get the clips". The tool reads the stream's chat and its top comments (not the video), finds its best moments, and downloads only those parts: 30 seconds before to 30 seconds after each one, so 1-minute clips (15 and 15 at first, 20 and 20 for 40-second clips, then 30 and 30 on 2026-11-22). Change the seconds under "Seconds before and after".

A best moment is found two ways:

- **Where chat reacted**, not where it was merely busy. Laughing (lol, lmao, kekw, 😂, 💀), hype (**W**, let's go, pog, sheesh, 🔥), shock (omg, no way, wtf, yooo), a loss (**L**, rip, F, unlucky) and "clip it" count; commands (`!me`), poll votes ("1", "3"), a plain "yes" or "no" answering the streamer, and the same sentence pasted by many people do not. A shouted "YESSSS" or "NOOOOO" counts. The words are in `src/chat/reactions.js`, one list per kind, to add to. A chat moment is taken 5 seconds before the chat, since people type after they see it.
- **Where viewers pointed in the comments**: "3:45:40 the jump scare", "9:59:42 THE ONE SHOWER SCENE". Two or more comments pointing at the same moment rank as high as anything, and the clip covers all of their times. A moment both chat and comments found rises to the top.

- **With words**, moments where at least two messages (or a comment) hold them come first; if there are fewer than you asked for, the rest are the best other moments, and the page says how many matched. A word from the Football or Gaming words brings its group: "goal" also counts gol, golazo and GOOOOL.
- **Without words**, the best moments.
- Each clip says why it was chosen: how many people reacted and how ("31 people: shock 21, laughing 9"), and what viewers wrote.
- **A quiet chat** is handled too: the tool asks less of it until it finds enough moments, but a chat of a few messages a minute is mostly greetings and side talk, so it finds fewer real moments. Only the words and like counts of comments are used, never who wrote them.
- **Only a finished live stream has a chat.** An uploaded video has comments, not chat, and is refused with a message saying so.
- The clips are ordinary videos in `in/`, named by the stream and their time, such as `papillon_<id>_2h09m15s-2h09m45s.mp4`, with an "Open" button for each. The stream's chat is kept (`data/chats/youtube-<id>.json`), so asking again, or fetching the chat of one of these clips on the cutting screen, does not download it again.
- Asking again gives the same parts, since they come from the same chat. Tick **"Skip parts already suggested for this stream"** for new ones: every part of that stream you were given before (kept in `data/chats/suggested/<id>.json`, on this computer only), and every part of it already in `in/`, is left out, and the next-best moments are taken instead. When none are left, it says so.

On a 2 h 14 min watchalong, six clips took 2 minutes: 21 s to read 1,421 chat messages, then 15 to 22 s a clip. Reading the comments takes a few seconds. A busy chat takes longer to read: an 11-hour stream with 54,000 messages took tens of minutes, because the downloader reads the chat replay in order, piece by piece.

### Twitch

Twitch works beside YouTube (since 2026-11-23), with the same rules:

- **A Twitch channel is a row of its own** on the Sources page, with its address `https://www.twitch.tv/name`. Each row shows its site on the picture and at the start of the address (a play button for YouTube, a speech bubble for Twitch), and "All", "YouTube" and "Twitch" above the list show only that site's channels, with how many there are. Add it only once that channel has agreed; a streamer's YouTube channel and Twitch channel are two rows. The round arrows fill in its name, picture and **follower** count (Twitch shows followers, not subscribers), and it is marked LIVE like a YouTube channel.
- **Download** takes a past broadcast's link, `https://www.twitch.tv/videos/<number>`, a part or the whole of it up to 3 hours. A one-minute part took about 10 seconds. A broadcast that is still going is refused. The file is named with `tw` and the number, such as `boeshi_tw2938193982_1h00m00s-1h01m00s.mp4`. Twitch deletes past broadcasts after some weeks, and some are for subscribers only; those cannot be fetched.
- **Chat comes from a file you save.** Twitch does not let this tool read a past broadcast's chat (it refuses after the first page), so save it with [TwitchDownloader](https://github.com/lay295/TwitchDownloader) as **JSON** (without embedded images, which make the file much larger). Then:
  - on the cutting screen, for a part of that broadcast, press "Import a chat file" under "Suggested moments" → Chat: the offset is filled in from the part's name;
  - on the Download page, under "Clips from a stream's chat", paste the broadcast's link and choose the file next to it. It is kept (`data/chats/twitch-<number>.json`, on this computer only), so asking again needs no file. Twitch has no comments, so the moments come from chat alone.
- **Pull the new code on every PC before adding the first Twitch channel.** The channels list syncs between your PCs, and a PC with older code cannot read a list that has a Twitch address in it: its sync stops with a message until it has the new code. Nothing is lost.

The facts about a Twitch channel (name, picture, followers, live or not) come from Twitch's own web interface, the one its site uses, with no account or key; only channels in your list are asked about.

From the command line:

```bash
node src/cli.js fetch "https://www.youtube.com/watch?v=..." --start 1:02:00 --end 1:05:00
node src/cli.js fetch "https://www.youtube.com/watch?v=..." --whole
node src/cli.js fetch "https://www.youtube.com/watch?v=..." --start 1:02:00 --end 1:05:00 --label "barca first goal"
node src/cli.js fetch "https://www.twitch.tv/videos/..." --start 1:00:00 --end 1:01:00
```

It needs the downloader program `yt-dlp`, which `npm run setup` installs into `.venv` next to the transcriber. YouTube changes often; when fetching stops working, run `npm run setup` again to update it.

The list is saved in `data/sources.json`, which is not part of the repository.

### Signing in to YouTube

After many lookups from one connection, YouTube may answer every request with "Sign in to confirm you're not a bot" for a few hours. To get past it, give the downloader a YouTube sign-in: a cookies file saved from your browser.

**Use a spare Google account, not your main one.** YouTube can flag or suspend an account it sees being used by a downloader. The file is a login: anyone who has it is signed in as that account.

1. In Chrome, add the extension **Get cookies.txt LOCALLY** (check the name exactly; it saves the file on your computer and sends it nowhere). Allow it in Incognito in the extension's settings.
2. Open an **Incognito** window, sign in to YouTube with the spare account, then open `https://www.youtube.com/robots.txt` in the same tab.
3. Click the extension and press **Export** for `youtube.com`. Then **close the Incognito window** without signing out, so the saved sign-in stays valid.
4. Move the file into the project, in a WSL terminal (the extension saves it in your Downloads folder, with a name like `www.youtube.com_cookies.txt`):

   ```bash
   cd ~/wlc-clipper
   mv /mnt/c/Users/<you>/Downloads/www.youtube.com_cookies.txt data/youtube-cookies.txt
   ```

It needs YouTube's puzzle solver, which `npm run setup` installs with the downloader (`yt-dlp-ejs`, the yt-dlp team's own, run with the Node the tool runs on): signed in, YouTube gives a video only after a small JavaScript puzzle is solved, and without the solver every lookup fails with "could not be looked up". If that happens, run `npm run setup` once.

From then on the downloader uses it for video downloads, chat replays and comments. The live check and channel pictures go out without it: they ask about every channel again and again, and that many signed-in requests from one account is what gets it flagged. While YouTube is refusing your connection, the LIVE marks may say "could not be checked" until it clears; downloads keep working. No restart is needed. The tool makes the file readable by you only, never prints it, and leaves it out of "My data"; `data/` is not in the repository. To sign out, delete `data/youtube-cookies.txt`. If YouTube refuses again even so, save the file again: sign-ins expire.

**What is saved when.** The club a streamer supports and the removal of a channel are saved the moment you make them. A name or an address you type is saved with "Save the list" or with the row's sync arrows, and the browser asks before a reload would lose one.

**Backups.** Before the channels list or the clubs list is changed, the list as it was is copied into `data/backups/sources/` (the newest 40 copies) or `data/backups/clubs/` (the newest 5). Each copy is named by its date and time. To go back to one, stop the dashboard and copy it over the list, for example:

```bash
cp "data/backups/sources/2026-11-20T18-22-45-123Z.json" data/sources.json
```

## Uploading to YouTube

The **Upload** page sends a finished clip or a generated compilation to one of your own YouTube channels. It is the one thing the tool posts anywhere, and it happens only when you press Upload for that one video, or "Upload both as private" for the two videos of a match on the [Match day](#match-day) page.

It needs a Google Cloud project of your own, set up once: [docs/youtube-upload.md](docs/youtube-upload.md) has the steps. Until its two lines are in `.env` (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`; the file `.env.example` shows them), the page shows those steps and nothing else.

- **Channels:** "Connect a channel" opens Google's own sign-in page in a new tab. You choose the account and the channel there; Google's page asks for two things, to upload videos and to view the YouTube account; the tool uses the second only to read the channel's name, YouTube's lists of categories and languages, and how an uploaded video stands. Connect each channel once on each computer: the sign-in is kept on that computer only (`data/youtube-channels.json`, never in "My data"). "Disconnect" forgets it on this computer.
- **The video:** choose a clip or a compilation that has been generated. A vertical video of up to 3 minutes becomes a Short on YouTube by itself; nothing has to be set for that.
- **The text:** a clip goes up with its `post.txt`: the first line is the title, the rest the description, the hashtags at the end. You can change it on the page, which saves the same file the clip's own page shows. A compilation's title and description (chapters and credits included) are in two boxes that start as the compilation's own; what you change there goes to YouTube with that upload only, and the compilation keeps its text. Its tags come from the Compilations page. A clip made without any text gets a title and description typed on the Upload page.
- **Who can see it:** private (the start value), unlisted or public. Or tick "Go public by itself at a time I set": the video is uploaded as private and YouTube makes it public at that time, given in your computer's own time.
- **Thumbnail:** a compilation's [thumbnail](#compilations) is sent with it, unless you untick it. YouTube takes one only from a channel verified by phone; if it is refused, the video is still uploaded and the page says so.
- **Language:** the "Language of the video" box starts on English and remembers your last choice. It tells YouTube both what the title and description are written in and what is spoken. "Not set" sends no language.
- **Category and children:** the category list is YouTube's own. Every video is declared "not made for children" unless you tick the box.
- **While it uploads:** it is shown under Activity with how much has been sent, and can be stopped there. If you stop it when the whole file has already gone out, the page says that the video may be on your channel: look in YouTube Studio before uploading it again. It waits its turn behind a cut or a compilation being made. After a broken connection it goes on from where it was.
- **The same video twice:** a file that already went to a channel is not sent there again unless you tick "Upload it again".
- **Uploaded from this computer:** the list at the bottom has a link to each video and to its page in YouTube Studio. "Check" asks YouTube how the video stands now: an upload that arrived can still be turned down afterwards. "Remove" takes a video off this list, after a question in the page: the video stays on YouTube (delete it there in Studio), and the same file can then be uploaded again without the warning.

Limits, as read from Google's pages on 2026-12-01: 100 uploads a day, a title of 100 characters, a description of 5000 bytes.

## My data: moving to another computer

The public repository holds the code. What you have made or added stays on the computer it was made on, unless you carry it. The **My data** page carries the part you chose: **Sync with GitHub** keeps it the same on every computer by itself. (Until 2026-11-24 the page could also make one file to download and load by hand; that was removed once sync worked on both computers.)

**What travels:**

- your channels, with the club each streamer supports, their pictures and subscriber counts
- your leagues and clubs, with all their logos
- your teams to record, with each one's streamers in order
- your sound files
- your overlay images (the logos in `overlays/`)
- your briefs

**What stays on the computer it was made on:** source videos, parts, clips, combinations, compilations, and matches with their cards. Your AI key, your YouTube sign-in, and the channels connected for uploading are never carried; copy the file `.env` by hand if you use one, and connect each channel again on the other computer.

### Sync with GitHub

Your data goes to a **private** repository of your own on GitHub, separate from the public one with the code. Each computer needs `git` and an SSH key that your GitHub account accepts (`ssh -T git@github.com` must greet you by name).

1. On GitHub make a new repository: any name, such as `wlc-clipper-data`, **Private**, nothing else ticked.
2. On the computer that has your data, open "My data", paste the repository's address (as the browser shows it is fine), press "Check this address", then "Connect and send".
3. On every other computer do the same. The page shows what is on GitHub beside what is there and asks whose lists to keep: choose "Take GitHub's data onto this computer".

The steps for a second computer, with what to do when GitHub does not know it yet, are in [docs/home-pc.md](docs/home-pc.md).

From then on nothing needs pressing. The dashboard syncs when it starts and within a minute of a change, here or on the other computer. The section shows "In sync", what last arrived or was sent, and has "Sync now". The "My data" button in the left column shows "check sync" when something needs a look.

- **The tool refuses** the repository that holds the code, and a repository that is public.
- **Changed on both computers before they synced:** different channels or clubs are put together. If the very same channel or club was changed on both, the one sent first is kept, the page says which until you press "I have seen this", and the other is still in the repository's history. A channel added on both computers with the same address is listed twice, and the page says so: remove one.
- **Nothing is deleted here.** A file that was replaced or removed on the other computer is moved into `data/backups/sync/` (the newest 20 rounds are kept). When a computer connects, its lists as they were are kept in `data/backups/before-connect-<date and time>/`.
- **No internet:** nothing changes, and your work is sent on the next try.
- **"Save the list" on the Sources page** is refused when the list changed since the page read it. That is rare: the page takes in what a sync brings from the other computer by itself and keeps what you are typing. If it happens, copy what you typed, reload the page and make the change again.
- "Disconnect" stops syncing on that computer. Its data stays, and so does what is on GitHub.

## AI help

A few optional features use an AI service. Everything else works without them.

- **Suggested moments:** proposes ranges worth clipping, each with a reason, a hook, a title and a description. They can also come from a finished stream's chat, found on your computer (see [Moments from the chat](#moments-from-the-chat)).
- **Caption fixes:** proposes corrections for words the transcriber misheard, such as names.
- **Hooks:** "Suggest" beside the hook box on the cutting screen proposes three hooks for the clip you are setting up, written the way a viewer reacts to it or teases it ("no way that jump just worked"), each about something that happens in this clip, not a report of what the streamer did. It is given the words spoken in the range, the streamer's name (from the sources list, or the channel tag), where the voice is much louder than usual (measured on your computer; only times and decibels are sent, never the sound), and, if you tick "Let Suggest use chat's reactions", how many chat messages of each kind (laughing, shock, hype, fail) reacted to the range (never the messages or who wrote them). Click one to put it in the box; change it as you like. It uses the whole-video transcript if one was already made, and otherwise transcribes only the range (a few seconds, on the graphics card where there is one). With a brief, a hook that breaks one of its rules (a word the screen must show, a forbidden word) is marked.
- **Titles for a compilation:** "Ask the AI for more" under "Title ideas" on the Compilations page proposes up to eight titles from the facts of the match, each checked against the match before it is shown (see [The YouTube title and description](#the-youtube-title-and-description)).

All of them only propose. Nothing is cut, saved or rendered until you press the button yourself.

### Setting it up

There are two services to choose from.

**Claude, through Claude Code.** If [Claude Code](https://claude.com/claude-code) is installed and you have logged in (run `claude` once), nothing else is needed: the tool runs it in the background with the login it already has. No API key. It counts against your Claude plan's usage.

**OpenAI, with an API key.** Put the key in a file named `.env` in the project folder:

```bash
printf 'OPENAI_API_KEY=%s\n' 'your-key-here' > .env
```

`.env` is git-ignored, so the key is never pushed.

When both are available, Claude is used. To choose yourself, add a line to `.env`:

```
CLIPPER_AI=openai
```

or `CLIPPER_AI=claude`. Restart the dashboard after changing `.env`.

| Service | Default model | Setting to change it |
|---|---|---|
| Claude Code | `sonnet` | `CLIPPER_CLAUDE_MODEL`, for example `haiku` or `opus` |
| OpenAI | `gpt-6.2-sol` | `CLIPPER_AI_MODEL`, for example `gpt-6-luna` |

### What is sent

Only text: the video's transcript, or a clip's caption words, plus the brief's rules and your event words and guidance. With the AI check of chat moments ticked, also the chat messages' words and times. For suggested moments with "Use where the streamer gets loud" ticked, also the times of the video's loudest stretches, how many loud bursts each has and how many decibels louder than usual. For hook suggestions, also the streamer's name, the times and loudness (in decibels) of stretches where the voice is much louder than usual, and, if ticked, how many chat messages of each kind reacted. For titles of a compilation, the match as its cards tell it (the two clubs, the competition, the score, each goal's minute, scorer and kind, the red cards) and how many streamers in the video support which club, never a streamer's name. Never who wrote a chat message. The video, the audio and file names stay on your computer. Speech is still turned into text locally by Whisper.

In testing, suggestions for a 10-minute video took about 6 seconds either way once the transcript existed. With OpenAI it used about 5,300 tokens in and 550 out, around two cents.

### Using it

In the dashboard, "Suggested moments" is on the cutting screen. Choose where the moments come from: **Transcript** (as before), **Chat** or **Both**. With Transcript, press "Suggest moments": the first time on a video it transcribes the whole video, which takes about 80 seconds an hour on an NVIDIA card and about 6 minutes on the processor; the transcript is kept in `out/.cache` for next time. The AI's answer is kept too, per video and per set of inputs, so the same inputs give the same list at once; tick "Ask again" for a new answer. "How many" asks for up to 20 moments (up to 10 before 2026-11-23). **"Use where the streamer gets loud"** (on by default, remembered in your browser) also tells the AI where the streamer shouts, screams or laughs much louder than usual, so a funny moment whose words look ordinary is not missed. The loudness is measured on your computer (about 5 seconds for 40 minutes); only the times and decibels are sent. From the command line, add `--loud`. Changing the event words or the guidance asks the AI again without transcribing again.

Moments appear as one list and as marks above the timeline. Each shows its time, which can be edited, its score, where it was found (transcript, chat or both) and its label. "Send to cut" fills in the range, hook, title and description for you to check before cutting. Clicking a moment's number jumps the video there. The moment you are working on is highlighted, and one you have sent for cutting is marked "Already cut". Filters show only the moments from one source, or with one label.

**What to look for** (optional, used by both sources):

- **Events**: groups of words, each with a name, such as Goal: goal, gol, golazo, what a goal. "Football" and "Gaming" load a ready set you can change. Words are matched whole, any case, with accents and stretched letters ignored: "GOOOOL" counts as "gol", and "pen" does not match "open".
- **Guidance**: a sentence on what a good moment is for this video, such as "big reactions to goals and referee decisions".

With events or guidance, the AI is told about them, is shown the transcript lines where the words were found (as leads to check, not as facts), and names the event each moment is, or none. Without them, it is asked exactly what it was asked before.

### Moments from the chat

A finished live stream's chat shows where viewers reacted. The tool finds bursts of chat on your computer: where many different people wrote much more than usual. Nothing is sent anywhere for this, and the video is not transcribed.

1. Open the video and, under "Chat", paste the stream's link and press "Fetch the chat", or import a chat file (JSON or CSV with a time and a text per message). Only the chat is downloaded, never the video, and only from a channel in your [Sources list](#sources-and-fetching). A stream that is live, or has only just ended, has no chat replay yet.
2. **Offset**: how far into the stream your video begins. For a part downloaded on the Download page it is filled in from the file's name. Change it if the chat and the video do not line up.
3. Choose Chat or Both. The chat's moments appear straight away, with a chart of messages across the video: the bursts, the usual rate, a line for each event, and the transcript's moments along the top. Click the chart to jump there.
4. **Chat settings** change the list as you type: how many times the usual rate a burst must be (3), how many messages per 5 seconds at least (8), and how many seconds before and after to keep (15 and 10). A quiet chat needs lower numbers. With events, choose whether event words raise a moment, are required, or are ignored.
5. **AI check** (off unless you tick it): asks the AI, in one request, what happened in each chat moment, from the chat's words and, if the video was already transcribed, what the streamer said. It sends the messages' words and times, never who wrote them. When the AI and the event words disagree, the moment is marked "needs review" and both are shown. If the check fails, the event words' labels are kept.

With **Both**, a moment found by both sources becomes one item tagged with both, and those rise to the top of the list. A moment only one source found is kept. A chat moment shows what was said in it, if the video was transcribed; a transcript moment shows how busy the chat was.

Chats are kept in `data/chats/`, one per video, and stay on this computer: they are not synced.

On a clip's screen, "Suggest fixes" marks the caption words it would change. A word you already changed yourself is left alone. Hover a marked word to see the original, edit as you like, then press "Save words and render again".

From the command line:

```bash
node src/cli.js suggest in/video.mp4 --count 5
node src/cli.js suggest in/video.mp4 --brief briefs/forgegui-basic.json
node src/cli.js suggest in/video.mp4 --preset football --guidance "big reactions to goals"
node src/cli.js suggest in/video.mp4 --terms my-terms.json --again
```

It prints each moment with a `cut` command for its range, and its event when there is one. Videos longer than 3 hours are refused (60 minutes until 2026-11-23). `--terms` reads a JSON file such as `[{ "label": "Goal", "terms": ["goal", "gol"] }]`, `--preset` is `football` or `gaming`, and `--again` asks the AI again instead of showing the answer kept for the same inputs. Moments from the chat are in the dashboard only.

## Commands

| Command | What it does |
|---|---|
| `probe <file>` | Shows resolution, frame rate, duration, whether the video is vertical, and its audio tracks |
| `cut <file>` | Produces one finished clip in a new folder in `out/`, named after the hook |
| `render <clip-folder>` | Renders an existing clip folder again, for example after fixing a word in its transcript |
| `check <clip-folder>` | Checks an existing clip and its `post.txt` against a brief |
| `suggest <file>` | Asks an AI service for moments worth clipping (see [AI help](#ai-help)) |
| `extract <file>` | Saves a part of a video as it is, at the original size (see [Plain parts](#plain-parts)) |
| `fetch <link>` | Brings part of a YouTube video or a Twitch past broadcast (`--start`, `--end`), or a whole one up to 3 hours (`--whole`), into `in/`, from a channel in your sources list (see [Sources and fetching](#sources-and-fetching)) |

Every command has built-in help: `node src/cli.js cut --help`.

### Options for `cut`

| Option | Meaning | Default |
|---|---|---|
| `--start <time>` | Start of the range | required |
| `--end <time>` | End of the range | required |
| `--layout <name>` | `center`, `blur` or `facecam` | `center` |
| `--crop-x <pixels>` | Left edge of the crop in source pixels, `center` layout only | centred |
| `--crop-width <pixels>` | Width of the crop in source pixels, `center` layout only. Wider than the 9:16 column shows more of the picture, over a blurred copy | the 9:16 column |
| `--cam <x,y,w,h>` | Webcam rectangle in source pixels, required for `facecam` | none |
| `--game <x,y,w,h>` | Content rectangle in source pixels for `facecam`, shown below the webcam | the middle of the gameplay |
| `--blur <x,y,w,h,start,end[,black]>` | Blur a part of the frame (source pixels) for part of the clip (seconds from the clip's start); `,black` blacks it out instead. Repeat for more boxes, up to 20 (see [Blur boxes](#blur-boxes)) | none |
| `--trim <pixels>` | Cut this many pixels off every edge of the source first | `0` |
| `--hook <text>` | Line shown at the top at the start of the clip, up to 60 characters | none |
| `--hook-seconds <seconds>` | How long the hook stays on screen; `0` keeps it for the whole clip | `2.5` |
| `--tag <text>` | The streamer's channel, such as `@theburntpeanut`, up to 40 characters, drawn in capitals at the top for all the footage (not on the end card). The hook then sits just under it. On the cutting screen, a video fetched from a channel in the sources list offers that channel's handle with one click | none |
| `--no-captions` | Skip transcription and captions | captions on |
| `--no-censor` | Show swear words in the captions and the hook as they are. Without it they are drawn with a letter covered (`F*CK`, `SH*T`); the voice, the saved transcript and `post.txt` are not changed. On the page: "Cover swear words (F*CK)" | covered |
| `--no-muffle` | Leave the sound as it is while a swear word is spoken. Without it the sound is muffled over the middle of each such word (about 60% of it), so you hear that something is said, and how the word begins and ends, but not the word. Needs captions (they give the word times); a word the speech recogniser missed is not muffled, and one you take out of the captions afterwards stays muffled. On the page: "Muffle them in the voice" | muffled |
| `--lang <code>` | Language spoken in the video | `en` |
| `--brief <file>` | Campaign brief to follow and check the clip against | none |
| `--title <text>` | Title for `post.txt` | the hook |
| `--desc <text>` | Description for `post.txt` | empty |
| `--overlay <file>` | A PNG or WebP shown for the whole clip: a logo, or a full 9:16 picture (see [Logo overlay](#logo-overlay)) | none |
| `--overlay-width <pixels>` | The logo's width in the clip | `220` |
| `--overlay-position <corner>` | `top-left`, `top-right`, `bottom-left` or `bottom-right` | `top-left` |
| `--overlay-margin <pixels>` | Distance from the corner's edges | `40` |
| `--overlay-offset <pixels>` | Moves the logo down (or up, with a minus sign), for example into the gameplay half of the facecam layout | `0` |
| `--out <dir>` | Output folder | `./out` |

Times can be seconds (`754.5`), `mm:ss` (`12:34.5`) or `hh:mm:ss` (`1:02:03`).

### Layouts

- **`center`** crops a 9:16 column out of the frame. Move it sideways with `--crop-x`. The column is about a third of a 16:9 picture, so a person who moves can leave it. `--crop-width` makes the crop wider: it is then shown whole in the middle of the screen, with a blurred copy of itself above and below. At the full width of the video it looks like `blur`.
- **`blur`** keeps the whole frame in the middle, over a blurred copy that fills the screen. Use it when nothing may be cropped away.
- **`facecam`** stacks the webcam rectangle (given with `--cam`) above the middle of the gameplay. The webcam panel takes the rectangle's shape, so nothing of a 4:3 or square webcam is cut off: full width, as tall as that shape makes it (606 px for 16:9, 810 for 4:3, 1080 for a square), between 480 and 1152 px so the gameplay keeps at least 40% of the screen. A webcam wider or taller than that loses a little of its edges. The hook sits just under the webcam panel. The content below is its own rectangle (`--game`, the blue box on the page), chosen apart from the webcam: in the bottom panel's shape it fills the panel, in another shape it is shown whole with a blurred copy of itself filling the rest, so nothing chosen is cut off ("Fit to the panel" makes it the panel's shape). Without `--game`, the middle of the gameplay is taken. Clips made before this keep their 640-pixel panel and their content when rendered again.

`--trim` is for a thin border baked into a recording, such as a rounded frame. It is limited to 5% of the shorter side of the video.

```bash
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 --layout blur --trim 14
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 --crop-x 700
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 --crop-width 1000 --crop-x 200
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 --layout facecam --cam 1400,40,480,270
```

## Blur boxes

For something the apps would take a clip down for, such as nudity in game footage: a part of the picture is blurred, or blacked out, for a few seconds.

- **On the cutting screen**, layout step: go to where it shows, press "Add a blur box", drag the pink box over it and resize it from its corner. Set "From" and "To" (seconds in the video; "Now" takes where the video is). The box is solid while the video is inside its time and dashed outside it. Choose Blur or Black.
- **A box stays where it is drawn.** If the thing moves, add another box for the next seconds.
- **The blur is strong on purpose**: the box is shrunk to a sixteenth and grown back before it is blurred, so only its colours are left.
- **It is applied to the source frames before the layout**, so it covers the same thing in every layout, and it is saved in `meta.json`, so a render again keeps it.
- From the command line: `--blur 700,300,120,120,1.5,4` (x, y, width, height in the source video's pixels, then start and end in seconds from the clip's start), and `,black` at the end for a black box.

## Logo overlay

Some campaigns require their logo on screen for the whole clip. Put the logo (PNG or WebP, with a see-through background) in the project's `overlays/` folder, then choose it under "Overlay" in the layout step of the cutting screen, or pass `--overlay`.

- **It is shown from the first frame to the last**, end card included, and under the captions, so they stay on top. There is no timing option, on purpose.
- **A picture of the clip's 9:16 shape is a full-frame overlay**, laid over the whole frame. **Anything else is a logo**, scaled to its width (220 px) and placed in a corner with a margin (40 px), moved down or up by the offset.
- **The page warns** when the logo would cover the captions, reach into the bottom 15% of the frame (where the apps put their own text and buttons), or leave the frame, and shows where it lands in a small sketch of the clip.
- **A brief can set it**, so every clip for that campaign gets it, whatever is chosen on the page:

  ```json
  "overlay": { "image": "overlays/kreekcraft-logo.png", "width": 220, "position": "top-left", "margin": 40, "offsetY": 660 }
  ```

  A relative image path is looked for from the folder you run the tool in, then next to the brief file. The checks then fail a clip rendered without that overlay.
- `overlays/` is not part of the code repository, and is synced with your other computers ("My data").

## Plain parts

Sometimes you only want a piece of the video as it is: the same size and shape, with no reframing, no hook, no captions and no transcription.

```bash
node src/cli.js extract in/video.mp4 --start 1:00 --end 1:30
```

In the dashboard, set the start and end on the cutting screen and press "Save this part as it is". The layout, hook and brief settings are ignored for it.

Parts are kept apart from clips: all of them go into one folder, `parts/`, as single files named after the source and the range, such as `video_1m00s-1m30s.mp4`. The dashboard lists them under "Parts" in the left column, where you can play or delete them. To cut clips from a part, open it and press **"Cut clips from this part"**: it is put under Videos and opened on the cutting screen, with captions, suggestions and everything else. It is the same file under two names (a link), so it takes no more room and stays under Parts too; deleting one leaves the other. To save somewhere else from the command line, add `--out <folder>`.

A part keeps the original size, frame rate and every audio track. It starts and ends exactly where you asked, because the picture is encoded again and not just copied; a 30-second part of a 720p video took about 17 seconds to make.

## What a clip folder contains

A clip's folder is named after its hook: the hook "Barca wants WHO?" gives `out/barca-wants-who`. If that name is taken, a number is added (`barca-wants-who-2`). A clip cut without a hook gets the next free number: `clip-001`, `clip-002` and so on. The `cut` command prints the folder it wrote.

```
out/barca-wants-who/
  clip.mp4            the finished video; this is what you upload
  post.txt            title, description and hashtags (with a brief, a title or a description)
  work/
    transcript.json   the words that were heard, with their times
    meta.json         the options of the run, and the check results
    captions.ass      the subtitle file that was burned in
```

You only need `clip.mp4` to post. The `work` folder is what lets `render` and `check` run on the clip later.

A clip folder belongs to the machine it was made on: `meta.json` stores the full path of the source video, so `render` needs that video to still be there.

## Fixing a caption

The transcriber makes mistakes, especially with names. To correct one:

1. Open `work/transcript.json` in the clip folder and change the word's `"text"`.
2. Render the clip again:

```bash
node src/cli.js render out/barca-wants-who
```

This skips transcription, so it is quicker than a new `cut`. If the render fails, the old `clip.mp4` is left as it was.

In the dashboard, open the clip, type over the wrong word under "Captions", and press "Save words and render again".

For a word that is wrong in every clip, such as a brand name, put a fix in the brief's `replacements`. It is applied when a clip is cut, so it fixes clips made from then on; clips that already exist still need their transcript edited.

## Briefs

A brief is a JSON file with one campaign's rules. With `--brief`, the tool:

- stops before rendering if the clip cannot satisfy the brief (too long, a banned word in the title, and so on)
- draws the brief's on-screen disclosure and end card
- writes `post.txt` with the hashtags in the required order
- prints a PASS or FAIL line for each rule, then the list of things to do by hand

```bash
node src/cli.js cut in/video.mp4 --start 1:00 --end 1:30 \
  --hook "He did NOT expect that" --desc "Built in one evening." \
  --brief briefs/forgegui-basic.json
```

If any rule fails, the command exits with an error code. A rule that can only be judged after rendering, such as a banned word in the captions, still leaves the clip in place.

### Brief fields

Only `id` is required. A misspelled field name is an error.

| Field | Meaning |
|---|---|
| `id` | Name of the brief |
| `platforms` | Where to post; printed in the to-do list |
| `minSeconds`, `maxSeconds` | Allowed clip length, end card included |
| `hashtags.required` | Hashtags that must be in the post |
| `hashtags.strictOrder` | `true` if the required hashtags must keep this order |
| `hashtags.optional` | Hashtags added after the required ones |
| `descriptionMustInclude` | The description needs at least one of these terms |
| `onScreenTextMustInclude` | Each term must appear in the hook, the on-screen disclosure or the end-card text |
| `forbiddenTerms` | Must not appear in the title, description, on-screen text or captions |
| `disclosure.mode` | `hashtag`, `onscreen` or `none` |
| `disclosure.text` | The hashtag, or the line drawn at the top for the first 3 seconds |
| `endCard.seconds` | Length of the card shown after the footage, up to 10 |
| `endCard.text` | Text on the card |
| `endCard.image` | Picture centred on the card (optional) |
| `keepFullFrame` | `true` if the whole source frame must stay visible; only the `blur` layout passes |
| `overlay` | A logo or full-frame picture for every clip: `image`, and optionally `width`, `position`, `margin`, `offsetY` (see [Logo overlay](#logo-overlay)) |
| `replacements` | Fixes for transcribed words, such as `{ "forge gooey": "ForgeGUI" }` |
| `manualChecks` | Reminders printed after the checks |

A relative `endCard.image` path is looked for from the folder you run the tool in, then next to the brief file.

The end card is added after the footage as a silent tail, so a 30-second range with a 3-second card gives a 33-second clip.

`briefs/forgegui-basic.json` is a complete example.

### Checking a clip later

```bash
# Against the brief it was made with
node src/cli.js check out/barca-wants-who

# Against another brief
node src/cli.js check out/barca-wants-who --brief briefs/other.json
```

`check` reads `post.txt` as it stands on disk, so it catches edits you made by hand. It changes nothing.

## Captions

- Words are grouped into lines of at most three words or 18 characters.
- A new line starts after a gap of more than 0.4 seconds between words, or at the end of a sentence.
- Word times are corrected from the sound: the speech recogniser often starts a word too early, where the word before it ended, so the tool moves such a word to where the voice actually begins, also when game sound or music plays underneath.
- Text is upper case, white with a black outline, in the lower part of the frame.
- The font is Liberation Sans Bold, bundled in `assets/fonts` so clips look the same on every machine.
- Line widths are known for the letters A to Z, digits and a few signs. Other letters are treated as very wide, so captions in another alphabet come out smaller than they need to be.

A clip's picture is made on an NVIDIA graphics card when ffmpeg can use one (checked once, by itself), which makes it about twice as fast for the center and facecam layouts; the file is about 1.8 times larger at the same quality. Without a card, or if it fails, the processor makes it as before; `CLIPPER_ENCODER=cpu` keeps the card out. On the home PC a 30-second blur clip with captions took 32 s on the card and 41 s on the processor (over a minute before the blurred background was made faster on 2026-11-23); with the larger caption model transcribed on the card too (2026-11-24), a 60-second clip took 28 s in all.

A clip's captions are transcribed with the larger Whisper model, `large-v3-turbo`, and a whole video for suggestions with the `small` one. Both run on an NVIDIA card when there is one and on the processor otherwise; [Setup](#setup) has the times and the settings that change this.

To use a different Python than `.venv/bin/python`, set the `CLIPPER_PYTHON` environment variable to its path.

## Tests

```bash
npm test
```

Some tests run the real `ffmpeg` on a small generated video, so `ffmpeg` and `ffprobe` must be installed, built with the `libx264`, `aac` and `libopus` encoders (check: `ffmpeg -encoders | grep -E "libx264|libopus"`). They do not need the transcriber or the downloader, and they never reach YouTube, Twitch, Google or an AI service (uploading is tested against a stand-in for Google).

The tests cover the engine and the dashboard's server. They do not cover the dashboard's pages; check those by opening them in a browser.

On a computer with many processor threads, three parts side by side are quicker (about a minute and a half with 20 threads):

```bash
for i in 1 2 3; do npx vitest run --shard=$i/3 --maxWorkers=4 & done; wait
```

To work on the pages with live reload, run the dashboard in one terminal and `npm run dev:web` in another, then open http://127.0.0.1:4518.

## What it does not do

- Download a video over 3 hours, or anything from a channel that is not in your sources list
- Upload or post by itself: a video goes to your own YouTube channel only when you press Upload for it, and nowhere else
- Cut a clip on its own: the AI only suggests moments, and you choose
- Follow a moving speaker
- Remove watermarks or logos
