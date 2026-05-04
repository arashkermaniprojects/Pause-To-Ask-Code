/*
 * Per-connection live session state.
 * Holds the dataset slug, the current playback position, the ephemeral graph
 * delta layer (inserted nodes/edges for this session only), a question-answer
 * history, and a module stack for Phase 3e (interruption push/pop).
 */
let sessionCounter = 0;

export class LiveSession {
  constructor(ws) {
    this.id = 'sess_' + (++sessionCounter);
    this.ws = ws;
    this.slug = null;

    // Playback cursor (client-authoritative; we mirror what the client reports)
    this.currentTime = 0;
    this.currentEdge = -1;

    // Session-scoped graph additions (not persisted to data/<slug>/graph.json)
    this.delta = { nodes: [], edges: [] };
    // Per-session embeddings for delta nodes (so router can find them on later questions)
    this.deltaEmbeddings = {};
    // Tentative emergent nodes awaiting user "Add to knowledge graph" confirmation.
    // Keyed by node id → full persistable entry.
    this.pendingEmergent = {};

    // Q&A conversation log — fed to the LLM for context in Phase 3
    this.qaHistory = [];

    // Module stack — push on interruption, pop on answer completion
    this.stack = [];

    this.createdAt = Date.now();
  }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch (e) {
        console.error('[session] send failed:', e.message);
      }
    }
  }

  setCursor(time, edge) {
    if (typeof time === 'number' && !Number.isNaN(time)) this.currentTime = time;
    if (typeof edge === 'number' && !Number.isNaN(edge)) this.currentEdge = edge;
  }

  pushQa(role, text) {
    this.qaHistory.push({ role, text, at: Date.now() });
    // Cap the history length to keep LLM context small
    if (this.qaHistory.length > 40) this.qaHistory.splice(0, this.qaHistory.length - 40);
  }

  addDelta(nodes, edges) {
    for (const n of nodes || []) this.delta.nodes.push(n);
    for (const e of edges || []) this.delta.edges.push(e);
  }

  /**
   * Return all nodes visible to the router: canonical dataset nodes + session delta nodes.
   * Used by question routing so inserted nodes can be discovered by later questions.
   */
  mergedNodes(canonical) {
    return [...(canonical || []), ...this.delta.nodes];
  }
  mergedEdges(canonical) {
    return [...(canonical || []), ...this.delta.edges];
  }
}
