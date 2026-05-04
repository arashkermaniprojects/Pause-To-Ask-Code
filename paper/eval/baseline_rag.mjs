#!/usr/bin/env node
/*
 * RAG (retrieval-augmented generation) baseline.
 *
 * For every question:
 *   1. Embed the question (OpenAI text-embedding-3-small — same space as
 *      the substrate's pre-built embeddings).
 *   2. Retrieve the top-K subtitle passages from the same substrate by
 *      cosine similarity over each subtitle's text.
 *   3. Send the retrieved passages + question to Claude with a strict
 *      "answer using only the provided passages" instruction. No graph,
 *      no anchoring, no node generation.
 *
 * This is the standard RAG-over-textbook baseline named in §4.4. It
 * differs from the Proposed framework on two axes:
 *   (a) grounding is over flat text passages, not a typed concept graph;
 *   (b) the response is transient — nothing is added to the substrate.
 *
 * Subtitle-level chunks are appropriate here because each substrate
 * already comes with sentence-grained narration (subtitles.json), which
 * is the natural "passage" granularity for these documents.
 *
 * Output: paper/eval/raw/rag.json
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadSubtitles, cosine, SUBSTRATES } from './lib/data.mjs';
import { flatten } from './lib/questions.mjs';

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
const { embed } = await import('../../backend/llm.mjs');
const { callClaude } = await import('./lib/claude.mjs');

const OUT = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw/rag.json';

const TOP_K = 5;

const SYSTEM_PROMPT =
  'You are answering a learner\'s question using ONLY the provided passages. ' +
  'If the passages do not contain enough information to answer, say so plainly. ' +
  'Answer in 2 short paragraphs (maximum 120 words). Do not invent facts, do not ' +
  'add disclaimers, do not ask for clarification. Cite the passage numbers you used in [brackets].';

function formatPassages(passages) {
  return passages.map((p, i) => `[${i + 1}] ${p.text}`).join('\n\n');
}

// Per-slug cache of subtitle embeddings — built lazily.
const subtitleEmbCache = new Map();

async function getSubtitleEmbeddings(slug) {
  if (subtitleEmbCache.has(slug)) return subtitleEmbCache.get(slug);
  const subs = loadSubtitles(slug);
  const list = (Array.isArray(subs) ? subs : (subs.subtitles || subs.cues || []))
    .filter(s => s && (s.text || s.t));
  const texts = list.map(s => s.text || s.t);
  const e = await embed({ texts });
  const entries = list.map((s, i) => ({
    text: s.text || s.t,
    start: s.start ?? s.startTime ?? null,
    end: s.end ?? s.endTime ?? null,
    vec: e.vectors[i],
  }));
  subtitleEmbCache.set(slug, entries);
  return entries;
}

async function answerOne(slug, question) {
  const t0 = Date.now();
  try {
    const subs = await getSubtitleEmbeddings(slug);
    const e = await embed({ texts: [question] });
    const queryVec = e.vectors[0];
    const scored = subs.map(s => ({ s, score: cosine(queryVec, s.vec) }))
      .sort((a, b) => b.score - a.score);
    const passages = scored.slice(0, TOP_K).map(x => ({ text: x.s.text, score: x.score }));

    const userMsg = `Passages:\n${formatPassages(passages)}\n\nQuestion: ${question}`;
    const r = await callClaude({
      messages: userMsg,
      system: SYSTEM_PROMPT,
      maxTokens: 256,
      temperature: 0,
      label: `rag/${slug}`,
    });
    return {
      branch: 'answer',
      answer: r.text.trim(),
      latencyMs: Date.now() - t0,
      retrievedPassages: passages.map(p => ({ text: p.text.slice(0, 200), score: p.score })),
      topPassageScore: passages[0]?.score ?? null,
      costUsd: r.costUsd,
      tokensIn: r.usage.input_tokens,
      tokensOut: r.usage.output_tokens,
    };
  } catch (err) {
    return { error: err.message, latencyMs: Date.now() - t0 };
  }
}

async function main() {
  const battery = flatten();
  console.log(`[rag] running ${battery.length} questions, top_k=${TOP_K}`);
  const perQuestion = [];
  for (const q of battery) {
    const r = await answerOne(q.slug, q.question);
    perQuestion.push({ method: 'rag', slug: q.slug, question: q.question, expected: q.expected, ...r });
    const okMark = r.error ? 'ERR' : 'OK';
    console.log(`  [${okMark}] ${q.slug}/${q.question.slice(0, 50)}…  → top_pass=${r.topPassageScore?.toFixed(3) || '–'}  ($${(r.costUsd || 0).toFixed(4)}, ${r.latencyMs}ms)`);
  }
  const totalCost = perQuestion.reduce((s, r) => s + (r.costUsd || 0), 0);
  const summary = {
    method: 'rag',
    runAt: new Date().toISOString(),
    topK: TOP_K,
    totalQuestions: perQuestion.length,
    avgLatencyMs: Math.round(perQuestion.reduce((s, r) => s + (r.latencyMs || 0), 0) / perQuestion.length),
    totalCostUsd: totalCost,
    perQuestion,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`[rag] wrote ${OUT}  avg ${summary.avgLatencyMs}ms  total $${totalCost.toFixed(4)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
