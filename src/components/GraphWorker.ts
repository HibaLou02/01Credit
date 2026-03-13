/**
 * graphWorker.ts
 * ─────────────────────────────────────────────────────────────────
 * Web Worker — runs off the main thread.
 *
 * Responsibility: compute 3D positions for all agents from their
 * embeddings (or Fibonacci sphere fallback) and return the result
 * as a transferable Float32Array so the main thread never blocks.
 *
 * Protocol:
 *   Main → Worker : { agents: WorkerAgent[] }
 *   Worker → Main : { positions: Float32Array, colors: Float32Array, sizes: Float32Array }
 *                   transferred by reference (zero-copy)
 *
 * No Three.js dependency — pure math only.
 * ─────────────────────────────────────────────────────────────────
 */

// ── Types ────────────────────────────────────────────────────────

interface WorkerAgent {
    AgentId: string;
    FieldOfExpertise: string;
    ReputationScore: number;
    Embedding: number[];
}

interface WorkerResult {
    positions: Float32Array; // x,y,z per agent — length = n*3
    colors: Float32Array; // r,g,b per agent — length = n*3  (0..1)
    sizes: Float32Array; // radius per agent — length = n
}

// ── Constants ────────────────────────────────────────────────────

const ORBIT_MIN = 2.2;
const ORBIT_MAX = 6.0;
const AGENT_R_MAX = 0.22;
const AGENT_R_MIN = 0.06;

const CLUSTER_RGB: Record<string, [number, number, number]> = {
    Trading: [0.145, 0.282, 0.910],
    DeFi: [0.231, 0.510, 0.965],
    Infra: [0.388, 0.400, 0.949],
    Service: [0.545, 0.361, 0.965],
    Research: [0.655, 0.545, 0.980],
    Healthcare: [0.486, 0.227, 0.929],
    Data: [0.310, 0.275, 0.894],
    Default: [0.580, 0.639, 0.722],
};

function clusterRgb(field: string): [number, number, number] {
    const key = Object.keys(CLUSTER_RGB).find((k) =>
        field.toLowerCase().includes(k.toLowerCase())
    );
    return CLUSTER_RGB[key ?? "Default"];
}

// ── Math helpers ─────────────────────────────────────────────────

function fibonacciSphere(index: number, total: number, radius: number): [number, number, number] {
    const goldenRatio = (1 + Math.sqrt(5)) / 2;
    const theta = Math.acos(1 - (2 * (index + 0.5)) / total);
    const phi = (2 * Math.PI * index) / goldenRatio;
    return [
        radius * Math.sin(theta) * Math.cos(phi),
        radius * Math.sin(theta) * Math.sin(phi),
        radius * Math.cos(theta),
    ];
}

function embeddingToSphere(embedding: number[], radius: number): [number, number, number] {
    const x = embedding[0] ?? 0;
    const y = embedding[1] ?? 0;
    const z = embedding[2] ?? 0;
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    return [(x / len) * radius, (y / len) * radius, (z / len) * radius];
}

function reputationToOrbit(score: number): number {
    const t = Math.max(0, Math.min(1, score / 1000));
    return ORBIT_MAX - t * (ORBIT_MAX - ORBIT_MIN);
}

function reputationToSize(score: number): number {
    const t = Math.max(0, Math.min(1, score / 1000));
    return AGENT_R_MIN + t * (AGENT_R_MAX - AGENT_R_MIN);
}

// ── Computation ──────────────────────────────────────────────────

function computeAll(agents: WorkerAgent[]): WorkerResult {
    const n = agents.length;

    const positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);
    const sizes = new Float32Array(n);

    for (let i = 0; i < n; i++) {
        const agent = agents[i];
        const orbit = reputationToOrbit(agent.ReputationScore);
        const hasEmb = agent.Embedding.length >= 3;

        const [x, y, z] = hasEmb
            ? embeddingToSphere(agent.Embedding, orbit)
            : fibonacciSphere(i, n, orbit);

        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;

        const [r, g, b] = clusterRgb(agent.FieldOfExpertise);
        colors[i * 3] = r;
        colors[i * 3 + 1] = g;
        colors[i * 3 + 2] = b;

        sizes[i] = reputationToSize(agent.ReputationScore);
    }

    return { positions, colors, sizes };
}

// ── Message handler ───────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = self as any;

ctx.onmessage = (e: MessageEvent<{ agents: WorkerAgent[] }>) => {
    const { agents } = e.data;
    const result = computeAll(agents);

    // Transfer buffers by reference — zero-copy, main thread never blocks.
    // `ctx` cast avoids the Window.postMessage overload which expects
    // targetOrigin: string as second argument instead of Transferable[].
    ctx.postMessage(result, [
        result.positions.buffer,
        result.colors.buffer,
        result.sizes.buffer,
    ]);
};