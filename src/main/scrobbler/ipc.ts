import { app, ipcMain, safeStorage, shell, type WebContents } from 'electron';
import path from 'node:path';
import { scrobblerServer, scrobblerDevelopmentServer, type ScrobblerSettings } from '../../shared/types';
import { ScrobblerService } from './service';
import { signInWithWebsite } from './browser-sign-in';
import { NowPlayingReporter } from './now-playing';

export function registerScrobbler(ui: WebContents) {
  const service = new ScrobblerService(path.join(app.getPath('userData'), 'audio-scrobbler.json'), {
    async encrypt(value) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Secure storage unavailable');
      return (await safeStorage.encryptStringAsync(value)).toString('base64');
    },
    async decrypt(value) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Secure storage unavailable');
      return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result;
    },
  }, state => { if (!ui.isDestroyed()) ui.send('scrobbler:state', state); }, fetch, new NowPlayingReporter(),
  { name: 'SonaRelay', version: app.getVersion() });

  let pendingSignIn: AbortController | undefined;
  ipcMain.handle('scrobbler:cancel-sign-in', event => {
    if (event.sender !== ui) throw new Error('Forbidden');
    pendingSignIn?.abort();
  });

  ipcMain.handle('scrobbler:service', (event, site: unknown, openWebsite: unknown) => {
    if (event.sender !== ui) throw new Error('Forbidden');
    const selected = service.setSelectedService(site);
    if (openWebsite === true && selected) return shell.openExternal('https://' + selected);
  });
  ipcMain.handle('scrobbler:get', async event => {
    if (event.sender !== ui) throw new Error('Forbidden');
    await service.ready;
    return service.snapshot();
  });
  ipcMain.handle('scrobbler:save', async (event, input: ScrobblerSettings) => {
    if (event.sender !== ui) throw new Error('Forbidden');
    if (!input || typeof input.developerMode !== 'boolean' || typeof input.enabled !== 'boolean' ||
        (input.transferQueue !== undefined && typeof input.transferQueue !== 'boolean') ||
        (input.browserSignIn !== undefined && typeof input.browserSignIn !== 'boolean')) {
      throw new Error('Invalid settings');
    }
    const { developerMode, enabled, browserSignIn, transferQueue, credentials } = input;
    const url = developerMode ? scrobblerDevelopmentServer : scrobblerServer;
    if (credentials !== undefined && (!developerMode || browserSignIn || !credentials ||
      typeof credentials.username !== 'string' || typeof credentials.password !== 'string')) {
      throw new Error('Invalid settings');
    }
    if (pendingSignIn) throw new Error('scrobbler.signInError');
    if (!browserSignIn) return service.configure({ url, enabled, transferQueue, credentials });

    await service.ready;
    if (pendingSignIn) throw new Error('scrobbler.signInError');
    const origin = url;
    const previous = service.snapshot();
    if (origin !== previous.url && previous.pending && !transferQueue) throw new Error('scrobbler.pendingOrigin');
    const controller = new AbortController();
    pendingSignIn = controller;
    try {
      const token = await signInWithWebsite(origin, address => shell.openExternal(address),
        code => { if (!ui.isDestroyed()) ui.send('scrobbler:sign-in-code', code); }, controller.signal);
      if (controller.signal.aborted || ui.isDestroyed()) throw new Error('scrobbler.signInCancelled');
      return await service.configure({ url: origin, enabled, transferQueue, token });
    } finally { pendingSignIn = undefined; }
  });

  return {
    consume: service.consume.bind(service),
    dispose: () => {
      ipcMain.removeHandler('scrobbler:service');
      ipcMain.removeHandler('scrobbler:get');
      ipcMain.removeHandler('scrobbler:save');
      ipcMain.removeHandler('scrobbler:cancel-sign-in');
      pendingSignIn?.abort();
      return service.dispose();
    },
  };
}
