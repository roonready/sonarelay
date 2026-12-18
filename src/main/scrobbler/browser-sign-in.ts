import { scrobblerDevelopmentServer } from '../../shared/types';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export async function signInWithWebsite(origin: string, open: (url: string) => Promise<void>,
  showCode: (code: string) => void, cancel: AbortSignal, send = fetch) {
  const website = new URL(origin);
  if (website.protocol !== 'https:' && origin !== scrobblerDevelopmentServer) throw new Error('scrobbler.browserRequiresHttps');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const approval = new URL('/api/device/browser/authorize', website);
  approval.searchParams.set('challenge', challenge);
  const deadline = AbortSignal.timeout(5 * 60_000);
  const signal = AbortSignal.any([cancel, deadline]);
  try {
    signal.throwIfAborted();
    showCode(challenge.slice(0, 8).toUpperCase());
    await open(approval.href);
    while (true) {
      const response = await send(new URL('/api/device/browser/exchange', website), {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifier }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (response.status === 201) {
        const issued = await response.json();
        if (typeof issued?.token !== 'string' || !/^[\w-]{43}$/.test(issued.token)) throw new Error();
        return issued.token as string;
      }
      if (response.status !== 202) throw new Error();
      await delay(2000, undefined, { signal });
    }
  } catch {
    if (cancel.aborted) throw new Error('scrobbler.signInCancelled');
    if (deadline.aborted) throw new Error('scrobbler.signInExpired');
    throw new Error('scrobbler.signInError');
  }
}
