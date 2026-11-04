#!/usr/bin/env bash
# ╔══════════════════════════════════════════════════════════════════════════════╗
# ║                    LUNA AI Assistant — Installer v4.0                       ║
# ║                    Linux (Ubuntu / Debian / Arch / Fedora)                  ║
# ╠══════════════════════════════════════════════════════════════════════════════╣
# ║  What this script does:                                                     ║
# ║    1.  Checks system dependencies (Python, Node, npm, audio libs)           ║
# ║    2.  Installs missing system packages                                     ║
# ║    3.  Creates install directory & copies project files                     ║
# ║    4.  Creates Python venv & installs Python deps                           ║
# ║    5.  Installs Node / Electron deps & builds the React frontend (Vite)     ║
# ║    6.  Packages the app with electron-builder → AppImage/unpacked           ║
# ║    7.  Prompts for OpenRouter API key → writes .env                         ║
# ║    8.  Creates systemd user service for the Python backend                  ║
# ║    9.  Creates ~/.local/share/applications/luna.desktop (app menu)          ║
# ║    10. Creates ~/Desktop/luna.desktop shortcut                              ║
# ║    11. Creates `luna` CLI command in ~/.local/bin                           ║
# ╚══════════════════════════════════════════════════════════════════════════════╝

set -euo pipefail

# ── Colours ───────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

ok()   { echo -e "${GREEN}  ✓ ${1}${RESET}"; }
info() { echo -e "${CYAN}  → ${1}${RESET}"; }
warn() { echo -e "${YELLOW}  ⚠ ${1}${RESET}"; }
err()  { echo -e "${RED}  ✗ ${1}${RESET}"; exit 1; }
step() { echo -e "\n${BOLD}${CYAN}══ ${1} ══${RESET}"; }

# ── Paths ─────────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$HOME/.luna"
VENV_DIR="$INSTALL_DIR/venv"
SERVICE_DIR="$HOME/.config/systemd/user"
APP_DESKTOP_DIR="$HOME/.local/share/applications"
BIN_DIR="$HOME/.local/bin"
ENV_FILE="$INSTALL_DIR/.env"
ICON_SRC="$SCRIPT_DIR/luna icon logo.png"
ICON_DEST="$HOME/.local/share/icons/luna.png"
DESKTOP_DIR="${XDG_DESKTOP_DIR:-$HOME/Desktop}"

# electron-builder output directory (set in package.json build.directories.output)
ELECTRON_OUT="$SCRIPT_DIR/dist-electron"

# ─────────────────────────────────────────────────────────────────────────────
# BANNER
# ─────────────────────────────────────────────────────────────────────────────
echo -e "
${CYAN}${BOLD}
  ██╗     ██╗   ██╗███╗   ██╗ █████╗
  ██║     ██║   ██║████╗  ██║██╔══██╗
  ██║     ██║   ██║██╔██╗ ██║███████║
  ██║     ██║   ██║██║╚██╗██║██╔══██║
  ███████╗╚██████╔╝██║ ╚████║██║  ██║
  ╚══════╝ ╚═════╝ ╚═╝  ╚═══╝╚═╝  ╚═╝
  AI Desktop Assistant — Installer v4.0
${RESET}"
echo -e "${BOLD}  Installing Luna into: ${CYAN}$INSTALL_DIR${RESET}\n"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 1 — DETECT PACKAGE MANAGER
# ─────────────────────────────────────────────────────────────────────────────
step "Step 1 — Detecting system"

PKG_MGR=""
if   command -v apt-get &>/dev/null; then PKG_MGR="apt";    ok "Detected Debian/Ubuntu (apt)"
elif command -v pacman  &>/dev/null; then PKG_MGR="pacman"; ok "Detected Arch Linux (pacman)"
elif command -v dnf     &>/dev/null; then PKG_MGR="dnf";    ok "Detected Fedora/RHEL (dnf)"
else warn "Unknown distro — skipping system package install."
fi

# ─────────────────────────────────────────────────────────────────────────────
# STEP 2 — SYSTEM DEPENDENCIES
# ─────────────────────────────────────────────────────────────────────────────
step "Step 2 — System dependencies"

install_pkg() {
    local pkg="$1" check_cmd="${2:-}"
    if [ -n "$check_cmd" ] && command -v "$check_cmd" &>/dev/null; then
        ok "$pkg already installed"; return
    fi
    info "Installing $pkg…"
    case "$PKG_MGR" in
        apt)    sudo apt-get install -y "$pkg" 2>&1 | tail -2 ;;
        pacman) sudo pacman -S --noconfirm "$pkg" 2>&1 | tail -2 ;;
        dnf)    sudo dnf install -y "$pkg" 2>&1 | tail -2 ;;
        *)      warn "Cannot auto-install $pkg — please install manually" ;;
    esac
    ok "$pkg installed"
}

# Python 3.10+
command -v python3 &>/dev/null || err "Python 3 is required."
PYTHON_VER=$(python3 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")
python3 -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" \
    || err "Python 3.10+ required. You have $PYTHON_VER."
ok "Python $PYTHON_VER"

# Node 18+
command -v node &>/dev/null || err "Node.js 18+ is required. Install from https://nodejs.org"
NODE_MAJOR=$(node -e "process.stdout.write(String(process.versions.node.split('.')[0]))")
[ "$NODE_MAJOR" -ge 18 ] || err "Node 18+ required. You have $(node --version)."
ok "Node $(node --version)"

command -v npm &>/dev/null || err "npm is required."
ok "npm $(npm --version)"

# Electron needs these native libs on Linux
case "$PKG_MGR" in
    apt)
        for pkg in portaudio19-dev espeak-ng tesseract-ocr python3-venv python3-dev \
                   brightnessctl alsa-utils pulseaudio-utils libgtk-3-0 libnotify4 libnss3 \
                   libxss1 libxtst6 xdg-utils curl \
                   libatspi2.0-0 libuuid1 libsecret-1-0; do
            dpkg -l "$pkg" 2>/dev/null | grep -q "^ii" || install_pkg "$pkg"
        done ;;
    pacman)
        for pkg in portaudio espeak-ng tesseract brightnessctl alsa-utils libpulse gtk3 nss \
                   libxss libxtst xdg-utils curl libsecret; do
            pacman -Q "$pkg" &>/dev/null || install_pkg "$pkg"
        done ;;
    dnf)
        for pkg in portaudio-devel espeak-ng tesseract brightnessctl alsa-utils \
                   pulseaudio-utils gtk3 nss libXScrnSaver libXtst xdg-utils curl libsecret; do
            rpm -q "$pkg" &>/dev/null || install_pkg "$pkg"
        done ;;
esac
ok "System dependencies ready"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 3 — CREATE INSTALL DIRECTORY & COPY BACKEND FILES
# ─────────────────────────────────────────────────────────────────────────────
step "Step 3 — Setting up install directory"

mkdir -p "$INSTALL_DIR"

# Backend
cp "$SCRIPT_DIR/luna_backend.py" "$INSTALL_DIR/"
[ -f "$SCRIPT_DIR/list_models.py" ] && cp "$SCRIPT_DIR/list_models.py" "$INSTALL_DIR/"

# Also update the packed Electron resources so the running app sees the latest backend
PACKED_RES="$SCRIPT_DIR/dist-electron/linux-unpacked/resources"
if [ -d "$PACKED_RES" ]; then
    cp "$SCRIPT_DIR/luna_backend.py" "$PACKED_RES/luna_backend.py"
    ok "Backend copied to Electron resources"
fi

# Icon
if [ -f "$ICON_SRC" ]; then
    mkdir -p "$(dirname "$ICON_DEST")"
    cp "$ICON_SRC" "$ICON_DEST"
    ok "Icon copied → $ICON_DEST"
else
    warn "Icon not found at '$ICON_SRC' — will use a generic icon"
    ICON_DEST="utilities-terminal"
fi

ok "Files copied"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 4 — PYTHON VIRTUAL ENVIRONMENT
# ─────────────────────────────────────────────────────────────────────────────
step "Step 4 — Python virtual environment"

if [ ! -d "$VENV_DIR" ]; then
    info "Creating venv at $VENV_DIR…"
    python3 -m venv "$VENV_DIR"
    ok "Virtual environment created"
else
    ok "Virtual environment already exists — reusing"
fi

VENV_PIP="$VENV_DIR/bin/pip"
VENV_PYTHON="$VENV_DIR/bin/python"

info "Upgrading pip…"
"$VENV_PIP" install --upgrade pip --quiet

info "Installing Python dependencies…"
"$VENV_PIP" install \
    "httpx>=0.27.0" \
    "python-dotenv>=1.0.0" \
    "fastapi>=0.100.0" \
    "uvicorn[standard]>=0.23.0" \
    "websockets>=11.0" \
    "pyaudio>=0.2.14" \
    "vosk>=0.3.45" \
    "python-docx>=1.1.0" \
    "pytesseract>=0.3.10" \
    "Pillow>=10.0.0" \
    "pyautogui>=0.9.54" \
    --quiet
ok "Python dependencies installed"

VOSK_MODEL_DIR="$INSTALL_DIR/vosk-model"
if [ ! -f "$VOSK_MODEL_DIR/am/final.mdl" ]; then
    step "Installing local speech model"
    MODEL_ARCHIVE="$INSTALL_DIR/vosk-model-small-en-us-0.15.zip"
    info "Downloading the Vosk small English speech model…"
    curl --fail --location --retry 2 \
        "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip" \
        --output "$MODEL_ARCHIVE"
    "$VENV_PYTHON" - "$MODEL_ARCHIVE" "$INSTALL_DIR" <<'PYEOF'
from pathlib import Path
import sys
import zipfile

archive_path = Path(sys.argv[1])
destination = Path(sys.argv[2]).resolve()
with zipfile.ZipFile(archive_path) as archive:
    for member in archive.infolist():
        target = (destination / member.filename).resolve()
        if not target.is_relative_to(destination):
            raise ValueError(f"Unsafe path in speech model archive: {member.filename}")
    archive.extractall(destination)
PYEOF
    mv "$INSTALL_DIR/vosk-model-small-en-us-0.15" "$VOSK_MODEL_DIR"
    rm -f "$MODEL_ARCHIVE"
    ok "Local speech model installed → $VOSK_MODEL_DIR"
else
    ok "Local speech model already installed"
fi

# ─────────────────────────────────────────────────────────────────────────────
# STEP 5 — NODE DEPS + VITE BUILD
# ─────────────────────────────────────────────────────────────────────────────
step "Step 5 — Node dependencies & React build"

# Ensure public/ assets exist so Vite can embed them
mkdir -p "$SCRIPT_DIR/public"
[ -f "$SCRIPT_DIR/centrer logo orb.png" ] && \
    cp "$SCRIPT_DIR/centrer logo orb.png" "$SCRIPT_DIR/public/orb-center.png"
[ -f "$SCRIPT_DIR/luna icon logo.png" ] && \
    cp "$SCRIPT_DIR/luna icon logo.png"  "$SCRIPT_DIR/public/luna-logo.png"

# Ensure src/ entry files exist (created during development, needed for Vite)
mkdir -p "$SCRIPT_DIR/src"
if [ ! -f "$SCRIPT_DIR/src/index.css" ]; then
    cat > "$SCRIPT_DIR/src/index.css" << 'CSSEOF'
@tailwind base;
@tailwind components;
@tailwind utilities;
CSSEOF
    ok "Created src/index.css"
fi

if [ ! -f "$SCRIPT_DIR/src/main.jsx" ]; then
    cat > "$SCRIPT_DIR/src/main.jsx" << 'JSXEOF'
import "./index.css";
import React from "react";
import ReactDOM from "react-dom/client";
import LunaInterface from "../LunaInterface.jsx";

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <LunaInterface />
  </React.StrictMode>
);
JSXEOF
    ok "Created src/main.jsx"
fi

info "Installing Node dependencies (including Electron)…"
npm install --prefix "$SCRIPT_DIR" 2>&1 | tail -5

info "Building React frontend with Vite…"
npm run build --prefix "$SCRIPT_DIR" 2>&1 | tail -8
ok "React build complete → $SCRIPT_DIR/dist"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 6 — ELECTRON BUILD  (AppImage + optional .deb)
# ─────────────────────────────────────────────────────────────────────────────
step "Step 6 — Packaging with electron-builder"

info "Running electron-builder (this takes a minute)…"
# --linux appimage produces a single portable file — no root needed
npm run electron:build --prefix "$SCRIPT_DIR" 2>&1 | grep -E "target|✓|error|Error|AppImage|deb" || true

# Locate the produced AppImage
APPIMAGE=$(find "$ELECTRON_OUT" -maxdepth 2 -name "*.AppImage" | head -1)

if [ -z "$APPIMAGE" ]; then
    warn "AppImage not found in $ELECTRON_OUT — falling back to unpacked Electron."
    # electron-builder --dir produces an unpacked dir instead
    npm exec --prefix "$SCRIPT_DIR" -- electron-builder build --linux --dir 2>&1 | tail -5
    ELECTRON_BIN=$(find "$ELECTRON_OUT" -maxdepth 3 -name "luna" -o -name "LUNA" 2>/dev/null | head -1)
    [ -z "$ELECTRON_BIN" ] && err "Could not find built Electron binary. Check the build output above."
    LAUNCH_CMD="$ELECTRON_BIN"
else
    ok "AppImage built → $APPIMAGE"
    chmod +x "$APPIMAGE"
    LAUNCH_CMD="$APPIMAGE"
fi

# Copy the final binary to ~/.luna so it stays put if the source dir moves
cp "$LAUNCH_CMD" "$INSTALL_DIR/luna-app"
chmod +x "$INSTALL_DIR/luna-app"
LAUNCH_CMD="$INSTALL_DIR/luna-app"
ok "Electron binary installed → $LAUNCH_CMD"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 7 — API KEY SETUP
# ─────────────────────────────────────────────────────────────────────────────
step "Step 7 — OpenRouter API key"

EXISTING_KEY=""
EXISTING_MODEL=""
if [ -f "$ENV_FILE" ]; then
    EXISTING_KEY=$(grep -E '^OPENROUTER_API_KEY=' "$ENV_FILE" \
        | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs 2>/dev/null || true)
    EXISTING_MODEL=$(grep -E '^OPENROUTER_MODEL=' "$ENV_FILE" \
        | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs 2>/dev/null || true)
fi
if [ -z "$EXISTING_KEY" ] && [ -f "$SCRIPT_DIR/.env" ]; then
    EXISTING_KEY=$(grep -E '^OPENROUTER_API_KEY=' "$SCRIPT_DIR/.env" \
        | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs 2>/dev/null || true)
    EXISTING_MODEL=$(grep -E '^OPENROUTER_MODEL=' "$SCRIPT_DIR/.env" \
        | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs 2>/dev/null || true)
fi
DEFAULT_MODEL="${EXISTING_MODEL:-openrouter/free}"

if [ "${#EXISTING_KEY}" -gt 20 ]; then
    info "OpenRouter API key found — reusing."
    OPENROUTER_KEY="$EXISTING_KEY"
    ok "API key loaded"
else
    echo ""
    echo -e "  ${BOLD}Create an OpenRouter API key at:${RESET}"
    echo -e "  ${CYAN}  https://openrouter.ai/keys${RESET}"
    echo ""
    read -rsp "  Paste your OpenRouter API key: " OPENROUTER_KEY
    echo ""
    if [ "${#OPENROUTER_KEY}" -lt 10 ]; then
        warn "No valid key entered. Edit $ENV_FILE later."
        OPENROUTER_KEY="your-openrouter-api-key-here"
    fi
fi

cat > "$ENV_FILE" << ENVEOF
# ── LUNA Environment Config ───────────────────────────────────────────────────
OPENROUTER_API_KEY=${OPENROUTER_KEY}
OPENROUTER_MODEL=${DEFAULT_MODEL}
VOSK_MODEL_PATH=${VOSK_MODEL_DIR}
ENVEOF
chmod 600 "$ENV_FILE"
ok "API key saved → $ENV_FILE"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 8 — SYSTEMD USER SERVICE  (Python backend only)
# The Electron app itself starts the backend via spawn; systemd is a fallback
# for headless / auto-start scenarios.
# ─────────────────────────────────────────────────────────────────────────────
step "Step 8 — Systemd backend service"

mkdir -p "$SERVICE_DIR"
cat > "$SERVICE_DIR/luna-backend.service" << SVCEOF
[Unit]
Description=LUNA AI Assistant — Python Backend
After=network.target sound.target graphical-session.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
ExecStart=${VENV_DIR}/bin/python ${INSTALL_DIR}/luna_backend.py
Restart=on-failure
RestartSec=5
Environment=DISPLAY=:0
Environment=PULSE_SERVER=unix:/run/user/%i/pulse/native
EnvironmentFile=${ENV_FILE}
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
SVCEOF

if command -v systemctl &>/dev/null; then
    systemctl --user daemon-reload
    systemctl --user enable luna-backend.service 2>/dev/null || true
    ok "Systemd service enabled (luna-backend.service)"
else
    warn "systemctl not found — skipping service setup"
fi

# ─────────────────────────────────────────────────────────────────────────────
# Helper — write a .desktop file
# write_desktop <path> <exec>
# ─────────────────────────────────────────────────────────────────────────────
write_desktop() {
    local DEST="$1" EXEC_CMD="$2"
    cat > "$DEST" << DESKEOF
[Desktop Entry]
Version=1.0
Type=Application
Name=LUNA AI Assistant
GenericName=AI Voice Assistant
Comment=AI desktop assistant powered by OpenRouter with local speech
Icon=${ICON_DEST}
Exec=${EXEC_CMD} --no-sandbox --disable-gpu-vsync --disable-features=VaapiVideoDecoder
Terminal=false
Categories=Utility;Accessibility;
Keywords=AI;assistant;voice;luna;openrouter;
StartupNotify=true
DESKEOF
    chmod +x "$DEST"
}

# ─────────────────────────────────────────────────────────────────────────────
# STEP 9 — APP MENU ENTRY
# ─────────────────────────────────────────────────────────────────────────────
step "Step 9 — App menu entry"

mkdir -p "$APP_DESKTOP_DIR"
write_desktop "$APP_DESKTOP_DIR/luna.desktop" "$LAUNCH_CMD"
update-desktop-database "$APP_DESKTOP_DIR" 2>/dev/null || true
ok "App menu entry → $APP_DESKTOP_DIR/luna.desktop"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 10 — DESKTOP SHORTCUT
# ─────────────────────────────────────────────────────────────────────────────
step "Step 10 — Desktop shortcut"

mkdir -p "$DESKTOP_DIR"
write_desktop "$DESKTOP_DIR/luna.desktop" "$LAUNCH_CMD"

# Trust the launcher so GNOME / Nautilus doesn't block it
if command -v gio &>/dev/null; then
    gio set "$DESKTOP_DIR/luna.desktop" metadata::trusted true 2>/dev/null || true
fi

ok "Desktop shortcut → $DESKTOP_DIR/luna.desktop"

# ─────────────────────────────────────────────────────────────────────────────
# STEP 11 — CLI COMMAND  `luna`
# ─────────────────────────────────────────────────────────────────────────────
step "Step 11 — CLI command"

mkdir -p "$BIN_DIR"

cat > "$BIN_DIR/luna" << CLIEOF
#!/usr/bin/env bash
# LUNA AI Assistant — CLI launcher
set -euo pipefail

INSTALL_DIR="${INSTALL_DIR}"
VENV_PYTHON="${VENV_DIR}/bin/python"
ENV_FILE="${ENV_FILE}"
LUNA_APP="${INSTALL_DIR}/luna-app"
LOG_FILE="\$INSTALL_DIR/luna.log"

start() {
    echo "🌙 Starting LUNA…"

    # The Electron binary manages the backend internally.
    # Only start the backend separately if the Electron binary is absent.
    if [ ! -f "\$LUNA_APP" ]; then
        if ! pgrep -f "luna_backend.py" &>/dev/null 2>&1; then
            echo "  → Starting backend (standalone mode)…"
            nohup "\$VENV_PYTHON" "\$INSTALL_DIR/luna_backend.py" \
                >> "\$LOG_FILE" 2>&1 &
            echo \$! > "\$INSTALL_DIR/luna.pid"
            sleep 2
        fi
    fi

    if [ -f "\$LUNA_APP" ]; then
        echo "  → Launching Electron window…"
        nohup "\$LUNA_APP" --no-sandbox --disable-gpu-vsync --disable-features=VaapiVideoDecoder >> "\$LOG_FILE" 2>&1 &
        echo "  ✓ LUNA window opened"
    else
        echo "  ✗ Electron binary not found at \$LUNA_APP"
        echo "    Re-run install.sh to rebuild."
        exit 1
    fi
}

stop() {
    echo "🌙 Stopping LUNA…"
    pkill -f "luna-app"       2>/dev/null || true
    pkill -f "luna_backend.py" 2>/dev/null || true
    [ -f "\$INSTALL_DIR/luna.pid" ] && rm -f "\$INSTALL_DIR/luna.pid"
    if systemctl --user is-active luna-backend.service &>/dev/null 2>&1; then
        systemctl --user stop luna-backend.service
    fi
    echo "  ✓ Stopped"
}

status() {
    echo "🌙 LUNA Status"
    pgrep -f "luna-app"        &>/dev/null && echo "  UI:      ✓ running" || echo "  UI:      ✗ stopped"
    pgrep -f "luna_backend.py" &>/dev/null && echo "  Backend: ✓ running" || echo "  Backend: ✗ stopped"
}

logs() {
    echo "🌙 LUNA Logs (Ctrl+C to exit)"
    if systemctl --user is-active luna-backend.service &>/dev/null 2>&1; then
        journalctl --user -u luna-backend.service -f
    else
        tail -f "\$LOG_FILE"
    fi
}

case "\${1:-start}" in
    start)   start  ;;
    stop)    stop   ;;
    restart) stop; sleep 1; start ;;
    status)  status ;;
    logs)    logs   ;;
    *)
        echo "Usage: luna {start|stop|restart|status|logs}"
        exit 1 ;;
esac
CLIEOF

chmod +x "$BIN_DIR/luna"
ok "CLI command → $BIN_DIR/luna"

# Ensure ~/.local/bin is in PATH
if [[ ":${PATH}:" != *":$HOME/.local/bin:"* ]]; then
    for RCFILE in "$HOME/.bashrc" "$HOME/.zshrc"; do
        if [ -f "$RCFILE" ] && ! grep -q 'local/bin' "$RCFILE"; then
            echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$RCFILE"
            ok "PATH updated in $RCFILE"
            break
        fi
    done
    info "Restart your terminal (or: source ~/.bashrc) so 'luna' works."
fi

# ─────────────────────────────────────────────────────────────────────────────
# DONE
# ─────────────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}${BOLD}╔════════════════════════════════════════════════════╗"
echo -e "║   🌙  LUNA v4.0 installed successfully!            ║"
echo -e "╚════════════════════════════════════════════════════╝${RESET}"
echo ""
echo -e "  ${BOLD}Launch options:${RESET}"
echo -e "    ${CYAN}Double-click ~/Desktop/luna.desktop${RESET}  — native window"
echo -e "    ${CYAN}luna${RESET}                                 — from terminal"
echo -e "    ${CYAN}luna stop${RESET}   /  ${CYAN}luna status${RESET}  /  ${CYAN}luna logs${RESET}"
echo ""
echo -e "  ${BOLD}Edit API key:${RESET}"
echo -e "    ${CYAN}nano $ENV_FILE${RESET}"
echo ""
