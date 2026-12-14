import { isDeepStrictEqual } from 'node:util';
import type { MusicPlaybackSnapshot } from '../../shared/types';
import type { inspectArtwork } from './image';

export type Artwork = Pick<Awaited<ReturnType<typeof inspectArtwork>>, 'pHash' | 'pHashVersion' | 'width' | 'height'>;
export type ClientInfo = { name: string; version: string };
export type PlaybackMetadata = {
  startedAt: string;
  observations: { method: string; data: Record<string, unknown> }[];
  client?: ClientInfo;
  artwork?: Artwork; artworkSha256?: string;
};
export type AnnouncedPlayback = { id: string; metadata: PlaybackMetadata };
export type FinishReason = 'stopped' | 'finished';

function stableGsmtc(snapshot: MusicPlaybackSnapshot['gsmtc']) {
  if (!snapshot) return;
  const timeline = snapshot.TimelineProperties;
  return { ...snapshot, TimelineProperties: timeline && { StartTime: timeline.StartTime, EndTime: timeline.EndTime } };
}

export function windowsMetadata(track: MusicPlaybackSnapshot, startedAt: string, client?: ClientInfo,
  previous?: PlaybackMetadata, selectedService = ''): PlaybackMetadata | undefined {
  if (!track.title.replace(/\0/g, '').trim() || !track.artist.replace(/\0/g, '').trim()) return;
  const data = track.gsmtc ? { gsmtc: track.gsmtc, selectedService } : {
    selectedService,
    sourceId: track.sourceId, title: track.title, artist: track.artist, album: track.album, albumArtist: track.albumArtist,
    trackNumber: track.trackNumber, albumTrackCount: track.albumTrackCount, playbackType: track.playbackType,
    duration: track.duration, rate: track.rate, playing: track.playing, position: track.position,
  };
  const last = previous?.observations?.[0]?.data;
  const lastGsmtc = last?.gsmtc as MusicPlaybackSnapshot['gsmtc'];
  // Timeline position belongs to the observation. Sample it when descriptive metadata changes.
  if (previous && last && last.selectedService === selectedService && (track.gsmtc
    ? isDeepStrictEqual(stableGsmtc(lastGsmtc), stableGsmtc(track.gsmtc))
    : isDeepStrictEqual(last, { ...data, position: last.position }))) return previous;
  return {
    startedAt, client, observations: [{ method: 'windows-gsmtc', data }],
  };
}

export const playbackPath = (id: string) => '/api/playbacks/' + encodeURIComponent(id);
