import { access, rename, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_FILE } from './captions/ass.js';
import { CARD_COLOUR, FONTS_LINK, OUT_FPS, OUT_HEIGHT, OUT_WIDTH } from './layout.js';
import { isStopped, run } from './run.js';
import { withWhole } from './whole.js';

export const CLIP_FILE = 'clip.mp4';
export const AUDIO_FILE = 'audio.wav';
// ffmpeg writes here first, so a failed re-render leaves the old clip intact.
const PARTIAL_FILE = 'clip.partial.mp4';
const FONTS_DIR = fileURLToPath(new URL('../assets/fonts', import.meta.url));

// Shared by every layout. The frame rate is set inside the filter graph; see
// layout.js for why `-r` is not used here.
const SOUND_AND_FILE = [
  '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
  '-movflags', '+faststart',
];
// How the picture is encoded: on the processor, or on an NVIDIA card (asked for on 2026-11-23).
// Measured on 30 s of a stream on the GTX 1660 Ti, center layout: the processor 15.9 s, the
// card 6.8 s, at the same likeness to the picture (SSIM 0.985 against 0.984), the file about
// 1.8 times larger (41 MB against 23 MB). `-cq 19` was chosen to match the processor's quality.
const PICTURE = {
  cpu: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p'],
  nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-profile:v', 'high', '-pix_fmt', 'yuv420p'],
};

let cardAnswer = null;
/**
 * Which encoder a clip is made with: the card when ffmpeg can encode on it, else the processor.
 * Asked once (a one-frame test encode, under a second); CLIPPER_ENCODER=cpu keeps the card out.
 *
 * @returns {Promise<'cpu' | 'nvenc'>}
 */
export function clipEncoder() {
  if (process.env.CLIPPER_ENCODER === 'cpu') return Promise.resolve('cpu');
  cardAnswer ??= run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30', '-frames:v', '1', ...PICTURE.nvenc, '-f', 'null', '-'], { timeout: 20_000 })
    .then(() => 'nvenc', () => 'cpu');
  return cardAnswer;
}

/**
 * Assemble the ffmpeg arguments for one clip.
 *
 * `-ss` and `-t` both come before `-i`, so ffmpeg reads exactly the wanted
 * range and the output starts at time zero, where subtitle times line up.
 * Limiting the input matters with an end card: the output is longer than the
 * range, and the source must not keep playing under the card.
 *
 * Only the first audio track is kept: recordings with separate game and
 * microphone tracks would otherwise carry all of them into the clip. The `?`
 * lets a source with no audio through.
 *
 * @param {object} options
 * @param {string} options.source
 * @param {number} options.start
 * @param {number} options.seconds        length of the footage
 * @param {string} options.graph
 * @param {string | null} [options.audioLabel]   sound output of the graph, if it makes one
 * @param {{ seconds: number, image?: string } | null} [options.endCard]
 * @param {{ image: string } | null} [options.overlay]   the overlay image, held still for the whole clip
 * @param {string} [options.output]   file to write
 * @param {'cpu' | 'nvenc'} [options.encoder]   how the picture is encoded; the processor unless the card is asked for
 * @returns {string[]}
 */
export function renderArgs({ source, start, seconds, graph, audioLabel = null, endCard = null, overlay = null, output = PARTIAL_FILE, encoder = 'cpu' }) {
  const total = seconds + (endCard?.seconds ?? 0);
  // The card's plain background is ffmpeg's second input. Its picture, when
  // there is one, is the third, held still for the whole clip.
  const cardInput = [];
  if (endCard) {
    const background = `color=c=${CARD_COLOUR}:s=${OUT_WIDTH}x${OUT_HEIGHT}:r=${OUT_FPS}`;
    cardInput.push('-f', 'lavfi', '-t', toSeconds(total), '-i', background);
    if (endCard.image) {
      cardInput.push('-loop', '1', '-framerate', String(OUT_FPS), '-t', toSeconds(total), '-i', endCard.image);
    }
  }
  // The overlay image comes after them, like the card's picture: held for the whole clip.
  const overlayInput = overlay ? ['-loop', '1', '-framerate', String(OUT_FPS), '-t', toSeconds(total), '-i', overlay.image] : [];
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', toSeconds(start),
    '-t', toSeconds(seconds),
    '-i', source,
    ...cardInput,
    ...overlayInput,
    '-filter_complex', graph,
    '-map', '[v]',
    '-map', audioLabel ?? '0:a:0?',
    '-t', toSeconds(total),
    ...PICTURE[encoder],
    ...SOUND_AND_FILE,
    output,
  ];
}

/**
 * Run ffmpeg inside the folder that holds the subtitle file, so the filter
 * graph can name that file and the fonts folder without any path escaping.
 * The finished clip is written to the clip folder itself.
 *
 * @param {object} options
 * @param {string} options.source
 * @param {number} options.start
 * @param {number} options.seconds
 * @param {string} options.graph
 * @param {string | null} [options.audioLabel]
 * @param {{ seconds: number, image?: string } | null} [options.endCard]
 * @param {string} options.clipDir   where clip.mp4 goes
 * @param {string} options.workDir   where the subtitle file is
 * @param {boolean} [options.subtitles]   the graph burns in the subtitle file
 */
export async function render({ clipDir, workDir, subtitles = false, ...options }) {
  const fontsLink = path.join(workDir, FONTS_LINK);
  const partial = path.join(clipDir, PARTIAL_FILE);
  if (subtitles) {
    // Without this check a missing font would not fail: the subtitle
    // renderer quietly picks whatever the machine has.
    try {
      await access(path.join(FONTS_DIR, FONT_FILE));
    } catch {
      throw new Error(`The caption font is missing: ${path.join(FONTS_DIR, FONT_FILE)}`);
    }
    await rm(fontsLink, { force: true });
    await symlink(FONTS_DIR, fontsLink, 'dir');
  }

  try {
    const encoder = await clipEncoder();
    await withWhole({ source: options.source, start: options.start, end: options.start + options.seconds, dir: workDir }, async (source) => {
      try {
        await run('ffmpeg', renderArgs({ ...options, source, output: partial, encoder }), { cwd: workDir });
      } catch (error) {
        // If the card fails partway, the clip is made on the processor instead. A stop is a stop.
        if (encoder === 'cpu' || isStopped()) throw error;
        console.warn('The graphics card could not make this clip; making it on the processor.');
        await rm(partial, { force: true });
        await run('ffmpeg', renderArgs({ ...options, source, output: partial, encoder: 'cpu' }), { cwd: workDir });
      }
    });
    await rename(partial, path.join(clipDir, CLIP_FILE));
  } finally {
    await rm(partial, { force: true });
    await rm(fontsLink, { force: true });
  }
}

/**
 * Write the range's sound as 16 kHz mono WAV for the transcriber. It uses the
 * same seek and the same audio track as the render, so word times match the clip.
 *
 * Where the sound begins after the picture, or has a gap (a stream that dropped out for a moment),
 * the missing time is written as silence. Without that every word after it was timed too early by
 * the length of the gap (measured 2026-12-22); a file with neither comes out exactly as before.
 *
 * @param {{ source: string, start: number, seconds: number, workDir: string }} options
 * @returns {Promise<string>} path of the WAV file
 */
export async function extractAudio({ source, start, seconds, workDir }) {
  await run(
    'ffmpeg',
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-ss', toSeconds(start),
      '-t', toSeconds(seconds),
      '-i', source,
      '-vn', '-map', '0:a:0',
      '-af', 'aresample=async=1:first_pts=0',
      '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
      AUDIO_FILE,
    ],
    { cwd: workDir },
  );
  return path.join(workDir, AUDIO_FILE);
}

function toSeconds(n) {
  return n.toFixed(3);
}
