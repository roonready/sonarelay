<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { localizeError } from '../i18n';
const { t } = useI18n();
import { computed, onMounted, onUnmounted, shallowRef } from 'vue';
import type { MusicMetadataSnapshot } from '../../../shared/types';
import { ipc } from '../services/ipc';
import { streamingServices } from '../../../shared/streaming-services';
import { useDevices } from '../stores/devices';
import DeviceList from '../components/DeviceList.vue';
import DeviceControls from '../components/DeviceControls.vue';
import AppSettings from '../components/AppSettings.vue';
import AppUpdates from '../components/AppUpdates.vue';
const store = useDevices();
const selectedService = shallowRef('');
function syncService(openWebsite = false) {
  void ipc.setSelectedService(selectedService.value, openWebsite).catch(error => { store.state.error = String(error); });
}
const media = shallowRef<MusicMetadataSnapshot>();
const trackDuration = computed(() => {
  const duration = media.value?.playback?.duration;
  if (duration == null || !Number.isFinite(duration) || duration <= 0) return '';
  const seconds = Math.floor(duration);
  const minutes = Math.floor(seconds / 60);
  const remainder = String(seconds % 60).padStart(2, '0');
  if (minutes < 60) return `${minutes}:${remainder}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remainder}`;
});
let stopMetadata: (() => void) | undefined;
let cleanup: (() => void) | undefined;
let disposed = false;
onMounted(async () => {
  stopMetadata = ipc.onMetadata(snapshot => { media.value = snapshot; });
  localStorage.removeItem('selectedService');
  syncService();
  void ipc.getMetadata().then(snapshot => {
    if (!disposed && (!media.value || snapshot.updatedAt >= media.value.updatedAt)) media.value = snapshot;
  }).catch(() => {});
  try { const stop = await store.init(); if (disposed) stop(); else cleanup = stop; }
  catch (error) { store.state.error = String(error); }
});
onUnmounted(() => { disposed = true; stopMetadata?.(); cleanup?.(); });
</script>
<template>
  <aside class="panel">
    <header><img src="/favicon.svg" width="40" height="40" alt="" aria-hidden="true"><span class="brand">{{ t('app.brand') }}</span><p>{{ t('app.protocols') }}</p></header>
    <select v-model="selectedService" class="service" :aria-label="t('monitor.service')" @change="syncService(true)">
      <option value="">{{ t('monitor.noService') }}</option>
      <option v-for="site in streamingServices" :key="site" :value="site">{{ site }}</option>
    </select>
    <section class="current-media" :aria-label="t('monitor.nowPlaying')">
      <img v-if="media?.artwork" :src="media.artwork" alt="" width="54" height="54">
      <div>
        <strong>{{ media?.playback?.title || t('monitor.waiting') }}</strong>
        <p v-if="media?.playback?.artist">{{ media.playback.artist }}</p>
        <p v-if="media?.playback?.album.trim()">{{ media.playback.album }}</p>
        <p v-if="trackDuration">{{ t('monitor.duration', { duration: trackDuration }) }}</p>
        <p v-if="media?.playback?.playbackType">{{ t('monitor.playbackType', { type: media.playback.playbackType }) }}</p>
      </div>
    </section>
    <p v-if="media?.error" class="error" role="status">{{ t(media.error) }}</p>
    <p class="error" v-if="store.state.error" role="alert">{{ localizeError(store.state.error) }}</p>
    <DeviceList />
    <DeviceControls :source-id="media?.playback?.sourceId" :playing="media?.playback?.playing ?? false" />
    <AppSettings />
    <AppUpdates />
  </aside>
</template>
