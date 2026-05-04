#!/usr/bin/env node
/*
 * Static-KG baseline.
 *
 * For every question in the 48-question battery, embed the question and
 * return the top-1 cosine-similar substrate node — no generation, no
 * fallback, no inserter. The "answer" the user sees is the matched node's
 * label + description, exactly the style the Proposed framework's
 * navigate_to branch produces.
 *
 * Difference vs Proposed: there is NO generation branch. Even when the
 * top score is below the 0.5 threshold, we still return the top-1 node,
 * because Static-KG by definition cannot grow. This is the "fixed graph"
 * baseline mentioned in §4.4 of the paper.
 *
 * Output: paper/eval/raw/static_kg.json (same per-question shape as
 * proposed.json so the judge can score them uniformly).
 */
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadGraph, loadEmbeddings, cosine, SUBSTRATES } from './lib/data.mjs';
import { flatten, QUESTION_LIBRARY } from './lib/questions.mjs';

// Load .env so OPENAI_API_KEY is available to backend/llm.mjs.
const ENV_PATH = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/.env';
if (existsSync(ENV_PATH)) {
  for (const raw of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}

// Re-use the project's embed() so query embeddings are computed with the
// SAME model that built the substrate embeddings (OpenAI text-embedding-3-small).
// Substrate embeddings have to be in the same vector space as queries, otherwise
// cosine is meaningless.
const { embed } = await import('../../backend/llm.mjs');

const OUT = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw/static_kg.json';

async function answerOne(slug, question) {
  const t0 = Date.now();
  const graph = loadGraph(slug);
  const emb   = loadEmbeddings(slug);
  const vectors = emb.vectors || {};

  // Embed the query in the same OpenAI embedding space as the substrate.
  let queryVec;
  try {
    const e = await embed({ texts: [question] });
    queryVec = e.vectors[0];
  } catch (err) {
    return { error: 'embed-failed: ' + err.message, latencyMs: Date.now() - t0 };
  }

  // Rank all substrate nodes by cosine.
  const scored = [];
  for (const node of graph.nodes) {
    const v = vectors[node.id];
    if (!v) continue;
    scored.push({ node, score: cosine(queryVec, v) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  const elapsedMs = Date.now() - t0;

  if (!top) return { branch: 'none', answer: '', latencyMs: elapsedMs, topScore: null };

  // The Static-KG response is exactly the top node's label + description.
  // No threshold check, no generation: this baseline cannot extend the graph.
  const answer = `${top.node.label}. ${top.node.description || ''}`.trim();
  return {
    branch: 'navigate_to',  // Static-KG always navigates
    answer,
    latencyMs: elapsedMs,
    topNodeId: top.node.id,
    topNodeLabel: top.node.label,
    topScore: top.score,
  };
}

async function main() {
  const battery = flatten();
  console.log(`[static-kg] running ${battery.length} questions`);
  const perQuestion = [];
  for (const q of battery) {
    const r = await answerOne(q.slug, q.question);
    const row = {
      method: 'static_kg',
      slug: q.slug,
      question: q.question,
      expected: q.expected,
      ...r,
    };
    perQuestion.push(row);
    const okMark = r.error ? 'ERR' : 'OK';
    console.log(`  [${okMark}] ${q.slug}/${q.question.slice(0, 50)}…  → ${r.topNodeId || ''}  (cos=${r.topScore?.toFixed(3) || '–'}, ${r.latencyMs}ms)`);
  }
  const summary = {
    method: 'static_kg',
    runAt: new Date().toISOString(),
    totalQuestions: perQuestion.length,
    avgLatencyMs: Math.round(perQuestion.reduce((s, r) => s + (r.latencyMs || 0), 0) / perQuestion.length),
    perQuestion,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`[static-kg] wrote ${OUT}  avg latency ${summary.avgLatencyMs}ms`);
}

main().catch(e => { console.error(e); process.exit(1); });
