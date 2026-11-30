import { app, ipcMain, type WebContents } from 'electron';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { MusicMetadataSnapshot, MusicPlaybackSnapshot } from '../../shared/types';
import type { AudioSource } from '../audio/audio-source';
import { playbackError, playbackLog } from './playback-log';

export const loopbackSampleRate = 44100;
const powershell = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
function args(script: string, ...parameters: string[]) {
  const directory = app.isPackaged ? path.join(process.resourcesPath, 'native-audio') : path.join(app.getAppPath(), 'assets/native');
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(directory, script), ...parameters];
}

function launch(script: string, ...parameters: string[]) {
  const child = spawn(powershell, args(script, ...parameters), { windowsHide: true, stdio: 'pipe' });
  child.stdin.on('error', () => {});
  return child;
}

function close(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>(resolve => {
    const timeout = setTimeout(() => { child.kill(); }, 1500);
    child.once('close', () => { clearTimeout(timeout); resolve(); });
    child.stdin.end();
  });
}

class LoopbackSource implements AudioSource {
  private child?: ChildProcessWithoutNullStreams;
  private receive?: (pcm: Buffer) => void;
  constructor(private pid: number) {}
  onAudioData(receive: (pcm: Buffer) => void) { this.receive = receive; }
  start() {
    playbackLog('capture.start', { pid: this.pid, sampleRate: loopbackSampleRate });
    const child = this.child = launch('process-loopback.ps1', '-ProcessId', String(this.pid));
    return new Promise<void>((resolve, reject) => {
      let tail: Buffer = Buffer.alloc(0);
      let diagnostic = '';
      let received = false;
      let lastReadAt: number | undefined;
      let lastReadReport = -Infinity;
      let totalBytes = 0;
      const timeout = setTimeout(() => {
        playbackLog('capture.noPcm', { pid: this.pid });
        reject(new Error('monitor.noPcm'));
      }, 8000);
      const stderr = createInterface({ input: child.stderr });
      stderr.on('line', (line: string) => {
        const sample = /^PCM_STATS (\S+)((?: \d+){9})$/.exec(line);
        if (!sample) { diagnostic = (diagnostic + '\n' + line).slice(-1000); return; }
        const [bytes, totalBytes, packets, maxPacketBytes, gapMs, drainMs, captureMs, stdoutMs] = sample[2].trim().split(' ').map(Number);
        playbackLog('capture.nativePcm', { pid: this.pid, nativeTime: sample[1], bytes, totalBytes, packets, maxPacketBytes, gapMs, drainMs, captureMs, stdoutMs });
      });
      child.once('error', error => {
        clearTimeout(timeout);
        playbackLog('capture.error', { pid: this.pid, error: playbackError(error) });
        reject(error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(timeout);
        playbackLog('capture.exit', { pid: this.pid, code, signal, requested: this.child !== child });
        if (this.child === child && diagnostic.trim()) console.error('Process Loopback:', diagnostic.trim());
        reject(new Error('monitor.captureFailed'));
      });
      child.stdout.on('data', (chunk: Buffer) => {
        const now = performance.now();
        const gapMs = lastReadAt === undefined ? 0 : Math.round(now - lastReadAt);
        lastReadAt = now;
        const offset = totalBytes;
        totalBytes += chunk.length;
        if (now - lastReadReport >= 10000 || gapMs >= 250 || chunk.length >= 17640) {
          lastReadReport = now;
          playbackLog('capture.electronPcm', { pid: this.pid, offset, bytes: chunk.length, totalBytes, gapMs });
        }
        const data = tail.length ? Buffer.concat([tail, chunk]) : chunk;
        const length = data.length - data.length % 4;
        tail = Buffer.from(data.subarray(length));
        for (let offset = 0; offset < length; offset += 65536) {
          this.receive?.(data.subarray(offset, Math.min(length, offset + 65536)));
        }
        if (length && !received) {
          received = true;
          clearTimeout(timeout);
          playbackLog('capture.firstPcm', { pid: this.pid });
          resolve();
        }
      });
    });
  }
  async stop() {
    const child = this.child;
    this.child = undefined;
    this.receive = undefined;
    if (child) await close(child);
  }
}

type CurrentMedia = Omit<MusicPlaybackSnapshot, 'trackId'> & { artwork: string | null };
function executable(sourceId: string) {
  const named: Record<string, string> = { chrome: 'chrome.exe', msedge: 'msedge.exe', microsoftedge: 'msedge.exe', firefox: 'firefox.exe', roon: 'Roon.exe' };
  return named[sourceId.toLowerCase()] ?? (/^[a-z\d_.-]+\.exe$/i.test(sourceId) ? sourceId : undefined);
}

export function registerWindowsMedia(ui: WebContents, onSnapshot: (snapshot: MusicMetadataSnapshot) => void) {
  let snapshot: MusicMetadataSnapshot = { artwork: null, updatedAt: 0, error: '' };
  let stopping = false;
  let sourceId: string | undefined;
  let lastUpdate = 0;
  let retry: NodeJS.Timeout | undefined;
  let child: ChildProcessWithoutNullStreams | undefined;
  const publish = (next: MusicMetadataSnapshot) => {
    snapshot = next;
    if (!ui.isDestroyed()) ui.send('metadata:state', next);
    onSnapshot(next);
  };
  const empty = (error = '') => ({ artwork: null, updatedAt: Date.now(), error });
  const start = () => {
    playbackLog('media.monitorStart');
    const process = child = launch('gsmtc.ps1');
    const lines = createInterface({ input: process.stdout });
    process.stderr.resume();
    process.on('error', error => {
      playbackLog('media.monitorError', { error: playbackError(error) });
      console.error(error);
    });
    lines.on('line', line => {
      if (stopping) return;
      let media: CurrentMedia | null;
      try { media = JSON.parse(line) as CurrentMedia | null; }
      catch { return; }
      if (sourceId !== media?.sourceId || snapshot.playback?.playing !== media?.playing) {
        playbackLog('media.state', { source: media?.sourceId, playing: media?.playing });
      }
      sourceId = media?.sourceId;
      lastUpdate = Date.now();
      if (!media) { if (snapshot.playback || snapshot.error) publish(empty()); return; }
      const { artwork, ...fields } = media;
      const playback: MusicPlaybackSnapshot = { ...fields,
        trackId: JSON.stringify([sourceId, fields.artist, fields.title, fields.album]) };
      publish({ playback, artwork, updatedAt: lastUpdate, error: '' });
    });
    process.once('close', (code, signal) => {
      lines.close();
      if (stopping) return;
      playbackLog('media.monitorExit', { code, signal });
      sourceId = undefined;
      publish(empty('monitor.unavailable'));
      retry = setTimeout(start, 3000);
    });
  };
  ipcMain.handle('metadata:get', event => {
    if (event.sender !== ui) throw new Error('Forbidden');
    return snapshot;
  });
  if (process.platform === 'win32') start();
  return {
    async capture() {
      const current = sourceId;
      const image = process.platform === 'win32' && current && executable(current);
      if (!image || Date.now() - lastUpdate > 5000) {
        playbackLog('capture.noSource', { source: current, stale: Date.now() - lastUpdate > 5000 });
        throw new Error('monitor.noSource');
      }
      let pid: number;
      try {
        const result = await promisify(execFile)(powershell, args('media-process.ps1', '-Executable', image, '-ProfileDirectory', app.getPath('userData')),
          { windowsHide: true, timeout: 5000 });
        pid = Number(result.stdout.trim());
        if (!Number.isInteger(pid) || pid <= 0 || current !== sourceId) throw new Error();
      } catch {
        playbackLog('capture.processUnavailable', { source: current, sourceChanged: current !== sourceId });
        throw new Error('monitor.ambiguousProcess');
      }
      return { source: new LoopbackSource(pid), title: snapshot.playback?.title || 'SonaRelay Live' };
    },
    async dispose() {
      stopping = true;
      clearTimeout(retry);
      ipcMain.removeHandler('metadata:get');
      if (child) await close(child);
    },
  };
}
