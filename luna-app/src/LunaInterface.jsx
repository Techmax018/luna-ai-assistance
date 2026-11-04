import { useState, useEffect, useRef } from "react";

// ─── State machine ────────────────────────────────────────────────────────────
const STATES = ["IDLE", "LISTENING", "THINKING", "SPEAKING"];

// Per-state colour tokens
const THEME = {
  IDLE:      { primary:"#3b82f6", secondary:"#1e3a8a", glow:"59,130,246",  ring:"rgba(59,130,246,",  label:"Awaiting…",   pulse:false },
  LISTENING: { primary:"#06b6d4", secondary:"#0e7490", glow:"6,182,212",   ring:"rgba(6,182,212,",   label:"Listening…",  pulse:true  },
  THINKING:  { primary:"#a78bfa", secondary:"#6d28d9", glow:"139,92,246",  ring:"rgba(139,92,246,",  label:"Thinking…",   pulse:false },
  SPEAKING:  { primary:"#60a5fa", secondary:"#1d4ed8", glow:"96,165,250",  ring:"rgba(96,165,250,",  label:"Speaking…",   pulse:false },
};

// ─── Aurora background canvas ─────────────────────────────────────────────────
function AuroraBG({ status, mousePos }) {
  const canvasRef = useRef(null);
  const mouseRef  = useRef(mousePos);
  const statusRef = useRef(status);

  useEffect(() => { mouseRef.current  = mousePos; }, [mousePos]);
  useEffect(() => { statusRef.current = status;   }, [status]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    let raf;

    const resize = () => { canvas.width = canvas.offsetWidth; canvas.height = canvas.offsetHeight; };
    resize();
    window.addEventListener("resize", resize);

    // Constellation dots
    const dots = Array.from({ length: 130 }, () => ({
      x:  Math.random() * canvas.width,
      y:  Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.18,
      vy: (Math.random() - 0.5) * 0.18,
      r:  Math.random() * 1.6 + 0.3,
      accent: Math.random() > 0.8,
    }));

    // Aurora blobs
    const blobs = [
      { x: 0.2, y: 0.3, r: 0.35, hue: "56,189,248",  speed: 0.00018 },
      { x: 0.8, y: 0.2, r: 0.28, hue: "167,139,250", speed: 0.00022 },
      { x: 0.5, y: 0.8, r: 0.30, hue: "34,211,238",  speed: 0.00015 },
      { x: 0.15,y: 0.7, r: 0.22, hue: "129,140,248", speed: 0.00020 },
    ];
    let t = 0;

    const draw = (ts) => {
      t = ts;
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);

      const theme = THEME[statusRef.current] ?? THEME.IDLE;
      const { x: mx, y: my } = mouseRef.current;

      // ── Aurora glow blobs ──
      blobs.forEach((b, i) => {
        const bx = (b.x + Math.sin(ts * b.speed + i) * 0.12) * W;
        const by = (b.y + Math.cos(ts * b.speed * 0.7 + i) * 0.10) * H;
        const br = b.r * Math.min(W, H);
        const gr = ctx.createRadialGradient(bx, by, 0, bx, by, br);
        gr.addColorStop(0,   `rgba(${b.hue},0.08)`);
        gr.addColorStop(0.5, `rgba(${b.hue},0.04)`);
        gr.addColorStop(1,   `rgba(${b.hue},0)`);
        ctx.fillStyle = gr;
        ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
      });

      // ── Constellation dots + repel ──
      dots.forEach(d => {
        d.x += d.vx; d.y += d.vy;
        if (d.x < 0) d.x = W; if (d.x > W) d.x = 0;
        if (d.y < 0) d.y = H; if (d.y > H) d.y = 0;
        if (mx > 0) {
          const dx = d.x - mx, dy = d.y - my;
          const dist = Math.sqrt(dx*dx + dy*dy);
          if (dist < 100) { d.x += (dx/dist)*0.7; d.y += (dy/dist)*0.7; }
        }
      });

      // ── Constellation lines ──
      for (let i = 0; i < dots.length; i++) {
        for (let j = i+1; j < dots.length; j++) {
          const dx = dots[i].x-dots[j].x, dy = dots[i].y-dots[j].y;
          const dd = Math.sqrt(dx*dx+dy*dy);
          if (dd < 130) {
            const a = (1-dd/130) * 0.22;
            ctx.strokeStyle = `${theme.ring}${a})`;
            ctx.lineWidth = 0.5;
            ctx.beginPath(); ctx.moveTo(dots[i].x,dots[i].y); ctx.lineTo(dots[j].x,dots[j].y); ctx.stroke();
          }
        }
      }

      // ── Dot fill ──
      dots.forEach(d => {
        ctx.beginPath(); ctx.arc(d.x,d.y,d.r,0,Math.PI*2);
        ctx.fillStyle = d.accent ? "rgba(167,139,250,0.8)" : `${theme.ring}0.75)`;
        ctx.shadowColor = d.accent ? "#a78bfa" : theme.primary;
        ctx.shadowBlur = 5;
        ctx.fill();
      });

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); };
  }, []);

  return <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />;
}

// ─── Floating polyhedra ───────────────────────────────────────────────────────
function Poly({ style, color = "blue" }) {
  const pts  = color==="blue" ? [[30,5],[55,2],[75,20],[70,45],[45,55],[10,40],[5,18]]
                               : [[10,8],[40,3],[60,15],[55,42],[30,50],[5,35],[0,15]];
  const edges = [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[0,3],[1,4],[2,5],[3,6],[4,6],[5,6]];
  const stroke = color==="blue" ? "rgba(96,165,250,0.4)"  : "rgba(167,139,250,0.4)";
  const glow   = color==="blue" ? "#60a5fa"               : "#a78bfa";
  return (
    <div className="absolute pointer-events-none" style={style}>
      <svg width="80" height="60" viewBox="0 0 80 60" style={{ filter:`drop-shadow(0 0 5px ${glow})` }}>
        {edges.map(([a,b],i) => pts[a]&&pts[b] ?
          <line key={i} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} stroke={stroke} strokeWidth="0.9"/> : null)}
        {pts.map(([x,y],i) =>
          <circle key={i} cx={x} cy={y} r="1.6" fill={glow} style={{ filter:`drop-shadow(0 0 3px ${glow})` }}/>)}
      </svg>
    </div>
  );
}

// ─── Core Orb ─────────────────────────────────────────────────────────────────
function CoreOrb({ status, onClick, tilt }) {
  const theme = THEME[status] ?? THEME.IDLE;
  const g  = theme.glow;
  const isListening = status === "LISTENING";
  const isThinking  = status === "THINKING";
  const isSpeaking  = status === "SPEAKING";
  const isIdle      = status === "IDLE";

  return (
    <div onClick={onClick} className="relative flex items-center justify-center cursor-pointer select-none"
      style={{
        width:480, height:480,
        transform:`perspective(1000px) rotateX(${tilt.y}deg) rotateY(${tilt.x}deg)`,
        transformStyle:"preserve-3d", transition:"transform 0.07s linear",
      }}>

      {/* Wide bloom */}
      <div className="absolute pointer-events-none" style={{
        inset:-60, borderRadius:"50%",
        background:`radial-gradient(circle, rgba(${g},0.13) 0%, rgba(${g},0.04) 50%, transparent 72%)`,
        filter:"blur(28px)", transition:"background 0.7s",
      }}/>

      {/* Outermost dashed ring */}
      <div className="absolute inset-0 rounded-full pointer-events-none" style={{
        border:`1px dashed rgba(${g},${isListening?"0.6":"0.22"})`,
        boxShadow:`0 0 ${isListening?"24px":"8px"} rgba(${g},${isListening?"0.4":"0.08"})`,
        animation:`orbSpin ${isListening?"3s":"24s"} linear infinite`,
        transition:"border-color 0.7s,box-shadow 0.7s",
      }}/>

      {/* Second ring */}
      <div className="absolute rounded-full pointer-events-none" style={{
        inset:20, border:`1.5px solid rgba(${g},${isListening?"0.65":"0.2"})`,
        boxShadow:`0 0 ${isListening?"28px":"8px"} rgba(${g},${isListening?"0.45":"0.08"})`,
        animation:`orbSpin ${isListening?"2s":"16s"} linear infinite reverse`,
        transition:"border-color 0.7s,box-shadow 0.7s",
      }}/>

      {/* Red arc segments */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 480 480"
        style={{ filter:isListening?"drop-shadow(0 0 14px rgba(244,63,94,1))":"drop-shadow(0 0 9px rgba(255,60,60,0.85))", transition:"filter 0.5s" }}>
        <path d="M 296,18 A 222,222 0 0,1 434,148"  fill="none" stroke={isListening?"#f43f5e":"#ff3c3c"} strokeWidth="5.5" strokeLinecap="round"/>
        <path d="M 184,18 A 222,222 0 0,0 46,148"   fill="none" stroke={isListening?"#f43f5e":"#ff3c3c"} strokeWidth="5.5" strokeLinecap="round"/>
        <path d="M 410,330 A 222,222 0 0,1 296,462"  fill="none" stroke={isListening?"#f43f5e":"#ff3c3c"} strokeWidth="5.5" strokeLinecap="round"/>
        <path d="M 70,330 A 222,222 0 0,0 184,462"   fill="none" stroke={isListening?"#f43f5e":"#ff3c3c"} strokeWidth="5.5" strokeLinecap="round"/>
        {[[240,8,240,24],[240,456,240,472],[8,240,24,240],[456,240,472,240]].map(([x1,y1,x2,y2],i)=>(
          <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={isListening?"#f43f5e":"#ff3c3c"} strokeWidth="3.5" strokeLinecap="round"/>
        ))}
      </svg>

      {/* Mid ring */}
      <div className="absolute rounded-full pointer-events-none" style={{
        inset:50, border:`1px solid rgba(${g},0.16)`,
        animation:`orbSpin ${isSpeaking?"4s":"22s"} linear infinite`,
        transition:"border-color 0.7s",
      }}/>

      {/* Inner dashed orbit */}
      <div className="absolute rounded-full pointer-events-none" style={{
        inset:78, border:`1px dashed rgba(${g},0.12)`, animation:"orbSpin 40s linear infinite reverse",
      }}/>

      {/* Orb glass body */}
      <div className="absolute rounded-full pointer-events-none" style={{
        inset:104,
        background:`radial-gradient(circle at 38% 35%, rgba(${g},0.2) 0%, rgba(${g},0.08) 40%, rgba(8,12,32,0.94) 72%, rgba(4,6,16,0.98) 100%)`,
        boxShadow:`0 0 55px rgba(${g},0.42), 0 0 110px rgba(${g},0.15), inset 0 0 45px rgba(${g},0.1), inset 0 1px 0 rgba(255,255,255,0.05)`,
        border:`1px solid rgba(${g},0.32)`,
        transition:"background 0.7s,box-shadow 0.7s,border-color 0.7s",
      }}>
        {/* Neural mesh */}
        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full" style={{ opacity:0.65 }}>
          {[[[50,15],[72,28]],[[50,15],[28,28]],[[50,15],[50,42]],
            [[72,28],[62,52]],[[72,28],[50,42]],[[28,28],[38,52]],
            [[28,28],[50,42]],[[62,52],[50,42]],[[62,52],[50,70]],
            [[38,52],[50,42]],[[38,52],[50,70]],
            [[50,70],[50,86]],[[50,70],[64,80]],[[50,70],[36,80]]
          ].map(([[x1,y1],[x2,y2]],i)=>(
            <line key={i} x1={x1} y1={y1} x2={x2} y2={y2}
              stroke={`rgba(${g},0.38)`} strokeWidth="0.7" style={{ transition:"stroke 0.7s" }}/>
          ))}
          {[[50,15],[72,28],[28,28],[62,52],[38,52],[50,42],[64,80],[36,80],[50,86],[50,70]].map(([cx,cy],i)=>(
            <circle key={i} cx={cx} cy={cy} r={i===5?2.2:1.0}
              fill={i%5===0?"rgba(255,220,60,0.9)":`rgba(${g},0.85)`} style={{ transition:"fill 0.7s" }}/>
          ))}
        </svg>
        {/* HUD ticks */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100">
          {Array.from({length:32},(_,i)=>{
            const rad=(i/32)*Math.PI*2, len=i%8===0?9:i%4===0?5.5:3, r=48;
            return <line key={i} x1={50+r*Math.cos(rad)} y1={50+r*Math.sin(rad)}
              x2={50+(r-len)*Math.cos(rad)} y2={50+(r-len)*Math.sin(rad)}
              stroke={`rgba(${g},0.35)`} strokeWidth="0.8" strokeLinecap="round"
              style={{ transition:"stroke 0.7s" }}/>;
          })}
        </svg>
      </div>

      {/* Luna logo center */}
      <img src="/luna-logo.png" alt="Luna" className="absolute pointer-events-none select-none"
        style={{
          width:130, height:130, objectFit:"contain", borderRadius:"50%", zIndex:10,
          animation: isIdle      ? "breathSlow 3.5s ease-in-out infinite alternate"
                   : isListening ? "breathFast 0.55s ease-in-out infinite alternate"
                   : isThinking  ? "vibrateCore 0.16s ease-in-out infinite"
                   :               "breathMed 0.75s ease-in-out infinite alternate",
          filter: isListening
            ? "drop-shadow(0 0 20px rgba(244,63,94,1)) drop-shadow(0 0 40px rgba(244,63,94,0.6)) brightness(1.15)"
            : `drop-shadow(0 0 18px rgba(${g},0.95)) drop-shadow(0 0 38px rgba(${g},0.45)) brightness(${isSpeaking?"1.18":"1.06"})`,
          transition:"filter 0.5s",
        }}
      />

      {/* Listening pulse ring */}
      {isListening && (
        <div className="absolute rounded-full pointer-events-none animate-ping"
          style={{ inset:94, border:"2px solid rgba(244,63,94,0.5)", animationDuration:"0.85s" }}/>
      )}

      {/* Speaking wave rings */}
      {isSpeaking && [0,0.22,0.44].map((delay,i)=>(
        <div key={i} className="absolute rounded-full pointer-events-none animate-ping"
          style={{ inset:74+i*14, border:`1.5px solid rgba(${g},${0.42-i*0.1})`, animationDuration:"1.05s", animationDelay:`${delay}s` }}/>
      ))}

      {/* Thinking shimmer */}
      {isThinking && (
        <div className="absolute rounded-full pointer-events-none"
          style={{ inset:60, border:`1px solid rgba(${g},0.42)`, animation:"orbSpin 2.5s linear infinite, vibrateRing 0.13s ease-in-out infinite" }}/>
      )}

      {/* Status dot */}
      <div className="absolute bottom-14 right-14 w-3.5 h-3.5 rounded-full animate-pulse pointer-events-none"
        style={{
          background:  isListening ? "#f43f5e" : theme.primary,
          boxShadow:   isListening ? "0 0 14px rgba(244,63,94,1)" : `0 0 14px rgba(${g},1)`,
          transition:"all 0.3s",
        }}/>
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function LunaInterface() {
  const [status,   setStatus]   = useState("IDLE");
  const [subText,  setSubText]  = useState("");
  const [tilt,     setTilt]     = useState({ x:0, y:0 });
  const [mousePos, setMousePos] = useState({ x:-999, y:-999 });
  const wsRef    = useRef(null);
  const retryRef = useRef(null);

  // Mouse tracking
  useEffect(() => {
    const fn = e => {
      const cx = window.innerWidth/2, cy = window.innerHeight/2;
      setTilt({ x:((e.clientX-cx)/cx)*14, y:-((e.clientY-cy)/cy)*11 });
      setMousePos({ x:e.clientX, y:e.clientY });
    };
    window.addEventListener("mousemove", fn);
    return () => window.removeEventListener("mousemove", fn);
  }, []);

  // WebSocket with exponential backoff
  useEffect(() => {
    let delay = 2000, destroyed = false;
    const connect = () => {
      if (destroyed) return;
      let ws;
      try { ws = new WebSocket("ws://127.0.0.1:8000/voice-stream"); } catch { return; }
      wsRef.current = ws;
      ws.onopen    = () => { delay = 2000; };
      ws.onmessage = e => {
        try {
          const d = JSON.parse(e.data);
          if (d.status && STATES.includes(d.status)) setStatus(d.status);
          if (typeof d.text === "string") setSubText(d.text);
          if (d.status === "IDLE") setTimeout(() => setSubText(""), 3000);
        } catch {}
      };
      ws.onclose = () => {
        if (destroyed) return;
        retryRef.current = setTimeout(() => { delay = Math.min(delay*1.5,30000); connect(); }, delay);
      };
      ws.onerror = () => {};
    };
    connect();
    return () => { destroyed=true; clearTimeout(retryRef.current); wsRef.current?.close(); };
  }, []);

  // Click = cycle states for debug
  const handleOrbClick = () => setStatus(p => STATES[(STATES.indexOf(p)+1)%STATES.length]);

  const theme = THEME[status] ?? THEME.IDLE;

  return (
    <div className="h-screen w-full overflow-hidden relative flex flex-col items-center justify-center select-none"
      style={{ background:"radial-gradient(ellipse at 50% 30%, #07112a 0%, #040a18 45%, #020408 100%)" }}>

      {/* Aurora background */}
      <AuroraBG status={status} mousePos={mousePos} />

      {/* Tech grid */}
      <div className="absolute inset-0 pointer-events-none" style={{
        backgroundImage:"linear-gradient(rgba(96,165,250,0.022) 1px,transparent 1px),linear-gradient(90deg,rgba(96,165,250,0.022) 1px,transparent 1px)",
        backgroundSize:"52px 52px",
      }}/>

      {/* Scan sweep */}
      <div className="absolute pointer-events-none overflow-hidden inset-0" style={{ zIndex:2 }}>
        <div style={{
          position:"absolute", left:0, right:0, height:"1px",
          background:"linear-gradient(90deg,transparent,rgba(96,165,250,0.15) 40%,rgba(6,182,212,0.22) 50%,rgba(96,165,250,0.15) 60%,transparent)",
          animation:"scanSweep 9s linear infinite",
        }}/>
      </div>

      {/* Vignette */}
      <div className="absolute inset-0 pointer-events-none" style={{
        background:"radial-gradient(ellipse at 50% 50%, transparent 38%, rgba(2,4,10,0.75) 100%)",
      }}/>

      {/* Corner polyhedra */}
      <Poly color="blue"   style={{ top:"6%",   left:"1.5%",  animation:"floatA 9s ease-in-out infinite" }}/>
      <Poly color="purple" style={{ top:"5%",   right:"2%",   animation:"floatB 12s ease-in-out infinite" }}/>
      <Poly color="purple" style={{ bottom:"9%",left:"2.5%",  animation:"floatB 14s ease-in-out infinite" }}/>
      <Poly color="blue"   style={{ bottom:"7%",right:"1.5%", animation:"floatA 10s ease-in-out infinite" }}/>

      {/* Header — logo + title */}
      <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between px-8 py-4 pointer-events-none"
        style={{ background:"linear-gradient(180deg, rgba(2,6,18,0.85) 0%, transparent 100%)", backdropFilter:"blur(2px)" }}>
        {/* Left: logo + name */}
        <div className="flex items-center gap-3">
          <img src="/luna-logo.png" alt="Luna" style={{
            width:44, height:44, objectFit:"contain",
            filter:`drop-shadow(0 0 8px rgba(${theme.glow},0.9)) drop-shadow(0 0 18px rgba(${theme.glow},0.4))`,
            transition:"filter 0.6s",
          }}/>
          <div>
            <div style={{
              fontFamily:"monospace", fontSize:"17px", fontWeight:800, letterSpacing:"0.3em",
              color:"#e0f7ff", textShadow:`0 0 14px rgba(${theme.glow},0.8), 0 0 30px rgba(${theme.glow},0.3)`,
              textTransform:"uppercase", transition:"text-shadow 0.6s",
            }}>LUNA</div>
            <div style={{ fontFamily:"monospace", fontSize:"9px", letterSpacing:"0.2em", color:`rgba(${theme.glow},0.5)`, textTransform:"uppercase", transition:"color 0.6s" }}>
              Neural Core · v4.1.7
            </div>
          </div>
        </div>

        {/* Right: status badges */}
        <div className="flex items-center gap-2">
          {[
            { label:"Online",         color:"#22c55e", glow:"34,197,94"   },
            { label:"Voice Active",   color:theme.primary, glow:theme.glow },
            { label:"OpenRouter",     color:"#a78bfa", glow:"167,139,250"  },
          ].map(b => (
            <div key={b.label} style={{
              padding:"3px 10px", borderRadius:999,
              border:`1px solid rgba(${b.glow},0.45)`,
              background:`rgba(${b.glow},0.08)`,
              fontSize:"9px", fontFamily:"monospace", letterSpacing:"0.15em",
              color:b.color, textTransform:"uppercase",
              boxShadow:`0 0 8px rgba(${b.glow},0.3)`,
              display:"flex", alignItems:"center", gap:5,
            }}>
              <span style={{ width:5,height:5,borderRadius:"50%",background:b.color,boxShadow:`0 0 6px ${b.color}`,display:"inline-block",animation:"breathFast 1.5s ease-in-out infinite alternate" }}/>
              {b.label}
            </div>
          ))}
        </div>
      </div>

      {/* Central orb */}
      <div className="relative z-10 mt-8">
        <CoreOrb status={status} onClick={handleOrbClick} tilt={tilt} />
      </div>

      {/* Status display below orb */}
      <div className="relative z-10 mt-5 flex flex-col items-center gap-2" style={{ minHeight:56 }}>
        {/* State pill */}
        <div style={{
          padding:"6px 20px", borderRadius:999,
          border:`1px solid rgba(${theme.glow},${status==="IDLE"?"0.25":"0.55"})`,
          background:`rgba(${theme.glow},${status==="IDLE"?"0.05":"0.1"})`,
          boxShadow: status!=="IDLE" ? `0 0 14px rgba(${theme.glow},0.3)` : "none",
          display:"flex", alignItems:"center", gap:8,
          transition:"all 0.5s",
        }}>
          <span style={{
            width:7, height:7, borderRadius:"50%",
            background: status==="LISTENING" ? "#f43f5e" : theme.primary,
            boxShadow:  status==="LISTENING" ? "0 0 8px #f43f5e" : `0 0 8px ${theme.primary}`,
            animation:"breathFast 0.8s ease-in-out infinite alternate",
            transition:"background 0.3s, box-shadow 0.3s",
          }}/>
          <span style={{
            fontFamily:"monospace", fontSize:"11px", letterSpacing:"0.2em", textTransform:"uppercase",
            color: status==="LISTENING" ? "#fca5a5" : status==="IDLE" ? "rgba(148,163,184,0.8)" : "#e0f7ff",
            transition:"color 0.3s",
          }}>{theme.label}</span>
        </div>

        {/* Live transcript / response text */}
        {subText && (
          <div style={{
            fontFamily:"monospace", fontSize:"13px", color:`rgba(${theme.glow},0.8)`,
            fontStyle:"italic", textAlign:"center", maxWidth:420, padding:"0 16px",
            textShadow:`0 0 10px rgba(${theme.glow},0.4)`,
            animation:"fadeIn 0.3s ease",
          }}>
            {subText}
          </div>
        )}
      </div>

      {/* Bottom hint */}
      <div className="absolute bottom-5 z-10" style={{
        fontFamily:"monospace", fontSize:"9px", letterSpacing:"0.22em",
        color:"rgba(100,116,139,0.5)", textTransform:"uppercase",
      }}>
        Say “Luna” or “Hi Luna” · OpenRouter AI · Local speech
      </div>

      <style>{`
        @keyframes orbSpin   { to { transform:rotate(360deg); } }
        @keyframes breathSlow { from{opacity:.72;transform:scale(.88);} to{opacity:1;transform:scale(1.12);} }
        @keyframes breathMed  { from{opacity:.78;transform:scale(.90);} to{opacity:1;transform:scale(1.10);} }
        @keyframes breathFast { from{opacity:.80;transform:scale(.92);} to{opacity:1;transform:scale(1.08);} }
        @keyframes vibrateCore{
          0%{transform:scale(1) translate(0,0);}
          25%{transform:scale(1.04) translate(-1px,1px);}
          50%{transform:scale(.97) translate(1px,-1px);}
          75%{transform:scale(1.03) translate(-1px,-1px);}
          100%{transform:scale(1) translate(0,0);}
        }
        @keyframes vibrateRing{
          0%,100%{transform:rotate(0deg) scale(1);}
          33%{transform:rotate(1deg) scale(1.02);}
          66%{transform:rotate(-1deg) scale(.98);}
        }
        @keyframes scanSweep {
          0%{top:-1px;opacity:0;} 5%{opacity:1;} 95%{opacity:1;} 100%{top:100vh;opacity:0;}
        }
        @keyframes floatA {
          0%,100%{transform:translateY(0) rotate(0deg);}
          50%{transform:translateY(-14px) rotate(8deg);}
        }
        @keyframes floatB {
          0%,100%{transform:translateY(0) rotate(0deg);}
          50%{transform:translateY(-10px) rotate(-6deg);}
        }
        @keyframes fadeIn { from{opacity:0;transform:translateY(4px);} to{opacity:1;transform:translateY(0);} }
        *{ scrollbar-width:thin; scrollbar-color:rgba(96,165,250,0.15) transparent; }
      `}</style>
    </div>
  );
}
