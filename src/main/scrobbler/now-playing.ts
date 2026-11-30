import { createHash } from 'node:crypto';
import { artworkBytes, inspectArtwork } from './image';
import { playbackPath, type AnnouncedPlayback, type Artwork, type FinishReason } from './playback';

type Destination = { url: string; token: string };
type Playback = {
  destination: Destination; track: AnnouncedPlayback; nextPut: number; attempted: boolean;
  image: string | null; bytes?: Buffer; artwork?: Artwork; artworkSha256?: string; uploading?: AbortController;
};
type Finish = { playback: Playback; reason: FinishReason; nextTry: number; expires: number };

export class NowPlayingReporter {
  private destination?: Destination;
  private active?: Playback;
  private finishes = new Map<string, Finish>();
  private uploads = new Set<AbortController>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  private lastSnapshot = 0;

  constructor(private send = fetch, private heartbeatMs = 60000, private retryMs = 3000) {}

  configure(destination?: Destination) {
    if (this.stopped || (this.destination?.url === destination?.url && this.destination?.token === destination?.token)) return;
    const playback = this.active;
    if (playback && destination && playback.destination.url === destination.url) {
      playback.destination = destination;
      playback.nextPut = 0;
    } else if (playback) {
      playback.uploading?.abort();
      this.finish('stopped');
      if (destination) this.active = this.prepare(destination, playback.track, playback.image);
    }
    this.destination = destination;
    this.schedule();
  }

  observe(track?: AnnouncedPlayback, image: string | null = null, reason: FinishReason = 'stopped') {
    if (this.stopped) return;
    this.lastSnapshot = Date.now();
    if (!track || !this.destination) {
      this.finish(reason);
    } else if (this.active?.track.id !== track.id) {
      this.finish('finished');
      this.active = this.prepare(this.destination, track, image);
    } else {
      const playback = this.active;
      if (playback.track.metadata !== track.metadata) {
        playback.track = track;
        playback.nextPut = 0;
      }
      if (image && playback.image !== image) {
        const bytes = artworkBytes(image);
        if (bytes) {
          playback.uploading?.abort();
          playback.uploading = undefined;
          playback.image = image;
          playback.bytes = bytes;
          playback.artwork = undefined;
          playback.artworkSha256 = undefined;
          playback.nextPut = 0;
        }
      }
    }
    this.schedule();
  }

  handlesArtwork(id: string) {
    return this.active?.track.id === id && Boolean(this.active.bytes || this.active.uploading);
  }

  private prepare(destination: Destination, track: AnnouncedPlayback, image: string | null): Playback {
    return { destination, track, image, bytes: artworkBytes(image), nextPut: 0, attempted: false };
  }

  private finish(reason: FinishReason) {
    const playback = this.active;
    this.active = undefined;
    if (playback?.attempted) {
      // An interrupted start could have reached the server.
      const key = playback.destination.url + playbackPath(playback.track.id);
      this.finishes.set(key, { playback, reason, nextTry: 0, expires: Date.now() + 310000 });
    }
  }

  private schedule() {
    clearTimeout(this.timer);
    if (this.stopped || this.running) return;
    const now = Date.now();
    let next = this.active ? Math.min(this.active.nextPut, this.lastSnapshot + 15000) : Infinity;
    for (const [key, finish] of this.finishes) {
      if (finish.expires <= now) this.finishes.delete(key);
      else next = Math.min(next, finish.nextTry);
    }
    if (Number.isFinite(next)) this.timer = setTimeout(() => {
      this.running = this.deliver().finally(() => { this.running = undefined; this.schedule(); });
    }, Math.max(0, next - now));
  }

  private async request(playback: Playback, reason?: FinishReason) {
    const { url, token } = playback.destination;
    try {
      const response = await this.send(url + playbackPath(playback.track.id) + (reason ? '/finish' : ''), {
        method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(reason ? { reason } : { music: {
          ...playback.track.metadata, artwork: playback.artwork, artworkSha256: playback.artworkSha256,
        } }),
      });
      if (!reason && response.status === 200) {
        const { artwork } = await response.json() as { artwork?: { action?: string } };
        return { status: response.status, action: artwork?.action };
      }
      await response.body?.cancel();
      return { status: response.status };
    } catch { return { status: 0 }; }
  }

  private uploadArtwork(playback: Playback) {
    if (!playback.bytes || playback.uploading || this.active !== playback || this.stopped) return;
    const { url, token } = playback.destination;
    const controller = playback.uploading = new AbortController();
    this.uploads.add(controller);
    const bytes = new Uint8Array(playback.bytes);
    const sendArtwork = async () => {
      let status = 0;
      try {
        const response = await this.send(url + playbackPath(playback.track.id) + '/artwork', {
          method: 'PUT', redirect: 'error', body: bytes,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
        });
        status = response.status;
        await response.body?.cancel();
      } catch { /* Retry through the next playback announcement while the track is current. */ }
      finally {
        this.uploads.delete(controller);
        if (playback.uploading === controller) playback.uploading = undefined;
      }
      if (controller.signal.aborted || this.active !== playback || this.stopped) return;
      if (status === 200 || [400, 413, 415, 422].includes(status)) playback.bytes = undefined;
      else playback.nextPut = Math.min(playback.nextPut, Date.now() + this.retryMs);
      this.schedule();
    };
    void sendArtwork();
  }

  private async deliver() {
    const now = Date.now();
    if (this.active && now - this.lastSnapshot >= 15000) this.finish('stopped');
    const playback = this.active;
    if (playback && playback.nextPut <= now) {
      if (playback.bytes && !playback.artwork) {
        const bytes = playback.bytes;
        try {
          const { pHash, pHashVersion, width, height } = await inspectArtwork(bytes);
          if (bytes !== playback.bytes) return;
          playback.artwork = { pHash, pHashVersion, width, height };
          playback.artworkSha256 = createHash('sha256').update(bytes).digest('hex');
        } catch {
          if (bytes !== playback.bytes) return;
          playback.bytes = undefined;
        }
      }
      if (this.active !== playback || this.stopped) return;
      const submittedTrack = playback.track;
      const submittedBytes = playback.bytes;
      const submittedDestination = playback.destination;
      playback.attempted = true;
      const { status, action } = await this.request(playback);
      if (submittedTrack !== playback.track || submittedBytes !== playback.bytes || this.active !== playback ||
          this.stopped || submittedDestination !== playback.destination) return;
      playback.nextPut = Date.now() + (status === 200 || [204, 400, 401, 403, 404, 409].includes(status)
        ? this.heartbeatMs : this.retryMs);
      if (action === 'reuse' || (action === 'none' && playback.artwork)) playback.bytes = undefined;
      else if (action === 'upload') this.uploadArtwork(playback);
      return;
    }
    const pending = [...this.finishes].find(([, finish]) => finish.nextTry <= now);
    if (!pending) return;
    const [key, finish] = pending;
    const { status } = await this.request(finish.playback, finish.reason);
    if ([204, 401, 403, 404].includes(status)) this.finishes.delete(key);
    else finish.nextTry = Date.now() + this.retryMs;
  }

  async dispose() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.finish('stopped');
    for (const upload of this.uploads) upload.abort();
    await this.running;
    await Promise.all([...this.finishes.values()].map(finish => this.request(finish.playback, finish.reason)));
    this.finishes.clear();
    this.destination = undefined;
  }
}
