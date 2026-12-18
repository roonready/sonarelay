<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { scrobblerServer, scrobblerDevelopmentServer, type ScrobblerState } from '../../../shared/types';
import { ipc } from '../services/ipc';

const { t, d } = useI18n();
const state = ref<ScrobblerState>();
const developerMode = ref(false);
const url = computed(() => developerMode.value ? scrobblerDevelopmentServer : scrobblerServer);
const enabled = ref(false);
const browserCode = ref('');
const transferWithSignIn = ref(false);
const busy = ref(false);
const error = ref('');
const confirmTransfer = ref(false);
let unsubscribe: (() => void) | undefined;
let unsubscribeCode: (() => void) | undefined;
let disposed = false;

function fill(value: ScrobblerState) {
  state.value = value;
  developerMode.value = value.url === scrobblerDevelopmentServer;
  enabled.value = value.enabled;
}
onMounted(async () => {
  unsubscribe = ipc.onScrobblerState(value => { if (!disposed) state.value = value; });
  unsubscribeCode = ipc.onScrobblerSignInCode(code => { if (!disposed) browserCode.value = code; });
  try {
    const value = await ipc.scrobblerState();
    if (!disposed) fill(value);
  } catch { error.value = 'scrobbler.saveError'; }
});
onUnmounted(() => { disposed = true; unsubscribe?.(); unsubscribeCode?.(); });

async function retryAccount() {
  try { await ipc.scrobblerState(); }
  catch { error.value = 'scrobbler.saveError'; }
}

async function save(browserSignIn = false, transferQueue = false) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  confirmTransfer.value = false;
  try {
    const value = await ipc.saveScrobbler({
      developerMode: developerMode.value, enabled: enabled.value, transferQueue,
      browserSignIn,
    });
    if (!disposed) fill(value);
  } catch (reason) {
    if (String(reason).includes('scrobbler.pendingOrigin')) {
      transferWithSignIn.value = browserSignIn;
      confirmTransfer.value = true;
      return;
    }
    const keys = ['invalidUrl', 'credentialsRequired', 'browserRequiresHttps', 'signInError', 'signInExpired', 'signInCancelled'];
    error.value = 'scrobbler.' + (keys.find(key => String(reason).includes('scrobbler.' + key)) ?? 'saveError');
  } finally { busy.value = false; browserCode.value = ''; }
}
</script>

<template>
  <section class="scrobbler" :aria-label="t('scrobbler.brand')">
    <h2>{{ t('scrobbler.brand') }}</h2>
    <form v-if="state" @submit.prevent="save()">
      <label class="switch"><input v-model="enabled" type="checkbox"> {{ t('scrobbler.enabled') }}</label>
      <label class="switch">
        <input v-model="developerMode" type="checkbox" :disabled="busy" @change="confirmTransfer = false">
        {{ t('scrobbler.developerMode') }} ({{ scrobblerDevelopmentServer }})
      </label>
      <div v-if="state.hasToken && state.url === url && state.error !== 'auth'" class="session-status" role="status">
        <strong v-if="state.username">{{ t('scrobbler.account', { username: state.username }) }}</strong>
        <template v-else>
          {{ t('scrobbler.sessionSaved') }}
          <p>{{ t(state.accountStatus === 'unsupported' ? 'scrobbler.accountUnsupported'
            : state.accountStatus === 'unavailable' ? 'scrobbler.accountUnavailable' : 'scrobbler.accountLoading') }}</p>
          <button v-if="state.accountStatus && state.accountStatus !== 'loading'" type="button" :disabled="busy" @click="retryAccount">{{ t('scrobbler.accountRetry') }}</button>
        </template>
      </div>
      <div v-if="browserCode" role="status">
        <p>{{ t('scrobbler.compareCode', { code: browserCode }) }}</p>
        <button type="button" @click="ipc.cancelScrobblerSignIn()">{{ t('scrobbler.cancelSignIn') }}</button>
      </div>
      <div v-if="confirmTransfer" class="queue-transfer">
        <p>{{ t('scrobbler.confirmTransfer', { url }) }}</p>
        <p>{{ t('scrobbler.transferArtworkNote') }}</p>
        <div class="queue-actions">
          <button type="button" :disabled="busy" @click="save(transferWithSignIn, true)">{{ t('scrobbler.transferQueue') }}</button>
          <button type="button" @click="confirmTransfer = false">{{ t('scrobbler.cancelTransfer') }}</button>
        </div>
      </div>
      <div v-else class="queue-actions">
        <button type="button" :disabled="busy" @click="save(true)">{{ t('scrobbler.signIn') }}</button>
        <button :disabled="busy">{{ t('scrobbler.save') }}</button>
      </div>
      <div class="delivery" role="status">
        <p>{{ t('scrobbler.pending', { count: state.pending }) }}</p>
        <p v-if="state.lastSent">{{ t('scrobbler.lastSent', { time: d(state.lastSent, 'time') }) }}</p>
        <p v-if="state.rejected">{{ t('scrobbler.rejected', { count: state.rejected }) }}</p>
        <p v-if="state.error">{{ t('scrobbler.delivery.' + state.error) }}</p>
      </div>
    </form>
    <p v-if="error" class="error" role="alert">{{ t(error) }}</p>
  </section>
</template>

<style scoped>
.scrobbler { margin-top: 14px; padding-top: 12px; border-top: 1px solid #303b50; }
h2 { margin: 0 0 8px; font-size: 15px; }
form, label { display: grid; gap: 6px; }
form { gap: 10px; }
.switch { display: flex; align-items: center; }
.switch input { width: auto; }
input { min-width: 0; }
button { justify-self: start; padding: 8px 10px; border: 1px solid #394359; border-radius: 7px; background: #28314c; }
.queue-transfer p { margin: 0 0 6px; overflow-wrap: anywhere; }
.queue-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.delivery p { margin: 2px 0; font-size: 12px; color: #aab5c8; }
.session-status { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
</style>
