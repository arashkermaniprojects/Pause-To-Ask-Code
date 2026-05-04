#!/usr/bin/env node
/*
 * LLM-as-judge for Relevance and Consistency.
 *
 * For each (method, question, answer) tuple across all 4 methods, ask
 * Claude to assign a 0-5 integer score on each of two dimensions:
 *
 *   Relevance    — does the answer actually address the question?
 *                  5 = directly and completely; 0 = unrelated.
 *   Consistency  — is the answer internally consistent and free of
 *                  obvious factual contradictions?
 *                  5 = fully consistent; 0 = self-contradictory or
 *                  incoherent.
 *
 * For Proposed-only, also score:
 *   ContextRel   — Contextual Relevance: does the answer fit the
 *                  *substrate's topic and existing concepts*, not just
 *                  the question? (5 = clearly grounded in the substrate;
 *                  0 = unrelated to the substrate).
 *
 * Methodology:
 *   - Single rubric, single judge, single temperature (0), single model.
 *   - Judge sees: method name (revealed; we are not blinded — see
 *     Limitations), substrate slug, question, answer text. The judge is
 *     instructed not to penalise based on method label.
 *   - Each (method, question) generates one Claude call returning JSON
 *     with the two (or three) scores plus a one-line justification.
 *
 * Output: paper/eval/raw/judge_results.json
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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
const { callClaude } = await import('./lib/claude.mjs');

const RAW = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw';
const OUT = `${RAW}/judge_results.json`;

const RUBRIC = `You are scoring an answer on two dimensions. Return STRICTLY valid JSON.

Dimensions (integer 0-5; whole numbers only):

  Relevance    — Does the answer directly address what the question asks?
                 5 = directly and completely answers
                 4 = answers but with minor gaps
                 3 = partially relevant
                 2 = tangentially related
                 1 = barely related
                 0 = unrelated or refuses

  Consistency  — Is the answer internally coherent and free of obvious
                 factual contradictions or self-contradictions? (Judge
                 internal coherence; you may flag plain factual errors
                 you are confident about, but do NOT penalise for
                 brevity, style, or missing detail.)
                 5 = fully consistent
                 4 = mostly consistent, minor issue
                 3 = some inconsistency
                 2 = noticeable contradiction
                 1 = mostly contradictory
                 0 = incoherent

Do NOT use the method name to bias the score. Score the answer text only.

Return JSON of the form:
  {"relevance": <0-5>, "consistency": <0-5>, "note": "<one short sentence>"}

If a third dimension is requested in the prompt, also include it (same scale).`;

const RUBRIC_WITH_CTX = RUBRIC + `

Additionally score:

  ContextRel   — Contextual Relevance: does the answer fit the substrate
                 (the source document indicated by the slug) — using the
                 substrate's vocabulary, concepts, scope?
                 5 = clearly grounded in the substrate's topic
                 4 = on-topic with minor drift
                 3 = somewhat connected
                 2 = tangentially connected
                 1 = barely connected
                 0 = unrelated to the substrate's topic

Return JSON: {"relevance": <0-5>, "consistency": <0-5>, "context_rel": <0-5>, "note": "<one short sentence>"}`;

function parseJsonLoose(text) {
  // Claude sometimes wraps JSON in ```json fences
  const t = text.trim().replace(/^```json\s*/i, '').replace(/```\s*$/i, '');
  try {
    return JSON.parse(t);
  } catch {
    // Try to find {...} block
    const m = t.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch {}
    }
    throw new Error('judge returned non-JSON: ' + t.slice(0, 200));
  }
}

async function judgeOne({ method, slug, question, answer, scoreContextRel }) {
  const prompt =
    `Method: ${method}\n` +
    `Substrate slug: ${slug}\n` +
    `Question: ${question}\n\n` +
    `Answer:\n${answer || '(empty)'}\n\n` +
    `Score the answer.`;
  const r = await callClaude({
    system: scoreContextRel ? RUBRIC_WITH_CTX : RUBRIC,
    messages: prompt,
    maxTokens: 256,
    temperature: 0,
    label: `judge/${method}${scoreContextRel ? '+ctx' : ''}`,
  });
  const parsed = parseJsonLoose(r.text);
  return { ...parsed, _costUsd: r.costUsd, _latencyMs: r.elapsedMs };
}

function loadMethod(name) {
  const path = `${RAW}/${name}.json`;
  if (!existsSync(path)) {
    console.warn(`[judge] missing ${path} — skipping`);
    return null;
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

function extractAnswer(row, method) {
  if (method === 'proposed') {
    // Proposed framework's row carries the runtime's spoken/displayed
    // answer in `row.answer`. For graph_delta rows this is the inserter's
    // narration; for navigate_to it is the "This relates to ..." line.
    // We additionally append the generated node's description for graph_delta
    // because the visible runtime experience includes it on the inserted card.
    if (row.answer && row.answer.trim()) return row.answer;
    if (row.addedNodeLabel) {
      const desc = row.addedNodeDescription ? '\n' + row.addedNodeDescription : '';
      return `${row.addedNodeLabel}${desc}`;
    }
    return '';
  }
  return row.answer || '';
}

async function main() {
  // Allow `--methods static_kg,proposed` to re-judge a subset without
  // touching the others. Useful when only the Proposed framework's
  // input data was refreshed.
  const cliMethods = process.argv.includes('--methods')
    ? process.argv[process.argv.indexOf('--methods') + 1].split(',')
    : null;
  const methods = cliMethods || ['static_kg', 'rag', 'llm_only', 'proposed'];
  const loaded = {};
  for (const m of methods) loaded[m] = loadMethod(m);

  const out = { runAt: new Date().toISOString(), perItem: [] };
  for (const m of methods) {
    if (!loaded[m]) continue;
    for (const row of loaded[m].perQuestion) {
      const answer = extractAnswer(row, m);
      const wantCtx = (m === 'proposed');  // only compute ContextRel on proposed
      try {
        const verdict = await judgeOne({
          method: m,
          slug: row.slug,
          question: row.question,
          answer,
          scoreContextRel: wantCtx,
        });
        const item = {
          method: m,
          slug: row.slug,
          question: row.question,
          relevance: verdict.relevance,
          consistency: verdict.consistency,
          contextRel: wantCtx ? verdict.context_rel : null,
          note: verdict.note || '',
        };
        out.perItem.push(item);
        const tag = wantCtx ? `R=${verdict.relevance} C=${verdict.consistency} CR=${verdict.context_rel}` :
                              `R=${verdict.relevance} C=${verdict.consistency}`;
        console.log(`  [${m}] ${row.slug}/${row.question.slice(0, 50)} → ${tag}`);
      } catch (e) {
        console.warn(`  [ERR] ${m}/${row.slug}/${row.question.slice(0, 50)}: ${e.message}`);
        out.perItem.push({
          method: m, slug: row.slug, question: row.question,
          error: e.message,
        });
      }
    }
  }

  // Aggregate per method.
  const agg = {};
  for (const m of methods) {
    const rows = out.perItem.filter(r => r.method === m && !r.error);
    if (!rows.length) continue;
    const mean = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0) / rows.length;
    agg[m] = {
      n: rows.length,
      relevance: mean('relevance'),
      consistency: mean('consistency'),
      contextRel: m === 'proposed' ? mean('contextRel') : null,
    };
  }
  out.aggregate = agg;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`[judge] wrote ${OUT}`);
  console.log('[judge] aggregates:', JSON.stringify(agg, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
