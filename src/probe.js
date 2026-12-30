import { access } from 'node:fs/promises';
import { readGoalTag } from './marks/sums.js';
import { run } from './run.js';

/** @typedef {import('./types.js').VideoInfo} VideoInfo */

/**
 * Read the facts the pipeline needs from a video file.
 *
 * @param {string} file
 * @returns {Promise<VideoInfo>}
 */
export async function probe(file) {
  try {
    await access(file);
  } catch {
    throw new Error(`Cannot read ${file}. Check the path.`);
  }

  const { stdout } = await run('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file,
  ]);
  return readProbeJson(file, JSON.parse(stdout));
}

/**
 * Turn ffprobe's JSON into a VideoInfo. Kept separate from `probe` so it can
 * be tested without a video file.
 *
 * @param {string} file
 * @param {{ streams?: any[], format?: any }} data
 * @returns {VideoInfo}
 */
export function readProbeJson(file, data) {
  const streams = data.streams ?? [];
  // Cover art in audio files is reported as a video stream; skip it.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new Error(`${file} has no video stream.`);

  const duration = Number(data.format?.duration ?? video.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`ffprobe could not tell how long ${file} is.`);
  }

  // Phone footage is often stored sideways with a rotation flag. ffmpeg turns
  // it upright before filtering, so report the size the filters will see.
  const sideways = Math.abs(readRotation(video)) % 180 === 90;
  // A few recordings store the picture squeezed, with a note to stretch it when it is shown
  // (720x576 shown as 1024x576). Everyone works with the size it is shown at, and the filters
  // stretch it first (squarePixels in layout.js). Less than one percent is rounding, not a shape.
  const [across, down] = String(video.sample_aspect_ratio ?? '').split(':').map(Number);
  const stretch = across > 0 && down > 0 && Math.abs(across / down - 1) > 0.01 ? across / down : 1;
  const shownWidth = stretch === 1 ? video.width : Math.max(2, Math.round((video.width * stretch) / 2) * 2);
  const width = sideways ? video.height : shownWidth;
  const height = sideways ? shownWidth : video.height;
  const goalMark = readGoalTag(data.format?.tags?.comment ?? data.format?.tags?.COMMENT);

  return {
    path: file,
    width,
    height,
    fps: readRate(video.avg_frame_rate) || readRate(video.r_frame_rate),
    duration,
    audioStreams: streams.filter((s) => s.codec_type === 'audio').length,
    isVertical: height > width,
    ...(stretch === 1 ? {} : { squeezed: true }),
    // Only a clip made from a mark has one (src/marks/sums.js); other videos look as before.
    ...(goalMark === null ? {} : { goalMark }),
  };
}

function readRotation(stream) {
  const fromSideData = (stream.side_data_list ?? []).find((d) => d.rotation !== undefined);
  return Number(fromSideData?.rotation ?? stream.tags?.rotate ?? 0) || 0;
}

/** ffprobe gives rates as a fraction, such as "30000/1001". */
function readRate(text) {
  const [top, bottom = '1'] = String(text ?? '').split('/');
  const rate = Number(top) / Number(bottom);
  return Number.isFinite(rate) ? Math.round(rate * 1000) / 1000 : 0;
}
