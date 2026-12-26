import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import {
  closeGraphModal,
  filterRelatedTo,
  graphCenterId,
  graphModalOpen,
  jumpToBookmark,
  linksRevision,
  setGraphCenterId,
  state,
} from "../store";
import { tauri } from "../tauri";
import type { BookmarkNeighborhoodGraph, GraphEdge, GraphNode } from "../types";
import { monogramChar } from "../utils";
import { Icon } from "./Icon";

interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
  angle: number;
  radius: number;
}

const SVG_W = 760;
const SVG_H = 480;
const CX = SVG_W / 2;
const CY = SVG_H / 2;
const R_HOP1 = 128;
const R_HOP2 = 208;

function truncateLabel(text: string, maxLen: number): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function layoutGraph(graph: BookmarkNeighborhoodGraph): PositionedNode[] {
  const hop0 = graph.nodes.filter((n) => n.hop === 0);
  const hop1 = graph.nodes.filter((n) => n.hop === 1);
  const hop2 = graph.nodes.filter((n) => n.hop === 2);

  const positioned: PositionedNode[] = [];
  const angleById = new Map<number, number>();

  for (const n of hop0) {
    positioned.push({ node: n, x: CX, y: CY, angle: -Math.PI / 2, radius: 18 });
    angleById.set(n.id, -Math.PI / 2);
  }

  hop1.forEach((n, idx) => {
    const angle = -Math.PI / 2 + (idx / Math.max(1, hop1.length)) * Math.PI * 2;
    const x = CX + Math.cos(angle) * R_HOP1;
    const y = CY + Math.sin(angle) * R_HOP1;
    positioned.push({ node: n, x, y, angle, radius: 13 });
    angleById.set(n.id, angle);
  });

  if (hop2.length > 0) {
    const hop1Set = new Set(hop1.map((n) => n.id));
    const desired = hop2.map((n, idx) => {
      const parentAngles: number[] = [];
      for (const e of graph.edges) {
        if (e.source === n.id && hop1Set.has(e.target)) {
          const a = angleById.get(e.target);
          if (a != null) parentAngles.push(a);
        } else if (e.target === n.id && hop1Set.has(e.source)) {
          const a = angleById.get(e.source);
          if (a != null) parentAngles.push(a);
        }
      }
      let baseAngle = -Math.PI / 2 + (idx / hop2.length) * Math.PI * 2;
      if (parentAngles.length > 0) {
        const sx = parentAngles.reduce((acc, a) => acc + Math.cos(a), 0);
        const sy = parentAngles.reduce((acc, a) => acc + Math.sin(a), 0);
        baseAngle = Math.atan2(sy, sx);
      }
      return { node: n, angle: baseAngle };
    });

    desired.sort((a, b) => a.angle - b.angle);
    const minSep = Math.min(0.32, ((Math.PI * 2) / Math.max(1, desired.length)) * 0.85);
    for (let i = 1; i < desired.length; i++) {
      if (desired[i].angle - desired[i - 1].angle < minSep) {
        desired[i].angle = desired[i - 1].angle + minSep;
      }
    }

    for (const item of desired) {
      const x = CX + Math.cos(item.angle) * R_HOP2;
      const y = CY + Math.sin(item.angle) * R_HOP2;
      positioned.push({ node: item.node, x, y, angle: item.angle, radius: 10 });
    }
  }

  return positioned;
}

function edgePath(a: PositionedNode, b: PositionedNode): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const bend = Math.min(18, dist * 0.08);
  const cx = mx - (dy / dist) * bend;
  const cy = my + (dx / dist) * bend;
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

export function NeighborhoodGraphModal() {
  let modalRef: HTMLDivElement | undefined;
  let previousFocus: HTMLElement | null = null;
  let singleClickTimer: ReturnType<typeof setTimeout> | null = null;

  const [depth, setDepth] = createSignal<1 | 2>(2);
  const [graph, setGraph] = createSignal<BookmarkNeighborhoodGraph | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [hoveredId, setHoveredId] = createSignal<number | null>(null);
  const [initialCenterId, setInitialCenterId] = createSignal<number | null>(null);
  let loadSeq = 0;

  const clearSingleClickTimer = () => {
    if (singleClickTimer != null) {
      clearTimeout(singleClickTimer);
      singleClickTimer = null;
    }
  };

  onCleanup(() => {
    clearSingleClickTimer();
    const restoreTarget = previousFocus;
    previousFocus = null;
    if (restoreTarget?.isConnected) {
      restoreTarget.focus();
    }
  });

  createEffect(() => {
    const open = graphModalOpen();
    const center = graphCenterId();
    if (open) {
      if (center != null && initialCenterId() == null) {
        setInitialCenterId(center);
      }
      if (!previousFocus && document.activeElement instanceof HTMLElement) {
        previousFocus = document.activeElement;
      }
      requestAnimationFrame(() => modalRef?.focus());
    } else {
      clearSingleClickTimer();
      setInitialCenterId(null);
      setHoveredId(null);
    }
  });

  createEffect(() => {
    const open = graphModalOpen();
    const center = graphCenterId();
    const d = depth();
    const _gen = state.dbGeneration;
    const _rev = linksRevision();
    if (!open || center == null) {
      loadSeq += 1;
      setGraph(null);
      setHoveredId(null);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++loadSeq;
    const reqSession = state.dbSession;
    setGraph(null);
    setHoveredId(null);
    setLoading(true);
    setError(null);
    tauri
      .getBookmarkNeighborhood(center, d, 36)
      .then((res) => {
        if (seq === loadSeq && state.dbSession === reqSession) {
          setGraph(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (seq === loadSeq && state.dbSession === reqSession) {
          setError(String(err));
          setLoading(false);
        }
      });
  });

  const handleModalKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || !modalRef) return;
    const focusables = Array.from(
      modalRef.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || active === modalRef || !modalRef.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !modalRef.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const positionedNodes = createMemo(() => {
    const g = graph();
    return g ? layoutGraph(g) : [];
  });

  const posById = createMemo(() => {
    const map = new Map<number, PositionedNode>();
    for (const p of positionedNodes()) {
      map.set(p.node.id, p);
    }
    return map;
  });

  const activeNodeId = () => hoveredId() ?? graphCenterId();

  const activeNode = createMemo(() => {
    const id = activeNodeId();
    if (id == null) return null;
    return posById().get(id)?.node ?? null;
  });

  const centerNode = createMemo(() => {
    const g = graph();
    if (!g) return null;
    return posById().get(g.centerId)?.node ?? null;
  });

  const connectedToHover = createMemo(() => {
    const hid = hoveredId();
    const g = graph();
    if (hid == null || !g) return null;
    const set = new Set<number>([hid]);
    for (const e of g.edges) {
      if (e.source === hid) set.add(e.target);
      if (e.target === hid) set.add(e.source);
    }
    return set;
  });

  const isEdgeHighlighted = (edge: GraphEdge) => {
    const hid = hoveredId();
    if (hid == null) return false;
    return edge.source === hid || edge.target === hid;
  };

  return (
    <Show when={graphModalOpen()}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss */}
      <div
        id="graph-overlay"
        class="graph-overlay"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) closeGraphModal();
        }}
      >
        <div
          ref={modalRef}
          class="graph-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Bookmark neighborhood graph"
          tabIndex={-1}
          onKeyDown={handleModalKeyDown}
        >
          <header class="graph-header">
            <div class="graph-header-left">
              <Icon id="ic-graph" class="ico ico-sm graph-header-ico" />
              <h2 class="graph-title">
                {centerNode()
                  ? truncateLabel(centerNode()?.title || centerNode()?.url || "", 42)
                  : "Neighborhood Graph"}
              </h2>
              <Show
                when={
                  initialCenterId() != null &&
                  graphCenterId() != null &&
                  initialCenterId() !== graphCenterId()
                }
              >
                <button
                  type="button"
                  class="btn-link"
                  onClick={() => {
                    clearSingleClickTimer();
                    const orig = initialCenterId();
                    if (orig != null) setGraphCenterId(orig);
                  }}
                >
                  Reset center
                </button>
              </Show>
            </div>
            <div class="graph-header-right">
              <div class="notes-mode-tabs" role="tablist" aria-label="Graph depth">
                <button
                  type="button"
                  role="tab"
                  aria-selected={depth() === 1}
                  class="notes-mode-btn"
                  classList={{ active: depth() === 1 }}
                  onClick={() => setDepth(1)}
                >
                  1 hop
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={depth() === 2}
                  class="notes-mode-btn"
                  classList={{ active: depth() === 2 }}
                  onClick={() => setDepth(2)}
                >
                  2 hops
                </button>
              </div>
              <button
                id="btn-graph-close"
                class="folder-act-btn"
                type="button"
                aria-label="Close neighborhood graph"
                onClick={closeGraphModal}
              >
                <Icon id="ic-x" class="ico ico-sm" />
              </button>
            </div>
          </header>

          <div class="graph-canvas-wrap">
            <Show when={loading()}>
              <div class="graph-state-msg">Loading connections…</div>
            </Show>
            <Show when={!loading() && error()}>
              <div class="graph-state-msg graph-error-msg">{error()}</div>
            </Show>
            <Show when={!loading() && !error() && graph() && (graph()?.nodes.length ?? 0) <= 1}>
              <div class="graph-state-msg">
                No linked bookmarks yet. Add a manual link or reference another bookmark with{" "}
                <kbd class="kbd-hint">[[</kbd> in notes.
              </div>
            </Show>
            <Show when={!loading() && !error() && (graph()?.nodes.length ?? 0) > 1}>
              <svg
                class="graph-svg"
                viewBox={`0 0 ${SVG_W} ${SVG_H}`}
                role="img"
                aria-label="Local bookmark neighborhood graph"
              >
                <defs>
                  <marker
                    id="graph-arrow"
                    viewBox="0 0 8 8"
                    refX="14"
                    refY="4"
                    markerWidth="5"
                    markerHeight="5"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 7 4 L 0 7 z" fill="currentColor" />
                  </marker>
                </defs>

                <circle cx={CX} cy={CY} r={R_HOP1} class="graph-ring" />
                <Show when={depth() === 2 && positionedNodes().some((n) => n.node.hop === 2)}>
                  <circle cx={CX} cy={CY} r={R_HOP2} class="graph-ring" />
                </Show>

                <g class="graph-edges">
                  <For each={graph()?.edges ?? []}>
                    {(edge) => {
                      const src = () => posById().get(edge.source);
                      const dst = () => posById().get(edge.target);
                      return (
                        <Show when={src() && dst()}>
                          <path
                            d={edgePath(src() as PositionedNode, dst() as PositionedNode)}
                            class="graph-edge"
                            classList={{
                              "is-note": edge.inNote && !edge.isManual,
                              "is-highlighted": isEdgeHighlighted(edge),
                              "is-dimmed": hoveredId() != null && !isEdgeHighlighted(edge),
                            }}
                            marker-end={edge.inNote ? "url(#graph-arrow)" : undefined}
                          />
                        </Show>
                      );
                    }}
                  </For>
                </g>

                <g class="graph-nodes">
                  <For each={positionedNodes()}>
                    {(p) => {
                      const dimmed = () => {
                        const conn = connectedToHover();
                        return conn != null && !conn.has(p.node.id);
                      };
                      const isCenter = () => p.node.hop === 0;
                      const labelY = () => (isCenter() ? p.radius + 16 : p.radius + 13);
                      return (
                        // biome-ignore lint/a11y/useSemanticElements: SVG node button
                        <g
                          class="graph-node"
                          classList={{
                            "is-center": isCenter(),
                            "is-hop2": p.node.hop === 2,
                            "is-hovered": hoveredId() === p.node.id,
                            "is-dimmed": dimmed(),
                          }}
                          transform={`translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`}
                          role="button"
                          tabIndex={0}
                          aria-label={p.node.title || p.node.url}
                          onMouseEnter={() => setHoveredId(p.node.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => {
                            if (isCenter()) return;
                            clearSingleClickTimer();
                            const targetId = p.node.id;
                            singleClickTimer = setTimeout(() => {
                              singleClickTimer = null;
                              setGraphCenterId(targetId);
                            }, 220);
                          }}
                          onDblClick={() => {
                            clearSingleClickTimer();
                            closeGraphModal();
                            void jumpToBookmark(p.node.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              e.stopImmediatePropagation();
                              clearSingleClickTimer();
                              closeGraphModal();
                              void jumpToBookmark(p.node.id);
                            }
                          }}
                        >
                          <circle r={p.radius} class="graph-node-circle" />
                          <text class="graph-node-monogram" text-anchor="middle" dy="0.35em">
                            {monogramChar(p.node.domain, p.node.title)}
                          </text>
                          <text class="graph-node-label" text-anchor="middle" y={labelY()}>
                            {truncateLabel(p.node.title || p.node.domain || p.node.url, 22)}
                          </text>
                        </g>
                      );
                    }}
                  </For>
                </g>
              </svg>
            </Show>
          </div>

          <footer class="graph-footer">
            <div class="graph-footer-meta">
              <Show
                when={activeNode()}
                fallback={
                  <span class="graph-legend">
                    Solid: manual link · Dashed: note reference · Click to re-center
                  </span>
                }
              >
                {(node) => (
                  <>
                    <span class="graph-detail-title">{node().title || node().url}</span>
                    <span class="graph-detail-domain">
                      {node().domain} · {node().linkCount}{" "}
                      {node().linkCount === 1 ? "link" : "links"}
                    </span>
                  </>
                )}
              </Show>
            </div>
            <div class="graph-footer-actions">
              <Show when={centerNode()}>
                {(node) => (
                  <button
                    type="button"
                    class="btn btn-ghost"
                    onClick={() => {
                      closeGraphModal();
                      void filterRelatedTo(node());
                    }}
                  >
                    Filter list
                  </button>
                )}
              </Show>
              <Show when={activeNode()}>
                {(node) => (
                  <button
                    type="button"
                    class="btn btn-primary"
                    onClick={() => {
                      closeGraphModal();
                      void jumpToBookmark(node().id);
                    }}
                  >
                    Open in Inspector
                  </button>
                )}
              </Show>
            </div>
          </footer>
        </div>
      </div>
    </Show>
  );
}
