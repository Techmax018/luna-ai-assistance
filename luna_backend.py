#!/usr/bin/env python3
"""
╔══════════════════════════════════════════════════════════════════╗
║         LUNA — AI Desktop Assistant  v3.0                       ║
║         Gemini Live API  ·  FastAPI  ·  WebSocket               ║
╠══════════════════════════════════════════════════════════════════╣
║  Architecture:                                                   ║
║    Mic → PyAudio → Gemini Live (STT+LLM+TTS) → PyAudio speaker  ║
║    Gemini state → FastAPI WebSocket → React orb                  ║
║                                                                  ║
║  BACKGROUND LAUNCH (Linux):                                      ║
║    nohup .venv/bin/python luna_backend.py &> luna.log &          ║
╚══════════════════════════════════════════════════════════════════╝
"""

import os, sys, asyncio, json, logging, threading, subprocess, shutil
import platform, time
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Set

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
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL   = os.getenv("GEMINI_MODEL", "models/gemini-3.1-flash-live-preview")
HOST           = "127.0.0.1"
PORT           = 8000
OS_NAME        = platform.system()

# Audio settings — Gemini Live requires 16kHz 16-bit PCM input
MIC_RATE        = 16000
MIC_CHANNELS    = 1
MIC_CHUNK       = 1024
SPEAKER_RATE    = 24000   # Gemini outputs 24kHz PCM
SPEAKER_CHANNELS = 1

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
# OS AUTOMATION  (called by Gemini function-calling)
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
        p = Path(path).expanduser()
        if OS_NAME == "Windows":
            os.startfile(str(p))
        elif OS_NAME == "Darwin":
            subprocess.Popen(["open", str(p)])
        else:
            subprocess.Popen(["xdg-open", str(p)])
        return f"Opened {p}"
    except Exception as e:
        return f"Failed: {e}"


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
    if not _PYAUTOGUI_OK:
        return "Volume control unavailable"
    try:
        if action == "up":
            for _ in range(5): pyautogui.press("volumeup")
            return "Volume increased"
        elif action == "down":
            for _ in range(5): pyautogui.press("volumedown")
            return "Volume decreased"
        elif action == "mute":
            pyautogui.press("volumemute")
            return "Muted"
        return "Unknown volume action"
    except Exception as e:
        return f"Failed: {e}"


def shutdown_computer() -> str:
    try:
        if OS_NAME == "Windows":
            subprocess.run(["shutdown", "/s", "/t", "10"], check=True)
        else:
            subprocess.run(["sudo", "shutdown", "-h", "+1"], check=True)
        return "Shutdown initiated in 1 minute"
    except Exception as e:
        return f"Shutdown failed: {e}"


def search_web(query: str) -> str:
    url = f"https://www.google.com/search?q={query.replace(' ', '+')}"
    return open_browser(url)


def get_datetime() -> str:
    from datetime import datetime
    return datetime.now().strftime("%A, %B %d %Y — %I:%M %p")

# ─────────────────────────────────────────────────────────────────────────────
# GEMINI TOOL DEFINITIONS  (function calling)
# ─────────────────────────────────────────────────────────────────────────────
from google import genai
from google.genai import types

TOOLS = [
    types.Tool(function_declarations=[
        types.FunctionDeclaration(
            name="open_browser",
            description="Open a URL in the default web browser",
            parameters=types.Schema(
                type="OBJECT",
                properties={"url": types.Schema(type="STRING", description="Full URL to open")},
                required=["url"],
            ),
        ),
        types.FunctionDeclaration(
            name="search_web",
            description="Search the web using Google",
            parameters=types.Schema(
                type="OBJECT",
                properties={"query": types.Schema(type="STRING", description="Search query")},
                required=["query"],
            ),
        ),
        types.FunctionDeclaration(
            name="open_file_or_app",
            description="Open a local file, folder, or application by path",
            parameters=types.Schema(
                type="OBJECT",
                properties={"path": types.Schema(type="STRING", description="File/folder/app path")},
                required=["path"],
            ),
        ),
        types.FunctionDeclaration(
            name="take_screenshot",
            description="Take a screenshot of the current screen",
            parameters=types.Schema(type="OBJECT", properties={}),
        ),
        types.FunctionDeclaration(
            name="read_screen",
            description="Read and return all visible text on the screen using OCR",
            parameters=types.Schema(type="OBJECT", properties={}),
        ),
        types.FunctionDeclaration(
            name="control_volume",
            description="Control system volume",
            parameters=types.Schema(
                type="OBJECT",
                properties={"action": types.Schema(
                    type="STRING",
                    description="One of: up, down, mute",
                    enum=["up", "down", "mute"],
                )},
                required=["action"],
            ),
        ),
        types.FunctionDeclaration(
            name="shutdown_computer",
            description="Safely shut down the computer",
            parameters=types.Schema(type="OBJECT", properties={}),
        ),
        types.FunctionDeclaration(
            name="get_datetime",
            description="Get the current date and time",
            parameters=types.Schema(type="OBJECT", properties={}),
        ),
    ])
]

# Map function names to callables
TOOL_MAP = {
    "open_browser":     lambda args: open_browser(args.get("url", "https://google.com")),
    "search_web":       lambda args: search_web(args.get("query", "")),
    "open_file_or_app": lambda args: open_file_or_app(args.get("path", "")),
    "take_screenshot":  lambda args: take_screenshot(),
    "read_screen":      lambda args: read_screen(),
    "control_volume":   lambda args: control_volume(args.get("action", "up")),
    "shutdown_computer":lambda args: shutdown_computer(),
    "get_datetime":     lambda args: get_datetime(),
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
You can open browsers, search the web, open files, control volume, take screenshots, read the screen, and shut down the computer.

Always speak naturally as if in a real conversation. You are Luna, not an AI model."""

# ─────────────────────────────────────────────────────────────────────────────
# GEMINI LIVE SESSION  (core audio loop)
# ─────────────────────────────────────────────────────────────────────────────

class LunaGeminiSession:
    """
    Manages a Gemini Live bidirectional audio session.
    - Streams mic audio → Gemini
    - Receives Gemini audio → speaker
    - Handles function calls for OS automation
    - Pushes orb state to frontend via WebSocket
    - Accepts typed text tasks injected from the frontend
    """

    def __init__(self):
        self._stop           = asyncio.Event()
        self._text_queue     = asyncio.Queue()   # typed tasks land here
        self.client          = genai.Client(api_key=GEMINI_API_KEY)
        self._active_session = None              # reference to live Gemini session

    def send_text_task(self, text: str):
        """Thread-safe: enqueue a typed task to be sent to Gemini."""
        if _loop:
            asyncio.run_coroutine_threadsafe(
                self._text_queue.put(text), _loop
            )

    async def run(self):
        log.info("Starting Gemini Live session. Model: %s", GEMINI_MODEL)
        push_status("IDLE", "Connecting to Gemini…")

        # Minimal confirmed-working config — only AUDIO output, no VAD flags
        config = types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            system_instruction=SYSTEM_PROMPT,
            tools=TOOLS,
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(
                        voice_name="Aoede"  # clear female voice
                    )
                )
            ),
            output_audio_transcription=types.AudioTranscriptionConfig(),
            input_audio_transcription=types.AudioTranscriptionConfig(),
        )

        # Auto-reconnect loop — if Gemini drops, retry after 5 s
        while not self._stop.is_set():
            try:
                async with self.client.aio.live.connect(
                    model=GEMINI_MODEL,
                    config=config,
                ) as session:
                    log.info("✓ Gemini Live connected. Mic streaming active.")
                    self._active_session = session
                    push_status("IDLE", "Ready — just speak to Luna")

                    await asyncio.gather(
                        self._send_mic_audio(session),
                        self._receive_responses(session),
                        self._drain_text_queue(session),
                    )

            except asyncio.CancelledError:
                break
            except Exception as e:
                log.error("Gemini session error: %s — retrying in 5 s", e, exc_info=True)
                self._active_session = None
                push_status("IDLE", "Reconnecting to Gemini…")
                await asyncio.sleep(5)

    async def _send_mic_audio(self, session):
        """Continuously read microphone and stream 16-bit PCM to Gemini."""
        if not _AUDIO_OK:
            log.warning("PyAudio not available — mic streaming disabled")
            return

        loop = asyncio.get_running_loop()
        mic_stream = None
        try:
            mic_stream = _PA.open(
                format=pyaudio.paInt16,
                channels=MIC_CHANNELS,
                rate=MIC_RATE,
                input=True,
                frames_per_buffer=MIC_CHUNK,
            )
            log.info("✓ Microphone open at %d Hz. Streaming to Gemini…", MIC_RATE)
            push_status("IDLE", "Listening — just speak to Luna")

            while not self._stop.is_set():
                chunk = await loop.run_in_executor(
                    None,
                    lambda: mic_stream.read(MIC_CHUNK, exception_on_overflow=False),
                )
                await session.send_realtime_input(
                    audio=types.Blob(data=chunk, mime_type="audio/pcm;rate=16000")
                )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.error("Mic stream error: %s", e, exc_info=True)
        finally:
            if mic_stream:
                try:
                    mic_stream.stop_stream()
                    mic_stream.close()
                except Exception:
                    pass
            log.info("Mic stream closed.")

    async def _receive_responses(self, session):
        """Receive Gemini responses: play audio, display transcripts, handle tools."""
        speaker = None
        if _AUDIO_OK:
            try:
                speaker = _PA.open(
                    format=pyaudio.paInt16,
                    channels=SPEAKER_CHANNELS,
                    rate=SPEAKER_RATE,
                    output=True,
                    frames_per_buffer=MIC_CHUNK * 2,
                )
                log.info("✓ Speaker open at %d Hz.", SPEAKER_RATE)
            except Exception as e:
                log.error("Failed to open speaker: %s", e)
                speaker = None

        try:
            async for response in session.receive():

                # ── What the user said (input transcript) ────────────────────
                if response.server_content and response.server_content.input_transcription:
                    txt = response.server_content.input_transcription.text
                    if txt and txt.strip():
                        log.info("User said: %s", txt.strip())
                        push_status("THINKING", f'"{txt.strip()}"')

                # ── Luna's audio response ────────────────────────────────────
                if response.server_content and response.server_content.model_turn:
                    for part in response.server_content.model_turn.parts:
                        if part.inline_data:
                            push_status("SPEAKING")
                            if speaker:
                                try:
                                    speaker.write(part.inline_data.data)
                                except Exception as e:
                                    log.error("Speaker write error: %s", e)

                # ── What Luna said (output transcript) ───────────────────────
                if response.server_content and response.server_content.output_transcription:
                    txt = response.server_content.output_transcription.text
                    if txt and txt.strip():
                        log.info("Luna says: %s", txt.strip())
                        push_status("SPEAKING", txt.strip())

                # ── Turn complete ────────────────────────────────────────────
                if response.server_content and response.server_content.turn_complete:
                    log.info("Turn complete.")
                    push_status("IDLE", "Ready")

                # ── Tool / function calls ────────────────────────────────────
                if response.tool_call:
                    push_status("THINKING", "Running command…")
                    fn_responses = []
                    for fc in response.tool_call.function_calls:
                        fn_name = fc.name
                        fn_args = dict(fc.args) if fc.args else {}
                        log.info("Tool call → %s(%s)", fn_name, fn_args)
                        handler = TOOL_MAP.get(fn_name)
                        if handler:
                            try:
                                result = handler(fn_args)
                            except Exception as tool_err:
                                result = f"Error: {tool_err}"
                                log.error("Tool %s failed: %s", fn_name, tool_err)
                        else:
                            result = f"Unknown tool: {fn_name}"
                            log.warning("Unknown tool requested: %s", fn_name)
                        log.info("Tool result: %s", result)
                        fn_responses.append(types.FunctionResponse(
                            name=fn_name,
                            id=fc.id,
                            response={"result": result},
                        ))
                    await session.send_tool_response(function_responses=fn_responses)

        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.error("Response receive error: %s", e, exc_info=True)
        finally:
            if speaker:
                try:
                    speaker.stop_stream()
                    speaker.close()
                except Exception:
                    pass
            log.info("Speaker stream closed.")

    async def _drain_text_queue(self, session):
        """
        Waits for typed tasks from the frontend and injects them into the
        Gemini Live session as user text turns so Luna speaks the answer back.
        """
        while not self._stop.is_set():
            try:
                text = await asyncio.wait_for(self._text_queue.get(), timeout=1.0)
            except asyncio.TimeoutError:
                continue
            except asyncio.CancelledError:
                raise

            log.info("Injecting typed task into Gemini: %s", text)
            push_status("THINKING", f'"{text}"')
            try:
                await session.send_client_content(
                    turns=[types.Content(
                        role="user",
                        parts=[types.Part(text=text)],
                    )],
                    turn_complete=True,
                )
            except Exception as e:
                log.error("Failed to inject text task: %s", e)

    def stop(self):
        self._stop.set()

# ─────────────────────────────────────────────────────────────────────────────
# FASTAPI APP
# ─────────────────────────────────────────────────────────────────────────────

_gemini_session: LunaGeminiSession = None
_gemini_task: asyncio.Task = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _loop, _gemini_session, _gemini_task
    _loop = asyncio.get_running_loop()

    if not GEMINI_API_KEY or GEMINI_API_KEY == "your-gemini-api-key-here":
        log.critical("No Gemini API key set! Add GEMINI_API_KEY to .env")
        yield
        return

    _gemini_session = LunaGeminiSession()
    _gemini_task = asyncio.create_task(_gemini_session.run())
    log.info("Gemini Live task started.")
    yield
    if _gemini_session:
        _gemini_session.stop()
    if _gemini_task:
        _gemini_task.cancel()
        try:
            await _gemini_task
        except asyncio.CancelledError:
            pass
    log.info("Gemini session stopped.")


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
                # Stop the Gemini session then exit
                if _gemini_session:
                    _gemini_session.stop()
                # Give tasks a moment to clean up then exit the process
                async def _delayed_exit():
                    await asyncio.sleep(0.8)
                    os._exit(0)
                asyncio.create_task(_delayed_exit())

            elif msg_type == "task":
                text = msg.get("text", "").strip()
                if text:
                    log.info("Typed task received: %s", text)
                    if _gemini_session:
                        _gemini_session.send_text_task(text)
                    else:
                        log.warning("No active Gemini session — task dropped")

    except WebSocketDisconnect:
        async with _ws_lock:
            _ws_clients.discard(ws)
        log.info("Frontend disconnected. Clients: %d", len(_ws_clients))


@app.get("/health")
async def health():
    return {
        "status":       "ok",
        "clients":      len(_ws_clients),
        "gemini_model": GEMINI_MODEL,
        "gemini_key":   bool(GEMINI_API_KEY and GEMINI_API_KEY != "your-gemini-api-key-here"),
        "audio":        _AUDIO_OK,
        "ocr":          _OCR_OK,
        "pyautogui":    _PYAUTOGUI_OK,
    }


# ─────────────────────────────────────────────────────────────────────────────
# ENTRY POINT
# ─────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    if not GEMINI_API_KEY or GEMINI_API_KEY == "your-gemini-api-key-here":
        print("\n❌ ERROR: No Gemini API key found.")
        print("   1. Go to: https://aistudio.google.com/apikey")
        print("   2. Create a free API key")
        print("   3. Add it to .env:  GEMINI_API_KEY=your-key-here\n")
        sys.exit(1)

    log.info("Starting LUNA v3.0 on %s:%d", HOST, PORT)
    log.info("Gemini model: %s", GEMINI_MODEL)
    uvicorn.run(
        "luna_backend:app",
        host=HOST,
        port=PORT,
        log_level="warning",
        reload=False,
    )
