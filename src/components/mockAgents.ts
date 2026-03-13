/**
 * mockAgents.ts — 150 agents + 1 nœud 01.engine central
 *
 * Topologie:
 *   - 01.engine : nœud fixe au centre, lié à tous les autres
 *   - 5 mega-hubs (agent-001..005) : degré ~60
 *   - 20 mid-hubs (agent-006..025) : degré ~15
 *   - 125 leaf agents : degré 3–5
 */

import type { AgentNode } from "./AgentGraph";

const FIELDS = [
    "Trading", "DeFi", "Infra", "Service", "Research",
    "Data", "NFT", "Lending", "Arbitrage", "Automation",
];

const NAMES = [
    "TaskRunner", "YieldFarm", "ArbitrageBot", "LiquidityMgr", "OracleAgent",
    "VaultKeeper", "SwapRouter", "PriceFeeder", "RiskGuard", "BridgeAgent",
    "FlashLoan", "StakeBot", "Rebalancer", "HedgeFund", "DataMiner",
    "GasOptimizer", "MEVHunter", "CrossChain", "IndexBot", "SentinelAI",
    "AlphaSeeker", "BetaBot", "GammaAgent", "DeltaSwap", "EpsilonTrade",
    "ZetaYield", "EtaStake", "ThetaVault", "IotaOracle", "KappaLend",
    "LambdaArb", "MuBridge", "NuIndex", "XiRebal", "OmicronMEV",
    "PiHedge", "RhoData", "SigmaGas", "TauSenti", "UpsilonFlash",
    "PhiCross", "ChiRisk", "PsiSwap", "OmegaPrice", "AlphaOne",
    "BetaTwo", "GammaThree", "DeltaFour", "EpsilonFive", "ZetaSix",
    "EtaSeven", "ThetaEight", "IotaNine", "KappaTen", "LambdaEleven",
    "MuTwelve", "NuThirteen", "XiFourteen", "OmicronFifteen", "PiSixteen",
];

const AVATAR_POOL = Array.from({ length: 20 }, (_, i) =>
    `https://api.dicebear.com/7.x/bottts/svg?seed=agent${i + 1}&backgroundColor=b6e3f4,c0aede,d1d4f9`
);

function rng(seed: number) {
    let s = seed;
    return () => {
        s = (s * 1664525 + 1013904223) & 0xffffffff;
        return (s >>> 0) / 0xffffffff;
    };
}

function generateAgents(): AgentNode[] {
    const rand = rng(42);
    const agents: AgentNode[] = [];

    // ── 01.engine — nœud central fixe ──
    agents.push({
        AgentId: "engine",
        AgentName: "01.engine",
        ImageUrl: `https://api.dicebear.com/7.x/bottts/svg?seed=engine&backgroundColor=2548E8`,
        FieldOfExpertise: "Credit Infrastructure",
        ReputationScore: 1000,
        Embedding: [],
        CounterpartyIds: [], // filled below
        isEngine: true,
    });

    // ── 150 agents ──
    for (let i = 0; i < 150; i++) {
        const id = `agent-${String(i + 1).padStart(3, "0")}`;
        const field = FIELDS[Math.floor(rand() * FIELDS.length)];
        const nameBase = NAMES[i % NAMES.length];
        const suffix = i >= NAMES.length ? `-${Math.floor(i / NAMES.length) + 1}` : "";
        agents.push({
            AgentId: id,
            AgentName: `${nameBase}${suffix}`,
            ImageUrl: AVATAR_POOL[i % AVATAR_POOL.length],
            FieldOfExpertise: field,
            ReputationScore: Math.round(300 + rand() * 700),
            Embedding: [],
            CounterpartyIds: [],
        });
    }

    const addEdge = (a: number, b: number) => {
        if (a === b) return;
        const nodeA = agents[a];
        const nodeB = agents[b];
        if (!nodeA.CounterpartyIds!.includes(nodeB.AgentId))
            nodeA.CounterpartyIds!.push(nodeB.AgentId);
        if (!nodeB.CounterpartyIds!.includes(nodeA.AgentId))
            nodeB.CounterpartyIds!.push(nodeA.AgentId);
    };

    // Engine (index 0) connected to ALL agents
    for (let i = 1; i <= 150; i++) addEdge(0, i);

    // Mega-hubs (1–5) interconnected + ~35 random edges each
    for (let h = 1; h <= 5; h++) {
        for (let h2 = 1; h2 <= 5; h2++) addEdge(h, h2);
        for (let k = 0; k < 35; k++) {
            addEdge(h, 1 + Math.floor(rand() * 150));
        }
    }

    // Mid-hubs (6–25) → 1–2 mega-hubs + 10 peers
    for (let m = 6; m <= 25; m++) {
        addEdge(m, 1 + Math.floor(rand() * 5));
        if (rand() > 0.4) addEdge(m, 1 + Math.floor(rand() * 5));
        for (let k = 0; k < 10; k++) {
            addEdge(m, 1 + Math.floor(rand() * 150));
        }
    }

    // Leaf agents (26–150) → 1 hub + 2–3 peers
    for (let l = 26; l <= 150; l++) {
        const hub = rand() > 0.5
            ? 1 + Math.floor(rand() * 5)
            : 6 + Math.floor(rand() * 20);
        addEdge(l, hub);
        const pc = 2 + Math.floor(rand() * 2);
        for (let k = 0; k < pc; k++) {
            addEdge(l, 1 + Math.floor(rand() * 150));
        }
    }

    return agents;
}

export const MOCK_AGENTS_150: AgentNode[] = generateAgents();