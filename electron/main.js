'use strict';

const { app, BrowserWindow, ipcMain, shell, nativeTheme } = require('electron');
const path   = require('path');
const fs     = require('fs');
const http   = require('http');
const { spawn } = require('child_process');

// ── Swallow EPIPE — desktop-shortcut launches have no terminal pipe ───────────
process.stdout.on('error', e => { if (e.code !== 'EPIPE') throw e; });
process.stderr.on('error', e => { if (e.code !== 'EPIPE') throw e; });
process.on('uncaughtException', e => {
  if (e.code === 'EPIPE') return;
  try {
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'luna-error.log'),
      `${new Date().toISOString()} ${e.stack || e}\n`
    );
  } catch {}
});

// ── Dev vs production ─────────────────────────────────────────────────────────
const isDev = !app.isPackaged;

// ── Paths ─────────────────────────────────────────────────────────────────────
const RES_DIR    = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const BACKEND_PY = path.join(RES_DIR, 'luna_backend.py');
const ENV_FILE   = app.isPackaged
  ? path.join(app.getPath('home'), '.luna', '.env')
  : path.join(RES_DIR, '.env');
const ICON_PATH  = path.join(__dirname, '..', 'public', 'luna-logo.png');
const LOG_FILE   = path.join(app.getPath('userData'), 'luna-backend.log');

// ── Safe logger ───────────────────────────────────────────────────────────────
function log(msg) {
  try { process.stdout.write(`[LUNA] ${msg}\n`); } catch {}
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`); } catch {}
}

// ── Resolve Python interpreter ────────────────────────────────────────────────
function resolvePython() {
  const candidates = [
    path.join(path.dirname(BACKEND_PY), '..', '.luna', 'venv', 'bin', 'python'),
    path.join(process.env.HOME || '', '.luna', 'venv', 'bin', 'python'),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return 'python3';
}

// ── Backend management ────────────────────────────────────────────────────────
let backendProcess = null;

function startBackend() {
  const python = resolvePython();
  log(`Starting backend: ${python} ${BACKEND_PY}`);

  // Use a raw fd so spawn gets an already-open file descriptor, not a stream
  let logFd = null;
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    logFd = fs.openSync(LOG_FILE, 'a');
  } catch { logFd = null; }

  const out = logFd !== null ? logFd : 'ignore';

  const env = { ...process.env };
  if (!env.DISPLAY) env.DISPLAY = ':0';
  const xauth = path.join(process.env.HOME || '', '.Xauthority');
  if (!env.XAUTHORITY && fs.existsSync(xauth)) env.XAUTHORITY = xauth;

  if (fs.existsSync(ENV_FILE)) {
    fs.readFileSync(ENV_FILE, 'utf8')
      .split('\n')
      .filter(l => l && !l.startsWith('#') && l.includes('='))
      .forEach(l => {
        const idx = l.indexOf('=');
        const key = l.slice(0, idx).trim();
        const val = l.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (key) env[key] = val;
      });
  }

  backendProcess = spawn(python, [BACKEND_PY], {
    cwd: path.dirname(BACKEND_PY),
    env,
    stdio: ['ignore', out, out],
  });

  backendProcess.on('error', err => {
    log(`Backend spawn error: ${err.message}`);
    if (logFd !== null) { try { fs.closeSync(logFd); } catch {} }
  });
  backendProcess.on('exit', (code, sig) => {
    log(`Backend exited (code=${code} signal=${sig})`);
    backendProcess = null;
    if (logFd !== null) { try { fs.closeSync(logFd); } catch {} logFd = null; }
  });
}

function stopBackend() {
  if (backendProcess) {
    log('Stopping backend…');
    try { backendProcess.kill('SIGTERM'); } catch {}
    backendProcess = null;
  }
}

// ── Wait for backend health ───────────────────────────────────────────────────
function waitForBackend(url, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      const req = http.get(url, res => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(1000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error('Backend timeout'));
      setTimeout(check, 600);
    };
    check();
  });
}

// ── Create window ─────────────────────────────────────────────────────────────
let mainWindow = null;

async function createWindow() {
  nativeTheme.themeSource = 'dark';

  mainWindow = new BrowserWindow({
    width:     1280,
    height:    800,
    minWidth:  900,
    minHeight: 600,
    frame:           false,
    transparent:     false,
    backgroundColor: '#03030f',
    hasShadow:       true,
    icon:            fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    titleBarStyle:   'hidden',
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration:  false,
      webSecurity:      !isDev,
    },
    show: false,
  });

  mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    await mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    await mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

// ── IPC — window chrome controls ─────────────────────────────────────────────
ipcMain.on('window-minimize', () => mainWindow?.minimize());
ipcMain.on('window-maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize();
  else mainWindow?.maximize();
});
ipcMain.on('window-close', () => mainWindow?.close());

// ── App lifecycle ─────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  const alreadyUp = await new Promise(resolve => {
    const req = http.get('http://127.0.0.1:8000/health', res => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => { req.destroy(); resolve(false); });
  });

  if (alreadyUp) {
    log('Backend already running — skipping spawn.');
  } else {
    startBackend();
    try {
      log('Waiting for backend at http://127.0.0.1:8000/health…');
      await waitForBackend('http://127.0.0.1:8000/health');
      log('Backend ready.');
    } catch {
      log('Backend did not respond in time — opening window anyway.');
    }
  }

  await createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', stopBackend);
