export const streamingServices = [
  'music.yandex.ru', 'music.youtube.com', 'open.spotify.com', 'music.apple.com',
  'vk.com/music', 'zvuk.com', 'deezer.com', 'tidal.com', 'play.qobuz.com',
  'soundcloud.com', 'music.amazon.com', 'bandcamp.com'
];

export function serviceSite(value: unknown): string {
  return typeof value === 'string' && streamingServices.includes(value) ? value : '';
}
