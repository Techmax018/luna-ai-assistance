import { useState, useEffect, useRef, useCallback } from "react";
import {
  Globe, Search, Camera, Eye, Volume2, VolumeX, Clock, Activity,
  Terminal, Cpu, Minus, X, ChevronRight, Wifi, MemoryStick, FolderOpen, Sun,
  Power, Zap, Sparkles,
} from "lucide-react";

// ─── Constants ────────────────────────────────────────────────────────────────
const STATES  = ["IDLE", "LISTENING", "THINKING", "SPEAKING"];
const WS_URL  = "ws://127.0.0.1:8000/voice-stream";

const STATE_CFG = {
  IDLE:      { label: "AWAITING",  hex: "#06b6d4", glow: "6,182,212"   },
  LISTENING: { label: "LISTENING", hex: "#f43f5e", glow: "244,63,94"   },
  THINKING:  { label: "THINKING",  hex: "#a855f7", glow: "168,85,247"  },
  SPEAKING:  { label: "SPEAKING",  hex: "#22d3ee", glow: "34,211,238"  },
};

const QUICK_TASKS = [
  { icon: Globe,    label: "Open Browser",  cmd: "Open the browser"               },
  { icon: Search,   label: "Search Google", cmd: "Search Google for"              },
  { icon: Camera,   label: "Screenshot",    cmd: "Take a screenshot"              },
  { icon: Eye,      label: "Read Screen",   cmd: "Read what is on my screen"      },
  { icon: Volume2,  label: "Volume Up",     cmd: "Turn up the volume"             },
  { icon: VolumeX,  label: "Mute",          cmd: "Mute the volume", mute: true    },
  { icon: FolderOpen, label: "Documents",   cmd: "Open my Documents folder"      },
  { icon: Sun,      label: "Brightness Up", cmd: "Increase screen brightness"    },
  { icon: Clock,    label: "Date & Time",   cmd: "What is the date and time?"     },
  { icon: Activity, label: "Sys Status",    cmd: "Give me a system status report" },
];

// ─── Face-mesh geometry ───────────────────────────────────────────────────────
// All coordinates in a 200×260 viewBox, centred at (100,130)
const NODES = {
  // Forehead grid
  fhC:  [100, 30], fhL:  [72, 38],  fhR:  [128, 38],
  fhLL: [52,  50], fhRR: [148, 50],
  // Brow
  brL:  [64,  62], brR:  [136, 62],
  // Eyes
  eyeLo:[76,  72], eyeLi:[88,  70], eyeRi:[112, 70], eyeRo:[124, 72],
  // Nose bridge / tip
  nbT:  [100, 75], nbM:  [100, 95], nbB:  [100,108],
  noL:  [88, 112], noR:  [112,112],
  // Cheeks
  chL:  [60,  100],chR:  [140, 100],
  chLL: [48,  118],chRR: [152, 118],
  // Jaw
  jwL:  [62,  140],jwR:  [138, 140],
  jwLL: [72,  162],jwRR: [128, 162],
  chin: [100, 178],
  // Mouth
  mL:   [84,  132],mR:   [116, 132],
  mT:   [100, 126],mB:   [100, 140],
};

// Edges — [nodeKey, nodeKey]
const EDGES = [
  // Forehead
  ["fhL","fhC"],["fhC","fhR"],["fhLL","fhL"],["fhR","fhRR"],
  ["fhLL","brL"],["fhRR","brR"],["fhL","brL"],["fhR","brR"],["fhC","nbT"],
  // Brow → eye
  ["brL","eyeLo"],["brL","eyeLi"],["brR","eyeRi"],["brR","eyeRo"],
  // Eye spans
  ["eyeLo","eyeLi"],["eyeRi","eyeRo"],
  // Nose
  ["eyeLi","nbT"],["eyeRi","nbT"],["nbT","nbM"],["nbM","nbB"],
  ["nbB","noL"],["nbB","noR"],
  // Cheek structure
  ["eyeLo","chL"],["eyeRo","chR"],["chL","chLL"],["chR","chRR"],
  ["noL","chL"],["noR","chR"],
  // Jaw
  ["chLL","jwL"],["chRR","jwR"],["jwL","jwLL"],["jwR","jwRR"],
  ["jwLL","chin"],["jwRR","chin"],
  // Mouth
  ["mL","mT"],["mT","mR"],["mL","mB"],["mB","mR"],
  ["noL","mL"],["noR","mR"],["mT","nbB"],
  // Jaw to cheek cross
  ["jwL","mL"],["jwR","mR"],
];

// Nodes that animate when SPEAKING (lower face)
const SPEAK_NODES = new Set(["mL","mR","mT","mB","jwL","jwR","jwLL","jwRR","chin","chL","chR"]);
// Data-packet paths for THINKING (pairs of node keys)
const PACKET_PATHS = [
  ["fhC","nbT","nbM","nbB","mT"],
  ["fhLL","brL","eyeLo","chL","jwL","chin"],
  ["fhRR","brR","eyeRo","chR","jwR","chin"],
  ["eyeLi","nbT","nbM","mB","chin"],
];

// ─── HoloFace component ───────────────────────────────────────────────────────
function HoloFace({ status }) {
  const cfg        = STATE_CFG[status] ?? STATE_CFG.IDLE;
  const isThinking = status === "THINKING";
  const isSpeaking = status === "SPEAKING";

  // Packet animation progress refs
  const packetsRef = useRef(
    PACKET_PATHS.map((_, i) => ({ t: (i / PACKET_PATHS.length), speed: 0.004 + i * 0.001 }))
  );
  const [packets, setPackets] = useState(packetsRef.current.map(p => ({ ...p })));
  const [speakPhase, setSpeakPhase] = useState(0);
  const rafRef = useRef(null);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      frame++;
      if (isThinking) {
        packetsRef.current = packetsRef.current.map(p => ({
          ...p, t: (p.t + p.speed) % 1,
        }));
        setPackets(packetsRef.current.map(p => ({ ...p })));
      }
      if (isSpeaking) setSpeakPhase(f => f + 1);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [isThinking, isSpeaking]);

  // Interpolate a point along a path of node keys at 0–1
  const pathPoint = (keys, t) => {
    const pts = keys.map(k => NODES[k]);
    const total = pts.length - 1;
    const seg   = Math.min(Math.floor(t * total), total - 1);
    const local = (t * total) - seg;
    const [x1, y1] = pts[seg];
    const [x2, y2] = pts[seg + 1];
    return [x1 + (x2 - x1) * local, y1 + (y2 - y1) * local];
  };

  // Speak offset for a node key
  const speakOffset = (key) => {
    if (!isSpeaking || !SPEAK_NODES.has(key)) return [0, 0];
    const phase = (speakPhase * 0.12) + key.charCodeAt(0);
    return [Math.sin(phase) * 1.8, Math.cos(phase * 0.7) * 1.4];
  };

  const nx = (key) => NODES[key][0] + speakOffset(key)[0];
  const ny = (key) => NODES[key][1] + speakOffset(key)[1];

  // Node visual size / glow by importance
  const nodeR = (key) => {
    if (["fhC","nbT","chin","mT","mB"].includes(key)) return 3.2;
    if (["eyeLi","eyeRi","chL","chR"].includes(key))  return 2.6;
    return 2.0;
  };

  return (
    <svg
      viewBox="0 0 200 260"
      style={{
        width: "100%", height: "100%",
        filter: `drop-shadow(0 0 12px rgba(${cfg.glow},0.35))`,
        animation: isThinking
          ? "meshDrift 1.8s ease-in-out infinite alternate"
          : "meshDrift 5s ease-in-out infinite alternate",
      }}
    >
      <defs>
        {/* Per-state glow filter */}
        <filter id="nodeGlow" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.5" result="blur" />
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <filter id="packetGlow" x="-200%" y="-200%" width="500%" height="500%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="3" result="blur" />
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        {/* Radial gradient for node halos */}
        <radialGradient id="nodeHalo" cx="50%" cy="50%" r="50%">
          <stop offset="0%"   stopColor={cfg.hex} stopOpacity="0.7" />
          <stop offset="100%" stopColor={cfg.hex} stopOpacity="0"   />
        </radialGradient>
      </defs>

      {/* ── Grid lines (edges) ── */}
      {EDGES.map(([a, b], i) => (
        <line key={i}
          x1={nx(a)} y1={ny(a)} x2={nx(b)} y2={ny(b)}
          stroke={cfg.hex}
          strokeWidth={isSpeaking && (SPEAK_NODES.has(a) || SPEAK_NODES.has(b)) ? "0.7" : "0.45"}
          strokeOpacity={isSpeaking && (SPEAK_NODES.has(a) || SPEAK_NODES.has(b)) ? 0.5 : 0.2}
          style={{ transition: "stroke 0.5s" }}
        />
      ))}

      {/* ── Node halos ── */}
      {Object.entries(NODES).map(([key]) => (
        <circle key={`halo-${key}`}
          cx={nx(key)} cy={ny(key)} r={nodeR(key) * 3.5}
          fill="url(#nodeHalo)"
          opacity={isThinking ? 0.7 : 0.35}
          style={{ animation: `nodePulse ${2 + (key.charCodeAt(0) % 3) * 0.6}s ease-in-out infinite alternate` }}
        />
      ))}

      {/* ── Nodes ── */}
      {Object.entries(NODES).map(([key]) => {
        const r    = nodeR(key);
        const loud = isSpeaking && SPEAK_NODES.has(key);
        return (
          <circle key={key}
            cx={nx(key)} cy={ny(key)}
            r={loud ? r * 1.5 : r}
            fill={cfg.hex}
            opacity={loud ? 1 : 0.85}
            filter="url(#nodeGlow)"
            style={{ transition: "r 0.12s, opacity 0.12s" }}
          />
        );
      })}

      {/* ── THINKING: data packets ── */}
      {isThinking && PACKET_PATHS.map((path, i) => {
        const [px, py] = pathPoint(path, packets[i]?.t ?? 0);
        return (
          <circle key={`pkt-${i}`}
            cx={px} cy={py} r={2.8}
            fill="white" opacity={0.92}
            filter="url(#packetGlow)"
          />
        );
      })}

      {/* ── SPEAKING: mouth wave bars ── */}
      {isSpeaking && [0,1,2,3,4].map(i => {
        const h = 3 + Math.abs(Math.sin(speakPhase * 0.15 + i)) * 7;
        return (
          <rect key={`wave-${i}`}
            x={91 + i * 4.5} y={148 - h / 2}
            width="3" height={h}
            rx="1.5"
            fill={cfg.hex} opacity={0.8}
            filter="url(#nodeGlow)"
          />
        );
      })}

      {/* ── Centre forehead scan line ── */}
      <line
        x1="52" y1="50" x2="148" y2="50"
        stroke={cfg.hex} strokeWidth="0.4" strokeOpacity="0.25"
        strokeDasharray="4 6"
        style={{ animation: "scanDash 3s linear infinite" }}
      />
    </svg>
  );
}

// ─── Telemetry bar ────────────────────────────────────────────────────────────
function TelemetryBar({ label, value, colorHex, glowRgb, icon: Icon }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Icon size={10} style={{ color: colorHex, flexShrink: 0 }} />
      <span className="text-[9px] font-mono tracking-widest uppercase w-7 shrink-0"
        style={{ color: `rgba(${glowRgb},0.65)` }}>
        {label}
      </span>
      <div className="flex-1 h-[3px] rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,0.05)" }}>
        <div className="h-full rounded-full transition-all duration-700"
          style={{ width: `${value}%`, background: colorHex, boxShadow: `0 0 6px ${colorHex}` }} />
      </div>
      <span className="text-[9px] font-mono w-7 text-right shrink-0"
        style={{ color: `rgba(${glowRgb},0.5)` }}>
        {value}%
      </span>
    </div>
  );
}

// ─── Audio equalizer ──────────────────────────────────────────────────────────
function AudioEqualizer({ active, hex }) {
  return (
    <div className="flex items-end gap-[2px]" style={{ height: 14 }}>
      {[3,5,4,6,3,5].map((h, i) => (
        <div key={i} className="rounded-full"
          style={{
            width: 3,
            height: active ? `${h * 2.5}px` : "3px",
            background: hex,
            boxShadow: `0 0 4px ${hex}`,
            animation: active ? `eq-bounce ${0.38 + i * 0.07}s ease-in-out infinite alternate` : "none",
            transition: "height 0.3s",
          }}
        />
      ))}
    </div>
  );
}

// ─── Status Dial ──────────────────────────────────────────────────────────────
function StatusDial({ status, subText }) {
  const cfg         = STATE_CFG[status] ?? STATE_CFG.IDLE;
  const isThinking  = status === "THINKING";
  const isSpeaking  = status === "SPEAKING";
  const isListening = status === "LISTENING";
  const TICKS       = 60;

  const arcOffset = isThinking ? 0 : isSpeaking ? 60 : isListening ? 130 : 265;

  return (
    <div className="flex flex-col items-center gap-3 select-none w-full">
      {/* State pill */}
      <div className="flex items-center gap-2 px-4 py-1.5 rounded-full border font-mono text-xs tracking-widest uppercase"
        style={{
          borderColor: `rgba(${cfg.glow},0.45)`,
          background:  `rgba(${cfg.glow},0.07)`,
          color:        cfg.hex,
          boxShadow:   `0 0 14px rgba(${cfg.glow},0.25)`,
        }}
      >
        <AudioEqualizer active={isSpeaking || isListening} hex={cfg.hex} />
        <span className="w-2 h-2 rounded-full shrink-0"
          style={{ background: cfg.hex, boxShadow: `0 0 8px ${cfg.hex}`, animation: "pulse 1s ease-in-out infinite alternate" }} />
        {cfg.label}…
      </div>

      {/* Dial */}
      <div className="relative" style={{ width: 240, height: 128 }}>
        <svg width="240" height="128" viewBox="0 0 240 128">
          {Array.from({ length: TICKS }, (_, i) => {
            const a  = (Math.PI / (TICKS - 1)) * i - Math.PI;
            const r1 = 108, r2 = i % 5 === 0 ? 98 : 103, cx = 120, cy = 120;
            return (
              <line key={i}
                x1={cx + r1 * Math.cos(a)} y1={cy + r1 * Math.sin(a)}
                x2={cx + r2 * Math.cos(a)} y2={cy + r2 * Math.sin(a)}
                stroke={i % 5 === 0 ? `rgba(${cfg.glow},0.55)` : `rgba(${cfg.glow},0.18)`}
                strokeWidth={i % 5 === 0 ? 1.5 : 0.7}
              />
            );
          })}
          <path d="M 12,120 A 108,108 0 0,1 228,120" fill="none"
            stroke={`rgba(${cfg.glow},0.12)`} strokeWidth="2" />
          <path d="M 12,120 A 108,108 0 0,1 228,120" fill="none"
            stroke={cfg.hex} strokeWidth="2.5" strokeLinecap="round"
            strokeDasharray="340" strokeDashoffset={arcOffset}
            style={{ transition: "stroke-dashoffset 0.8s ease, stroke 0.5s", filter: `drop-shadow(0 0 5px ${cfg.hex})` }}
          />
          <text x="120" y="107" textAnchor="middle" fontFamily="monospace"
            fontSize="10" fill={`rgba(${cfg.glow},0.45)`} letterSpacing="3">SYS-CORE</text>
          <text x="120" y="94" textAnchor="middle" fontFamily="monospace"
            fontSize="8" fill={`rgba(${cfg.glow},0.25)`} letterSpacing="2">v4.1.7</text>
        </svg>
        <div className="absolute bottom-0 left-1/2 -translate-x-1/2 w-40 h-0.5 rounded-full blur-md"
          style={{ background: cfg.hex, opacity: 0.35 }} />
      </div>

      {subText && (
        <p className="font-mono text-[11px] text-center max-w-[260px] italic leading-relaxed"
          style={{ color: `rgba(${cfg.glow},0.7)`, textShadow: `0 0 8px rgba(${cfg.glow},0.4)` }}>
          "{subText}"
        </p>
      )}
    </div>
  );
}

// ─── Task Panel ───────────────────────────────────────────────────────────────
function TaskPanel({ onClose, onSend, status }) {
  const [input,   setInput]   = useState("");
  const [muted,   setMuted]   = useState(false);
  const [loading, setLoading] = useState(false);
  const [log,     setLog]     = useState([]);
  const logEndRef = useRef(null);
  const inputRef  = useRef(null);

  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 350); }, []);
  useEffect(() => { if (status === "SPEAKING") setLoading(false); }, [status]);
  useEffect(() => { logEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [log]);

  const addLog = (text) => {
    const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
    setLog(p => [...p.slice(-50), { id: Date.now(), ts, text }]);
  };

  // submit — used for custom input (respects loading guard)
  const submit = (text) => {
    const t = text.trim();
    if (!t || loading) return;
    addLog(`LUNA_EXEC // ${t.toUpperCase().substring(0, 36)}`);
    onSend(t);
    setInput("");
    setLoading(true);
    setTimeout(() => setLoading(false), 8000);
  };

  // submitQuick — quick tasks always fire, never blocked by loading state
  const submitQuick = (task) => {
    const t = task.cmd.trim();
    if (!t) return;
    if (task.mute) setMuted(m => !m);
    addLog(`QUICK // ${task.label.toUpperCase()}`);
    onSend(t);
    setLoading(true);
    setTimeout(() => setLoading(false), 8000);
  };

  return (
    <div className="flex flex-col h-full"
      style={{
        background: "linear-gradient(160deg, rgba(2,8,30,0.98) 0%, rgba(1,3,14,0.99) 100%)",
        borderLeft: "1px solid rgba(6,182,212,0.2)",
        backdropFilter: "blur(20px)",
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-cyan-500/10"
        style={{ background: "linear-gradient(180deg,rgba(6,182,212,0.06) 0%,transparent 100%)" }}>
        <div className="flex items-center gap-3">
          <div className="p-1.5 rounded-lg border border-cyan-400/25 bg-cyan-400/8">
            <Sparkles size={13} className="text-cyan-400" style={{ filter: "drop-shadow(0 0 4px #06b6d4)" }} />
          </div>
          <div>
            <p className="font-mono text-xs font-bold tracking-widest uppercase text-cyan-100">Task Input</p>
            <p className="font-mono text-[9px] tracking-wider" style={{ color: "rgba(6,182,212,0.45)" }}>Say “Luna” or “Hi Luna”</p>
          </div>
        </div>
        <button onClick={onClose}
          className="w-6 h-6 rounded flex items-center justify-center transition-all duration-200"
          style={{ border: "1px solid rgba(6,182,212,0.2)", background: "rgba(6,182,212,0.05)", color: "rgba(6,182,212,0.5)" }}
          onMouseEnter={e => { e.currentTarget.style.background="rgba(239,68,68,0.15)"; e.currentTarget.style.borderColor="rgba(239,68,68,0.4)"; e.currentTarget.style.color="#f87171"; }}
          onMouseLeave={e => { e.currentTarget.style.background="rgba(6,182,212,0.05)"; e.currentTarget.style.borderColor="rgba(6,182,212,0.2)"; e.currentTarget.style.color="rgba(6,182,212,0.5)"; }}
        ><X size={11} /></button>
      </div>

      {/* Quick task grid */}
      <div className="p-3 border-b border-cyan-500/10">
        <p className="font-mono text-[9px] tracking-widest uppercase mb-2" style={{ color: "rgba(6,182,212,0.35)" }}>Quick Tasks</p>
        <div className="grid grid-cols-2 gap-1.5">
          {QUICK_TASKS.map((q) => {
            const Icon = q.icon;
            const active = q.mute && muted;
            return (
              <button key={q.label} onClick={() => submitQuick(q)}
                className="flex items-center gap-2 px-2.5 py-2 rounded-lg border text-left transition-all duration-200 font-mono text-[10px] tracking-wide"
                style={{
                  border: active ? "1px solid rgba(239,68,68,0.5)" : "1px solid rgba(6,182,212,0.15)",
                  background: active ? "rgba(239,68,68,0.08)" : "rgba(6,182,212,0.04)",
                  color: active ? "#f87171" : "rgba(103,232,249,0.7)",
                }}
                onMouseEnter={e => { if (!active) { e.currentTarget.style.borderColor="rgba(6,182,212,0.45)"; e.currentTarget.style.background="rgba(6,182,212,0.1)"; e.currentTarget.style.color="#e0f7ff"; e.currentTarget.style.boxShadow="0 0 10px rgba(6,182,212,0.18)"; }}}
                onMouseLeave={e => { if (!active) { e.currentTarget.style.borderColor="rgba(6,182,212,0.15)"; e.currentTarget.style.background="rgba(6,182,212,0.04)"; e.currentTarget.style.color="rgba(103,232,249,0.7)"; e.currentTarget.style.boxShadow="none"; }}}
              >
                <Icon size={11} className="shrink-0" />
                <span>{q.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom input */}
      <div className="p-3 border-b border-cyan-500/10">
        <p className="font-mono text-[9px] tracking-widest uppercase mb-2" style={{ color: "rgba(6,182,212,0.35)" }}>Custom Task</p>
        <div className="rounded-lg border bg-black/40 transition-all duration-300"
          style={{ borderColor: input ? "rgba(6,182,212,0.45)" : "rgba(6,182,212,0.14)", boxShadow: input ? "0 0 14px rgba(6,182,212,0.12)" : "none" }}>
          <textarea ref={inputRef} value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key==="Enter"&&!e.shiftKey){e.preventDefault();submit(input);} }}
            placeholder={"Say “Luna” or type a task…\nLuna responds with voice"}
            rows={3}
            className="w-full bg-transparent p-3 font-mono text-xs resize-none outline-none leading-relaxed"
            style={{ color: "#e0f7ff" }}
          />
          <div className="flex items-center justify-between px-3 pb-2.5">
            <span className="font-mono text-[9px] tracking-wider" style={{ color: "rgba(6,182,212,0.22)" }}>↵ to send</span>
            <button onClick={() => submit(input)} disabled={!input.trim()||loading}
              className="flex items-center gap-1.5 px-3 py-1 rounded-md font-mono text-[10px] tracking-widest uppercase transition-all duration-200 disabled:opacity-30 disabled:cursor-not-allowed"
              style={{ border:"1px solid rgba(6,182,212,0.3)", background:"rgba(6,182,212,0.09)", color:"#67e8f9" }}
            >
              {loading
                ? <><span style={{ animation:"spin 0.8s linear infinite", display:"inline-block" }}>◌</span> Sending</>
                : <><ChevronRight size={10}/> Send</>}
            </button>
          </div>
        </div>
      </div>

      {/* Terminal log */}
      <div className="flex-1 flex flex-col overflow-hidden p-3">
        <p className="font-mono text-[9px] tracking-widest uppercase mb-2" style={{ color: "rgba(6,182,212,0.35)" }}>Activity Log</p>
        <div className="flex-1 overflow-y-auto rounded-lg p-2 space-y-0.5"
          style={{ border:"1px solid rgba(6,182,212,0.1)", background:"rgba(0,0,0,0.5)", scrollbarWidth:"thin", scrollbarColor:"rgba(6,182,212,0.12) transparent" }}>
          {log.length === 0
            ? <p className="font-mono text-[10px] italic text-center mt-4" style={{ color:"rgba(6,182,212,0.18)" }}>No activity yet</p>
            : log.map(l => (
              <div key={l.id} className="font-mono text-[10px] leading-relaxed">
                <span style={{ color:"rgba(6,182,212,0.38)" }}>[{l.ts}]</span>{" "}
                <span style={{ color:"rgba(103,232,249,0.8)" }}>{l.text}</span>
              </div>
            ))
          }
          <div ref={logEndRef} />
        </div>
      </div>

      <div className="px-4 py-2 border-t border-cyan-500/10 text-center">
        <span className="font-mono text-[9px] tracking-widest uppercase" style={{ color:"rgba(6,182,212,0.22)" }}>
          Input only · Luna responds with voice
        </span>
      </div>
    </div>
  );
}

// ─── Power button ─────────────────────────────────────────────────────────────
function PowerButton({ wsRef }) {
  const [armed, setArmed] = useState(false);
  const timer = useRef(null);
  const handle = () => {
    if (!armed) { setArmed(true); timer.current = setTimeout(()=>setArmed(false),3000); }
    else {
      clearTimeout(timer.current); setArmed(false);
      const ws = wsRef.current;
      if (ws && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:"shutdown"}));
      setTimeout(()=>{ if(window.luna?.isElectron) window.luna.close(); else window.close(); }, 800);
    }
  };
  return (
    <button onClick={handle}
      title={armed?"Click again to confirm shutdown":"Shut down LUNA"}
      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-mono text-[10px] tracking-widest uppercase transition-all duration-200"
      style={{
        border: armed?"1px solid rgba(239,68,68,0.65)":"1px solid rgba(255,255,255,0.1)",
        background: armed?"rgba(239,68,68,0.12)":"rgba(255,255,255,0.04)",
        color: armed?"#f87171":"rgba(148,163,184,0.7)",
        boxShadow: armed?"0 0 12px rgba(239,68,68,0.35)":"none",
      }}
    >
      <Power size={10} />
      {armed?"Confirm?":"Off"}
    </button>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────
export default function LunaInterface() {
  const [status,    setStatus]    = useState("IDLE");
  const [subText,   setSubText]   = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [cpu,       setCpu]       = useState(24);
  const [net,       setNet]       = useState(8);
  const wsRef    = useRef(null);
  const retryRef = useRef(null);

  // Telemetry simulation
  useEffect(() => {
    const id = setInterval(() => setCpu(Math.round(12 + Math.random() * 36)), 2200);
    return () => clearInterval(id);
  }, []);

  // WebSocket
  useEffect(() => {
    let delay = 2000, destroyed = false;
    const connect = () => {
      if (destroyed) return;
      let ws;
      try { ws = new WebSocket(WS_URL); } catch { return; }
      wsRef.current = ws;
      ws.onopen    = () => { delay = 2000; };
      ws.onmessage = e => {
        try {
          const d = JSON.parse(e.data);
          if (d.status && STATES.includes(d.status)) setStatus(d.status);
          if (typeof d.text === "string") setSubText(d.text);
          if (d.status === "IDLE") setTimeout(()=>setSubText(""), 4000);
        } catch {}
      };
      ws.onclose = () => {
        if (destroyed) return;
        retryRef.current = setTimeout(()=>{ delay=Math.min(delay*1.5,30000); connect(); }, delay);
      };
      ws.onerror = ()=>{};
    };
    connect();
    return () => { destroyed=true; clearTimeout(retryRef.current); wsRef.current?.close(); };
  }, []);

  const sendTask = useCallback((text) => {
    const ws = wsRef.current;
    if (ws && ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:"task",text}));
    setNet(60 + Math.round(Math.random()*35));
    setTimeout(()=>setNet(8+Math.round(Math.random()*12)), 2500);
    setStatus("THINKING");
    setTimeout(()=>setStatus(s=>s==="THINKING"?"IDLE":s), 2500);
  }, []);

  const cfg    = STATE_CFG[status] ?? STATE_CFG.IDLE;
  const isElec = typeof window !== "undefined" && window.luna?.isElectron;

  return (
    <div style={{ width:"100vw", height:"100vh", overflow:"hidden", display:"flex", flexDirection:"column", background:"#03030f", color:"#e2e8f0", fontFamily:"monospace" }}>

      {/* CRT + grid overlay */}
      <div style={{ position:"fixed", inset:0, pointerEvents:"none", zIndex:0,
        backgroundImage:`linear-gradient(rgba(18,16,16,0) 50%,rgba(0,0,0,0.2) 50%),linear-gradient(90deg,rgba(255,0,0,0.03),rgba(0,255,0,0.012),rgba(0,0,255,0.03)),linear-gradient(rgba(6,182,212,0.016) 1px,transparent 1px),linear-gradient(90deg,rgba(6,182,212,0.016) 1px,transparent 1px)`,
        backgroundSize:"100% 4px,3px 100%,48px 48px,48px 48px"}} />
      <div style={{ position:"fixed", inset:0, pointerEvents:"none", zIndex:0,
        background:"radial-gradient(ellipse 65% 55% at 38% 55%, rgba(88,28,135,0.1) 0%, transparent 70%)" }} />

      {/* ══ TITLE BAR ══ */}
      <div className="relative z-20 flex items-center gap-5 px-5 py-1.5 border-b border-cyan-500/10 shrink-0"
        style={{ background:"rgba(1,5,20,0.92)", backdropFilter:"blur(10px)", WebkitAppRegion:"drag" }}>

        {/* Logo + name */}
        <div className="flex items-center gap-2 shrink-0" style={{ WebkitAppRegion:"no-drag" }}>
          <div className="relative" style={{ width: 28, height: 28 }}>
            {/* Glow ring behind the logo */}
            <div className="absolute inset-0 rounded-full blur-md"
              style={{ background: `rgba(${cfg.glow},0.5)` }} />
            <img
              src="./luna-logo.png"
              alt="Luna"
              style={{
                position: "relative",
                width: 28, height: 28,
                borderRadius: "50%",
                objectFit: "contain",
                border: `1px solid rgba(${cfg.glow},0.45)`,
                filter: `drop-shadow(0 0 6px rgba(${cfg.glow},0.8))`,
              }}
            />
          </div>
          <span className="font-mono text-[11px] font-bold tracking-[0.3em] uppercase"
            style={{ color:cfg.hex, textShadow:`0 0 10px rgba(${cfg.glow},0.5)` }}>LUNA</span>
          <span className="font-mono text-[9px] tracking-widest" style={{ color:"rgba(100,116,139,0.6)" }}>v4.1.7</span>
        </div>

        {/* Telemetry */}
        <div style={{ flex:1, display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:"0 20px", WebkitAppRegion:"no-drag" }}>
          <TelemetryBar label="CPU" value={cpu} colorHex="#06b6d4" glowRgb="6,182,212"   icon={Cpu}        />
          <TelemetryBar label="RAM" value={64}  colorHex="#a855f7" glowRgb="168,85,247"  icon={MemoryStick}/>
          <TelemetryBar label="NET" value={net} colorHex="#f97316" glowRgb="249,115,22"  icon={Wifi}       />
        </div>

        {/* Right controls */}
        <div className="flex items-center gap-2 shrink-0" style={{ WebkitAppRegion:"no-drag" }}>
          {[{l:"Online",c:"#22c55e",g:"34,197,94"},{l:"OpenRouter",c:"#a855f7",g:"168,85,247"}].map(b=>(
            <div key={b.l} className="flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-mono text-[9px] tracking-widest uppercase"
              style={{ borderColor:`rgba(${b.g},0.38)`, background:`rgba(${b.g},0.06)`, color:b.c }}>
              <span className="w-1.5 h-1.5 rounded-full" style={{ background:b.c, animation:"pulse 1.5s ease-in-out infinite alternate" }}/>
              {b.l}
            </div>
          ))}
          <PowerButton wsRef={wsRef} />
          {isElec && (
            <div className="flex gap-1">
              <button onClick={()=>window.luna.minimize()}
                className="w-6 h-6 rounded flex items-center justify-center transition-all duration-150"
                style={{ border:"1px solid rgba(255,255,255,0.08)", background:"rgba(255,255,255,0.04)", color:"rgba(148,163,184,0.6)" }}
                onMouseEnter={e=>{e.currentTarget.style.background="rgba(234,179,8,0.18)";e.currentTarget.style.color="#fde047";}}
                onMouseLeave={e=>{e.currentTarget.style.background="rgba(255,255,255,0.04)";e.currentTarget.style.color="rgba(148,163,184,0.6)";}}>
                <Minus size={10}/>
              </button>
              <button onClick={()=>window.luna.close()}
                className="w-6 h-6 rounded flex items-center justify-center transition-all duration-150"
                style={{ border:"1px solid rgba(255,255,255,0.08)", background:"rgba(255,255,255,0.04)", color:"rgba(148,163,184,0.6)" }}
                onMouseEnter={e=>{e.currentTarget.style.background="rgba(239,68,68,0.2)";e.currentTarget.style.color="#f87171";}}
                onMouseLeave={e=>{e.currentTarget.style.background="rgba(255,255,255,0.04)";e.currentTarget.style.color="rgba(148,163,184,0.6)";}}>
                <X size={10}/>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ══ MAIN BODY ══ */}
      <div className="relative z-10 flex-1 flex overflow-hidden">

        {/* LEFT: Holographic face-mesh */}
        <div className="flex-1 flex items-center justify-center p-6 min-w-0">
          <div className="relative flex flex-col items-center gap-4" style={{ width:"min(340px,45vw)" }}>
            {/* Neon frame */}
            <div className="relative w-full" style={{ aspectRatio:"3/4" }}>
              <div className="absolute inset-0 rounded-2xl"
                style={{ border:`1px solid rgba(${cfg.glow},0.2)`,
                  boxShadow:`0 0 24px rgba(${cfg.glow},0.1), inset 0 0 50px rgba(${cfg.glow},0.03)` }} />
              {/* Corner brackets */}
              {[["top-0 left-0","top-0 left-0"],["top-0 right-0","top-0 right-0"],
                ["bottom-0 left-0","bottom-0 left-0"],["bottom-0 right-0","bottom-0 right-0"]
              ].map(([p],i)=>(
                <div key={i} className={`absolute ${p} w-5 h-5`}
                  style={{
                    borderTop:   i<2?`2px solid rgba(${cfg.glow},0.55)`:"none",
                    borderBottom:i>=2?`2px solid rgba(${cfg.glow},0.55)`:"none",
                    borderLeft:  i%2===0?`2px solid rgba(${cfg.glow},0.55)`:"none",
                    borderRight: i%2===1?`2px solid rgba(${cfg.glow},0.55)`:"none",
                  }}
                />
              ))}
              {/* Scan sweep */}
              <div className="absolute inset-0 overflow-hidden rounded-2xl pointer-events-none">
                <div className="absolute left-0 right-0 h-px"
                  style={{ background:`linear-gradient(90deg,transparent,rgba(${cfg.glow},0.5) 50%,transparent)`, animation:"scanSweep 5s linear infinite" }} />
              </div>
              {/* Face mesh SVG */}
              <div className="absolute inset-6">
                <HoloFace status={status} />
              </div>
              {/* Frame label */}
              <div className="absolute bottom-2 left-0 right-0 flex justify-center">
                <span className="font-mono text-[9px] tracking-widest uppercase"
                  style={{ color:`rgba(${cfg.glow},0.35)` }}>
                  NEURAL MESH · {status}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* CENTER: Status dial */}
        <div className="flex flex-col items-center justify-center px-4 py-6 shrink-0" style={{ width:300 }}>
          {/* State glow orb (pure CSS, no image) */}
          <div className="relative mb-5" style={{ width:100, height:100 }}>
            <div className="absolute inset-0 rounded-full blur-2xl"
              style={{ background:`rgba(${cfg.glow},0.25)`, animation:"breathSlow 3s ease-in-out infinite alternate" }} />
            <div className="absolute inset-3 rounded-full border flex items-center justify-center"
              style={{
                borderColor:`rgba(${cfg.glow},0.4)`,
                background:`radial-gradient(circle at 38% 35%, rgba(${cfg.glow},0.18) 0%, rgba(2,6,20,0.95) 70%)`,
                boxShadow:`0 0 30px rgba(${cfg.glow},0.3), inset 0 0 20px rgba(${cfg.glow},0.06)`,
                animation: status==="THINKING" ? "vibrateCore 0.15s ease-in-out infinite" : "breathSlow 3s ease-in-out infinite alternate",
              }}>
              <Sparkles size={22} style={{ color:cfg.hex, filter:`drop-shadow(0 0 8px ${cfg.hex})` }} />
            </div>
          </div>

          <StatusDial status={status} subText={subText} />

          <p className="mt-5 font-mono text-[9px] tracking-widest uppercase text-center"
            style={{ color:"rgba(71,85,105,0.7)" }}>
            OpenRouter AI · Local speech
          </p>
        </div>

        {/* RIGHT: Task panel — slides in/out */}
        <div style={{
          width: panelOpen ? 320 : 0,
          flexShrink: 0,
          overflow: "hidden",
          transition: "width 0.4s cubic-bezier(0.4,0,0.2,1)",
        }}>
          <div style={{ width:320, height:"100%" }}>
            <TaskPanel onClose={()=>setPanelOpen(false)} onSend={sendTask} status={status} />
          </div>
        </div>
      </div>

      {/* ══ VERTICAL NEON TAB (when panel closed) ══ */}
      {!panelOpen && (
        <button onClick={()=>setPanelOpen(true)}
          className="fixed right-0 top-1/2 -translate-y-1/2 z-50 flex flex-col items-center justify-center gap-2 py-4 px-2 rounded-l-xl transition-all duration-300"
          style={{
            border:"1px solid rgba(6,182,212,0.35)", borderRight:"none",
            background:"rgba(2,8,30,0.92)", backdropFilter:"blur(12px)",
            boxShadow:"-4px 0 20px rgba(6,182,212,0.12)",
          }}
          onMouseEnter={e=>{e.currentTarget.style.boxShadow="-4px 0 28px rgba(6,182,212,0.3)"; e.currentTarget.style.borderColor="rgba(6,182,212,0.6)";}}
          onMouseLeave={e=>{e.currentTarget.style.boxShadow="-4px 0 20px rgba(6,182,212,0.12)"; e.currentTarget.style.borderColor="rgba(6,182,212,0.35)";}}
        >
          {/* Ping ring */}
          <div className="relative flex items-center justify-center" style={{ width:18, height:18 }}>
            <div className="absolute inset-0 rounded-full" style={{ border:"1px solid rgba(6,182,212,0.45)", animation:"ping 1.8s cubic-bezier(0,0,0.2,1) infinite" }}/>
            <Zap size={11} style={{ color:"#06b6d4", filter:"drop-shadow(0 0 4px #06b6d4)" }} />
          </div>
          {/* Rotated text */}
          <span className="font-mono text-[9px] tracking-widest uppercase"
            style={{ writingMode:"vertical-rl", textOrientation:"mixed", color:"rgba(6,182,212,0.75)", transform:"rotate(180deg)", letterSpacing:"0.25em" }}>
            LUNA ACTIVE
          </span>
        </button>
      )}

      {/* Global keyframes */}
      <style>{`
        @keyframes meshDrift {
          0%   { transform: perspective(900px) rotateX(2deg)  rotateY(-3deg) translateY(0px);   }
          100% { transform: perspective(900px) rotateX(-2deg) rotateY(3deg)  translateY(-6px);  }
        }
        @keyframes nodePulse {
          from { opacity: 0.25; }
          to   { opacity: 0.75; }
        }
        @keyframes breathSlow {
          from { opacity: 0.7;  transform: scale(0.94); }
          to   { opacity: 1;    transform: scale(1.06); }
        }
        @keyframes vibrateCore {
          0%   { transform: scale(1)    translate(0,0);       }
          25%  { transform: scale(1.04) translate(-1px,1px);  }
          50%  { transform: scale(0.97) translate(1px,-1px);  }
          75%  { transform: scale(1.03) translate(-1px,-1px); }
          100% { transform: scale(1)    translate(0,0);       }
        }
        @keyframes pulse {
          from { opacity: 0.55; }
          to   { opacity: 1;    }
        }
        @keyframes ping {
          0%        { transform: scale(1);   opacity: 1; }
          75%, 100% { transform: scale(2.4); opacity: 0; }
        }
        @keyframes scanSweep {
          0%   { top: -2px; opacity: 0; }
          5%   { opacity: 1; }
          95%  { opacity: 1; }
          100% { top: 100%;  opacity: 0; }
        }
        @keyframes scanDash {
          from { stroke-dashoffset: 0;   }
          to   { stroke-dashoffset: -60; }
        }
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        @keyframes eq-bounce {
          from { transform: scaleY(0.25); }
          to   { transform: scaleY(1);    }
        }
        * { scrollbar-width: thin; scrollbar-color: rgba(6,182,212,0.12) transparent; }
        *::-webkit-scrollbar       { width: 3px; }
        *::-webkit-scrollbar-track { background: transparent; }
        *::-webkit-scrollbar-thumb { background: rgba(6,182,212,0.18); border-radius: 2px; }
      `}</style>
    </div>
  );
}
