'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only expose the desktop bridge to the app's own origin.
const originArg = process.argv.find((a) => a.startsWith('--aea-origin='));
const allowed = !!originArg && location.origin === originArg.slice('--aea-origin='.length);

if (allowed) {
  const pcmListeners = new Set();
  const endedListeners = new Set();

  ipcRenderer.on('aea:pcm', (_e, chunk) => {
    // Copy into a standalone ArrayBuffer of f32le interleaved stereo @ 48 kHz.
    const buf = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
    for (const cb of pcmListeners) cb(buf);
  });
  ipcRenderer.on('aea:audio-ended', (_e, info) => {
    for (const cb of endedListeners) cb(info);
  });

  contextBridge.exposeInMainWorld('aeaDesktop', {
    isDesktop: true,
    version: ipcRenderer.sendSync('aea:version'),
    listSources: () => ipcRenderer.invoke('aea:list-sources'),
    listAudioApps: () => ipcRenderer.invoke('aea:list-audio-apps'),
    select: (sel) => ipcRenderer.invoke('aea:select', sel),
    startProcessAudio: (pid) => ipcRenderer.invoke('aea:audio-start', pid),
    stopProcessAudio: () => ipcRenderer.invoke('aea:audio-stop'),
    // PCM feed: cb(ArrayBuffer of f32le stereo 48 kHz). Returns an unsubscribe function.
    onPcm: (cb) => { pcmListeners.add(cb); return () => pcmListeners.delete(cb); },
    onAudioEnded: (cb) => { endedListeners.add(cb); return () => endedListeners.delete(cb); },
    // cb(version) once an update is downloaded, including when that happened before this page loaded.
    onUpdateReady: (cb) => {
      ipcRenderer.on('aea:update-ready', (_e, version) => cb(version));
      ipcRenderer.invoke('aea:update-version').then((version) => { if (version) cb(version); });
    },
    installUpdate: () => ipcRenderer.invoke('aea:update-install'),
  });
}
