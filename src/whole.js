// A video file that is stored in pieces, read from somewhere inside it.
//
// Some downloaded MP4 files are written in pieces ("fragmented") with an index in front of them.
// Asked to start inside such a file (`-ss`), ffmpeg 4.4 can lose the piece after the one it landed
// in: the picture then stands still for up to five seconds while the sound goes on (seen on
// 2026-12-09, across a goal; see docs/decisions.md). Read from its beginning the same file is whole.
// So before such a file is read from the middle, it is copied once, without encoding, into an
// ordinary file, and that is read instead.
import { randomUUID } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import path from 'node:path';
import { isStopped, run } from './run.js';

// The pieces begin near the start of the file; no more headers than this are looked at.
const MOST_BOXES = 24;

/**
 * Whether a file is an MP4 in pieces of the kind that loses picture: an index of the pieces
 * (`sidx`) before the first piece (`moof`). Only the headers at the start are read. Recording
 * programs write pieces without that index, and those are read right from anywhere, so a long
 * recording is not copied for nothing.
 *
 * @param {string} file
 * @returns {Promise<boolean>}
 */
export async function isInPieces(file) {
  const handle = await open(file).catch(() => null);
  if (!handle) return false;
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(16);
    let at = 0;
    let indexed = false;
    for (let n = 0; n < MOST_BOXES && at + 8 <= size; n++) {
      const { bytesRead } = await handle.read(header, 0, 16, at);
      if (bytesRead < 8) return false;
      const kind = header.toString('latin1', 4, 8);
      if (kind === 'moof') return indexed;
      if (kind === 'sidx') indexed = true;
      let length = header.readUInt32BE(0);
      if (length === 1 && bytesRead === 16) length = Number(header.readBigUInt64BE(8));
      if (length < 8) return false; // 0 means "to the end of the file", and anything else is no MP4
      at += length;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/**
 * Do `work` with a file that can be read from `start`: the video itself, or, when it is in pieces,
 * an ordinary copy of it up to `end`, which is removed afterwards.
 *
 * @template T
 * @param {{ source: string, start: number, end: number, dir: string }} options   `dir`: where the copy goes for the moment
 * @param {(file: string) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withWhole({ source, start, end, dir }, work) {
  if (!(start > 0) || !(await isInPieces(source))) return work(source);
  const copy = path.join(dir, `.whole-${randomUUID()}.mp4`);
  try {
    try {
      // A second more than is needed, because pictures are not stored in the order they are shown.
      await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-t', (end + 1).toFixed(3), '-i', source, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', copy]);
    } catch (error) {
      if (isStopped()) throw error;
      return await work(source); // it could not be copied: read as it is, as before
    }
    return await work(copy);
  } finally {
    await rm(copy, { force: true });
  }
}
