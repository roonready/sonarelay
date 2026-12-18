require('./register-ts.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { signInWithWebsite } = require('../src/main/scrobbler/browser-sign-in.ts');
const { ScrobblerService } = require('../src/main/scrobbler/service.ts');
const { NowPlayingReporter } = require('../src/main/scrobbler/now-playing.ts');

const origin = 'http://127.0.0.1:3000';
const token = 'a'.repeat(43);
const replacement = 'b'.repeat(43);
const epoch = 1700000000000;
const acceptedId = '97c83da6-9758-415a-8b2f-0981e56d34ca';
const accepted = (status = 201, action = 'none') => Response.json({
  scrobbleId: acceptedId, duplicate: status === 200, artwork: { action },
}, { status });
const crypto = {
  encrypt: async value => Buffer.from(value).toString('base64'),
  decrypt: async value => Buffer.from(value, 'base64').toString(),
};
const playbackPath = id => '/api/playbacks/' + id;
function creditRequest(url, request, server = origin) {
  assert.equal(request.method, 'PUT');
  assert.ok(url.startsWith(server + playbackPath('')));
  const match = /^\/api\/playbacks\/([\da-f-]{36})\/credit$/.exec(new URL(url).pathname);
  assert.ok(match, url);
  return { playbackId: match[1], music: JSON.parse(request.body).music };
}
function play(client, start, artwork = null) {
  for (let position = 0; position <= 20; position++) {
    const now = start + position * 1000;
    const playback = { title: 'Song', artist: 'A feat. B', album: 'Album',
      trackNumber: 1, albumTrackCount: 12, duration: 39.5, position, trackId: 'song',
      playing: true, rate: 1 };
    client.consume({ playback, artwork, updatedAt: epoch + now, error: '' }, now);
  }
}

async function eventually(predicate) {
  for (let i = 0; i < 400; i++) {
    if (predicate()) return;
    await wait(10);
  }
  assert.fail('Expected delivery state did not appear');
}

test('qualifies playback and retries the same persisted event after restart', async t => {
  const lanOrigin = 'http://192.168.1.14:5173';
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-scrobbler-'));
  const file = join(dir, 'scrobbles.json');
  let client;
  t.after(async () => { await client?.dispose(); await rm(dir, { recursive: true, force: true }); });
  const events = [];
  const send = async (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer ' + token);
    assert.equal(request.redirect, 'error');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    const event = creditRequest(url, request, lanOrigin);
    if (events.length === 0) assert.deepEqual(saved.queue[0], event);
    assert.ok(!request.body.includes('selectedService'));
    events.push(event);
    if (events.length === 1) return new Response(null, { status: 503 });
    if (events.length === 2) return accepted(200);
    return accepted();
  };
  client = new ScrobblerService(file, crypto, () => {}, send);
  await assert.rejects(client.configure({ url: lanOrigin, enabled: true }), /credentialsRequired/);
  assert.equal(client.snapshot().hasToken, false);
  await client.configure({ url: lanOrigin, enabled: true, token });
  play(client, 0);
  await eventually(() => client.snapshot().error === 'retry');
  assert.equal(client.snapshot().pending, 1);
  assert.equal(client.snapshot().token, undefined);
  assert.ok(!(await readFile(file, 'utf8')).includes(token));
  await client.dispose();
  const legacy = JSON.parse(await readFile(file, 'utf8'));
  legacy.queue[0].music.observations[0].data.selectedService = 'music.yandex.ru';
  await writeFile(file, JSON.stringify(legacy));
  client = new ScrobblerService(file, crypto, () => {}, send);
  await client.ready;
  await eventually(() => client.snapshot().pending === 0);
  assert.deepEqual(events[0], events[1]);
  assert.deepEqual(events[0].music, {
    startedAt: new Date(epoch).toISOString(),
    observations: [{ method: 'windows-gsmtc', data: {
      title: 'Song', artist: 'A feat. B', album: 'Album', trackNumber: 1, albumTrackCount: 12, duration: 39.5,
      rate: 1, position: 0, playing: true,
    } }],
  });
  play(client, 30000);
  await eventually(() => events.length === 3 && client.snapshot().pending === 0);
  assert.notEqual(events[2].playbackId, events[0].playbackId);
  play(client, 52000);
  await eventually(() => events.length === 4 && client.snapshot().pending === 0);
  assert.notEqual(events[3].playbackId, events[2].playbackId);
});

test('retries a legacy queue through the old API and keeps its deduplication key', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-legacy-queue-'));
  const file = join(dir, 'queue.json');
  const legacy = { eventId: 'already-attempted', startedAt: new Date(epoch).toISOString(), Title: 'Old', Artist: 'Artist' };
  const flat = { startedAt: legacy.startedAt, Title: 'Earlier playback', Artist: 'Artist' };
  await writeFile(file, JSON.stringify({ url: origin, enabled: true, encryptedToken: await crypto.encrypt(token),
    queue: [{ ...legacy, Thumbnail: 'https://example.test/image' }, { playbackId: 'old-playback-id', metadata: flat }],
    lastSent: null, rejected: 0 }));
  const sent = [];
  const client = new ScrobblerService(file, crypto, () => {}, async (url, request) => {
    sent.push([url, request.method, JSON.parse(request.body)]);
    return accepted(200);
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.ready;
  await eventually(() => sent.length === 2 && client.snapshot().pending === 0);
  assert.deepEqual(sent, [[origin + '/api/scrobbles', 'POST', legacy],
    [origin + '/api/playbacks/old-playback-id/credit', 'PUT', { metadata: flat }]]);
});

test('retains a blocked queue until token replacement and records a rejected event', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-scrobbler-'));
  let attempts = 0;
  const client = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async (_url, request) => {
    attempts++;
    const status = request.headers.Authorization === 'Bearer ' + replacement ? 400 : 401;
    return new Response(null, { status });
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await assert.rejects(client.configure({ url: 'http://remote.example', enabled: true, token }), /invalidUrl/);
  await assert.rejects(client.configure({ url: 'http://93.184.215.14', enabled: true, token }), /invalidUrl/);
  await client.configure({ url: origin, enabled: true, token });
  play(client, 0);
  await eventually(() => client.snapshot().error === 'auth');
  assert.equal(client.snapshot().pending, 1);
  await assert.rejects(client.configure({ url: 'https://another.example', enabled: true, token: replacement }), /pendingOrigin/);
  await client.configure({ url: origin, enabled: true });
  assert.equal(client.snapshot().error, 'auth');
  assert.equal(attempts, 1);
  await client.configure({ url: origin, enabled: true, token: replacement });
  await eventually(() => client.snapshot().rejected === 1);
  assert.equal(client.snapshot().pending, 0);
  assert.equal(attempts, 2);
});

test('changes an incorrect address and resends the queue with the original event ID', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-transfer-'));
  const file = join(dir, 'queue.json');
  const wrong = 'http://192.168.1.90:5173';
  let oldEvent;
  let newEvent;
  const client = new ScrobblerService(file, crypto, () => {}, async (url, request) => {
    const isWrong = url.startsWith(wrong + '/');
    const event = creditRequest(url, request, isWrong ? wrong : origin);
    if (isWrong) {
      assert.equal(request.headers.Authorization, 'Bearer ' + token);
      oldEvent = event;
      return new Response(null, { status: 404 });
    }
    assert.equal(request.headers.Authorization, 'Bearer ' + replacement);
    newEvent = event;
    return accepted();
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: wrong, enabled: true, token });
  play(client, 0);
  await eventually(() => client.snapshot().error === 'endpoint');

  await assert.rejects(client.configure({ url: origin, enabled: true, transferQueue: true }), /credentialsRequired/);
  await assert.rejects(client.configure({ url: origin, enabled: true, token: replacement }), /pendingOrigin/);
  assert.equal(client.snapshot().url, wrong);
  assert.equal(client.snapshot().pending, 1);

  await client.configure({ url: origin, enabled: true, token: replacement, transferQueue: true });
  await eventually(() => client.snapshot().pending === 0 && newEvent);
  assert.deepEqual(newEvent, oldEvent);
  assert.equal(client.snapshot().rejected, 0);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).url, origin);
});

test('changing the address cancels uploads for scrobbles accepted by the previous server', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-transfer-artwork-'));
  const bytes = await sharp({ create: { width: 24, height: 17, channels: 3, background: '#7b9dbd' } }).png().toBuffer();
  const artwork = 'data:image/png;base64,' + bytes.toString('base64');
  let upload;
  let credited;
  const client = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async (url, request) => {
    if (url.endsWith('/credit')) {
      credited = creditRequest(url, request);
      return accepted(201, 'upload');
    }
    upload = request;
    assert.equal(url, origin + playbackPath(credited.playbackId) + '/artwork');
    return new Promise(resolve => {
      request.signal.addEventListener('abort', () => resolve(new Response(null, { status: 503 })), { once: true });
    });
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: origin, enabled: true, token });
  play(client, 0, artwork);
  await eventually(() => upload);
  const { pending, url } = await client.configure({
    url: 'http://192.168.1.90:5173', enabled: true, token: replacement, transferQueue: true,
  });
  assert.equal(url, 'http://192.168.1.90:5173');
  assert.equal(pending, 0);
  assert.ok(upload.signal.aborted);
});

test('sends pHash then retries only PUT, while new listens can reuse the cover without uploading', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-artwork-'));
  const path = join(dir, 'queue.json');
  const bytes = await sharp({
    create: { width: 24, height: 17, channels: 3, background: '#7b9dbd' },
  }).png().toBuffer();
  const dataUrl = 'data:image/png;base64,' + bytes.toString('base64');
  const actions = [];
  const creditedIds = [];
  let uploads = 0;
  let posts = 0;
  const client = new ScrobblerService(path, crypto, () => {}, async (url, request) => {
    actions.push(url.split('/').at(-1));
    assert.equal(request.headers.Authorization, 'Bearer ' + token);
    const saved = await readFile(path, 'utf8');
    assert.equal(saved.includes(bytes.toString('base64')), false);
    if (url.endsWith('/artwork')) {
      assert.equal(url, origin + playbackPath(creditedIds[0]) + '/artwork');
      assert.deepEqual(Buffer.from(request.body), bytes);
      assert.equal(JSON.parse(saved).queue.length, 0);
      if (++uploads === 1) return new Response(null, { status: 503 });
      return Response.json({ action: 'reuse' });
    }
    const event = creditRequest(url, request);
    creditedIds.push(event.playbackId);
    assert.deepEqual(event.music.artwork, { pHash: '0000000000000000', pHashVersion: 1, width: 24, height: 17 });
    assert.equal(event.music.artworkSha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(Object.hasOwn(JSON.parse(saved).queue[0].music, 'artwork'), false);
    assert.equal(Object.hasOwn(event.music, 'Thumbnail'), false);
    assert.equal(Object.hasOwn(event.music.observations[0].data, 'artwork'), false);
    return accepted(201, ++posts === 1 ? 'upload' : 'reuse');
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: origin, enabled: true, token });
  play(client, 0, dataUrl);
  await eventually(() => uploads === 1 && client.snapshot().error === 'retry');
  assert.ok(client.snapshot().lastSent);
  play(client, 30000, dataUrl);
  await eventually(() => client.snapshot().pending === 0);
  assert.deepEqual(actions, ['credit', 'artwork', 'credit', 'artwork']);
});

test('a malformed GSMTC cover leaves the scrobble deliverable without an image', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-no-artwork-'));
  let posted;
  const client = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async (url, request) => {
    posted = creditRequest(url, request).music;
    return accepted();
  });
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: origin, enabled: true, token });
  play(client, 0, 'data:image/png;base64,AA==');
  await eventually(() => client.snapshot().pending === 0 && posted);
  assert.equal(posted.artwork, undefined);
});

function playingTrack(title, position = 0, playing = true) {
  return { title, artist: 'Artist', trackId: title, album: 'Album', duration: 100, position, playing, rate: 1 };
}

test('reports playback before a scrobble and clears only the current playback on pause or shutdown', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-now-playing-'));
  const signals = [];
  let savedScrobbles = 0;
  const reporter = new NowPlayingReporter(async (url, request) => {
    assert.equal(request.headers.Authorization, 'Bearer ' + token);
    signals.push({ url, method: request.method, body: request.body && JSON.parse(request.body) });
    return new Response(null, { status: 204 });
  });
  const service = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async () => {
    savedScrobbles++;
    return accepted();
  }, reporter);
  t.after(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.configure({ url: origin, enabled: true, token });
  let observedAt = 0;
  function observe(title, position, playing = true) {
    service.consume({ playback: playingTrack(title, position, playing), artwork: null,
      updatedAt: epoch + observedAt, error: '' }, observedAt);
    observedAt += 1000;
  }
  observe('North', 0);
  await eventually(() => signals.length === 1);
  const first = signals[0];
  assert.match(first.url, /\/api\/playbacks\/[\da-f-]{36}$/);
  assert.equal(first.method, 'PUT');
  assert.equal(first.body.music.observations[0].data.title, 'North');
  assert.equal(first.body.music.observations[0].data.artist, 'Artist');
  assert.equal(first.body.music.observations[0].data.album, 'Album');
  assert.equal(first.body.music.startedAt, new Date(epoch).toISOString());
  assert.equal(first.body.music.Title, undefined);
  assert.equal(savedScrobbles, 0);
  observe('North', 4);
  observe('South', 0);
  await eventually(() => signals.length === 3);
  const current = signals[1];
  assert.notEqual(current.url, first.url);
  assert.equal(current.body.music.observations[0].data.title, 'South');
  assert.deepEqual(signals[2], { method: 'PUT', url: first.url + '/finish', body: { reason: 'finished' } });
  observe('South', 2, false);
  await eventually(() => signals.length === 4);
  assert.deepEqual(signals[3], { method: 'PUT', url: current.url + '/finish', body: { reason: 'stopped' } });
  observe('South', 2);
  await eventually(() => signals.length === 5);
  assert.notEqual(signals[4].url, current.url);
  await service.dispose();
  assert.deepEqual(signals[5], { method: 'PUT', url: signals[4].url + '/finish', body: { reason: 'stopped' } });
  assert.equal(savedScrobbles, 0);
});

test('now-playing retries a temporary failure and refreshes the same playback ID', async t => {
  const calls = [];
  const reporter = new NowPlayingReporter(async (url, request) => {
    calls.push([url, request.method, JSON.parse(request.body)]);
    return new Response(null, { status: calls.length === 1 ? 503 : 204 });
  }, 60, 20);
  t.after(() => reporter.dispose());
  reporter.configure({ url: origin, token });
  reporter.observe({ id: 'retry-id', metadata: { startedAt: new Date(epoch).toISOString(),
    observations: [{ method: 'windows-gsmtc', data: { title: 'North', artist: 'Artist' } }] } });
  await eventually(() => calls.length >= 3);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1], calls[2]);
  reporter.observe(undefined);
  await eventually(() => calls.some(([url]) => url.endsWith('/finish')));
  assert.deepEqual(calls.at(-1), [calls[0][0] + '/finish', 'PUT', { reason: 'stopped' }]);
});

test('now-playing prepares release metadata and uploads artwork before a track qualifies', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-prepare-artwork-'));
  const bytes = await sharp({create: {width: 24, height: 17, channels: 3, background: '#7b9dbd'}}).png().toBuffer();
  const calls = [];
  const scrobbles = [];
  const clientInfo = { name: 'SonaRelay', version: '1.4.0-beta.test' };
  const reporter = new NowPlayingReporter(async (url, request) => {
    calls.push({ url, method: request.method, body: request.body });
    if (url.endsWith('/finish')) return new Response(null, { status: 204 });
    if (!url.endsWith('/artwork')) return Response.json({ artwork: { action: JSON.parse(request.body).music.artwork ? 'upload' : 'none' } });
    return new Response(null, { status: 200 });
  });
  const service = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async (url, request) => {
    scrobbles.push(creditRequest(url, request));
    return accepted(201, 'reuse');
  }, reporter, clientInfo);
  t.after(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.configure({ url: origin, enabled: true, token });
  const gsmtc = {
    SourceAppUserModelId: 'browser.exe',
    MediaProperties: { Title: 'North', Artist: 'Artist', AlbumTitle: '', AlbumArtist: 'Echo', TrackNumber: 2, AlbumTrackCount: 8,
      Subtitle: 'Second line', Genres: ['Rock'], Thumbnail: { Present: true, ContentType: 'image/png' } },
    PlaybackInfo: { IsShuffleActive: false, AutoRepeatMode: 'None', Controls: { IsPlayEnabled: false, IsPauseEnabled: true } },
    TimelineProperties: { StartTime: 0, EndTime: 100, MinSeekTime: 0, MaxSeekTime: 100, Position: 0,
      LastUpdatedTime: new Date(epoch).toISOString() },
  };
  const playback = { ...playingTrack('North'), sourceId: 'browser.exe', playbackType: 'Music', album: '',
    albumArtist: 'Echo', trackNumber: 2, albumTrackCount: 8, gsmtc };
  playback.trackId = JSON.stringify([playback.sourceId, playback.artist, playback.title, playback.album]);
  const artwork = 'data:image/png;base64,' + bytes.toString('base64');
  service.consume({ playback, artwork: null, updatedAt: epoch, error: '' }, 0);
  await eventually(() => calls.length === 1);
  const initial = JSON.parse(calls[0].body).music;
  assert.equal(initial.artwork, undefined);
  assert.deepEqual(initial.client, clientInfo);
  assert.deepEqual(initial.observations[0].data, { gsmtc });
  const enrichedGsmtc = { ...gsmtc, MediaProperties: { ...gsmtc.MediaProperties, AlbumTitle: 'Album' } };
  const enriched = { ...playback, album: 'Album', gsmtc: enrichedGsmtc };
  enriched.trackId = JSON.stringify([enriched.sourceId, enriched.artist, enriched.title, enriched.album]);
  service.consume({ playback: { ...enriched, position: 1 }, artwork, updatedAt: epoch + 1000, error: '' }, 1000);
  await eventually(() => calls.length === 2);
  assert.equal(calls[1].url, calls[0].url);
  service.consume({ playback: { ...enriched, position: 2 }, artwork, updatedAt: epoch + 2000, error: '' }, 2000);
  await eventually(() => calls.length === 4);
  const observation = JSON.parse(calls[2].body).music;
  assert.equal(calls[2].url, calls[0].url);
  assert.equal(observation.observations[0].data.selectedService, undefined);
  assert.equal(observation.startedAt, initial.startedAt);
  assert.deepEqual(observation.artwork, { pHash: '0000000000000000', pHashVersion: 1, width: 24, height: 17 });
  assert.equal(observation.artworkSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(observation.AlbumTitle, undefined);
  assert.equal(observation.observations[0].data.gsmtc.MediaProperties.AlbumTitle, 'Album');
  assert.equal(observation.observations[0].data.gsmtc.MediaProperties.AlbumArtist, 'Echo');
  assert.equal(observation.observations[0].data.gsmtc.MediaProperties.TrackNumber, 2);
  assert.equal(observation.observations[0].data.gsmtc.MediaProperties.AlbumTrackCount, 8);
  assert.equal(calls[3].url, calls[0].url + '/artwork');
  assert.equal(calls[3].method, 'PUT');
  assert.deepEqual(Buffer.from(calls[3].body), bytes);
  assert.equal(scrobbles.length, 0);
  assert.equal(observation.observations[0].method, 'windows-gsmtc');
  assert.equal(observation.observations[0].data.gsmtc.SourceAppUserModelId, 'browser.exe');
  assert.equal(observation.observations[0].data.gsmtc.TimelineProperties.Position, 0);
  assert.equal(observation.service, undefined);
  for (let position = 3; position <= 50; position++) {
    const timeline = { ...gsmtc.TimelineProperties, Position: position, LastUpdatedTime: new Date(epoch + position * 1000).toISOString() };
    service.consume({ playback: { ...enriched, position, gsmtc: { ...enrichedGsmtc, TimelineProperties: timeline } },
      artwork, updatedAt: epoch + position * 1000, error: '' }, position * 1000);
  }
  await eventually(() => scrobbles.length === 1 && service.snapshot().pending === 0);
  assert.equal(calls[0].url, origin + playbackPath(scrobbles[0].playbackId));
  assert.equal(scrobbles[0].music.startedAt, initial.startedAt);
  assert.deepEqual(scrobbles[0].music.client, clientInfo);
  assert.deepEqual(scrobbles[0].music.observations[0].data, { gsmtc: enrichedGsmtc });
  assert.equal(calls.filter(call => call.url === calls[0].url).length, 3);
});

test('accepts a confirmed Roon cover again after a brief Chrome session', () => {
  const { ArtworkConfirmation } = require('../src/main/scrobbler/image.ts');
  const covers = new ArtworkConfirmation();
  const roon = { ...playingTrack('First', 0), sourceId: 'Roon', album: 'Work & Jazz Piano', playing: true };
  const next = { ...roon, title: 'Second' };
  assert.equal(covers.observe(roon, 'jpeg'), null);
  assert.equal(covers.observe(roon, 'jpeg'), 'jpeg');
  assert.equal(covers.observe({ ...roon, sourceId: 'Chrome' }, 'png'), null);
  assert.equal(covers.observe(next, 'png'), null);
  assert.equal(covers.observe(next, 'jpeg'), null);
  assert.equal(covers.observe(next, 'jpeg'), 'jpeg');
  const other = { ...next, album: 'Other' };
  assert.equal(covers.observe(other, 'jpeg'), null);
  assert.equal(covers.observe(other, 'jpeg'), null);
});

test('does not submit the previous album cover even if GSMTC keeps repeating it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sonarelay-album-transition-'));
  const png = width => sharp({ create: { width, height: 24, channels: 3, background: '#7b9dbd' } }).png().toBuffer();
  const [previous, transient, correct] = await Promise.all([png(150), png(135), png(120)]);
  const announcements = [];
  const uploads = [];
  const posts = [];
  const reporter = new NowPlayingReporter(async (url, request) => {
    if (url.endsWith('/finish')) return new Response(null, { status: 204 });
    if (!url.endsWith('/artwork')) {
      const body = JSON.parse(request.body).music;
      announcements.push({ url, body });
      return Response.json({ artwork: { action: body.artwork ? 'upload' : 'none' } });
    }
    uploads.push(Buffer.from(request.body));
    return new Response(null, { status: 200 });
  });
  const client = new ScrobblerService(join(dir, 'queue.json'), crypto, () => {}, async (url, request) => {
    posts.push(creditRequest(url, request));
    return accepted();
  }, reporter);
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: origin, enabled: true, token });
  function observe(title, album, position, now, bytes) {
    const playback = { ...playingTrack(title, position), album, duration: 40 };
    const artwork = 'data:image/png;base64,' + bytes.toString('base64');
    client.consume({ playback, artwork, updatedAt: epoch + now, error: '' }, now);
  }
  observe('Previous track', 'Previous album', 0, 0, previous);
  observe('Previous track', 'Previous album', 1, 1000, previous);
  await eventually(() => uploads.length === 1);
  for (let position = 0; position <= 20; position++) {
    observe('New track', 'New album', position, 2000 + position * 1000, previous);
  }
  const newTrack = event => event.body.observations[0].data.title === 'New track';
  await eventually(() => posts.length === 1 && announcements.some(newTrack));
  assert.equal(posts[0].music.observations[0].data.album, 'New album');
  assert.equal(posts[0].music.artwork, undefined);
  const initial = announcements.find(newTrack);
  assert.equal(initial.body.artwork, undefined);
  observe('New track', 'New album', 21, 23000, transient);
  observe('New track', 'New album', 22, 24000, correct);
  await wait(30);
  assert.equal(uploads.length, 1);
  assert.deepEqual(announcements.filter(newTrack), [initial]);
  observe('New track', 'New album', 23, 25000, correct);
  await eventually(() => uploads.length === 2);
  assert.deepEqual(uploads[1], correct);
  assert.equal(announcements.filter(newTrack).at(-1).url, initial.url);
  observe('New track', 'New album', 24, 26000, transient);
  observe('New track', 'New album', 25, 27000, transient);
  await eventually(() => uploads.length === 3);
  assert.deepEqual(uploads[2], transient);
  observe('Next track', 'New album', 0, 28000, transient);
  await eventually(() => uploads.length === 4);
  assert.deepEqual(uploads[3], transient);
});

for (const site of ['https://music.scrobbler.ru', 'http://localhost:5173']) test(site + ' browser sign-in', async () => {
  let opened;
  let code;
  const issued = await signInWithWebsite(site,
    async address => { opened = new URL(address); }, value => { code = value; }, new AbortController().signal,
    async (url, request) => {
      assert.equal(url.href, site + '/api/device/browser/exchange');
      const { verifier } = JSON.parse(request.body);
      assert.match(verifier, /^[\w-]{43}$/);
      const challenge = createHash('sha256').update(verifier).digest('hex');
      assert.equal(opened.origin, site);
      assert.equal(opened.pathname, '/api/device/browser/authorize');
      assert.equal(opened.searchParams.get('challenge'), challenge);
      assert.equal(code, challenge.slice(0, 8).toUpperCase());
      assert.equal(opened.href.includes(verifier), false);
      return Response.json({ token }, { status: 201 });
    });
  assert.equal(issued, token);
});

test('browser sign-in blocks other HTTP origins', async () => {
  for (const site of ['http://localhost:3000', 'http://localhost.example:5173', 'http://192.168.1.3:5173']) {
    await assert.rejects(signInWithWebsite(site, assert.fail, assert.fail, new AbortController().signal), /browserRequiresHttps/);
  }
});

test('device account follows the token and survives restart through a fresh lookup', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'account-'));
  const file = join(dir, 'queue.json');
  let supported = false;
  const create = () => new ScrobblerService(file, crypto, () => {}, async (url, request) => {
    if (!supported) return new Response(null, { status: 404 });
    assert.equal(url, origin + '/api/device/session');
    assert.equal(request.method, 'GET');
    return Response.json({ username: request.headers.Authorization === 'Bearer ' + token ? 'Alice' : 'Bob' });
  });
  let client = create();
  t.after(async () => { await client.dispose(); await rm(dir, { recursive: true, force: true }); });
  await client.configure({ url: origin, enabled: true, token });
  await client.refreshAccount();
  assert.equal(client.snapshot().accountStatus, 'unsupported');
  assert.equal(client.snapshot().hasToken, true);
  supported = true;
  await client.refreshAccount();
  assert.equal(client.snapshot().accountStatus, undefined);
  assert.equal(client.snapshot().username, 'Alice');
  await client.dispose();
  client = create();
  await client.ready;
  await client.refreshAccount();
  assert.equal(client.snapshot().username, 'Alice');
  await client.configure({ url: origin, enabled: true, token: replacement });
  assert.equal(client.snapshot().username, undefined);
  await client.refreshAccount();
  assert.equal(client.snapshot().username, 'Bob');
});
