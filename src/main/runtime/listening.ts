import type { MusicPlaybackSnapshot } from '../../shared/types';

interface Play {
  track: MusicPlaybackSnapshot;
  listened: number;
  submitted: boolean;
}

export class ListeningTracker {
  private current?: Play;
  private previous?: { position: number | undefined; at: number; playing: boolean; rate: number };

  reset() {
    this.current = undefined;
    this.previous = undefined;
  }

  observe(track: MusicPlaybackSnapshot | undefined, now: number) {
    if (!track || !track.title?.trim() || !track.artist?.trim()) {
      this.previous = undefined;
      return;
    }
    const position = typeof track.position === 'number' && Number.isFinite(track.position) && track.position >= 0
      ? track.position : undefined;
    const duration = typeof track.duration === 'number' && Number.isFinite(track.duration) && track.duration > 0
      ? track.duration : undefined;
    const rate = Number.isFinite(track.rate) && track.rate > 0 ? track.rate : 1;
    const old = this.current?.track;
    const changed = !old || old.title !== track.title || old.artist !== track.artist || old.sourceId !== track.sourceId
      || (old.trackId && track.trackId && old.trackId !== track.trackId);
    const previousPosition = this.previous?.position;
    const replay = !changed && position !== undefined && previousPosition !== undefined && position < 2
      && previousPosition > 5 && position < previousPosition - 5;
    if (changed || replay) {
      this.current = { track: { ...track },
        listened: 0, submitted: false };
      this.previous = undefined;
    }

    const play = this.current!;
    play.track = { ...track };
    if (this.previous && track.playing && this.previous.playing) {
      const wall = (now - this.previous.at) / 1000;
      if (wall > 0 && wall <= 5) {
        if (position !== undefined && this.previous.position !== undefined) {
          const delta = position - this.previous.position;
          const speed = Math.max(rate, this.previous.rate);
          if (delta > 0 && delta <= wall * speed + 1.5) {
            play.listened += Math.min(wall, delta / speed);
          }
        } else if (duration === undefined && position === undefined && this.previous.position === undefined) {
          play.listened += wall;
        }
      }
    }
    this.previous = { position, at: now, playing: track.playing, rate };
    const threshold = duration === undefined ? 120 : Math.min(duration / 2, 120);
    const scrobble = track.playing && (duration === undefined || duration > 30)
      && play.listened >= threshold && !play.submitted;
    if (scrobble) play.submitted = true;
    return { newPlayback: Boolean(changed || replay), scrobble };
  }
}
