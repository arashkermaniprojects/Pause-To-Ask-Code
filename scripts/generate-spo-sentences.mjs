#!/usr/bin/env node
/**
 * Generate natural English sentences from SPO (Subject-Predicate-Object) triples.
 *
 * Usage: node scripts/generate-spo-sentences.mjs <slug>
 * Output: data/<slug>/spo_sentences.json — { "edgeIndex": "sentence", ... }
 */
import { readFile, writeFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/generate-spo-sentences.mjs <slug>'); process.exit(2); }

const graph = JSON.parse(await readFile(join(ROOT, 'data', slug, 'graph.json'), 'utf-8'));
const edges = graph.edges;
const nodeById = new Map(graph.nodes.map(n => [n.id, n]));

const BATCH = 10;
const sentences = {};

for (let b = 0; b < edges.length; b += BATCH) {
  const batch = edges.slice(b, b + BATCH);
  const triples = batch.map((e, i) => {
    const fn = nodeById.get(e.from);
    const tn = nodeById.get(e.to);
    return `[${b + i}] "${fn?.label || e.from}" —(${e.verb || 'relates to'})→ "${tn?.label || e.to}"`;
  }).join('\n');

  try {
    const { text } = await chat({
      messages: [{ role: 'user', content: `Convert these knowledge graph triples into natural, readable English sentences. Each sentence should clearly explain the relationship.

Triples:
${triples}

Return JSON: {"${b}": "sentence", "${b+1}": "sentence", ...}

Rules:
- Each sentence should be grammatically correct and natural
- Use present tense
- Keep it concise (one sentence each, 8-15 words)
- The sentence should make the relationship clear to a student
- Example: "Loss function" —(minimizes)→ "Error" becomes "The loss function minimizes the prediction error."` }],
      temperature: 0.2,
      maxTokens: 800,
      json: true,
    });
    const parsed = parseJsonLoose(text);
    for (let i = 0; i < batch.length; i++) {
      const key = String(b + i);
      sentences[key] = parsed?.[key] || `${nodeById.get(batch[i].from)?.label || batch[i].from} ${batch[i].verb || 'relates to'} ${nodeById.get(batch[i].to)?.label || batch[i].to}.`;
      console.log(`Edge ${key}: ${sentences[key]}`);
    }
  } catch (ex) {
    console.warn(`Batch ${b} failed: ${ex.message}`);
    for (let i = 0; i < batch.length; i++) {
      const e = batch[i];
      sentences[String(b + i)] = `${nodeById.get(e.from)?.label || e.from} ${e.verb || 'relates to'} ${nodeById.get(e.to)?.label || e.to}.`;
    }
  }
}

const outPath = join(ROOT, 'data', slug, 'spo_sentences.json');
await writeFile(outPath, JSON.stringify(sentences, null, 2));
console.log(`\nWrote ${Object.keys(sentences).length} sentences to ${outPath}`);
