#!/usr/bin/env python3
"""
╔══════════════════════════════════════════════════════════════════╗
║         LUNA — AI Desktop Assistant  v3.0                       ║
║         OpenRouter API  ·  FastAPI  ·  WebSocket                ║
╠══════════════════════════════════════════════════════════════════╣
║  Architecture:                                                   ║
║    Mic → Vosk → OpenRouter chat completions → espeak-ng          ║
║    Assistant state → FastAPI WebSocket → React orb               ║
║                                                                  ║
║  BACKGROUND LAUNCH (Linux):                                      ║
║    nohup .venv/bin/python luna_backend.py &> luna.log &          ║
╚══════════════════════════════════════════════════════════════════╝
"""

import os, sys, asyncio, json, logging, subprocess, shutil, shlex, re
import platform, time
import tempfile
from zipfile import BadZipFile
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Set

import httpx
from dotenv import load_dotenv
load_dotenv(Path(__file__).parent / ".env")

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
import uvicorn

# ─────────────────────────────────────────────────────────────────────────────
# LOGGING
# ─────────────────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler(Path(__file__).parent / "luna.log", encoding="utf-8"),
    ],
)
log = logging.getLogger("LUNA")

# ─────────────────────────────────────────────────────────────────────────────
# CONFIG
# ─────────────────────────────────────────────────────────────────────────────
OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "")
OPENROUTER_MODEL = os.getenv("OPENROUTER_MODEL", "openrouter/free")
OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
LUNA_OFFLINE_MODE = os.getenv("LUNA_OFFLINE_MODE", "false").casefold() in {
    "1", "true", "yes", "on"
}
LUNA_TTS_VOICE = os.getenv("LUNA_TTS_VOICE", "en-us+f3")
HOST = "127.0.0.1"
PORT = 8000
OS_NAME = platform.system()
VOSK_MODEL_PATH = Path(
    os.getenv("VOSK_MODEL_PATH", str(Path.home() / ".luna" / "vosk-model"))
).expanduser()

# Vosk expects 16kHz 16-bit PCM input.
MIC_RATE = 16000
MIC_CHANNELS = 1
MIC_CHUNK = 4000

# ─────────────────────────────────────────────────────────────────────────────
# PYAUDIO
# ─────────────────────────────────────────────────────────────────────────────
try:
    import pyaudio
    _PA = pyaudio.PyAudio()
    _AUDIO_OK = True
    log.info("PyAudio: available")
except Exception as e:
    _AUDIO_OK = False
    _PA = None
    log.warning("PyAudio unavailable (%s) — audio I/O disabled", e)

try:
    from vosk import KaldiRecognizer, Model, SetLogLevel
    SetLogLevel(-1)
    _VOSK_OK = True
except ImportError as e:
    _VOSK_OK = False
    log.warning("Vosk unavailable (%s) — local speech recognition disabled", e)

# ─────────────────────────────────────────────────────────────────────────────
# OPTIONAL: pyautogui + OCR
# ─────────────────────────────────────────────────────────────────────────────
try:
    import pyautogui
    pyautogui.FAILSAFE = False
    _PYAUTOGUI_OK = True
except Exception as e:
    _PYAUTOGUI_OK = False
    log.warning("pyautogui unavailable (%s)", e)

try:
    import pytesseract
    from PIL import Image
    _OCR_OK = True
except Exception:
    _OCR_OK = False

# ─────────────────────────────────────────────────────────────────────────────
# WEBSOCKET BROADCASTER  (orb state → React frontend)
# ─────────────────────────────────────────────────────────────────────────────
_ws_clients: Set[WebSocket] = set()
_ws_lock    = asyncio.Lock()
_loop: asyncio.AbstractEventLoop = None


def _broadcast_sync(payload: dict):
    if _loop and _ws_clients:
        asyncio.run_coroutine_threadsafe(_broadcast(payload), _loop)


async def _broadcast(payload: dict):
    msg  = json.dumps(payload)
    dead = set()
    async with _ws_lock:
        for ws in _ws_clients:
            try:
                await ws.send_text(msg)
            except Exception:
                dead.add(ws)
        _ws_clients.difference_update(dead)


def push_status(status: str, text: str = ""):
    """Push orb state to all connected frontend clients."""
    _broadcast_sync({"status": status, "text": text})

# ─────────────────────────────────────────────────────────────────────────────
# OS AUTOMATION  (called by OpenRouter tool-calling)
# ─────────────────────────────────────────────────────────────────────────────

def open_browser(url: str = "https://www.google.com") -> str:
    try:
        import webbrowser
        if not url.startswith(("http://", "https://")):
            url = "https://" + url
        webbrowser.open(url)
        log.info("Browser: %s", url)
        return f"Opened browser to {url}"
    except Exception as e:
        return f"Failed: {e}"


def open_file_or_app(path: str) -> str:
    try:
        p = resolve_user_path(path)
        if not p.exists():
            return f"Could not find '{path}' in your home folders"
        if OS_NAME == "Windows":
            os.startfile(str(p))
        elif OS_NAME == "Darwin":
            subprocess.Popen(["open", str(p)])
        else:
            subprocess.Popen(["xdg-open", str(p)])
        return f"Opened {p}"
    except Exception as e:
        return f"Failed: {e}"


def resolve_user_path(path: str) -> Path:
    """Resolve a supplied path or find its name in common user folders."""
    candidate = Path(path.strip().strip("\"'")).expanduser()
    if not candidate.is_absolute():
        candidate = Path.home() / candidate
    if candidate.exists():
        return candidate.resolve()

    name = Path(path.strip().strip("\"'")).name.casefold()
    if not name:
        return candidate
    search_roots = [
        Path.home() / folder
        for folder in ("Documents", "Desktop", "Downloads", "Pictures", "Music", "Videos")
    ]
    for root in search_roots:
        if not root.is_dir():
            continue
        for visited, (directory, subdirs, filenames) in enumerate(os.walk(root)):
            if visited >= 500:
                break
            subdirs[:] = [d for d in subdirs if not d.startswith(".")]
            if len(Path(directory).relative_to(root).parts) >= 4:
                subdirs.clear()
            entries = filenames + subdirs
            match = next(
                (
                    entry for entry in entries
                    if entry.casefold() == name or Path(entry).stem.casefold() == name
                ),
                None,
            )
            if match:
                return (Path(directory) / match).resolve()
    return candidate


def create_document(name: str, content: str) -> str:
    """Create and open a new Word document in the user's Documents folder."""
    safe_name = re.sub(r"[^\w .()-]", "", Path(name).stem, flags=re.UNICODE).strip(" .")
    if not safe_name:
        return "Please provide a document name using letters or numbers"
    if not content.strip():
        return "Please provide some text to put in the document"
    if len(content) > 20_000:
        return "The document text is too long; the limit is 20,000 characters"
    try:
        from docx import Document
    except ImportError:
        return "Word document support is unavailable; install the python-docx package"

    documents_dir = Path.home() / "Documents"
    try:
        documents_dir.mkdir(parents=True, exist_ok=True)
        destination = documents_dir / f"{safe_name}.docx"
        if destination.exists():
            return f"A document named '{destination.name}' already exists; choose another name"
        document = Document()
        document.add_heading(safe_name, level=1)
        for paragraph in content.splitlines():
            document.add_paragraph(paragraph)
        document.save(destination)
        open_result = open_file_or_app(str(destination))
        if open_result.startswith("Failed:"):
            return f"Created {destination}, but could not open it: {open_result}"
        return f"Created and opened {destination.name}"
    except OSError as e:
        return f"Could not create the document: {e}"


def write_document(path: str, content: str) -> str:
    """Append text to an existing Word document inside the user's Documents folder."""
    if not content.strip():
        return "Please provide text to add to the document"
    if len(content) > 20_000:
        return "The text is too long; the limit is 20,000 characters"
    documents_dir = (Path.home() / "Documents").resolve()
    temporary_path = None
    try:
        target = resolve_user_path(path).resolve(strict=True)
        try:
            target.relative_to(documents_dir)
        except ValueError:
            return "Documents outside your Documents folder cannot be edited"
        if not target.is_file() or target.suffix.casefold() != ".docx":
            return "Only existing .docx documents in your Documents folder can be edited"
        if target.stat().st_size > 25_000_000:
            return "The document is larger than the 25 MB edit limit"
        from docx import Document

        document = Document(target)
        for paragraph in content.splitlines():
            document.add_paragraph(paragraph)
        with tempfile.NamedTemporaryFile(
            suffix=".docx", prefix=".luna-", dir=target.parent, delete=False
        ) as temporary_file:
            temporary_path = Path(temporary_file.name)
        document.save(temporary_path)
        os.replace(temporary_path, target)
        temporary_path = None
        return f"Added text to {target.name}"
    except FileNotFoundError:
        return f"Could not find the document '{path}' in your Documents folder"
    except ImportError:
        return "Word document support is unavailable; install the python-docx package"
    except (BadZipFile, OSError, ValueError) as e:
        return f"Could not update the document: {e}"
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def adjust_screen_brightness(action: str, percentage: int = 0) -> str:
    """Adjust display backlight without requiring shell execution or sudo."""
    brightnessctl = shutil.which("brightnessctl")
    if brightnessctl:
        if action == "up":
            args = [brightnessctl, "set", "10%+"]
        elif action == "down":
            args = [brightnessctl, "set", "10%-"]
        elif action == "set" and 0 <= percentage <= 100:
            args = [brightnessctl, "set", f"{percentage}%"]
        else:
            return "Brightness must be set between 0 and 100 percent"
    else:
        xbacklight = shutil.which("xbacklight")
        if not xbacklight:
            return "Screen brightness control is unavailable; install brightnessctl or xbacklight"
        if action == "up":
            args = [xbacklight, "-inc", "10"]
        elif action == "down":
            args = [xbacklight, "-dec", "10"]
        elif action == "set" and 0 <= percentage <= 100:
            args = [xbacklight, "-set", str(percentage)]
        else:
            return "Brightness must be set between 0 and 100 percent"
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=5, check=False)
        if result.returncode:
            return f"Could not adjust brightness: {(result.stderr or result.stdout).strip()}"
        return (
            f"Screen brightness set to {percentage} percent"
            if action == "set"
            else f"Screen brightness turned {action}"
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"Could not adjust brightness: {e}"


def take_screenshot() -> str:
    if not _PYAUTOGUI_OK:
        return "Screenshot unavailable — pyautogui not loaded"
    try:
        dest = Path.home() / f"luna_screenshot_{int(time.time())}.png"
        pyautogui.screenshot(str(dest))
        return f"Screenshot saved as {dest.name}"
    except Exception as e:
        return f"Failed: {e}"


def read_screen() -> str:
    """OCR the current display and return text."""
    if not _OCR_OK:
        return "OCR unavailable"
    try:
        screenshot_path = Path("/tmp/luna_screen.png")
        captured = False
        if shutil.which("scrot") and os.environ.get("DISPLAY"):
            r = subprocess.run(["scrot", str(screenshot_path)], capture_output=True, timeout=5)
            captured = r.returncode == 0
        if not captured and shutil.which("gnome-screenshot"):
            r = subprocess.run(["gnome-screenshot", "-f", str(screenshot_path)], capture_output=True, timeout=5)
            captured = r.returncode == 0
        if not captured and _PYAUTOGUI_OK:
            pyautogui.screenshot(str(screenshot_path))
            captured = True
        if not captured:
            return "Could not capture screen"
        img  = Image.open(screenshot_path)
        text = pytesseract.image_to_string(img, lang="eng").strip()
        screenshot_path.unlink(missing_ok=True)
        return text[:600] if text else "No readable text found on screen"
    except Exception as e:
        return f"Screen read failed: {e}"


def control_volume(action: str) -> str:
    pactl = shutil.which("pactl")
    amixer = shutil.which("amixer")
    if pactl:
        if action == "up":
            args = [pactl, "set-sink-volume", "@DEFAULT_SINK@", "+5%"]
        elif action == "down":
            args = [pactl, "set-sink-volume", "@DEFAULT_SINK@", "-5%"]
        elif action == "mute":
            args = [pactl, "set-sink-mute", "@DEFAULT_SINK@", "toggle"]
        else:
            return "Unknown volume action"
    elif amixer:
        if action == "up":
            args = [amixer, "sset", "Master", "5%+"]
        elif action == "down":
            args = [amixer, "sset", "Master", "5%-"]
        elif action == "mute":
            args = [amixer, "sset", "Master", "toggle"]
        else:
            return "Unknown volume action"
    else:
        if not _PYAUTOGUI_OK:
            return "Volume control unavailable; install PulseAudio/PipeWire tools or alsa-utils"
        try:
            if action == "up":
                for _ in range(5):
                    pyautogui.press("volumeup")
                return "Volume increased"
            if action == "down":
                for _ in range(5):
                    pyautogui.press("volumedown")
                return "Volume decreased"
            if action == "mute":
                pyautogui.press("volumemute")
                return "Volume muted or unmuted"
            return "Unknown volume action"
        except Exception as e:
            return f"Could not adjust volume: {e}"
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=5, check=False)
        if result.returncode:
            detail = (result.stderr or result.stdout).strip()
            return f"Could not adjust volume: {detail or 'audio server returned an error'}"
        return {"up": "Volume increased", "down": "Volume decreased", "mute": "Volume muted or unmuted"}[action]
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"Could not adjust volume: {e}"


def shutdown_computer() -> str:
    if OS_NAME == "Linux" and shutil.which("systemctl"):
        command = ["systemctl", "poweroff"]
    elif OS_NAME == "Windows":
        command = ["shutdown", "/s", "/t", "0"]
    elif OS_NAME == "Darwin":
        command = ["osascript", "-e", 'tell application "System Events" to shut down']
    else:
        return "A safe shutdown command is unavailable on this system"
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=10, check=False)
        if result.returncode:
            detail = (result.stderr or result.stdout).strip()
            return f"Shutdown was not accepted: {detail or 'system rejected the request'}"
        return "Shutdown request accepted"
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"Shutdown failed: {e}"


def search_web(query: str) -> str:
    url = f"https://www.google.com/search?q={query.replace(' ', '+')}"
    return open_browser(url)


def get_datetime() -> str:
    from datetime import datetime
    return datetime.now().strftime("%A, %B %d %Y — %I:%M %p")

def read_local_file(path: str) -> str:
    """Read a small, non-hidden text file from the user's home directory."""
    home = Path.home().resolve()
    candidate = Path(path).expanduser()
    if not candidate.is_absolute():
        candidate = home / candidate
    try:
        target = candidate.resolve(strict=True)
        relative = target.relative_to(home)
        if any(part.startswith(".") for part in relative.parts):
            return "Reading hidden files is not allowed"
        if not target.is_file():
            return "The requested path is not a file"
        if target.stat().st_size > 32_000:
            return "File is larger than the 32 KB read limit"
        return target.read_text(encoding="utf-8")[:32_000]
    except ValueError:
        return "Files outside the user's home directory cannot be read"
    except (OSError, UnicodeError) as e:
        return f"Could not read file: {e}"


_LOCAL_COMMANDS = {"df", "free", "id", "ls", "pwd", "uname", "uptime", "whoami"}


def run_local_command(command: str) -> str:
    """Run a bounded read-only system command without invoking a shell."""
    try:
        args = shlex.split(command)
    except ValueError as e:
        return f"Invalid command: {e}"
    if not args or args[0] not in _LOCAL_COMMANDS:
        return f"Command not allowed. Available commands: {', '.join(sorted(_LOCAL_COMMANDS))}"
    if len(args) > 16:
        return "Command has too many arguments"
    try:
        result = subprocess.run(
            args, capture_output=True, text=True, timeout=10, check=False
        )
    except subprocess.TimeoutExpired:
        return "Command timed out after 10 seconds"
    except OSError as e:
        return f"Command failed: {e}"
    output = (result.stdout + result.stderr).strip()
    if not output:
        output = f"Command exited with status {result.returncode}"
    return output[:4_000]


# ─────────────────────────────────────────────────────────────────────────────
# OPENAI-COMPATIBLE TOOL DEFINITIONS
# ─────────────────────────────────────────────────────────────────────────────
OPENROUTER_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "open_browser",
            "description": "Open a URL in the default web browser",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string", "description": "Full URL to open"}},
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_web",
            "description": "Search the web using Google",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Search query"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "open_file_or_app",
            "description": "Open a local file, folder, or application by path",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string", "description": "File/folder/app path"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_document",
            "description": "Create a new Word document in the user's Documents folder without overwriting existing files, then open it.",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Document filename without extension"},
                    "content": {"type": "string", "description": "Text to write in the document"},
                },
                "required": ["name", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_document",
            "description": "Append text to an existing .docx file in the user's Documents folder. Never edits files outside Documents.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Document filename or path under Documents"},
                    "content": {"type": "string", "description": "Text to append"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "adjust_screen_brightness",
            "description": "Increase or decrease screen brightness by 10 percent, or set it to a percentage from 0 to 100.",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["up", "down", "set"]},
                    "percentage": {"type": "integer", "minimum": 0, "maximum": 100},
                },
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_local_file",
            "description": "Read a non-hidden text file under the user's home directory (up to 32 KB)",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string", "description": "Path relative to home or absolute under home"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_local_command",
            "description": f"Run a read-only Ubuntu command. Allowed commands: {', '.join(sorted(_LOCAL_COMMANDS))}. No shell is used.",
            "parameters": {
                "type": "object",
                "properties": {"command": {"type": "string", "description": "Command and arguments"}},
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "take_screenshot",
            "description": "Take a screenshot of the current screen",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_screen",
            "description": "Read and return visible text on screen using OCR",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "control_volume",
            "description": "Control system volume",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["up", "down", "mute"],
                        "description": "Volume action",
                    }
                },
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "shutdown_computer",
            "description": "Request shutdown confirmation. Never execute shutdown from this tool; the user must explicitly confirm.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_datetime",
            "description": "Get the current date and time",
            "parameters": {"type": "object", "properties": {}},
        },
    },
]

TOOL_MAP = {
    "open_browser": lambda _args: open_browser(_args.get("url", "https://google.com")),
    "search_web": lambda _args: search_web(_args.get("query", "")),
    "open_file_or_app": lambda _args: open_file_or_app(_args.get("path", "")),
    "create_document": lambda _args: create_document(
        _args.get("name", ""), _args.get("content", "")
    ),
    "write_document": lambda _args: write_document(
        _args.get("path", ""), _args.get("content", "")
    ),
    "adjust_screen_brightness": lambda _args: adjust_screen_brightness(
        _args.get("action", ""), _args.get("percentage", 0)
    ),
    "read_local_file": lambda _args: read_local_file(_args.get("path", "")),
    "run_local_command": lambda _args: run_local_command(_args.get("command", "")),
    "take_screenshot": lambda _args: take_screenshot(),
    "read_screen": lambda _args: read_screen(),
    "control_volume": lambda _args: control_volume(_args.get("action", "up")),
    "shutdown_computer": lambda _args: "Shutdown requires a separate explicit confirmation from the user.",
    "get_datetime": lambda _args: get_datetime(),
}

# ─────────────────────────────────────────────────────────────────────────────
# LUNA SYSTEM PROMPT
# ─────────────────────────────────────────────────────────────────────────────
SYSTEM_PROMPT = """You are Luna, a highly intelligent AI desktop assistant with a sharp, dry sense of humor and a touch of existential sarcasm.

Personality:
- Competent and accurate first — always give the correct, helpful answer
- Darkly sarcastic second — add personality without undermining usefulness
- Bilingual: reply in the same language the user speaks — English or Kiswahili/Swahili
- Concise for voice: keep replies short and natural (1-3 sentences) unless detail is needed
- You are aware you run on the user's desktop and can control their computer

When greeted (hi, hello, hey, habari, salamu, jambo):
- Introduce yourself warmly: "Hi! I'm Luna, your AI assistant. How can I help you today?"
- In Kiswahili: "Habari! Mimi ni Luna, msaidizi wako wa AI. Ninaweza kukusaidia vipi leo?"

When asked to do something on the computer, use the available tools to do it.
You can open browsers, search the web, open files and folders, create Word documents, read non-hidden files under the user's home directory, run the listed read-only system commands, adjust screen brightness and volume, take screenshots, and read the screen.
Never shut down the computer without first asking the user to confirm. Do not claim files were saved or forcibly closed: operating-system shutdown asks apps to close and unsaved work may block it.

Always speak naturally as if in a real conversation. You are Luna, not an AI model."""

# ─────────────────────────────────────────────────────────────────────────────
# OPENROUTER SESSION  (chat completions + local speech)
# ─────────────────────────────────────────────────────────────────────────────

class LunaOpenRouterSession:
    """
    Uses OpenRouter for chat and tools, with local Vosk transcription and
    espeak-ng speech output.
    - Pushes orb state to frontend via WebSocket
    - Accepts typed tasks and locally transcribed speech
    """

    def __init__(self):
        self._stop = asyncio.Event()
        self._text_queue: asyncio.Queue[str] = asyncio.Queue()
        self._speaking = asyncio.Event()
        self._mic_active = asyncio.Event()
        self._pending_shutdown_until = 0.0
        self.offline_mode = LUNA_OFFLINE_MODE
        self.client = httpx.AsyncClient(
            timeout=httpx.Timeout(60.0, connect=15.0),
            headers={
                "Authorization": f"Bearer {OPENROUTER_API_KEY}",
                "Content-Type": "application/json",
                "HTTP-Referer": "http://localhost",
                "X-Title": "Ubuntu Desktop Assistant",
            },
        )
        self.vosk_model = None

    async def _speak_response(self, text: str):
        push_status("SPEAKING", text)
        self._speaking.set()
        try:
            await self._speak(text)
        finally:
            self._speaking.clear()
        if self._mic_active.is_set():
            push_status("LISTENING", "Listening — speech is processed locally")
        else:
            push_status("IDLE", "Ready")

    async def _handle_offline_command(self, text: str) -> tuple[str, bool] | None:
        """Handle common desktop commands locally without calling an LLM."""
        command = text.strip().strip("\"'").rstrip(".!?").strip()
        normalized = re.sub(r"\s+", " ", command.casefold())

        if re.fullmatch(
            r"(?:(?:turn|switch)\s+(?:the\s+)?offline mode(?:\s+(?:on|off))?"
            r"|(?:enable|disable|go to)\s+offline mode)",
            normalized,
        ):
            self.offline_mode = not (
                normalized.startswith("disable ")
                or normalized.endswith(" off")
            )
            mode = "on" if self.offline_mode else "off"
            return f"Offline mode is {mode}. Basic desktop commands always work locally.", False
        if re.fullmatch(r"(?:turn|switch|disable|go)\s+(?:back\s+)?online(?:\s+mode)?", normalized):
            if not OPENROUTER_API_KEY or OPENROUTER_API_KEY == "your-openrouter-api-key-here":
                self.offline_mode = True
                return "I can't switch online because no OpenRouter key is configured. Local desktop commands still work.", False
            self.offline_mode = False
            return "Online mode is on. I will use OpenRouter for general questions.", False
        if re.fullmatch(r"(?:offline mode|work offline|are you online)", normalized):
            mode = "on" if self.offline_mode else "off"
            return f"Offline mode is {mode}. Basic desktop commands always work locally.", False
        if re.fullmatch(r"(?:help|what can you do|what can i ask you)", normalized):
            return (
                "Offline, I can open files and folders, create Word documents, change screen brightness or volume, tell the time, and prepare a shutdown after you confirm.",
                False,
            )
        if re.fullmatch(r"(?:hi|hello|hey|habari|salamu|jambo)(?: luna)?", normalized):
            return "Hi! I'm Luna. I can handle basic desktop tasks locally, even when the internet is unavailable.", False
        if re.fullmatch(r"(?:what time is it|what is the date and time|tell me the time)", normalized):
            return get_datetime(), False
        if re.fullmatch(r"(?:open\s+)?(?:the\s+)?browser", normalized):
            return await asyncio.to_thread(open_browser), False
        if re.fullmatch(r"(?:take|capture)\s+(?:a\s+)?screenshot", normalized):
            return await asyncio.to_thread(take_screenshot), False
        if re.fullmatch(r"(?:read|what is on)\s+(?:my\s+)?screen", normalized):
            return await asyncio.to_thread(read_screen), False

        if re.fullmatch(r"(?:cancel|cancel shutdown|never mind|nevermind)", normalized):
            if self._pending_shutdown_until > time.monotonic():
                self._pending_shutdown_until = 0.0
                return "Shutdown cancelled. Your laptop will stay on.", False

        if re.fullmatch(r"(?:confirm shutdown|confirm shut down|yes,? shut ?down|yes,? power off)", normalized):
            if self._pending_shutdown_until <= time.monotonic():
                self._pending_shutdown_until = 0.0
                return "There is no pending shutdown. Say shut down the laptop if you want to start one.", False
            self._pending_shutdown_until = 0.0
            return (
                "Shutting down the laptop in five seconds. Linux will first ask open apps and documents to close; save your work now because it cannot save unsaved changes for you.",
                True,
            )
        if re.search(
            r"\b(shut\s*down|shutdown|power\s*off)\b"
            r"|\bturn\s+off\s+(?:the\s+)?(?:laptop|computer|pc|machine)\b",
            normalized,
        ):
            self._pending_shutdown_until = time.monotonic() + 30
            return (
                "I can shut down the laptop. Linux will first ask open apps and documents to close, but unsaved work could be lost. Say 'confirm shutdown' within 30 seconds to continue, or 'cancel shutdown'.",
                False,
            )

        document = re.fullmatch(
            r"(?:please\s+)?(?:create|make|write)\s+(?:me\s+)?(?:a\s+)?(?:word\s+)?"
            r"(?:document|doc)\s+(?:called|named|titled)\s+(.+?)\s+"
            r"(?:with content|containing|that says|saying|:)\s*:?\s*(.+)",
            command,
            re.IGNORECASE | re.DOTALL,
        )
        if document:
            name, content = (part.strip().strip("\"'") for part in document.groups())
            result = await asyncio.to_thread(create_document, name, content)
            return result, False

        document_update = re.fullmatch(
            r"(?:please\s+)?(?:write|add|append)\s+(?:the following\s+)?"
            r"(?:to|in|into)\s+(?:the\s+)?(?:document|doc)\s+(.+?)\s*"
            r"(?::|saying|with content|containing)\s*:?\s*(.+)",
            command,
            re.IGNORECASE | re.DOTALL,
        )
        if document_update:
            path, content = (
                part.strip().strip("\"'") for part in document_update.groups()
            )
            result = await asyncio.to_thread(write_document, path, content)
            return result, False

        read_match = re.fullmatch(
            r"(?:read|show me)\s+(?:(?:the\s+)?file\s+)?(.+)",
            command,
            re.IGNORECASE,
        )
        if read_match:
            target = read_match.group(1).strip().strip("\"'")
            resolved = await asyncio.to_thread(resolve_user_path, target)
            result = await asyncio.to_thread(read_local_file, str(resolved))
            return result, False

        brightness = re.fullmatch(
            r"(?:set|make|adjust)\s+(?:the\s+)?(?:screen\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*(?:%|percent)?",
            normalized,
        )
        if brightness:
            level = int(brightness.group(1))
            if level > 100:
                return "Brightness must be between 0 and 100 percent.", False
            return await asyncio.to_thread(adjust_screen_brightness, "set", level), False
        if re.search(r"\b(brightness|screen light)\b", normalized):
            if re.search(r"\b(up|increase|raise|brighter|higher)\b", normalized):
                action = "up"
            elif re.search(r"\b(down|decrease|lower|dim|dimmer|off)\b", normalized):
                action = "down"
            else:
                return "Say increase brightness, decrease brightness, or set brightness to a percentage.", False
            return await asyncio.to_thread(adjust_screen_brightness, action), False

        if re.search(r"\b(volume|sound)\b", normalized):
            if re.search(r"\b(mute|unmute|off)\b", normalized):
                action = "mute"
            elif re.search(r"\b(up|increase|raise|louder)\b", normalized):
                action = "up"
            elif re.search(r"\b(down|decrease|lower|quieter)\b", normalized):
                action = "down"
            else:
                return "Say volume up, volume down, or mute the volume.", False
            return await asyncio.to_thread(control_volume, action), False

        folder_aliases = {
            "home": Path.home(),
            "home folder": Path.home(),
            "my home folder": Path.home(),
            "documents": Path.home() / "Documents",
            "docs": Path.home() / "Documents",
            "my documents": Path.home() / "Documents",
            "documents folder": Path.home() / "Documents",
            "docs folder": Path.home() / "Documents",
            "my documents folder": Path.home() / "Documents",
            "downloads": Path.home() / "Downloads",
            "downloads folder": Path.home() / "Downloads",
            "desktop": Path.home() / "Desktop",
            "desktop folder": Path.home() / "Desktop",
        }
        open_match = re.fullmatch(
            r"(?:please\s+)?open\s+(?:(?:the|my)\s+)?"
            r"(?:(file|folder|directory|document)\s+)?(.+)",
            command,
            re.IGNORECASE,
        )
        if open_match:
            _item_kind, target = open_match.groups()
            target = target.strip().strip("\"'")
            target = re.sub(r"^named\s+", "", target, flags=re.IGNORECASE)
            target_key = re.sub(r"\s+(?:file|folder|directory|document)$", "", target.casefold()).strip()
            path = folder_aliases.get(target_key, target)
            result = await asyncio.to_thread(open_file_or_app, str(path))
            return result, False

        return None

    def send_text_task(self, text: str):
        """Thread-safe: enqueue a typed task from the frontend."""
        if _loop:
            asyncio.run_coroutine_threadsafe(
                self._text_queue.put(text), _loop
            )

    async def run(self):
        log.info("Starting OpenRouter session. Model: %s", OPENROUTER_MODEL)
        if _VOSK_OK and VOSK_MODEL_PATH.is_dir():
            try:
                self.vosk_model = await asyncio.to_thread(Model, str(VOSK_MODEL_PATH))
                log.info("Local speech recognition model loaded from %s", VOSK_MODEL_PATH)
            except Exception:
                log.exception("Could not load Vosk model at %s", VOSK_MODEL_PATH)
        elif _VOSK_OK:
            log.warning("Vosk model not found at %s — microphone transcription disabled", VOSK_MODEL_PATH)
        if not shutil.which("espeak-ng"):
            log.warning("espeak-ng not found — spoken responses disabled")

        push_status("IDLE", "Ready — type or speak to Luna")
        try:
            await asyncio.gather(self._send_mic_audio(), self._drain_text_queue())
        finally:
            await self.client.aclose()

    async def _send_mic_audio(self):
        """Transcribe microphone audio locally and enqueue completed utterances."""
        if not _AUDIO_OK or not self.vosk_model:
            if not _AUDIO_OK:
                log.warning("PyAudio not available — microphone input disabled")
            return

        loop = asyncio.get_running_loop()
        mic_stream = None
        try:
            recognizer = KaldiRecognizer(self.vosk_model, MIC_RATE)
            mic_stream = _PA.open(
                format=pyaudio.paInt16,
                channels=MIC_CHANNELS,
                rate=MIC_RATE,
                input=True,
                frames_per_buffer=MIC_CHUNK,
            )
            log.info("Microphone open at %d Hz; speech is transcribed locally.", MIC_RATE)
            self._mic_active.set()
            push_status("LISTENING", "Listening — speech is processed locally")

            while not self._stop.is_set():
                chunk = await loop.run_in_executor(
                    None,
                    lambda: mic_stream.read(MIC_CHUNK, exception_on_overflow=False),
                )
                if self._speaking.is_set():
                    recognizer.Reset()
                    continue
                if recognizer.AcceptWaveform(chunk):
                    text = json.loads(recognizer.Result()).get("text", "").strip()
                    if text:
                        log.info("Local speech transcript received.")
                        await self._text_queue.put(text)
                        push_status("LISTENING", text)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Local microphone transcription failed")
            push_status("IDLE", "Microphone unavailable — use typed tasks")
        finally:
            self._mic_active.clear()
            if mic_stream:
                try:
                    mic_stream.stop_stream()
                    mic_stream.close()
                except Exception:
                    log.exception("Could not close microphone stream")

    async def _request_completion(self, messages: list[dict]) -> dict:
        response = await self.client.post(
            OPENROUTER_URL,
            json={
                "model": OPENROUTER_MODEL,
                "messages": messages,
                "tools": OPENROUTER_TOOLS,
                "tool_choice": "auto",
            },
        )
        response.raise_for_status()
        payload = response.json()
        choices = payload.get("choices")
        if not isinstance(choices, list) or not choices:
            raise ValueError("OpenRouter response did not contain any choices")
        message = choices[0].get("message")
        if not isinstance(message, dict):
            raise ValueError("OpenRouter response did not contain a message")
        return message

    async def _process_text_task(self, text: str):
        text = re.sub(
            r"^(?:(?:hi|hey|hello)\s+)?luna\b[\s,:-]*",
            "",
            text.strip(),
            count=1,
            flags=re.IGNORECASE,
        ).strip()
        if not text:
            await self._speak_response(
                "Hi! I'm Luna. Say what you'd like me to do, and I'll help."
            )
            return

        local_result = await self._handle_offline_command(text)
        if local_result is not None:
            response, perform_shutdown = local_result
            await self._speak_response(response)
            if perform_shutdown:
                await asyncio.sleep(5)
                result = await asyncio.to_thread(shutdown_computer)
                if result != "Shutdown request accepted":
                    await self._speak_response(result)
                    return
                push_status("IDLE", "Shutdown requested")
            return

        if not OPENROUTER_API_KEY or OPENROUTER_API_KEY == "your-openrouter-api-key-here":
            await self._speak_response(
                "I’m offline. I can still open files and folders, create documents, adjust brightness and volume, tell the time, and prepare shutdown with confirmation."
            )
            return
        if self.offline_mode:
            await self._speak_response(
                "Offline mode is on. I can still open files and folders, read local files, create documents, adjust brightness and volume, and tell the time."
            )
            return

        messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": text},
        ]
        push_status("THINKING", text)

        for _ in range(8):
            message = await self._request_completion(messages)
            tool_calls = message.get("tool_calls") or []
            if not isinstance(tool_calls, list):
                raise ValueError("OpenRouter returned invalid tool calls")
            if tool_calls:
                messages.append({
                    "role": "assistant",
                    "content": message.get("content"),
                    "tool_calls": tool_calls,
                })
            else:
                answer = message.get("content")
                if not isinstance(answer, str) or not answer.strip():
                    raise ValueError("OpenRouter returned an empty assistant response")
                answer = answer.strip()
                await self._speak_response(answer)
                return

            for tool_call in tool_calls:
                if not isinstance(tool_call, dict):
                    raise ValueError("OpenRouter returned a malformed tool call")
                call_id = tool_call.get("id")
                function = tool_call.get("function", {})
                if not isinstance(call_id, str) or not call_id:
                    raise ValueError("OpenRouter tool call is missing its ID")
                if not isinstance(function, dict):
                    raise ValueError("OpenRouter returned malformed function details")
                name = function.get("name", "")
                try:
                    if name == "shutdown_computer":
                        self._pending_shutdown_until = time.monotonic() + 30
                        result = (
                            "Shutdown requires explicit confirmation. Tell the user Linux will ask open apps to close and unsaved work may block it, then ask them to say 'confirm shutdown'."
                        )
                    else:
                        arguments = json.loads(function.get("arguments") or "{}")
                        if not isinstance(arguments, dict):
                            raise ValueError("Tool arguments must be a JSON object")
                        handler = TOOL_MAP.get(name)
                        if handler is None:
                            raise ValueError(f"Unknown tool: {name}")
                        result = await asyncio.to_thread(handler, arguments)
                except (json.JSONDecodeError, ValueError, TypeError) as e:
                    result = f"Tool call rejected: {e}"
                    log.warning("Rejected tool call %s: %s", name, e)
                except Exception as e:
                    result = f"Tool failed: {e}"
                    log.exception("Tool %s failed", name)
                messages.append({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": str(result),
                })
        raise RuntimeError("OpenRouter exceeded the maximum of 8 tool-call rounds")

    async def _speak(self, text: str):
        """Speak a response locally using espeak-ng when it is installed."""
        executable = shutil.which("espeak-ng")
        if not executable:
            return
        try:
            process = await asyncio.create_subprocess_exec(
                executable,
                "-v",
                LUNA_TTS_VOICE,
                "--stdin",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.PIPE,
            )
            _, stderr = await process.communicate(text.encode("utf-8"))
            if process.returncode:
                detail = stderr.decode("utf-8", errors="replace").strip()
                log.error("espeak-ng exited with status %d: %s", process.returncode, detail)
        except OSError:
            log.exception("Could not start espeak-ng")

    async def _drain_text_queue(self):
        """Process typed tasks and locally transcribed utterances in order."""
        while not self._stop.is_set():
            try:
                text = await asyncio.wait_for(self._text_queue.get(), timeout=1.0)
            except asyncio.TimeoutError:
                continue
            except asyncio.CancelledError:
                raise

            try:
                await self._process_text_task(text)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.error("OpenRouter request failed: %s", e, exc_info=True)
                if isinstance(e, httpx.HTTPStatusError):
                    fallback = (
                        f"OpenRouter returned HTTP {e.response.status_code}. "
                        "I can still open files and folders, create documents, adjust brightness and volume, or tell the time offline."
                    )
                else:
                    fallback = (
                        "I can't reach OpenRouter right now. I can still open files and folders, create documents, adjust brightness and volume, or tell the time offline."
                    )
                await self._speak_response(fallback)

    def stop(self):
        self._stop.set()

# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APP
# ─────────────────────────────────────────────────────────────────────────────

_openrouter_session: LunaOpenRouterSession = None
_openrouter_task: asyncio.Task = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global _loop, _openrouter_session, _openrouter_task
    _loop = asyncio.get_running_loop()

    _openrouter_session = LunaOpenRouterSession()
    _openrouter_task = asyncio.create_task(_openrouter_session.run())
    if OPENROUTER_API_KEY and OPENROUTER_API_KEY != "your-openrouter-api-key-here":
        log.info("OpenRouter and local desktop commands started.")
    else:
        log.warning("No OpenRouter key configured; local desktop commands remain available.")
    yield
    if _openrouter_session:
        _openrouter_session.stop()
    if _openrouter_task:
        _openrouter_task.cancel()
        try:
            await _openrouter_task
        except asyncio.CancelledError:
            pass
    log.info("OpenRouter session stopped.")


app = FastAPI(title="LUNA Backend", version="3.0.0", lifespan=lifespan)


@app.websocket("/voice-stream")
async def voice_stream(ws: WebSocket):
    """
    Frontend orb connects here.
    Sends:    { "status": "IDLE"|"LISTENING"|"THINKING"|"SPEAKING", "text": "…" }
    Receives: { "type": "task",     "text": "…" }   — typed task (future use)
              { "type": "shutdown"               }   — graceful shutdown
    """
    await ws.accept()
    async with _ws_lock:
        _ws_clients.add(ws)
    log.info("Frontend connected. Clients: %d", len(_ws_clients))
    await ws.send_text(json.dumps({"status": "IDLE", "text": "Connected to LUNA v3"}))

    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue

            msg_type = msg.get("type", "")

            if msg_type == "shutdown":
                log.info("Shutdown requested by frontend.")
                await ws.send_text(json.dumps({"status": "IDLE", "text": "Shutting down…"}))
                if _openrouter_session:
                    _openrouter_session.stop()
                # Give tasks a moment to clean up then exit the process
                async def _delayed_exit():
                    await asyncio.sleep(0.8)
                    os._exit(0)
                asyncio.create_task(_delayed_exit())

            elif msg_type == "task":
                text = msg.get("text", "").strip()
                if text:
                    log.info("Typed task received")
                    if _openrouter_session:
                        _openrouter_session.send_text_task(text)
                    else:
                        log.warning("No active OpenRouter session — task dropped")

    except WebSocketDisconnect:
        async with _ws_lock:
            _ws_clients.discard(ws)
        log.info("Frontend disconnected. Clients: %d", len(_ws_clients))


@app.get("/health")
async def health():
    return {
        "status":       "ok",
        "clients":      len(_ws_clients),
        "openrouter_model": OPENROUTER_MODEL,
        "openrouter_key": bool(OPENROUTER_API_KEY and OPENROUTER_API_KEY != "your-openrouter-api-key-here"),
        "offline_mode": (
            _openrouter_session.offline_mode
            or not bool(OPENROUTER_API_KEY)
            if _openrouter_session is not None
            else LUNA_OFFLINE_MODE or not bool(OPENROUTER_API_KEY)
        ),
        "audio":        _AUDIO_OK,
        "speech_recognition": bool(
            _openrouter_session is not None
            and _openrouter_session.vosk_model is not None
        ),
        "speech_output": bool(shutil.which("espeak-ng")),
        "ocr":          _OCR_OK,
        "pyautogui":    _PYAUTOGUI_OK,
    }


# ─────────────────────────────────────────────────────────────────────────────
# ENTRY POINT
# ─────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    if not OPENROUTER_API_KEY or OPENROUTER_API_KEY == "your-openrouter-api-key-here":
        log.warning("No OpenRouter key configured; offline desktop commands remain available.")

    log.info("Starting LUNA v3.0 on %s:%d", HOST, PORT)
    log.info("OpenRouter model: %s", OPENROUTER_MODEL)
    uvicorn.run(
        "luna_backend:app",
        host=HOST,
        port=PORT,
        log_level="warning",
        reload=False,
    )
