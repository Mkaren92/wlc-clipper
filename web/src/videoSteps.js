/**
 * How far the videos of a match are, or the upload of one, in words. For the side column (jobs.js)
 * and for the phone, which is told of no other work.
 *
 * @param {{ status: string, step: string | null, detail: any }} job
 */
export function videoStep({ status, step, detail }) {
  if (status === 'queued') return 'waiting for other work on the PC';
  const of = detail?.total ? `${Math.min((detail.done ?? 0) + 1, detail.total)} of ${detail.total}` : '';
  const video = detail?.videos > 1 ? `video ${detail.video} of ${detail.videos}` : 'the video';
  return {
    listening: `listening to recording ${of}`,
    comparing: 'comparing the streams',
    clips: `cutting clip ${of}`,
    cards: 'waiting for the cards to be drawn',
    items: `making ${video}, piece ${of}`,
    joining: `putting ${video} together`,
    thumbnails: 'waiting for the thumbnails to be drawn',
    uploading: detail?.size ? `${Math.floor((detail.sent / detail.size) * 100)}% sent` : 'sending',
    thumbnail: 'setting the thumbnail',
  }[step] ?? 'starting';
}
