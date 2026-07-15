'use strict';

/**
 * LUNA — Electron Preload
 * Exposes a minimal, safe API to the renderer process via contextBridge.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('luna', {
  /** Window controls — used by custom title bar in the React UI */
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close:    () => ipcRenderer.send('window-close'),

  /** True when running inside Electron */
  isElectron: true,
});
