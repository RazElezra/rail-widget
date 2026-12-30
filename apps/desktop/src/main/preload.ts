import { contextBridge, ipcRenderer } from 'electron';
import type { RailBackend, WidgetState } from '../shared';

const bridge: RailBackend = {
  onState: (cb) => ipcRenderer.on('state', (_e, s: WidgetState) => cb(s)),
  requestState: () => ipcRenderer.send('request-state'),
  stations: () => ipcRenderer.invoke('stations'),
  search: (from, to) => ipcRenderer.invoke('search', from, to),
  selectTrip: (trip) => ipcRenderer.invoke('select-trip', trip),
  clearTrip: () => ipcRenderer.invoke('clear-trip'),
  prefs: () => ipcRenderer.invoke('prefs'),
  saveLastRoute: (route) => ipcRenderer.invoke('save-last-route', route),
  toggleFavorite: (route) => ipcRenderer.invoke('toggle-favorite', route),
  setLang: (lang) => ipcRenderer.invoke('set-lang', lang),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  setDark: (dark) => ipcRenderer.invoke('set-dark', dark),
  setAlarm: (minutes) => ipcRenderer.invoke('set-alarm', minutes),
  setAlarmSound: (sound) => ipcRenderer.invoke('set-alarm-sound', sound),
  setAlarmVolume: (volume) => ipcRenderer.invoke('set-alarm-volume', volume),
  testAlarm: () => ipcRenderer.invoke('test-alarm'),
  stopAlarm: () => ipcRenderer.invoke('stop-alarm'),
  setMini: (mini) => ipcRenderer.invoke('set-mini', mini),
  dragWindow: (phase, dx, dy) => ipcRenderer.send('drag-window', phase, dx, dy),
  hide: () => ipcRenderer.send('hide'),
  quit: () => ipcRenderer.send('quit'),
  resize: (height) => ipcRenderer.send('resize', height),
};

contextBridge.exposeInMainWorld('rail', bridge);
