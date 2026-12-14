import { contextBridge, ipcRenderer } from 'electron';
import type { BridgeApi, DiscoveryState, LiveState, MusicMetadataSnapshot, AppUpdateState, ScrobblerState } from '../shared/types';
const api: BridgeApi = {
  windowsVolume:value=>ipcRenderer.invoke('windows:volume',value),
  receiverVolume:(id,value)=>ipcRenderer.invoke('receiver:volume',id,value),
  getUpdateState:()=>ipcRenderer.invoke('updates:get'),
  checkUpdates:()=>ipcRenderer.invoke('updates:check'),
  installUpdate:()=>ipcRenderer.invoke('updates:install'),
  onUpdateState:callback=>{
    const listener=(_event:Electron.IpcRendererEvent,state:AppUpdateState)=>callback(state);
    ipcRenderer.on('updates:state',listener);return ()=>ipcRenderer.removeListener('updates:state',listener);
  },
  getSystemLanguage:()=>ipcRenderer.invoke('app:system-language'),
  setSelectedService: (site, openWebsite) => ipcRenderer.invoke('scrobbler:service', site, openWebsite),
  scrobblerState: () => ipcRenderer.invoke('scrobbler:get'),
  saveScrobbler: settings => ipcRenderer.invoke('scrobbler:save', settings),
  cancelScrobblerSignIn: () => ipcRenderer.invoke('scrobbler:cancel-sign-in'),
  onScrobblerSignInCode: callback => {
    const listener = (_event: Electron.IpcRendererEvent, code: string) => callback(code);
    ipcRenderer.on('scrobbler:sign-in-code', listener);
    return () => ipcRenderer.removeListener('scrobbler:sign-in-code', listener);
  },
  onScrobblerState: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: ScrobblerState) => callback(state);
    ipcRenderer.on('scrobbler:state', listener);
    return () => ipcRenderer.removeListener('scrobbler:state', listener);
  },
  getMetadata:()=>ipcRenderer.invoke('metadata:get'),
  onMetadata:callback=>{
    const listener=(_event:Electron.IpcRendererEvent,snapshot:MusicMetadataSnapshot)=>callback(snapshot);
    ipcRenderer.on('metadata:state',listener);
    return ()=>ipcRenderer.removeListener('metadata:state',listener);
  },
  liveBegin:id=>ipcRenderer.invoke('live:begin',id),
  liveConnect:id=>ipcRenderer.invoke('live:connect',id),
  liveStop:id=>ipcRenderer.invoke('live:stop',id),
  onLiveState:callback=>{
    const listener=(_event:Electron.IpcRendererEvent,state:LiveState)=>callback(state);
    ipcRenderer.on('live:state',listener);
    return ()=>ipcRenderer.removeListener('live:state',listener);
  },
  getState: () => ipcRenderer.invoke('discovery:state'),
  scan: address => ipcRenderer.invoke('discovery:scan', address),
  onState: callback => {
    const listener = (_event: Electron.IpcRendererEvent, state: DiscoveryState) => callback(state);
    ipcRenderer.on('discovery:changed', listener);
    return () => ipcRenderer.removeListener('discovery:changed', listener);
  },
};
contextBridge.exposeInMainWorld('bridge', api);
