"use client";

/**
 * AgentGraph.tsx — Force-directed network graph
 * ─────────────────────────────────────────────────────────────────
 * Architecture:
 *   1. Web Worker  — force simulation off main thread
 *                    01.engine node is PINNED at center (fixed: true)
 *                    — simulation skips it, position never changes
 *   2. Canvas 2D   — single DOM node, requestAnimationFrame 60fps
 *   3. Zoom/Pan    — scroll to zoom, drag to pan, dbl-click reset
 *   4. SVG overlay — tooltip only
 *
 * 01.engine rules:
 *   - Detected by AgentId === "engine" OR AgentName includes "01.engine"
 *   - Always placed at canvas center (W/2, H/2)
 *   - All other agents connect to it via edges
 *   - Drawn larger (r×1.8) with accent ring + "01.engine" label always visible
 * ─────────────────────────────────────────────────────────────────
 */

import {
  useEffect, useRef, useState, useMemo,
  useCallback, memo,
} from "react";

// ─────────────────────────────────────────────────────────────────
// PUBLIC TYPES
// ─────────────────────────────────────────────────────────────────

export type AgentStatus = "active" | "inactive" | "suspended";
export type AgentRisk = "low" | "medium" | "high";
export type AgentType = "autonomous" | "semi-autonomous" | "manual";

export interface AgentNode {
  AgentId: string;
  AgentName: string;
  ImageUrl: string;
  FieldOfExpertise: string;
  ReputationScore: number;
  Embedding: number[];
  CounterpartyIds?: string[];
  isEngine?: boolean;
  // Extended fields
  Status?: AgentStatus;
  AgentType?: AgentType;
  RiskLevel?: AgentRisk;
  Tags?: string[];
  RegistrationDate?: string; // ISO date string
  LastActivityAt?: string; // ISO date string
  // Score sub-dimensions (from API)
  ReliabilityScore?: number;
  FinancialScore?: number;
  ActivityScore?: number;
  NetworkTrustScore?: number;
  TotalAmountTx?: number;
  SumOfLogs?: number;
  WalletAddressOfTheAgent?: string;
  DescriptionOfTheAgent?: string;
  DataSources?: string[];
}

interface AgentGraphProps {
  agents: AgentNode[];
  height?: number;
  showOrbit?: boolean;
}

// ─────────────────────────────────────────────────────────────────
// DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────

const T = {
  bg: "#FAFAF8",
  bgWhite: "#FFFFFF",
  surface: "#F0F0EC",
  border: "#D8D8D4",
  text: "#0A0A0A",
  textMid: "#3A3A3A",
  textMuted: "#7A7A7A",
  textDim: "#B0B0B0",
  accent: "#2548E8",
} as const;


const FIELD_COLORS: Record<string, string> = {
  trading: "#2548E8",
  defi: "#3B82F6",
  infra: "#6366F1",
  service: "#8B5CF6",
  research: "#A78BFA",
  healthcare: "#7C3AED",
  data: "#4F46E5",
  nft: "#EC4899",
  lending: "#F59E0B",
  arbitrage: "#10B981",
  alpha: "#0EA5E9",
  automation: "#F97316",
};

function fieldColor(field: string): string {
  const f = field.toLowerCase();
  const key = Object.keys(FIELD_COLORS).find((k) => f.includes(k));
  return key ? FIELD_COLORS[key] : T.textDim;
}

/** Identify the 01.engine node */
function isEngineNode(a: AgentNode): boolean {
  return (
    a.isEngine === true ||
    a.AgentId === "engine" ||
    a.AgentId === "01-engine" ||
    a.AgentName.toLowerCase().includes("01.engine") ||
    a.AgentName.toLowerCase().includes("01engine")
  );
}

// ─────────────────────────────────────────────────────────────────
// VIEWPORT
// ─────────────────────────────────────────────────────────────────

interface Viewport { x: number; y: number; scale: number }
const VP_MIN = 0.12;
const VP_MAX = 5.0;

function screenToWorld(sx: number, sy: number, vp: Viewport) {
  return { x: (sx - vp.x) / vp.scale, y: (sy - vp.y) / vp.scale };
}

// ─────────────────────────────────────────────────────────────────
// INLINE WEB WORKER
// Key change: nodes with fixed=true are pinned — their position is
// never modified by the simulation (velocity zeroed each tick).
// ─────────────────────────────────────────────────────────────────

const WORKER_SRC = /* js */ `
"use strict";

let state = null;
let timer = null;
let tick  = 0;
let totalTicks = 0;
let deg   = null;

const REPULSION = 5200;
const SPRING_K  = 0.038;
const REST_LEN  = 160;
const DAMPING   = 0.80;
const MARGIN    = 22;

self.onmessage = function(e) {
  if (e.data.type === 'stop') { clearTimeout(timer); return; }

  const { nodes, edges, width, height } = e.data;
  const n = nodes.length;

  deg = new Map();
  nodes.forEach(nd => deg.set(nd.id, 0));
  edges.forEach(e => {
    deg.set(e.s, (deg.get(e.s)||0)+1);
    deg.set(e.t, (deg.get(e.t)||0)+1);
  });

  state      = nodes.map(nd => ({ ...nd, vx: 0, vy: 0 }));
  tick       = 0;
  totalTicks = n <= 50 ? 240 : n <= 150 ? 200 : 150;

  function step() {
    if (tick >= totalTicks) { self.postMessage({ type:'done' }); return; }

    const cool = Math.max(0.05, 1 - tick / totalTicks);

    // Damp velocities — skip fixed nodes
    state.forEach(nd => {
      if (nd.fixed) { nd.vx = 0; nd.vy = 0; return; }
      nd.vx *= DAMPING;
      nd.vy *= DAMPING;
    });

    // Repulsion O(n²)
    for (let i = 0; i < n; i++) {
      for (let j = i+1; j < n; j++) {
        const a = state[i], b = state[j];
        let dx = b.x-a.x, dy = b.y-a.y;
        if (Math.abs(dx)<0.1 && Math.abs(dy)<0.1) { dx=Math.random()-0.5; dy=Math.random()-0.5; }
        const d2=dx*dx+dy*dy, d=Math.sqrt(d2)||1;
        const minD = a.r+b.r+4;
        if (d < minD) {
          const ov=(minD-d)/d*0.52;
          if (!a.fixed) { a.x-=dx*ov; a.y-=dy*ov; }
          if (!b.fixed) { b.x+=dx*ov; b.y+=dy*ov; }
        }
        const f=(REPULSION/d2)*cool;
        const fx=(dx/d)*f, fy=(dy/d)*f;
        if (!a.fixed) { a.vx-=fx; a.vy-=fy; }
        if (!b.fixed) { b.vx+=fx; b.vy+=fy; }
      }
    }

    // Spring attraction along edges
    edges.forEach(e => {
      const a = state.find(nd=>nd.id===e.s);
      const b = state.find(nd=>nd.id===e.t);
      if (!a||!b) return;
      const dx=b.x-a.x, dy=b.y-a.y;
      const d=Math.sqrt(dx*dx+dy*dy)||1;
      const f=(d-REST_LEN)*SPRING_K*cool;
      if (!a.fixed) { a.vx+=(dx/d)*f; a.vy+=(dy/d)*f; }
      if (!b.fixed) { b.vx-=(dx/d)*f; b.vy-=(dy/d)*f; }
    });

    // Integrate + boundary — never touch fixed nodes
    state.forEach(nd => {
      if (nd.fixed) return;
      nd.x = Math.max(nd.r+MARGIN, Math.min(width -nd.r-MARGIN, nd.x+nd.vx));
      nd.y = Math.max(nd.r+MARGIN, Math.min(height-nd.r-MARGIN, nd.y+nd.vy));
    });

    const buf = new Float32Array(n*2);
    state.forEach((nd,i) => { buf[i*2]=nd.x; buf[i*2+1]=nd.y; });
    self.postMessage({ type:'tick', positions:buf }, [buf.buffer]);
    tick++;
    timer = setTimeout(step, 0);
  }

  step();
};
`;

let workerInstance: Worker | null = null;
let workerBlob: string | null = null;

function getWorker(): Worker {
  if (!workerInstance) {
    if (!workerBlob) {
      workerBlob = URL.createObjectURL(
        new Blob([WORKER_SRC], { type: "application/javascript" })
      );
    }
    workerInstance = new Worker(workerBlob);
  }
  return workerInstance;
}

// ─────────────────────────────────────────────────────────────────
// BUILD SIM INIT
// ─────────────────────────────────────────────────────────────────

interface SimInit {
  nodes: { id: string; x: number; y: number; r: number; fixed: boolean }[];
  edges: { s: string; t: string }[];
  degree: Map<string, number>;
}

function buildSimInit(agents: AgentNode[], W: number, H: number): SimInit {
  const n = agents.length;
  const avatarR = n <= 30 ? 24 : n <= 80 ? 18 : n <= 200 ? 12 : 7;
  const CX = W / 2, CY = H / 2;

  // Identify engine node
  const engineAgent = agents.find(isEngineNode);
  const engineId = engineAgent?.AgentId ?? null;

  // ── Build edges ──
  const edgeSet = new Set<string>();
  const edges: { s: string; t: string }[] = [];
  const ids = new Set(agents.map((a) => a.AgentId));

  // CounterpartyIds edges
  agents.forEach((a) => {
    a.CounterpartyIds?.forEach((cid) => {
      if (!ids.has(cid)) return;
      const key = [a.AgentId, cid].sort().join("||");
      if (!edgeSet.has(key)) { edgeSet.add(key); edges.push({ s: a.AgentId, t: cid }); }
    });
  });

  // Fallback ring if no edges
  if (edges.length === 0) {
    const sorted = [...agents].sort((a, b) => b.ReputationScore - a.ReputationScore);
    sorted.forEach((a, i) => {
      [1, 2].forEach((off) => {
        const b = sorted[(i + off) % sorted.length];
        const key = [a.AgentId, b.AgentId].sort().join("||");
        if (!edgeSet.has(key) && a.AgentId !== b.AgentId) {
          edgeSet.add(key); edges.push({ s: a.AgentId, t: b.AgentId });
        }
      });
    });
  }

  // Ensure every agent connects to engine
  if (engineId) {
    agents.forEach((a) => {
      if (a.AgentId === engineId) return;
      const key = [a.AgentId, engineId].sort().join("||");
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push({ s: engineId, t: a.AgentId });
      }
    });
  }

  // Degree
  const degree = new Map<string, number>();
  agents.forEach((a) => degree.set(a.AgentId, 0));
  edges.forEach((e) => {
    degree.set(e.s, (degree.get(e.s) ?? 0) + 1);
    degree.set(e.t, (degree.get(e.t) ?? 0) + 1);
  });

  // ── Initial positions ──
  const GOLDEN = (1 + Math.sqrt(5)) / 2;
  const initR = Math.min(CX, CY) * 0.88;

  // Sort non-engine by degree desc → high-degree nodes start closer to center
  const sortedByDeg = agents
    .filter((a) => a.AgentId !== engineId)
    .sort((a, b) => (degree.get(b.AgentId) ?? 0) - (degree.get(a.AgentId) ?? 0));

  const maxDeg = Math.max(...Array.from(degree.values()), 1);

  const nodes: SimInit["nodes"] = [];

  // Engine node — fixed at canvas center
  if (engineAgent) {
    nodes.push({
      id: engineId!,
      x: CX,
      y: CY,
      r: Math.round(avatarR * 1.8) + 2,
      fixed: true,
    });
  }

  // Other nodes — Fibonacci spiral init
  sortedByDeg.forEach((a, i) => {
    const t = (degree.get(a.AgentId) ?? 0) / maxDeg;
    const r = initR * (1 - t * 0.45) * (0.4 + Math.random() * 0.6);
    const phi = (2 * Math.PI * i) / GOLDEN;
    nodes.push({
      id: a.AgentId,
      x: CX + Math.cos(phi) * r,
      y: CY + Math.sin(phi) * r,
      r: avatarR + 2,
      fixed: false,
    });
  });

  return { nodes, edges, degree };
}

// ─────────────────────────────────────────────────────────────────
// DRAW META
// ─────────────────────────────────────────────────────────────────

interface DrawMeta {
  id: string; name: string; color: string;
  r: number; degree: number; score: number;
  field: string; img: HTMLImageElement | null;
  isEngine: boolean;
}

interface DrawEdge { si: number; ti: number; opacity: number; toEngine: boolean }

// ─────────────────────────────────────────────────────────────────
// DRAW FRAME
// ─────────────────────────────────────────────────────────────────

function drawFrame(
  ctx: CanvasRenderingContext2D,
  W: number, H: number,
  pos: Float32Array,
  meta: DrawMeta[],
  edges: DrawEdge[],
  hovIdx: number,
  dpr: number,
  vp: Viewport,
  showLabels: boolean,
) {
  ctx.clearRect(0, 0, W * dpr, H * dpr);
  ctx.save();
  ctx.scale(dpr, dpr);

  // Background
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, W, H);

  // Grid dots (infinite, follows pan)
  ctx.save();
  ctx.translate(vp.x, vp.y);
  ctx.scale(vp.scale, vp.scale);

  ctx.fillStyle = T.border;
  ctx.globalAlpha = 0.4;
  const ds = 60;
  const sx0 = Math.floor(-vp.x / vp.scale / ds) * ds;
  const sy0 = Math.floor(-vp.y / vp.scale / ds) * ds;
  const sx1 = sx0 + W / vp.scale + ds * 2;
  const sy1 = sy0 + H / vp.scale + ds * 2;
  for (let gx = sx0; gx <= sx1; gx += ds) {
    for (let gy = sy0; gy <= sy1; gy += ds) {
      ctx.beginPath();
      ctx.arc(gx, gy, 0.9 / vp.scale, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  const n = meta.length;

  // ── Edges ──
  for (const e of edges) {
    if (e.si < 0 || e.ti < 0) continue;
    const ax = pos[e.si * 2], ay = pos[e.si * 2 + 1];
    const bx = pos[e.ti * 2], by = pos[e.ti * 2 + 1];
    const isHov = e.si === hovIdx || e.ti === hovIdx;

    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);

    if (e.toEngine) {
      ctx.strokeStyle = isHov ? T.accent : `rgba(37,72,232,0.22)`;
      ctx.lineWidth = (isHov ? 1.2 : 0.5) / vp.scale;
      ctx.globalAlpha = isHov ? 0.7 : 0.6;
    } else {
      ctx.strokeStyle = isHov ? T.accent : T.textDim;
      ctx.lineWidth = (isHov ? 1.2 : 0.5) / vp.scale;
      ctx.globalAlpha = isHov ? 0.6 : e.opacity;
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // ── Nodes — draw engine last so it's always on top ──
  const engineIdx = meta.findIndex((m) => m.isEngine);

  function drawNode(i: number) {
    const nd = meta[i];
    const x = pos[i * 2], y = pos[i * 2 + 1];
    const isHov = i === hovIdx;
    const r = nd.r;

    if (nd.isEngine) {
      // ── Engine: large accent glow ──
      // Outer pulse ring
      ctx.beginPath();
      ctx.arc(x, y, r + 14, 0, Math.PI * 2);
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 0.6 / vp.scale;
      ctx.globalAlpha = 0.15;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, r + 7, 0, Math.PI * 2);
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 1.0 / vp.scale;
      ctx.globalAlpha = 0.3;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // White fill
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = T.bgWhite;
      ctx.fill();
      ctx.strokeStyle = T.accent;
      ctx.lineWidth = 2 / vp.scale;
      ctx.stroke();

      // Avatar or accent fill
      if (nd.img && nd.img.complete && nd.img.naturalWidth > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, r - 1, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(nd.img, x - r, y - r, r * 2, r * 2);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(x, y, r - 1, 0, Math.PI * 2);
        ctx.fillStyle = T.accent;
        ctx.globalAlpha = 0.12;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Engine label — always visible, above node
      const fs = Math.max(7, 10 / vp.scale);
      ctx.font = `700 ${fs}px 'JetBrains Mono', monospace`;
      ctx.fillStyle = T.accent;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText("01.engine", x, y - r - 5 / vp.scale);

      return;
    }

    // ── Regular nodes ──
    // Hovered node drawn 1.7× bigger
    const dr = isHov ? r * 1.7 : r;

    if (isHov || nd.degree >= 3) {
      ctx.beginPath();
      ctx.arc(x, y, dr + (isHov ? 12 : 4), 0, Math.PI * 2);
      ctx.fillStyle = nd.color;
      ctx.globalAlpha = isHov ? 0.16 : 0.06;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Dashed ring
    ctx.beginPath();
    ctx.arc(x, y, dr + 3, 0, Math.PI * 2);
    ctx.strokeStyle = isHov ? T.accent : T.border;
    ctx.lineWidth = (isHov ? 1.0 : 0.6) / vp.scale;
    if (!isHov) ctx.setLineDash([2.5 / vp.scale, 4 / vp.scale]);
    ctx.stroke();
    ctx.setLineDash([]);

    // White circle
    ctx.beginPath();
    ctx.arc(x, y, dr + 0.5, 0, Math.PI * 2);
    ctx.fillStyle = T.bgWhite;
    ctx.fill();
    ctx.strokeStyle = isHov ? T.accent : T.border;
    ctx.lineWidth = 1.5 / vp.scale;
    ctx.stroke();

    // Avatar
    if (nd.img && nd.img.complete && nd.img.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, dr, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(nd.img, x - dr, y - dr, dr * 2, dr * 2);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, dr, 0, Math.PI * 2);
      ctx.fillStyle = nd.color;
      ctx.globalAlpha = 0.7;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Field accent ring
    ctx.beginPath();
    ctx.arc(x, y, dr, 0, Math.PI * 2);
    ctx.strokeStyle = nd.color;
    ctx.lineWidth = (isHov ? 1.8 : 0.8) / vp.scale;
    ctx.globalAlpha = isHov ? 0.6 : 0.22;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Label
    const effectiveR = r * vp.scale;
    const showThisLbl = showLabels || effectiveR > 14 || isHov;
    if (showThisLbl) {
      const worldCx = (W / 2 - vp.x) / vp.scale;
      const worldCy = (H / 2 - vp.y) / vp.scale;
      const dx = x - worldCx, dy = y - worldCy;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const lx = x + (dx / dist) * (dr + 12 / vp.scale);
      const ly = y + (dy / dist) * (dr + 12 / vp.scale);

      if (isHov) {
        // Hovered: large bold label, full name, white pill + accent underline
        const fs = Math.max(8, 13 / vp.scale);
        const lbl = nd.name;
        ctx.font = `700 ${fs}px 'JetBrains Mono', monospace`;
        const tw = ctx.measureText(lbl).width;
        const ph = fs * 0.45;
        const pw = 6 / vp.scale;
        const ta = dx < -5 ? "right" : dx > 5 ? "left" : "center";
        const bx = ta === "right" ? lx - tw - pw
          : ta === "left" ? lx - pw
            : lx - tw / 2 - pw;

        // Dark pill background
        ctx.fillStyle = T.bgWhite;
        ctx.globalAlpha = 0.94;
        ctx.fillRect(bx, ly - fs * 0.5 - ph, tw + pw * 2, fs + ph * 2);
        ctx.globalAlpha = 1;

        // Accent underline
        ctx.fillStyle = T.accent;
        ctx.fillRect(bx, ly + fs * 0.5 + ph - 1.5 / vp.scale, tw + pw * 2, 2 / vp.scale);

        // Bold text
        ctx.fillStyle = T.text;
        ctx.textAlign = ta;
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, lx, ly);
      } else {
        // Resting: small dim truncated label
        const fs = Math.max(6, 7.5 / vp.scale);
        ctx.font = `400 ${fs}px 'JetBrains Mono', monospace`;
        ctx.fillStyle = T.textDim;
        ctx.textAlign = dx < -5 ? "right" : dx > 5 ? "left" : "center";
        ctx.textBaseline = "middle";
        const lbl = nd.name.length > 11 ? nd.name.slice(0, 10) + "…" : nd.name;
        ctx.fillText(lbl, lx, ly);
      }
    }
  }

  // Draw non-engine nodes first, then engine on top
  for (let i = 0; i < n; i++) {
    if (i !== engineIdx) drawNode(i);
  }
  if (engineIdx >= 0) drawNode(engineIdx);

  ctx.restore(); // pop world transform

  // Zoom % (screen space)
  ctx.font = "400 9px 'JetBrains Mono', monospace";
  ctx.fillStyle = T.textDim;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(`${Math.round(vp.scale * 100)}%`, 10, H - 10);

  ctx.restore(); // pop dpr
}

// ─────────────────────────────────────────────────────────────────
// HIT TEST
// ─────────────────────────────────────────────────────────────────

function hitTest(
  sx: number, sy: number,
  pos: Float32Array,
  meta: DrawMeta[],
  vp: Viewport,
): number {
  const { x: wx, y: wy } = screenToWorld(sx, sy, vp);
  // Test engine first (always wins)
  for (let i = 0; i < meta.length; i++) {
    if (!meta[i].isEngine) continue;
    const dx = wx - pos[i * 2], dy = wy - pos[i * 2 + 1];
    if (dx * dx + dy * dy <= (meta[i].r + 8) * (meta[i].r + 8)) return i;
  }
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].isEngine) continue;
    const dx = wx - pos[i * 2], dy = wy - pos[i * 2 + 1];
    const hit = meta[i].r + 6 / vp.scale;
    if (dx * dx + dy * dy <= hit * hit) return i;
  }
  return -1;
}

// ─────────────────────────────────────────────────────────────────
// COMPONENT
// ─────────────────────────────────────────────────────────────────

interface TooltipData {
  sx: number; sy: number;
  name: string; field: string;
  score: number; degree: number;
  isEngine: boolean;
}

// ─────────────────────────────────────────────────────────────────
// AGENT DETAIL CARD — shown on click
// ─────────────────────────────────────────────────────────────────

interface AgentDetailCardProps {
  agent: AgentNode;
  degree: number;
  color: string;
  onClose: () => void;
}

function AgentDetailCard({ agent, degree, color, onClose }: AgentDetailCardProps) {
  const isEng = isEngineNode(agent);

  const statusColor: Record<AgentStatus, string> = {
    active: "#10B981",
    inactive: T.textDim,
    suspended: "#EF4444",
  };
  const riskColor: Record<AgentRisk, string> = {
    low: "#10B981",
    medium: "#F59E0B",
    high: "#EF4444",
  };

  const fmt = (iso?: string) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  };

  const fmtRelative = (iso?: string) => {
    if (!iso) return "—";
    const diff = Date.now() - new Date(iso).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  };

  const ScoreBar = ({ value, label, c }: { value?: number; label: string; c: string }) => (
    <div style={{ marginBottom: 7 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 3 }}>
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, color: T.textDim, textTransform: "uppercase", letterSpacing: "0.8px" }}>{label}</span>
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, fontWeight: 700, color: value != null ? T.textMid : T.textDim }}>{value ?? "—"}</span>
      </div>
      <div style={{ height: 2, background: T.surface, width: "100%" }}>
        {value != null && (
          <div style={{ height: 2, width: `${Math.min(100, value / 10)}%`, background: c }} />
        )}
      </div>
    </div>
  );

  const Row = ({ label, value, accent }: { label: string; value: React.ReactNode; accent?: boolean }) => (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", padding: "5px 0", borderBottom: `1px solid ${T.border}` }}>
      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, color: T.textDim, textTransform: "uppercase", letterSpacing: "0.8px", flexShrink: 0, marginRight: 8 }}>{label}</span>
      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7.5, color: accent ? T.accent : T.textMid, textAlign: "right", wordBreak: "break-all" }}>{value}</span>
    </div>
  );

  return (
    <div style={{
      position: "absolute", bottom: 48, left: 10,
      width: 268,
      background: T.bgWhite,
      border: `1px solid ${isEng ? T.accent : T.border}`,
      borderTop: `2.5px solid ${isEng ? T.accent : T.text}`,
      boxShadow: "0 8px 40px rgba(0,0,0,0.12)",
      animation: "agentCardIn 0.22s cubic-bezier(0.22,1,0.36,1) both",
      zIndex: 10,
      maxHeight: "82%",
      overflowY: "auto",
    }}>

      {/* ── Header ── */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "11px 12px 10px",
        borderBottom: `1px solid ${T.border}`,
        background: T.surface,
        position: "sticky", top: 0, zIndex: 1,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
          <div style={{
            width: 44, height: 44, borderRadius: "50%",
            border: `2px solid ${color}`,
            overflow: "hidden", flexShrink: 0, background: T.bgWhite,
            position: "relative",
          }}>
            <img src={agent.ImageUrl} alt={agent.AgentName} width={44} height={44}
              style={{ objectFit: "cover", display: "block" }} referrerPolicy="no-referrer" />
            {/* Status dot */}
            {agent.Status && (
              <div style={{
                position: "absolute", bottom: 1, right: 1,
                width: 8, height: 8, borderRadius: "50%",
                background: statusColor[agent.Status],
                border: `1.5px solid ${T.bgWhite}`,
              }} />
            )}
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, fontWeight: 700, color: isEng ? T.accent : T.text, lineHeight: 1.3 }}>
              {agent.AgentName}
            </div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {agent.AgentId}
            </div>
          </div>
        </div>
        <button onClick={onClose}
          style={{ background: "none", border: "none", cursor: "pointer", color: T.textDim, fontSize: 13, padding: "0 2px", lineHeight: 1, flexShrink: 0, marginLeft: 6 }}>
          ✕
        </button>
      </div>

      {/* ── Badges row ── */}
      <div style={{ display: "flex", gap: 4, padding: "8px 12px", flexWrap: "wrap", borderBottom: `1px solid ${T.border}` }}>
        {/* Field */}
        <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, fontWeight: 700, letterSpacing: "0.8px", textTransform: "uppercase", padding: "2px 6px", background: isEng ? "rgba(37,72,232,0.07)" : T.surface, border: `1px solid ${isEng ? T.accent : T.border}`, color: isEng ? T.accent : T.textMuted }}>
          {agent.FieldOfExpertise}
        </span>
        {/* Agent type */}
        {agent.AgentType && (
          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, fontWeight: 700, letterSpacing: "0.8px", textTransform: "uppercase", padding: "2px 6px", background: T.surface, border: `1px solid ${T.border}`, color: T.textMuted }}>
            {agent.AgentType}
          </span>
        )}
        {/* Status */}
        {agent.Status && (
          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, fontWeight: 700, letterSpacing: "0.8px", textTransform: "uppercase", padding: "2px 6px", background: `${statusColor[agent.Status]}12`, border: `1px solid ${statusColor[agent.Status]}44`, color: statusColor[agent.Status] }}>
            {agent.Status}
          </span>
        )}
        {/* Risk */}
        {agent.RiskLevel && (
          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, fontWeight: 700, letterSpacing: "0.8px", textTransform: "uppercase", padding: "2px 6px", background: `${riskColor[agent.RiskLevel]}12`, border: `1px solid ${riskColor[agent.RiskLevel]}44`, color: riskColor[agent.RiskLevel] }}>
            ⚠ {agent.RiskLevel} risk
          </span>
        )}
        {/* Tags */}
        {agent.Tags?.map((tag) => (
          <span key={tag} style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, letterSpacing: "0.8px", padding: "2px 6px", background: T.surface, border: `1px solid ${T.border}`, color: T.textMuted }}>
            #{tag}
          </span>
        ))}
      </div>

      {/* ── Description ── */}
      {agent.DescriptionOfTheAgent && (
        <div style={{ padding: "8px 12px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 4 }}>About</div>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7.5, color: T.textMid, lineHeight: 1.7 }}>
            {agent.DescriptionOfTheAgent}
          </div>
        </div>
      )}

      {/* ── Reputation score ── */}
      <div style={{ padding: "10px 12px 10px", borderBottom: `1px solid ${T.border}` }}>
        <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 4 }}>Reputation Score</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
          <span style={{ fontFamily: "'Newsreader', Georgia, serif", fontStyle: "italic", fontSize: 36, color: T.accent, lineHeight: 1 }}>
            {agent.ReputationScore}
          </span>
          <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, color: T.textDim }}>/1000</span>
        </div>
        <div style={{ marginTop: 6, height: 3, background: T.surface }}>
          <div style={{ height: 3, width: `${agent.ReputationScore / 10}%`, background: T.accent }} />
        </div>
      </div>

      {/* ── Score breakdown ── */}
      <div style={{ padding: "10px 12px 6px", borderBottom: `1px solid ${T.border}` }}>
        <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 8 }}>Score Breakdown</div>
        <ScoreBar label="Reliability" value={agent.ReliabilityScore} c="#6366F1" />
        <ScoreBar label="Financial" value={agent.FinancialScore} c="#10B981" />
        <ScoreBar label="Activity" value={agent.ActivityScore} c="#F59E0B" />
        <ScoreBar label="Network Trust" value={agent.NetworkTrustScore} c="#EC4899" />
      </div>

      {/* ── Network stats ── */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", borderBottom: `1px solid ${T.border}` }}>
        {([
          { label: "Links", value: String(degree) },
          { label: "Tx", value: agent.TotalAmountTx != null ? (agent.TotalAmountTx > 999 ? `${(agent.TotalAmountTx / 1000).toFixed(1)}k` : String(agent.TotalAmountTx)) : "—" },
          { label: "Logs", value: agent.SumOfLogs != null ? (agent.SumOfLogs > 999 ? `${(agent.SumOfLogs / 1000).toFixed(1)}k` : String(agent.SumOfLogs)) : "—" },
        ] as const).map(({ label, value }, i) => (
          <div key={label} style={{ textAlign: "center", padding: "10px 4px", borderRight: i < 2 ? `1px solid ${T.border}` : "none" }}>
            <div style={{ fontFamily: "'Newsreader', Georgia, serif", fontStyle: "italic", fontSize: 18, color: T.text, lineHeight: 1 }}>{value}</div>
            <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6, color: T.textDim, textTransform: "uppercase", letterSpacing: "0.8px", marginTop: 3 }}>{label}</div>
          </div>
        ))}
      </div>

      {/* ── Identity & timeline ── */}
      <div style={{ padding: "8px 12px", borderBottom: `1px solid ${T.border}` }}>
        <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 6 }}>Identity</div>
        <Row label="Registered" value={fmt(agent.RegistrationDate)} />
        <Row label="Last active" value={fmtRelative(agent.LastActivityAt)} />
        {agent.WalletAddressOfTheAgent && (
          <Row label="Wallet"
            value={`${agent.WalletAddressOfTheAgent.slice(0, 6)}…${agent.WalletAddressOfTheAgent.slice(-4)}`}
            accent />
        )}
      </div>

      {/* ── Data sources ── */}
      {(agent.DataSources?.length ?? 0) > 0 && (
        <div style={{ padding: "8px 12px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 5 }}>Data Sources</div>
          <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
            {agent.DataSources!.map((ds) => (
              <span key={ds} style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 7, padding: "2px 6px", background: "rgba(37,72,232,0.05)", border: "1px solid rgba(37,72,232,0.18)", color: T.accent }}>
                {ds}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* ── Connected agents ── */}
      {(agent.CounterpartyIds?.length ?? 0) > 0 && (
        <div style={{ padding: "8px 12px 12px" }}>
          <div style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, textTransform: "uppercase", letterSpacing: "1px", marginBottom: 5 }}>
            Connected Agents <span style={{ color: T.textMid }}>({agent.CounterpartyIds!.length})</span>
          </div>
          <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
            {agent.CounterpartyIds!.slice(0, 10).map((cid) => (
              <span key={cid} style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, padding: "1px 5px", background: T.surface, border: `1px solid ${T.border}`, color: T.textMuted }}>
                {cid.replace("agent-", "#")}
              </span>
            ))}
            {agent.CounterpartyIds!.length > 10 && (
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 6.5, color: T.textDim, alignSelf: "center" }}>
                +{agent.CounterpartyIds!.length - 10} more
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// GRAPH SKELETON — shown while simulation settles
// ─────────────────────────────────────────────────────────────────

function GraphSkeleton({ W, height }: { W: number; height: number }) {
  const rings = [0.18, 0.32, 0.48, 0.64];
  const counts = [4, 8, 12, 16];
  const CX = W / 2, CY = height / 2;
  const R = Math.min(CX, CY);

  return (
    <svg
      style={{ position: "absolute", top: 0, left: 0, pointerEvents: "none" }}
      width={W} height={height}
    >
      <style>{`
        @keyframes skPulse { 0%,100%{opacity:0.25} 50%{opacity:0.55} }
        @keyframes skSpin   { from{stroke-dashoffset:0} to{stroke-dashoffset:-200} }
        .sk-node { animation: skPulse 1.8s ease-in-out infinite; }
        .sk-edge { animation: skPulse 2.2s ease-in-out infinite; }
        .sk-ring { animation: skSpin  4s linear infinite; }
      `}</style>

      {/* Rotating dashed ring */}
      <circle
        className="sk-ring"
        cx={CX} cy={CY} r={R * 0.72}
        fill="none" stroke={T.border}
        strokeWidth={0.8}
        strokeDasharray="6 10"
        opacity={0.4}
      />

      {/* Radial skeleton edges + nodes */}
      {rings.map((rFrac, ri) => {
        const r = R * rFrac;
        const n = counts[ri];
        return Array.from({ length: n }, (_, i) => {
          const phi = (2 * Math.PI * i) / n + ri * 0.4;
          const nx = CX + Math.cos(phi) * r;
          const ny = CY + Math.sin(phi) * r;
          const delay = `${(ri * n + i) * 0.06}s`;
          return (
            <g key={`${ri}-${i}`}>
              <line
                className="sk-edge"
                x1={CX} y1={CY} x2={nx} y2={ny}
                stroke={T.border} strokeWidth={0.6}
                style={{ animationDelay: delay }}
              />
              <circle
                className="sk-node"
                cx={nx} cy={ny}
                r={ri === 0 ? 9 : ri === 1 ? 7 : 5}
                fill={T.border}
                style={{ animationDelay: delay }}
              />
            </g>
          );
        });
      })}

      {/* Center engine placeholder */}
      <circle cx={CX} cy={CY} r={22} fill={T.surface} stroke={T.accent} strokeWidth={1.5} opacity={0.5} className="sk-node" />
      <circle cx={CX} cy={CY} r={14} fill={T.accent} opacity={0.12} className="sk-node" />

      {/* "Settling…" label */}
      <text
        x={CX} y={CY + R * 0.88}
        textAnchor="middle"
        fontFamily="'JetBrains Mono', monospace"
        fontSize={8} fill={T.textDim}
        letterSpacing="1.5"
        style={{ animation: "skPulse 1.8s ease-in-out infinite" }}
      >
        SETTLING NETWORK…
      </text>
    </svg>
  );
}

export const AgentGraph = memo(function AgentGraph({
  agents,
  height = 560,
}: AgentGraphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const posRef = useRef<Float32Array>(new Float32Array(0));
  const rafRef = useRef<number>(0);
  const simDone = useRef(false);

  const vpRef = useRef<Viewport>({ x: 0, y: 0, scale: 1 });
  const [vp, setVp] = useState<Viewport>({ x: 0, y: 0, scale: 1 });

  const [selectedAgent, setSelectedAgent] = useState<{ agent: AgentNode; degree: number; color: string } | null>(null);
  const [settled, setSettled] = useState(false);
  const [W, setW] = useState(680);

  const hovIdxRef = useRef(-1);
  const isDragging = useRef(false);
  const dragStart = useRef({ mx: 0, my: 0, vpx: 0, vpy: 0 });
  const mouseDownPos = useRef({ x: 0, y: 0 });

  // ── Stable meta ──
  const { meta, edges, simInit } = useMemo(() => {
    const w = W, h = height;
    const init = buildSimInit(agents, w, h);
    const n = agents.length;
    const idxMap = new Map<string, number>();
    agents.forEach((a, i) => idxMap.set(a.AgentId, i));

    const avatarR = n <= 30 ? 24 : n <= 80 ? 18 : n <= 200 ? 12 : 7;
    const engineAv = Math.round(avatarR * 1.8);
    const maxDeg = Math.max(...Array.from(init.degree.values()), 1);

    const metaArr: DrawMeta[] = agents.map((a) => {
      const img = new Image();
      img.src = a.ImageUrl;
      img.crossOrigin = "anonymous";
      const eng = isEngineNode(a);
      return {
        id: a.AgentId, name: a.AgentName,
        color: eng ? T.accent : fieldColor(a.FieldOfExpertise),
        r: eng ? engineAv : avatarR,
        degree: init.degree.get(a.AgentId) ?? 0,
        score: a.ReputationScore,
        field: a.FieldOfExpertise,
        img,
        isEngine: eng,
      };
    });

    const engineIdSet = new Set(agents.filter(isEngineNode).map((a) => a.AgentId));

    const drawEdges: DrawEdge[] = init.edges.map((e) => {
      const si = idxMap.get(e.s) ?? -1;
      const ti = idxMap.get(e.t) ?? -1;
      const d = ((init.degree.get(e.s) ?? 0) + (init.degree.get(e.t) ?? 0)) / 2;
      const toEngine = engineIdSet.has(e.s) || engineIdSet.has(e.t);
      return { si, ti, opacity: 0.08 + (d / maxDeg) * 0.22, toEngine };
    }).filter((e) => e.si >= 0 && e.ti >= 0);

    // Seed positions
    const flat = new Float32Array(n * 2);
    const posById = new Map<string, { x: number; y: number }>();
    init.nodes.forEach((nd) => posById.set(nd.id, nd));
    agents.forEach((a, i) => {
      const p = posById.get(a.AgentId) ?? { x: w / 2, y: h / 2 };
      flat[i * 2] = p.x;
      flat[i * 2 + 1] = p.y;
    });
    posRef.current = flat;

    return { meta: metaArr, edges: drawEdges, simInit: init };
  }, [agents, W, height]);

  // ── Resize ──
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setW(entries[0].contentRect.width || 680);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── Worker ──
  useEffect(() => {
    if (agents.length === 0) return;
    simDone.current = false;
    setSettled(false);

    const idxMap = new Map<string, number>();
    agents.forEach((a, i) => idxMap.set(a.AgentId, i));

    const worker = getWorker();
    worker.onmessage = (e) => {
      if (e.data.type === "tick") {
        const incoming = e.data.positions as Float32Array;
        const out = posRef.current;
        simInit.nodes.forEach((nd, wi) => {
          const ai = idxMap.get(nd.id);
          if (ai === undefined) return;
          out[ai * 2] = incoming[wi * 2];
          out[ai * 2 + 1] = incoming[wi * 2 + 1];
        });
      } else if (e.data.type === "done") {
        simDone.current = true;
        setSettled(true);
      }
    };

    worker.postMessage({
      nodes: simInit.nodes,
      edges: simInit.edges.map((e) => ({ s: e.s, t: e.t })),
      width: W, height,
    });

    return () => { worker.postMessage({ type: "stop" }); };
  }, [agents, W, height, simInit]);

  // ── rAF draw loop ──
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr;
    canvas.height = height * dpr;

    const showLabels = agents.length <= 80;

    function loop() {
      drawFrame(
        ctx!, W, height,
        posRef.current, meta, edges,
        hovIdxRef.current, dpr,
        vpRef.current, showLabels,
      );
      rafRef.current = requestAnimationFrame(loop);
    }

    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [agents, meta, edges, W, height]);

  // ── Zoom — wheel (non-passive) ──
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const rect = canvas!.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const delta = e.deltaY < 0 ? 1.08 : 1 / 1.08;
      const oldScale = vpRef.current.scale;
      const newScale = Math.max(VP_MIN, Math.min(VP_MAX, oldScale * delta));
      vpRef.current = {
        x: mx - (mx - vpRef.current.x) * (newScale / oldScale),
        y: my - (my - vpRef.current.y) * (newScale / oldScale),
        scale: newScale,
      };
      setVp({ ...vpRef.current });
    }
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  // ── Pan — drag ──
  const onMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    isDragging.current = true;
    dragStart.current = { mx: e.clientX, my: e.clientY, vpx: vpRef.current.x, vpy: vpRef.current.y };
    mouseDownPos.current = { x: e.clientX, y: e.clientY };
  }, []);

  const onMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isDragging.current) {
      vpRef.current = {
        ...vpRef.current,
        x: dragStart.current.vpx + (e.clientX - dragStart.current.mx),
        y: dragStart.current.vpy + (e.clientY - dragStart.current.my),
      };
      setVp({ ...vpRef.current });
      return;
    }

    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = (e.clientX - rect.left) * (W / rect.width);
    const sy = (e.clientY - rect.top) * (height / rect.height);
    const idx = hitTest(sx, sy, posRef.current, meta, vpRef.current);
    hovIdxRef.current = idx;

    // hover highlight only — no tooltip
  }, [meta, W, height]);

  const onMouseUp = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    isDragging.current = false;
    // Only treat as click if mouse barely moved (not a drag)
    const dx = e.clientX - mouseDownPos.current.x;
    const dy = e.clientY - mouseDownPos.current.y;
    if (Math.sqrt(dx * dx + dy * dy) > 4) return;

    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = (e.clientX - rect.left) * (W / rect.width);
    const sy = (e.clientY - rect.top) * (height / rect.height);
    const idx = hitTest(sx, sy, posRef.current, meta, vpRef.current);

    if (idx >= 0) {
      const nd = meta[idx];
      const ag = agents[idx];
      if (selectedAgent?.agent.AgentId === ag.AgentId) {
        setSelectedAgent(null);
      } else {
        setSelectedAgent({ agent: ag, degree: nd.degree, color: nd.color });
      }
    } else {
      setSelectedAgent(null);
    }
  }, [meta, agents, W, height, selectedAgent]);
  const onMouseLeave = useCallback(() => { isDragging.current = false; hovIdxRef.current = -1; }, []);
  const onDblClick = useCallback(() => { vpRef.current = { x: 0, y: 0, scale: 1 }; setVp({ x: 0, y: 0, scale: 1 }); }, []);

  const cursorStyle = isDragging.current ? "grabbing" : hovIdxRef.current >= 0 ? "pointer" : "grab";

  return (
    <div
      ref={wrapRef}
      style={{ position: "relative", width: "100%", height, background: T.bg, border: `1px solid ${T.border}`, overflow: "hidden" }}
    >
      <canvas
        ref={canvasRef}
        style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", cursor: cursorStyle }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={onMouseLeave}
        onDoubleClick={onDblClick}
      />


      {/* Status badge */}
      <div style={{
        position: "absolute", top: 10, right: 10,
        display: "flex", alignItems: "center", gap: 6,
        padding: "4px 10px",
        background: T.surface, border: `1px solid ${T.border}`,
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 7.5, fontWeight: 700,
        letterSpacing: "1px", textTransform: "uppercase",
        color: T.textDim,
      }}>
        <span style={{
          width: 5, height: 5, borderRadius: "50%",
          background: settled ? T.accent : T.textDim,
          display: "inline-block",
          animation: settled ? "none" : "creditPulse 1s infinite",
          transition: "background 0.4s",
        }} />
        {agents.length} agents · {edges.length} edges
        {!settled && <span style={{ marginLeft: 4, opacity: 0.6 }}>settling…</span>}
      </div>

      {/* Zoom buttons */}
      <div style={{ position: "absolute", bottom: 10, right: 10, display: "flex", flexDirection: "column", gap: 1 }}>
        {([{ label: "+", d: 1.3 }, { label: "−", d: 1 / 1.3 }] as const).map(({ label, d }) => (
          <button
            key={label}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => {
              const old = vpRef.current;
              const cx = W / 2, cy = height / 2;
              const ns = Math.max(VP_MIN, Math.min(VP_MAX, old.scale * d));
              vpRef.current = { x: cx - (cx - old.x) * (ns / old.scale), y: cy - (cy - old.y) * (ns / old.scale), scale: ns };
              setVp({ ...vpRef.current });
            }}
            style={{ width: 26, height: 26, border: `1px solid ${T.border}`, background: T.surface, color: T.textMid, fontFamily: "'JetBrains Mono', monospace", fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            {label}
          </button>
        ))}
        <button
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => { vpRef.current = { x: 0, y: 0, scale: 1 }; setVp({ x: 0, y: 0, scale: 1 }); }}
          style={{ marginTop: 2, width: 26, height: 20, border: `1px solid ${T.border}`, background: T.surface, color: T.textDim, fontFamily: "'JetBrains Mono', monospace", fontSize: 7, letterSpacing: "0.5px", textTransform: "uppercase", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          fit
        </button>
      </div>

      {/* Skeleton overlay — visible while simulation settles */}
      {!settled && <GraphSkeleton W={W} height={height} />}

      {/* Agent detail card — shown on click */}
      {selectedAgent && (
        <AgentDetailCard
          agent={selectedAgent.agent}
          degree={selectedAgent.degree}
          color={selectedAgent.color}
          onClose={() => setSelectedAgent(null)}
        />
      )}

      {/* Hint */}
      <div style={{ position: "absolute", bottom: 10, left: 10, fontFamily: "'JetBrains Mono', monospace", fontSize: 7, color: T.textDim, letterSpacing: "0.5px", pointerEvents: "none" }}>
        click agent · drag to pan · scroll to zoom
      </div>
    </div>
  );
});