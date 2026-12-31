// How loud the voice is through a whole recording, for "Find the reactions" (react.js).
import { VOICE_BAND } from '../captions/onsets.js';
import { run } from '../run.js';
import { STEP } from './react.js';

const RATE = 8000;
/** Digital silence, which ffmpeg writes as "-inf". */
const SILENCE = -120;

/**
 * The level of the voice's band every STEP seconds, from the file's first second. A gap in the sound
 * is silence, so a place in the list is a place in the file. It can be read while it is recorded.
 *
 * The picture is copied to nowhere beside it on purpose: a transport stream asked for its sound alone is
 * counted by ffmpeg from the first sound and not from the file's beginning, and in one of the owner's
 * recordings the sound begins 3 s after the picture. Every clip of it was cut 3 s early.
 *
 * @param {string} file
 * @returns {Promise<number[]>} decibels
 */
export async function readLoudness(file) {
  const levels = [];
  await run('ffmpeg', [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-map', '0:a:0', '-map', '0:v:0?', '-c:v', 'copy', '-af',
    [
      `aresample=${RATE}:async=1:first_pts=0`, 'aformat=channel_layouts=mono', VOICE_BAND, `asetnsamples=n=${RATE * STEP}:p=0`,
      'astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level', 'ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
    ].join(','),
    '-f', 'null', '-',
  ], {
    timeout: 10 * 60 * 1000,
    onLine: (line) => {
      const level = /RMS_level=(-?inf|-?[\d.]+)/.exec(line);
      if (level) levels.push(level[1].endsWith('inf') ? SILENCE : Math.max(SILENCE, Number(level[1])));
    },
  });
  if (levels.length === 0) throw new Error('There is no sound in this recording.');
  return levels;
}
