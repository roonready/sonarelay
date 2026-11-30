import { appendFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

let file: string | undefined;
let reportedFailure = false;

export function startPlaybackLog(directory: string, version: string) {
  file = path.join(directory, 'playback.log');
  playbackLog('app.started', { version });
}

export function playbackError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, '[url]').slice(0, 500);
}

export function playbackLog(event: string, details: Record<string, unknown> = {}) {
  if (!file) return;
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 1024 * 1024) {
      renameSync(file, file + '.1');
    }
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), event, ...details }) + '\n');
  } catch (error) {
    if (!reportedFailure) console.error('Playback log:', playbackError(error));
    reportedFailure = true;
  }
}
