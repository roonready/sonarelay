<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import ScrobblerSettings from './ScrobblerSettings.vue';
import { supportedLanguages, selectLanguage } from '../i18n';

const { t, locale } = useI18n();
</script>
<template>
 <details class="app-settings">
  <summary>{{ t('settings.title') }}</summary>
  <label class="language-setting" for="language">{{ t('settings.language') }}</label>
  <select id="language" :value="locale" @change="selectLanguage(($event.target as HTMLSelectElement).value)">
   <option v-for="language in supportedLanguages" :key="language" :value="language">{{ t('language.' + language) }}</option>
  </select>
  <ScrobblerSettings />
 </details>
</template>
<style scoped>
.app-settings{margin-top:18px;border-top:1px solid #303b50;padding-top:14px;font-size:13px}
.app-settings[open]{display:flex;flex-direction:column;min-height:52px}
.app-settings summary{flex-shrink:0}
.app-settings[open]::details-content{min-height:0;overflow-y:auto;scrollbar-width:thin;padding:0 6px 4px}
.language-setting{display:block;margin-top:14px;margin-bottom:8px}
</style>
