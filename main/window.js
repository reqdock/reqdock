'use strict';

const path = require('node:path');
const { BrowserWindow, shell, Menu } = require('electron');

const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 900,
    minHeight: 560,
    title: 'ReqDock — 100% Local-First API Client (.reqdock)',
    icon: path.join(RENDERER_DIR, 'android-chrome-512x512.png'),
    backgroundColor: '#0B1120',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // Menu mínimo: mantém Edit (clipboard) e libera Ctrl+W para fechar aba no renderer.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'editMenu' }]));

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      if (target.protocol !== 'file:') {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(RENDERER_DIR, 'index.html'));
  return mainWindow;
}

function safeOpenExternal(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return Promise.resolve();
    }
    return shell.openExternal(parsed.toString());
  } catch {
    return Promise.resolve();
  }
}

module.exports = { createMainWindow, safeOpenExternal };
