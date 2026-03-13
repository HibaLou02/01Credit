"use client";

/**
 * AgentNetworkSection.tsx
 * ─────────────────────────────────────────────────────────────────
 * Drop-in replacement for the static .agent-table block in index.html.
 *
 * DATA  → MOCK_AGENTS_150 for dev testing (151 agents: 01.engine + 150)
 *         Switch to real API by replacing fetchAgentsPage() body.
 *
 * IMPORTANT — two separate data flows:
 *   Graph  → always receives MOCK_AGENTS_150 directly (all 151 nodes)
 *             The graph must never be limited to a paginated slice.
 *   Table  → useInfiniteQuery pagination, 25 agents/page, virtualised
 *
 * PERFORMANCE:
 *   useInfiniteQuery  → server pagination, 25 agents/page
 *   @tanstack/virtual → DOM windowing, ~15 rows regardless of total
 *   AgentGraph        → Web Worker + Canvas 2D, 60fps at 150+ agents
 * ─────────────────────────────────────────────────────────────────
 */

import {
  Suspense,
  useState,
  useMemo,
  useCallback,
  useRef,
  useEffect,
  Component,
  type ReactNode,
  type ErrorInfo,
  type CSSProperties,
} from "react";
import {
  useInfiniteQuery,
  QueryClient,
  QueryClientProvider,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { z } from "zod";
import { AgentGraph } from "./AgentGraph";
import { MOCK_AGENTS_150 } from "./mockAgents";

// ─────────────────────────────────────────────────────────────────
// ZOD SCHEMA + TYPE
// ─────────────────────────────────────────────────────────────────

const AgentSchema = z.object({
  AgentId: z.string(),
  WalletAddressOfTheAgent: z.string().optional().default(""),
  AgentName: z.string(),
  ImageUrl: z.string(),
  FieldOfExpertise: z.string(),
  DescriptionOfTheAgent: z.string().optional().default(""),
  Embedding: z.array(z.number()),
  ReputationScore: z.number(),
  TotalAmountTx: z.number().optional().default(0),
  SumOfLogs: z.number().optional().default(0),
  ReliabilityScore: z.number().optional(),
  ActivityScore: z.number().optional(),
  FinancialScore: z.number().optional(),
  NetworkTrustScore: z.number().optional(),
  CompositeScore: z.number().optional(),
  AgentType: z.string().optional(),
  CounterpartyIds: z.array(z.string()).optional(),
  DataSources: z.array(z.string()).optional(),
});

const PageSchema = z.object({
  agents: z.array(AgentSchema),
  hasMore: z.boolean(),
  total: z.number(),
});

type Agent = z.infer<typeof AgentSchema>;
type PageData = z.infer<typeof PageSchema>;

// ─────────────────────────────────────────────────────────────────
// FETCH — uses MOCK_AGENTS_150 for dev
// TODO: replace body with real API call when backend is ready
// ─────────────────────────────────────────────────────────────────

const PAGE_SIZE = 25;
const MOCK_TOTAL = MOCK_AGENTS_150.length; // 150

async function fetchAgentsPage(page: number): Promise<PageData> {
  // ── Real API (uncomment when ready) ──────────────────────────
  // const res = await fetch(
  //   `${process.env.NEXT_PUBLIC_API_URL}/agents?page=${page}&limit=${PAGE_SIZE}&sort=CompositeScore&order=desc`
  // );
  // if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // return PageSchema.parse(await res.json());
  // ─────────────────────────────────────────────────────────────

  // Simulate network latency
  await new Promise<void>((r) => setTimeout(r, page === 0 ? 300 : 150));

  const start = page * PAGE_SIZE;
  const slice = MOCK_AGENTS_150.slice(start, start + PAGE_SIZE);
  const agents = slice.map((a) => AgentSchema.parse(a));

  return PageSchema.parse({
    agents,
    hasMore: start + PAGE_SIZE < MOCK_TOTAL,
    total: MOCK_TOTAL,
  });
}

// ─────────────────────────────────────────────────────────────────
// QUERY KEY
// ─────────────────────────────────────────────────────────────────

const agentsQueryKey: QueryKey = ["agents"];

// ─────────────────────────────────────────────────────────────────
// TABLE SKELETON
// ─────────────────────────────────────────────────────────────────

function TableSkeleton() {
  const shimmer: CSSProperties = {
    background: "linear-gradient(90deg,var(--surface) 25%,var(--border) 50%,var(--surface) 75%)",
    backgroundSize: "200% 100%",
    animation: "creditShimmer 1.5s ease infinite",
    borderRadius: 2,
  };
  return (
    <div className="agent-table" style={{ marginTop: 40 }}>
      <div className="agent-table-header">
        <div>#</div><div>Agent</div>
        <div style={{ textAlign: "center" }}>Reliability</div>
        <div style={{ textAlign: "center" }}>Financial</div>
        <div style={{ textAlign: "center" }}>Activity</div>
        <div style={{ textAlign: "center" }}>Reputation</div>
        <div style={{ textAlign: "center" }}>Score</div>
      </div>
      {[1, 2, 3, 4, 5].map((i) => (
        <div className="agent-row" key={i} aria-hidden="true">
          <div className="agent-rank" style={{ color: "var(--text-dim)" }}>{String(i).padStart(2, "0")}</div>
          <div className="agent-name-cell">
            <div style={{ width: 48, height: 48, borderRadius: "50%", border: "1.5px solid var(--border)", flexShrink: 0, ...shimmer }} />
            <div style={{ width: 100, height: 11, ...shimmer }} />
          </div>
          {[0, 1, 2, 3].map((j) => (
            <div key={j} className="agent-score-cell" style={{ display: "flex", justifyContent: "center" }}>
              <div style={{ width: 28, height: 11, ...shimmer }} />
            </div>
          ))}
          <div className="agent-composite" style={{ display: "flex", justifyContent: "center" }}>
            <div style={{ width: 32, height: 13, ...shimmer }} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// TABLE HEADER — classes identical to index.html, do not change
// ─────────────────────────────────────────────────────────────────

function AgentTableHeader() {
  return (
    <div className="agent-table-header">
      <div style={{ minWidth: 36 }}>#</div>
      <div style={{ minWidth: 140 }}>Agent</div>
      <div style={{ textAlign: "center", minWidth: 80 }}>Reliability</div>
      <div style={{ textAlign: "center", minWidth: 80 }}>Financial</div>
      <div style={{ textAlign: "center", minWidth: 72 }}>Activity</div>
      <div style={{ textAlign: "center", minWidth: 88 }}>Reputation</div>
      <div style={{ textAlign: "center", minWidth: 64 }}>Score</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// AGENT ROW
// ─────────────────────────────────────────────────────────────────

interface AgentRowProps {
  agent: Agent;
  rank: number;
  style?: CSSProperties;
}

function AgentRow({ agent, rank, style }: AgentRowProps) {
  return (
    <div className="agent-row" style={style}>
      <div className="agent-rank">{String(rank).padStart(2, "0")}</div>
      <div className="agent-name-cell">
        <div className="agent-mini-avatar">
          <img
            src={agent.ImageUrl}
            alt={agent.AgentName}
            width={48} height={48}
            style={{ objectFit: "cover" }}
            referrerPolicy="no-referrer"
          />
        </div>
        <span className="agent-name-text">{agent.AgentName}</span>
        {agent.AgentType && (
          <span className="agent-type-tag">{agent.AgentType}</span>
        )}
      </div>
      <div className="agent-score-cell">{agent.ReliabilityScore ?? "—"}</div>
      <div className="agent-score-cell">{agent.FinancialScore ?? "—"}</div>
      <div className="agent-score-cell">{agent.ActivityScore ?? "—"}</div>
      <div className="agent-score-cell">{agent.ReputationScore}</div>
      <div className="agent-composite"> {agent.CompositeScore ?? "—"}</div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// VIRTUAL TABLE
// ─────────────────────────────────────────────────────────────────

interface VirtualTableProps {
  agents: Agent[];
  total: number;
  hasNextPage: boolean;
  isFetching: boolean;
  fetchNext: () => void;
  maxHeight?: number;
}

function VirtualTable({
  agents, total, hasNextPage, isFetching, fetchNext, maxHeight = 480,
}: VirtualTableProps) {
  const parentRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: hasNextPage ? agents.length + 1 : agents.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 5,
  });

  // Auto-fetch next page when scroll approaches bottom
  useEffect(() => {
    const items = rowVirtualizer.getVirtualItems();
    const lastItem = items[items.length - 1];
    if (!lastItem) return;
    if (lastItem.index >= agents.length - 1 && hasNextPage && !isFetching) {
      fetchNext();
    }
  }, [hasNextPage, isFetching, agents.length, fetchNext, rowVirtualizer]);

  return (
    <div className="agent-table">
      <AgentTableHeader />

      <div ref={parentRef} style={{ height: maxHeight, overflowY: "auto", position: "relative" }}>
        <div style={{ height: rowVirtualizer.getTotalSize(), width: "100%", position: "relative" }}>
          {rowVirtualizer.getVirtualItems().map((vRow) => {
            const isLoader = vRow.index >= agents.length;
            return (
              <div
                key={vRow.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                {isLoader ? (
                  <div
                    className="agent-row"
                    style={{ justifyContent: "center", color: "var(--text-dim)", fontSize: 9, letterSpacing: "1px" }}
                    aria-label="Loading more agents"
                  >
                    {isFetching ? "Loading…" : "Load more"}
                  </div>
                ) : (
                  <AgentRow agent={agents[vRow.index]} rank={vRow.index + 1} />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div style={{
        padding: "8px 16px", borderTop: "1px solid var(--border)",
        display: "flex", alignItems: "center", justifyContent: "space-between",
      }}>
        <span style={{
          fontFamily: "var(--mono)", fontSize: 8,
          color: "var(--text-dim)", letterSpacing: "1px", textTransform: "uppercase",
        }}>
          {agents.length.toLocaleString()} / {total.toLocaleString()} agents loaded
        </span>
        {isFetching && (
          <span style={{ fontFamily: "var(--mono)", fontSize: 8, color: "var(--accent)", letterSpacing: "1px" }}>
            Fetching…
          </span>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// SEE MORE / SEE LESS TOGGLE
// ─────────────────────────────────────────────────────────────────

function SeeMoreBar({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div style={{
      display: "flex", justifyContent: "center", padding: "14px 20px",
      border: "1px solid var(--border)", borderTop: "none",
      background: "var(--bg-white)",
    }}>
      <button
        onClick={onToggle}
        aria-expanded={open}
        aria-controls="agent-detail-panel"
        style={{
          fontFamily: "var(--mono)", fontSize: 9, fontWeight: 700,
          letterSpacing: "1.5px", textTransform: "uppercase",
          padding: "10px 28px",
          background: open ? "var(--text)" : "transparent",
          color: open ? "var(--bg)" : "var(--text-muted)",
          border: `1.5px solid ${open ? "var(--text)" : "var(--border)"}`,
          cursor: "pointer", transition: "all 0.22s",
          display: "flex", alignItems: "center", gap: 8,
        }}
        onMouseEnter={(e) => {
          if (!open) {
            const el = e.currentTarget as HTMLButtonElement;
            el.style.borderColor = "var(--text)";
            el.style.color = "var(--text)";
          }
        }}
        onMouseLeave={(e) => {
          if (!open) {
            const el = e.currentTarget as HTMLButtonElement;
            el.style.borderColor = "var(--border)";
            el.style.color = "var(--text-muted)";
          }
        }}
      >
        <svg width={10} height={10} viewBox="0 0 10 10" fill="none">
          <polyline
            points={open ? "1,7 5,3 9,7" : "1,3 5,7 9,3"}
            stroke="currentColor" strokeWidth={1.8}
            strokeLinecap="round" strokeLinejoin="round"
          />
        </svg>
        {open ? "See Less" : "See More"}
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// DETAIL PANEL — graph left / table right
// ─────────────────────────────────────────────────────────────────

interface DetailPanelProps {
  agents: Agent[];
  total: number;
  hasNextPage: boolean;
  isFetching: boolean;
  fetchNext: () => void;
  onClose: () => void;
}

function DetailPanel({
  agents, total, hasNextPage, isFetching, fetchNext, onClose,
}: DetailPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);
  const [graphPct, setGraphPct] = useState(70);

  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);

  const onDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;

    const onMove = (ev: MouseEvent) => {
      if (!isDragging.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setGraphPct(Math.max(30, Math.min(85, pct)));
    };

    const onUp = () => {
      isDragging.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  return (
    <div
      ref={panelRef}
      style={{
        border: "1px solid var(--border)", borderTop: "none",
        background: "var(--bg-white)",
        animation: "panelReveal 0.38s cubic-bezier(0.22,1,0.36,1) both",
        overflow: "hidden",
      }}
    >
      {/* Panel header */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "13px 24px",
        borderBottom: "1.5px solid var(--text)",
        background: "var(--surface)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{
            width: 6, height: 6, borderRadius: "50%",
            background: "var(--accent)",
            animation: "creditPulse 2s infinite",
            display: "inline-block",
          }} />
          <span style={{
            fontSize: 9, fontWeight: 700,
            letterSpacing: "2px", textTransform: "uppercase",
            color: "var(--text-dim)",
          }}>
            Network Overview
          </span>
          <span style={{
            fontSize: 9, fontWeight: 700,
            color: "var(--accent)", letterSpacing: "1px",
            padding: "2px 8px",
            border: "1px solid rgba(37,72,232,0.22)",
          }}>
            {total.toLocaleString()} Agents
          </span>
        </div>
        <button
          onClick={onClose}
          aria-label="Close detail panel"
          style={{
            fontFamily: "var(--mono)", fontSize: 9, fontWeight: 700,
            letterSpacing: "1px", textTransform: "uppercase",
            padding: "6px 12px", background: "none",
            color: "var(--text-muted)",
            border: "1px solid var(--border)",
            cursor: "pointer", transition: "all 0.18s",
          }}
          onMouseEnter={(e) => {
            const el = e.currentTarget as HTMLButtonElement;
            el.style.borderColor = "var(--text)";
            el.style.color = "var(--text)";
          }}
          onMouseLeave={(e) => {
            const el = e.currentTarget as HTMLButtonElement;
            el.style.borderColor = "var(--border)";
            el.style.color = "var(--text-muted)";
          }}
        >
          ✕ Close
        </button>
      </div>

      {/* Resizable split — drag the divider to resize */}
      <div
        ref={containerRef}
        style={{ display: "flex", width: "100%", userSelect: isDragging.current ? "none" : "auto" }}
      >
        {/* LEFT — network graph */}
        <div style={{
          width: `${graphPct}%`,
          flexShrink: 0,
          background: "var(--bg)",
          padding: "22px",
          display: "flex", flexDirection: "column",
          position: "sticky", top: 0, alignSelf: "start",
        }}>
          <div style={{
            fontSize: 8, fontWeight: 700,
            letterSpacing: "2px", textTransform: "uppercase",
            color: "var(--text-dim)", marginBottom: 14,
            display: "flex", alignItems: "center", gap: 8,
          }}>
            <span style={{ width: 12, height: 1, background: "var(--text-dim)", display: "inline-block" }} />
            Credit Network
            <span style={{ width: 12, height: 1, background: "var(--text-dim)", display: "inline-block" }} />
          </div>
          <AgentGraph agents={MOCK_AGENTS_150} height={540} />
        </div>

        {/* DIVIDER — draggable */}
        <div
          onMouseDown={onDividerMouseDown}
          style={{
            width: 5, flexShrink: 0,
            background: "var(--border)",
            cursor: "col-resize",
            position: "relative",
            transition: "background 0.15s",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = "var(--text-dim)"; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = "var(--border)"; }}
        >
          {/* Grip dots */}
          <div style={{
            display: "flex", flexDirection: "column", gap: 3, pointerEvents: "none",
          }}>
            {[0, 1, 2].map((i) => (
              <div key={i} style={{ width: 3, height: 3, borderRadius: "50%", background: "var(--text-dim)" }} />
            ))}
          </div>
        </div>

        {/* RIGHT — table */}
        <div style={{ flex: 1, overflow: "hidden", minWidth: 0 }}>
          <VirtualTable
            agents={agents} total={total}
            hasNextPage={hasNextPage} isFetching={isFetching}
            fetchNext={fetchNext} maxHeight={540}
          />
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
// INNER — data + layout
// ─────────────────────────────────────────────────────────────────

function AgentNetworkInner() {
  useInjectCSS();
  const [panelOpen, setPanelOpen] = useState(false);

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    status,
    error,
  } = useInfiniteQuery<PageData, Error, InfiniteData<PageData>, QueryKey, number>({
    queryKey: agentsQueryKey,
    queryFn: ({ pageParam }) => fetchAgentsPage(pageParam as number),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _all, lastPageParam) =>
      lastPage.hasMore ? (lastPageParam as number) + 1 : undefined,
    staleTime: 30_000,
    retry: 2,
  });

  // Auto-fetch all remaining pages so the graph always has the full dataset
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const agents = useMemo<Agent[]>(
    () => data?.pages.flatMap((p) => p.agents) ?? [],
    [data],
  );

  const total = data?.pages[0]?.total ?? 0;
  const isFetching = isFetchingNextPage;
  const fetchNext = useCallback(() => { void fetchNextPage(); }, [fetchNextPage]);
  const handleToggle = useCallback(() => setPanelOpen((p) => !p), []);
  const handleClose = useCallback(() => setPanelOpen(false), []);

  if (status === "pending") return <TableSkeleton />;

  if (status === "error") {
    return (
      <div style={{
        padding: "32px 24px",
        border: "1px solid var(--border)",
        background: "var(--bg-white)",
        textAlign: "center", marginTop: 40,
      }}>
        <div style={{
          fontSize: 9, fontWeight: 700,
          letterSpacing: "2px", textTransform: "uppercase",
          color: "var(--text-dim)", marginBottom: 8,
        }}>
          Network Error
        </div>
        <p style={{ fontSize: 12, color: "var(--text-mid)", lineHeight: 1.6, margin: "0 0 16px" }}>
          We couldn&apos;t load the agent data right now.<br />
          Please try again in a few seconds.
        </p>
        <p style={{ fontSize: 10, color: "var(--text-dim)", fontFamily: "var(--mono)", margin: 0 }}>
          {error.message}
        </p>
      </div>
    );
  }

  return (
    <>
      {/* Initial table — first 10 rows only, no scroll */}
      <VirtualTable
        agents={agents.slice(0, 10)} total={total}
        hasNextPage={false}
        isFetching={false}
        fetchNext={fetchNext}
        maxHeight={10 * 64}
      />
      <SeeMoreBar open={panelOpen} onToggle={handleToggle} />
      {panelOpen && (
        <div id="agent-detail-panel">
          <DetailPanel
            agents={agents} total={total}
            hasNextPage={hasNextPage ?? false}
            isFetching={isFetching}
            fetchNext={fetchNext}
            onClose={handleClose}
          />
        </div>
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────
// ERROR BOUNDARY
// ─────────────────────────────────────────────────────────────────

interface EBState { hasError: boolean }

class AgentErrorBoundary extends Component<{ children: ReactNode }, EBState> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError(): EBState { return { hasError: true }; }
  componentDidCatch(_error: Error, _info: ErrorInfo) { /* wire Sentry here */ }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          padding: "32px 24px",
          border: "1px solid var(--border)",
          background: "var(--bg-white)",
          textAlign: "center", marginTop: 40,
        }}>
          <div style={{
            fontSize: 9, fontWeight: 700,
            letterSpacing: "2px", textTransform: "uppercase",
            color: "var(--text-dim)", marginBottom: 8,
          }}>
            Network Error
          </div>
          <p style={{ fontSize: 12, color: "var(--text-mid)", lineHeight: 1.6, margin: "0 0 16px" }}>
            We couldn&apos;t load the agent data right now.<br />
            Please try again in a few seconds.
          </p>
          <button
            onClick={() => this.setState({ hasError: false })}
            style={{
              fontFamily: "var(--mono)", fontSize: 9, fontWeight: 700,
              letterSpacing: "1px", textTransform: "uppercase",
              padding: "8px 20px",
              background: "var(--text)", color: "var(--bg)",
              border: "1.5px solid var(--text)",
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// ─────────────────────────────────────────────────────────────────
// CSS INJECTION — client-only, avoids SSR/hydration mismatch
// ─────────────────────────────────────────────────────────────────

const INJECTED_CSS = `
  @keyframes creditPulse   { 0%,100%{opacity:1} 50%{opacity:.3} }
  @keyframes creditShimmer { 0%{background-position:-200% 0} 100%{background-position:200% 0} }
  @keyframes panelReveal   { from{opacity:0;transform:translateY(-8px)} to{opacity:1;transform:translateY(0)} }
  @keyframes agentCardIn    { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
`;

function useInjectCSS() {
  useEffect(() => {
    if (document.getElementById("01credit-agent-css")) return;
    const s = document.createElement("style");
    s.id = "01credit-agent-css";
    s.textContent = INJECTED_CSS;
    document.head.appendChild(s);
  }, []);
}

// ─────────────────────────────────────────────────────────────────
// QUERY CLIENT
// ─────────────────────────────────────────────────────────────────

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 2 } },
});

// ─────────────────────────────────────────────────────────────────
// PUBLIC EXPORT
// ─────────────────────────────────────────────────────────────────

interface AgentNetworkSectionProps {
  standalone?: boolean;
}

export default function AgentNetworkSection({
  standalone = true,
}: AgentNetworkSectionProps) {
  const content = (
    <AgentErrorBoundary>
      <Suspense fallback={<TableSkeleton />}>
        <AgentNetworkInner />
      </Suspense>
    </AgentErrorBoundary>
  );
  if (!standalone) return content;
  return (
    <QueryClientProvider client={queryClient}>
      {content}
    </QueryClientProvider>
  );
}