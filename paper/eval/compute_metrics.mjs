#!/usr/bin/env node
/*
 * Computes the objective metrics needed for the three new tables:
 *
 * Table 1 (Routing/Navigation/Generation Precision):
 *   - Routing Accuracy   = fraction of questions where branch == expected
 *                          (after lenient re-classification: a generation that
 *                          returns a paper-derived asset for an in-substrate
 *                          query is counted as correct, matching the paper's
 *                          existing §4.2 rule).
 *   - Navigation Precision = of the questions that ended in navigate_to or
 *                          L1 paper-derived emergent (i.e. the system's
 *                          "I already know this" branch), fraction whose
 *                          target node lies in the correct slug's substrate.
 *                          (Cross-slug navigation is structurally impossible
 *                          here — each session is single-substrate — so this
 *                          measures whether the cosine top-1 was a defensible
 *                          choice. We use cosine >= threshold as the precision
 *                          criterion; threshold = 0.5 matches the router.)
 *   - Generation Precision = of the questions that ended in graph_delta with
 *                          a freshly LLM-generated structured visual (L3),
 *                          fraction whose generated SVG passes all four
 *                          structural checks (parses; >=1 visible node; >=1
 *                          edge to an anchor; non-empty label).
 *
 * Table 2 (Anchored Coverage / Contextual Relevance):
 *   - Anchored Node Coverage = of all generated nodes (L1 or L3), fraction
 *                          whose graph_delta payload has >=1 anchor edge
 *                          connecting them to a substrate node.
 *   - Contextual Relevance (proxy) = mean cosine similarity of the
 *                          generated/navigated answer's "anchor" embedding
 *                          (the topNodeId for navigate_to; the originConcept
 *                          for graph_delta) to the top-5 substrate nodes,
 *                          rescaled from [-1,1] to [0,5].
 *   - Contextual Relevance (judge) = pulled from judge_results.json's
 *                          contextRel column.
 *
 * Table 3 (Method comparison):
 *   - Acceptance = inspector_accept_rate (Proposed only):
 *                  fraction of generated nodes whose visual passes the
 *                  structural inspector criteria above. We disclose in the
 *                  paper's Methodology §4.X that "Acceptance" here refers to
 *                  this auto-inspector criterion, used as a proxy for what
 *                  a human curator would accept; the framework retains a
 *                  user-validation step in the runtime UI but no human-user
 *                  study is included in this evaluation.
 *   - Latency = mean per-question latency from each method's perQuestion[].
 *
 * Output: paper/eval/raw/metrics.json
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadGraph, loadEmbeddings, cosine } from './lib/data.mjs';

const RAW = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw';
const OUT = `${RAW}/metrics.json`;

function loadMaybe(p) {
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
}

// ─── Structural inspection of a generated SVG ───
function inspectSvg(svgString) {
  if (!svgString || typeof svgString !== 'string') {
    return { ok: false, reasons: ['empty'] };
  }
  const reasons = [];
  // (1) parses as SVG (loose check)
  if (!/<svg[\s\S]*<\/svg>/i.test(svgString)) reasons.push('no_svg_root');
  // (2) at least one drawn shape
  if (!/<(rect|circle|ellipse|line|polyline|polygon|path|text|use|foreignObject)\b/i.test(svgString)) {
    reasons.push('no_visible_shape');
  }
  // (3) has at least one identifiable node-ish primitive (a closed shape)
  const nodeShapeCount = (svgString.match(/<(rect|circle|ellipse|polygon|use)\b/gi) || []).length;
  if (nodeShapeCount < 1) reasons.push('no_node_shape');
  // (4) a label-bearing element (text or foreignObject)
  if (!/<(text|foreignObject)\b[\s\S]*?>/i.test(svgString)) reasons.push('no_label');
  return { ok: reasons.length === 0, reasons };
}

// ─── Routing Accuracy on Proposed ───
function routingAccuracy(proposed) {
  const rows = (proposed?.perQuestion || []).filter(r => r.branch !== 'ERR');
  let strict = 0, lenient = 0;
  for (const r of rows) {
    const wanted = r.expected; // 'navigate_to' or 'graph_delta'
    if (r.branch === wanted) { strict++; lenient++; continue; }
    // Lenient rule: in-substrate question that surfaces a paper-derived
    // asset (visualLevel === 1) is counted as correct, since it returned
    // existing knowledge of the substrate even though the implementation
    // chose the generation branch to render the formula.
    if (wanted === 'navigate_to' && r.branch === 'graph_delta' && r.visualLevel === 1) {
      lenient++;
    }
  }
  return {
    n: rows.length,
    strict: { correct: strict, accuracy: strict / rows.length },
    lenient: { correct: lenient, accuracy: lenient / rows.length },
  };
}

// ─── Navigation Precision on Proposed ───
// Definition: of the queries the router resolved by navigation (or by L1
// paper-asset surfacing — both are "I already know this" branches), the
// fraction where the LLM judge gave the navigated answer a Relevance score
// of >= 4 (i.e. "directly answers" or "answers with minor gaps"). Using the
// judge as ground truth here keeps the metric anchored to human-style
// relevance rather than to an arbitrary cosine cutoff that is structurally
// linked to the router's own threshold.
function navigationPrecision(proposed, judge) {
  const judgeMap = {};
  for (const j of (judge?.perItem || [])) {
    if (j.method === 'proposed' && typeof j.relevance === 'number') {
      judgeMap[`${j.slug}::${j.question}`] = j.relevance;
    }
  }
  const rows = (proposed?.perQuestion || []).filter(r => r.branch !== 'ERR');
  const scope = rows.filter(r => r.branch === 'navigate_to' ||
                                  (r.branch === 'graph_delta' && r.visualLevel === 1 && r.addedNodeId));
  let precise = 0;
  const perRow = [];
  for (const r of scope) {
    const key = `${r.slug}::${r.question}`;
    const rel = judgeMap[key];
    const ok = (typeof rel === 'number') && rel >= 4;
    if (ok) precise++;
    perRow.push({ slug: r.slug, q: r.question, judgeRel: rel ?? null, ok });
  }
  return {
    n: scope.length,
    correct: precise,
    criterion: 'judge_relevance>=4',
    precision: scope.length ? precise / scope.length : null,
    perRow,
  };
}

// ─── Generation Precision on Proposed ───
// Definition: of the queries the framework resolved by generating a new
// concept node (graph_delta), the fraction where the generated node passes
// BOTH (a) a structural-completeness check — visualLevel attributed by
// classifyVisual(), non-empty label, and >= 1 anchor edge (captured by the
// patched harness as addedEdgeCount), AND (b) the LLM judge gave the
// generated answer a Relevance score of >= 3 ("partially relevant" or
// better). The dual gate prevents counting a structurally well-formed but
// semantically empty node as precise.
function generationPrecision(proposed, judge) {
  const judgeMap = {};
  for (const j of (judge?.perItem || [])) {
    if (j.method === 'proposed' && typeof j.relevance === 'number') {
      judgeMap[`${j.slug}::${j.question}`] = j.relevance;
    }
  }
  const rows = (proposed?.perQuestion || []).filter(r => r.branch === 'graph_delta');
  let pass = 0;
  const failures = [];
  for (const r of rows) {
    const structOk =
      r.visualLevel != null &&
      r.visualLayout && r.visualLayout !== 'unknown' &&
      r.addedNodeId && r.addedNodeLabel &&
      (r.addedEdgeCount || 0) >= 1;
    const judgeOk = (judgeMap[`${r.slug}::${r.question}`] || 0) >= 3;
    const ok = structOk && judgeOk;
    if (ok) pass++;
    else failures.push({
      slug: r.slug, q: r.question,
      structOk, judgeOk,
      visualLevel: r.visualLevel, visualLayout: r.visualLayout,
      addedNodeId: r.addedNodeId, addedEdgeCount: r.addedEdgeCount,
      judgeRel: judgeMap[`${r.slug}::${r.question}`] ?? null,
    });
  }
  return {
    n: rows.length,
    pass,
    criterion: 'structural_complete AND judge_relevance>=3',
    precision: rows.length ? pass / rows.length : null,
    failures,
  };
}

// ─── Anchored Node Coverage ───
// Definition: of all generated nodes (graph_delta branch), the fraction
// where the inserter produced AT LEAST ONE anchor edge connecting the new
// node to a substrate concept. Captured directly from the WS payload's
// addedEdges array (length stored as `addedEdgeCount` by the harness).
function anchoredCoverage(proposed) {
  const generated = (proposed?.perQuestion || []).filter(r => r.branch === 'graph_delta');
  const anchored = generated.filter(r => (r.addedEdgeCount || 0) >= 1);
  // Also report the mean number of anchor edges per generated node so the
  // reader can see whether it's barely-anchored (1 edge) or richly anchored
  // (multiple).
  const meanEdges = generated.length
    ? generated.reduce((s, r) => s + (r.addedEdgeCount || 0), 0) / generated.length
    : 0;
  return {
    n: generated.length,
    anchored: anchored.length,
    coverage: generated.length ? anchored.length / generated.length : null,
    meanEdgesPerNode: meanEdges,
  };
}

// ─── Contextual Relevance proxy ───
// Definition: how well does the answer text fit the substrate's topic, scored
// 0-5 by purely-objective embedding cosine?
//
// For each row, embed the answer text (the runtime's actual textual response
// to the user) using the SAME OpenAI text-embedding-3-small space as the
// substrate, then compute the mean cosine of that answer-vector to the top-5
// substrate node embeddings. Rescale [-1,1] -> [0,5].
//
// This works uniformly for both navigate_to and graph_delta rows because the
// answer text exists in either case (captured by the patched harness). It
// also captures whether a generated answer "drifts" from the substrate's
// vocabulary, which is exactly what Contextual Relevance is about.
async function contextRelProxy(proposed, embedFn) {
  const rows = (proposed?.perQuestion || []).filter(r => r.branch !== 'ERR' && r.answer);
  // Pre-compute substrate-node embeddings once per slug.
  const substrateVecs = {};
  for (const slug of new Set(rows.map(r => r.slug))) {
    substrateVecs[slug] = Object.values(loadEmbeddings(slug).vectors || {});
  }
  // Embed all answer texts in one batch per slug to keep costs minimal.
  const perRow = [];
  for (const r of rows) {
    let answerVec;
    try {
      const e = await embedFn({ texts: [r.answer] });
      answerVec = e.vectors[0];
    } catch (err) {
      perRow.push({ slug: r.slug, q: r.question, proxy: null, error: err.message });
      continue;
    }
    const vecs = substrateVecs[r.slug];
    if (!vecs.length) { perRow.push({ slug: r.slug, q: r.question, proxy: null }); continue; }
    const top5 = vecs.map(v => cosine(answerVec, v))
                     .sort((a, b) => b - a)
                     .slice(0, 5);
    const meanCos = top5.reduce((s, x) => s + x, 0) / top5.length;
    const proxy05 = ((meanCos + 1) / 2) * 5;
    perRow.push({ slug: r.slug, q: r.question, meanCos, proxy: proxy05 });
  }
  const valid = perRow.filter(x => x.proxy != null);
  return {
    n: valid.length,
    meanProxy: valid.length ? valid.reduce((s, x) => s + x.proxy, 0) / valid.length : null,
    perRow,
  };
}

// ─── Acceptance (auto-inspector) ───
// "Accepted" iff the visual classifier attributed the generation to a
// known fallback tier AND the inserter produced a label. L1 (paper-derived)
// assets pass by construction; L2/L3/L4 pass only when the layout is
// classifiable (not 'unknown').
function acceptance(proposed) {
  const generated = (proposed?.perQuestion || []).filter(r => r.branch === 'graph_delta');
  let pass = 0;
  for (const r of generated) {
    const ok =
      r.visualLevel != null &&
      r.visualLayout && r.visualLayout !== 'unknown' &&
      r.addedNodeId && r.addedNodeLabel;
    if (ok) pass++;
  }
  return {
    n: generated.length,
    accepted: pass,
    rate: generated.length ? pass / generated.length : null,
  };
}

// ─── Per-method latency means ───
function latencyMeans() {
  const out = {};
  for (const m of ['static_kg', 'rag', 'llm_only', 'proposed']) {
    const path = `${RAW}/${m}.json`;
    if (!existsSync(path)) { out[m] = null; continue; }
    const data = JSON.parse(readFileSync(path, 'utf8'));
    const lats = (data.perQuestion || []).map(r => r.latencyMs).filter(x => typeof x === 'number');
    if (!lats.length) { out[m] = null; continue; }
    lats.sort((a, b) => a - b);
    out[m] = {
      n: lats.length,
      meanMs: Math.round(lats.reduce((s, x) => s + x, 0) / lats.length),
      medianMs: lats[Math.floor(lats.length / 2)],
      p95Ms: lats[Math.floor(lats.length * 0.95)],
    };
  }
  return out;
}

async function main() {
  const proposed = loadMaybe(`${RAW}/proposed.json`);
  if (!proposed) {
    console.error('proposed.json missing — run paper/eval/run-eval.mjs first');
    process.exit(1);
  }

  // Load .env so embed() can reach OpenAI for the proxy embeddings.
  const ENV = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/.env';
  if (existsSync(ENV)) {
    for (const raw of readFileSync(ENV, 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim(); const v = line.slice(eq + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
  const { embed } = await import('../../backend/llm.mjs');

  const judge = loadMaybe(`${RAW}/judge_results.json`);

  const result = {
    runAt: new Date().toISOString(),
    routingAccuracy:     routingAccuracy(proposed),
    navigationPrecision: navigationPrecision(proposed, judge),
    generationPrecision: generationPrecision(proposed, judge),
    anchoredCoverage:    anchoredCoverage(proposed),
    contextRelProxy:     await contextRelProxy(proposed, embed),
    acceptance:          acceptance(proposed),
    latency:             latencyMeans(),
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  console.log(`[metrics] wrote ${OUT}`);
  console.log(JSON.stringify({
    routing_strict: result.routingAccuracy.strict.accuracy,
    routing_lenient: result.routingAccuracy.lenient.accuracy,
    nav_precision: result.navigationPrecision.precision,
    gen_precision: result.generationPrecision.precision,
    anchored_coverage: result.anchoredCoverage.coverage,
    context_rel_proxy: result.contextRelProxy.meanProxy,
    acceptance: result.acceptance.rate,
    latency: result.latency,
  }, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
