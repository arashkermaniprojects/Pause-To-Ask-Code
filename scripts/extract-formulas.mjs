#!/usr/bin/env node
/*
 * Extract LaTeX formulas from a PDF paper for a dataset slug.
 *
 * Usage:
 *   node scripts/extract-formulas.mjs <pdf-path> <slug>
 *
 * Runs pdftotext on the PDF, asks an LLM to extract the paper's important
 * equations as LaTeX, and writes data/<slug>/formulas.json:
 *
 *   {
 *     "source": "<pdf absolute path>",
 *     "title":  "Paper title",
 *     "formulas": [
 *       { "id": "bellman_equation", "name": "Bellman equation", "latex": "Q^*(s,a) = ...", "description": "..." },
 *       ...
 *     ]
 *   }
 *
 * Safe to re-run — overwrites the output file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PDF = process.argv[2];
const SLUG = process.argv[3];
if (!PDF || !SLUG) {
  console.error('Usage: node scripts/extract-formulas.mjs <pdf-path> <slug>');
  process.exit(1);
}
if (!fs.existsSync(PDF)) {
  console.error('[formulas] pdf not found:', PDF);
  process.exit(1);
}

const OUT_DIR = path.join(ROOT, 'data', SLUG);
if (!fs.existsSync(OUT_DIR)) {
  console.error('[formulas] dataset dir does not exist:', OUT_DIR, '— run extract-watcher.mjs first');
  process.exit(1);
}
const OUT = path.join(OUT_DIR, 'formulas.json');

console.log('[formulas] pdftotext ->', PDF);
let text;
try {
  text = execSync(`pdftotext -layout -nopgbrk "${PDF}" -`, {
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (e) {
  console.error('[formulas] pdftotext failed:', e.message);
  process.exit(1);
}
console.log(`[formulas] extracted ${text.length} chars`);

const EXCERPT = text.slice(0, 40000);

const SYSTEM = 'You are a careful academic reader. When asked to extract formulas from a paper, you return only valid JSON containing LaTeX strings that actually appear or are explicitly defined in the text. You never invent formulas.';

const PROMPT = `Extract the important mathematical formulas from this academic paper.

PAPER TEXT (possibly truncated):
"""
${EXCERPT}
"""

Return ONLY a JSON object with this shape:
{
  "title": "Short paper title",
  "formulas": [
    {
      "id": "snake_case_id",
      "name": "Short descriptive name (≤ 60 chars)",
      "latex": "\\\\text{LaTeX source, no surrounding $ signs}",
      "description": "One sentence explaining what the equation says"
    }
  ]
}

Rules:
- Include only equations, loss functions, update rules, or explicit mathematical identities present in the paper.
- LaTeX must be valid and renderable by KaTeX — no \\\\begin{align*}, prefer inline-style math.
- Keep ids stable, snake_case, and descriptive (e.g. "bellman_equation", "q_learning_update", "dqn_loss").
- Aim for 3-12 formulas. Quality over quantity.
- If the paper has no meaningful formulas, return { "title": "...", "formulas": [] }.
- Output MUST be valid JSON, no prose around it.`;

console.log('[formulas] asking LLM to extract formulas...');
let raw;
try {
  const res = await chat({
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: PROMPT },
    ],
    temperature: 0.1,
    maxTokens: 2500,
    json: true,
  });
  raw = res.text;
} catch (e) {
  console.error('[formulas] chat failed:', e.message);
  process.exit(1);
}

const parsed = parseJsonLoose(raw);
if (!parsed || !Array.isArray(parsed.formulas)) {
  console.error('[formulas] could not parse LLM output:', raw?.slice(0, 300));
  process.exit(1);
}

const out = {
  source: path.resolve(PDF),
  title: parsed.title || SLUG,
  formulas: parsed.formulas
    .filter((f) => f && typeof f.latex === 'string' && f.latex.trim())
    .map((f, i) => ({
      id: typeof f.id === 'string' && f.id.trim() ? f.id.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_') : `formula_${i + 1}`,
      name: typeof f.name === 'string' ? f.name.trim().slice(0, 80) : `Formula ${i + 1}`,
      latex: f.latex.trim(),
      description: typeof f.description === 'string' ? f.description.trim() : '',
    })),
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(`[formulas] wrote ${OUT} — ${out.formulas.length} formula(s)`);
for (const f of out.formulas) {
  console.log(`  • ${f.id.padEnd(28)} ${f.name}`);
}
