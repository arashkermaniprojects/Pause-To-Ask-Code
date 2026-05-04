#!/usr/bin/env node
/*
 * Phase C measurement harness for §11 Evaluation.
 *
 * For each substrate slug listed in SUBSTRATES, this script:
 *   1. Connects to the running 2D-interactive backend via WebSocket.
 *   2. Sends a `ready` message with the slug.
 *   3. For each question in the slug's question list, sends a `user_message`
 *      and waits for the next answer/navigate_to/graph_delta/error frame.
 *   4. Records: routing branch, latency, top-match cosine (when known),
 *      whether the visual is paper-asset / freehand-rich / structured / template
 *      (parsed from the visual HTML), and the chosen layout type.
 *   5. Writes results to paper/figures/eval-results.json and prints a per-slug summary.
 *
 * Pre-conditions:
 *   - npm start (the 2D-interactive backend) is running on localhost:3030.
 *   - Each slug in SUBSTRATES has a complete data/<slug>/ directory with
 *     graph.json + embeddings.json + at least subtitles.json.
 *   - OPENAI_API_KEY is set (for embeddings and TTS).
 *
 * Usage:
 *   node paper/figures/run-eval.mjs                  # all configured slugs
 *   node paper/figures/run-eval.mjs atari_dqn dna    # specific slugs
 */
import { WebSocket } from 'ws';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const BACKEND_URL = process.env.BACKEND_URL || 'ws://localhost:3031/ws';
const PROJECT_ROOT = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT';
const OUT_PATH = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : `${PROJECT_ROOT}/paper/eval/raw/proposed.json`;

// ─── Per-slug question lists ───
// 3 in-substrate questions (expected to hit navigate_to)
// 3 out-of-substrate questions (expected to hit graph_delta)
const QUESTION_LIBRARY = {
  atari_dqn: {
    inSub: [
      'What is Q-learning?',
      'How does the loss function work?',
      'What is experience replay?',
    ],
    outSub: [
      'What is a Boltzmann machine?',
      'How does a transformer attention head compute?',
      'What is the human brain visual cortex?',
    ],
  },
  dna_watson_crick: {
    inSub: [
      'What is the double helix structure?',
      'How are the bases paired?',
      'What holds the two chains together?',
    ],
    outSub: [
      'What is CRISPR gene editing?',
      'What is messenger RNA translation?',
      'What is a mitochondrion?',
    ],
  },
  shannon_1948: {
    inSub: [
      'What is information entropy?',
      'How is channel capacity defined?',
      'What is a noisy channel coding theorem?',
    ],
    outSub: [
      'What is convolutional neural network backpropagation?',
      'What is quantum cryptography?',
      'What is a Markov decision process?',
    ],
  },
  einstein_1905: {
    inSub: [
      'What is the relativity of simultaneity?',
      'How does time dilation occur?',
      'What is the Lorentz transformation?',
    ],
    outSub: [
      'What is the Higgs boson?',
      'What is dark matter halo?',
      'What is loop quantum gravity?',
    ],
  },
  kahneman_tversky_1979: {
    inSub: [
      'What is loss aversion?',
      'How does the value function shape risk preferences?',
      'What is the certainty effect?',
    ],
    outSub: [
      'What is reinforcement learning credit assignment?',
      'What is a Bayesian network conditional probability?',
      'What is a recurrent neural network unit?',
    ],
  },
  vaswani_2017: {
    inSub: [
      'What is multi-head attention?',
      'How does positional encoding work?',
      'What is layer normalization in the transformer?',
    ],
    outSub: [
      'What is mixture-of-experts routing?',
      'What is FlashAttention kernel?',
      'What is rotary position embedding?',
    ],
  },
  price_optimization: {
    inSub: [
      'What is algorithmic pricing?',
      'How does price discrimination work?',
      'What is dynamic pricing strategy?',
    ],
    outSub: [
      'What is the Black-Scholes option pricing model?',
      'What is supply chain bullwhip effect?',
      'What is mean-variance portfolio optimization?',
    ],
  },
  psych_nudges: {
    inSub: [
      'What is a behavioral nudge?',
      'How does loss aversion influence choice?',
      'What is the default option effect?',
    ],
    outSub: [
      'What is operant conditioning?',
      'What is the dopamine reward circuit?',
      'What is cognitive behavioral therapy?',
    ],
  },
};

const DEFAULT_SLUGS = ['einstein_1905', 'shannon_1948', 'dna_watson_crick', 'kahneman_tversky_1979', 'atari_dqn', 'vaswani_2017', 'psych_nudges', 'price_optimization'];

// ─── Visual classification heuristic ───
// Inspect the visual HTML/SVG of an emergent node and decide which fallback
// level produced it. Levels 1..4 from the paper's §06 §visual-fallback chain.
function classifyVisual(visualHtml) {
  if (!visualHtml || typeof visualHtml !== 'string') return { level: null, layout: null };
  // Level 1: paper-derived asset (formula KaTeX placeholder or figure slot)
  if (/class="emergent-formula"/.test(visualHtml)) return { level: 1, layout: 'paper-formula' };
  if (/class="emergent-fig-slot"/.test(visualHtml)) return { level: 1, layout: 'paper-figure' };
  // Level 3: structured renderer SVG. The structured renderer always opens
  // with `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 320"`
  // and includes a `<rect width="500" height="320" fill="#ffffff"/>` first.
  if (/viewBox="0 0 500 320"/.test(visualHtml) && /fill="#ffffff"/.test(visualHtml)) {
    // Try to identify which of the 9 layouts produced this by markers.
    // network/bipartite: two visible/hidden labels
    if (/Visible|Hidden|visible|hidden/.test(visualHtml) && /<line/.test(visualHtml)) return { level: 3, layout: 'network' };
    if (/<polyline points/.test(visualHtml)) return { level: 3, layout: 'curve' };
    if (/marker-end="url\(#arr_/.test(visualHtml) && /<line.*marker-end/.test(visualHtml)) {
      // could be flow, cycle, recurrent, layers, hierarchy
      return { level: 3, layout: 'flow-or-cycle-or-similar' };
    }
    return { level: 3, layout: 'structured-other' };
  }
  // Level 4: per-type template (small SVGs, no 500x320 viewBox)
  if (/<svg[^>]*width="(70|80|90|65)"/.test(visualHtml)) return { level: 4, layout: 'type-template' };
  // Level 2: rich freehand SVG (anything else that's still SVG-ish and big)
  if (/<svg[\s\S]*<\/svg>/.test(visualHtml)) {
    const shapeCount = (visualHtml.match(/<(rect|circle|ellipse|line|polyline|polygon|path|text|use)\b/gi) || []).length;
    if (shapeCount >= 5) return { level: 2, layout: 'rich-freehand' };
    return { level: 4, layout: 'thin-svg' };
  }
  return { level: null, layout: 'unknown' };
}

// ─── WS round-trip ───
class Session {
  constructor(slug) {
    this.slug = slug;
    this.ws = null;
    this.pending = null;
  }

  async connect() {
    this.ws = new WebSocket(BACKEND_URL);
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.ws.on('message', (raw) => this._onMessage(raw));
    this.ws.send(JSON.stringify({ type: 'ready', slug: this.slug }));
    await this._waitFor('ack');
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (this.pending && this.pending.want.includes(msg.type)) {
      const p = this.pending;
      this.pending = null;
      p.resolve(msg);
    }
  }

  _waitFor(...types) {
    return new Promise((resolve, reject) => {
      this.pending = { want: types, resolve, reject };
      setTimeout(() => {
        if (this.pending) { this.pending = null; reject(new Error('timeout waiting for ' + types.join('|'))); }
      }, 180000);
    });
  }

  async ask(question) {
    const t0 = Date.now();
    this.ws.send(JSON.stringify({ type: 'user_message', text: question, time: 0, currentEdge: -1 }));
    // Skip the 'thinking' frame; wait for a real answer
    let msg;
    while (true) {
      msg = await this._waitFor('answer', 'navigate_to', 'graph_delta', 'thinking', 'error');
      if (msg.type !== 'thinking') break;
    }
    const elapsedMs = Date.now() - t0;
    return { msg, elapsedMs };
  }

  close() {
    try { this.ws && this.ws.close(); } catch {}
  }
}

// ─── Per-slug measurement loop ───
async function measureSlug(slug) {
  const questions = QUESTION_LIBRARY[slug];
  if (!questions) throw new Error('no question list for slug: ' + slug);

  console.log(`[eval] === slug=${slug} ===`);
  const session = new Session(slug);
  await session.connect();

  const results = [];
  const all = [
    ...questions.inSub.map((q) => ({ q, expected: 'navigate_to' })),
    ...questions.outSub.map((q) => ({ q, expected: 'graph_delta' })),
  ];

  for (const { q, expected } of all) {
    try {
      const { msg, elapsedMs } = await session.ask(q);
      const branch = msg.type;
      let visualLevel = null, visualLayout = null, addedNodeId = null, addedNodeLabel = null;
      if (branch === 'graph_delta' && msg.payload && msg.payload.addedNodes && msg.payload.addedNodes[0]) {
        const n = msg.payload.addedNodes[0];
        addedNodeId = n.id;
        addedNodeLabel = n.label;
        const cls = classifyVisual(n.visual || '');
        visualLevel = cls.level;
        visualLayout = cls.layout;
      }
      const navNodeId = branch === 'navigate_to' ? msg.nodeId : null;
      const correct = branch === expected ? 'OK' : 'MISMATCH';
      // Capture the full textual answer the runtime would speak/show — this
      // is what the LLM-as-judge needs to score Relevance and Consistency.
      // For graph_delta, also pull out the generated node's description and
      // count of anchor edges (used downstream for Anchored Node Coverage).
      let addedNodeDescription = null, addedEdgeCount = 0;
      if (branch === 'graph_delta' && msg.payload && msg.payload.addedNodes && msg.payload.addedNodes[0]) {
        addedNodeDescription = msg.payload.addedNodes[0].description || null;
        addedEdgeCount = (msg.payload.addedEdges || []).length;
      }
      results.push({
        slug,
        question: q,
        expected,
        branch,
        latencyMs: elapsedMs,
        answer: msg.answer || null,
        navigatedTo: navNodeId,
        addedNodeId,
        addedNodeLabel,
        addedNodeDescription,
        addedEdgeCount,
        visualLevel,
        visualLayout,
        correct,
      });
      console.log(`  [${correct}] ${branch}  (${elapsedMs} ms)  ${q.slice(0, 70)}${navNodeId ? ' → ' + navNodeId : ''}${addedNodeLabel ? ' → ' + addedNodeLabel + ' [L' + visualLevel + ' ' + visualLayout + ']' : ''}`);
    } catch (e) {
      console.log(`  [ERR] ${q}: ${e.message}`);
      results.push({ slug, question: q, expected, branch: 'ERR', error: e.message });
    }
  }

  session.close();
  return results;
}

async function main() {
  const cliSlugs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const slugs = cliSlugs.length ? cliSlugs : DEFAULT_SLUGS;

  // Skip slugs whose data directory doesn't exist
  const present = slugs.filter((s) => existsSync(`${PROJECT_ROOT}/data/${s}/graph.json`));
  if (present.length === 0) {
    console.error('[eval] no slugs with a present substrate directory');
    process.exit(1);
  }
  console.log(`[eval] running on slugs: ${present.join(', ')}`);

  const all = [];
  for (const slug of present) {
    try {
      const r = await measureSlug(slug);
      all.push(...r);
    } catch (e) {
      console.error(`[eval] slug ${slug} failed:`, e.message);
    }
  }

  // Aggregate per-slug + total
  const byBranch = {};
  const byLevel = {};
  const byLayout = {};
  let totalLatency = 0, latencyCount = 0;
  for (const r of all) {
    byBranch[r.branch] = (byBranch[r.branch] || 0) + 1;
    if (r.visualLevel != null) byLevel['L' + r.visualLevel] = (byLevel['L' + r.visualLevel] || 0) + 1;
    if (r.visualLayout) byLayout[r.visualLayout] = (byLayout[r.visualLayout] || 0) + 1;
    if (typeof r.latencyMs === 'number') { totalLatency += r.latencyMs; latencyCount++; }
  }
  const avgLatency = latencyCount > 0 ? Math.round(totalLatency / latencyCount) : null;

  const summary = {
    runAt: new Date().toISOString(),
    slugs: present,
    totalQuestions: all.length,
    branchCounts: byBranch,
    fallbackLevelCounts: byLevel,
    layoutCounts: byLayout,
    avgLatencyMs: avgLatency,
    perQuestion: all,
  };

  writeFileSync(OUT_PATH, JSON.stringify(summary, null, 2));
  console.log(`\n[eval] wrote ${OUT_PATH}`);
  console.log(`[eval] branches: ${JSON.stringify(byBranch)}`);
  console.log(`[eval] levels:   ${JSON.stringify(byLevel)}`);
  console.log(`[eval] layouts:  ${JSON.stringify(byLayout)}`);
  console.log(`[eval] avg latency: ${avgLatency} ms`);
}

main().catch((e) => { console.error('[eval] fatal:', e); process.exit(1); });
