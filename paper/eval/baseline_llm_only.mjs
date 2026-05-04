#!/usr/bin/env node
/*
 * LLM-only baseline.
 *
 * For every question in the 48-question battery, send it directly to
 * Claude with NO retrieval, NO graph context, NO grounding. The model
 * answers from its parametric knowledge alone.
 *
 * This isolates "what does an ungrounded LLM produce for the same
 * question" — the comparison point in §4.4 for whether the Proposed
 * framework's grounding actually adds value or whether the LLM alone
 * would already be relevant + consistent.
 *
 * Notes:
 *   - The system prompt is fixed and minimal (no roleplay, no rubric).
 *   - max_tokens deliberately matches a 1-2 paragraph response, similar
 *     in length to what the Proposed framework's narration produces, so
 *     the judge sees comparable answer sizes.
 *   - Output: paper/eval/raw/llm_only.json
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { flatten } from './lib/questions.mjs';

// Load .env.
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

const OUT = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw/llm_only.json';

const SYSTEM_PROMPT =
  'You are answering a learner\'s question. Answer in 2 short paragraphs ' +
  '(maximum 120 words total). Be specific and concrete. Do not refuse, ' +
  'do not add disclaimers, do not ask for clarification. If you do not ' +
  'know, say so plainly.';

async function answerOne(slug, question) {
  const t0 = Date.now();
  try {
    const r = await callClaude({
      messages: question,
      system: SYSTEM_PROMPT,
      maxTokens: 256,
      temperature: 0,
      label: `llm_only/${slug}`,
    });
    return {
      branch: 'answer',
      answer: r.text.trim(),
      latencyMs: Date.now() - t0,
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
  console.log(`[llm-only] running ${battery.length} questions via Claude`);
  const perQuestion = [];
  for (const q of battery) {
    const r = await answerOne(q.slug, q.question);
    perQuestion.push({ method: 'llm_only', slug: q.slug, question: q.question, expected: q.expected, ...r });
    const okMark = r.error ? 'ERR' : 'OK';
    const previewLen = (r.answer || '').length;
    console.log(`  [${okMark}] ${q.slug}/${q.question.slice(0, 50)}…  → ${previewLen}ch ($${(r.costUsd || 0).toFixed(4)}, ${r.latencyMs}ms)`);
  }
  const totalCost = perQuestion.reduce((s, r) => s + (r.costUsd || 0), 0);
  const summary = {
    method: 'llm_only',
    runAt: new Date().toISOString(),
    totalQuestions: perQuestion.length,
    avgLatencyMs: Math.round(perQuestion.reduce((s, r) => s + (r.latencyMs || 0), 0) / perQuestion.length),
    totalCostUsd: totalCost,
    perQuestion,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(summary, null, 2));
  console.log(`[llm-only] wrote ${OUT}  avg ${summary.avgLatencyMs}ms  total $${totalCost.toFixed(4)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
