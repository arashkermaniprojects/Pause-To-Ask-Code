#!/usr/bin/env node
/*
 * Generate embeddings.json for a dataset.
 *
 * Usage: node scripts/embed-dataset.mjs <slug>
 *
 * Reads data/<slug>/graph.json, builds an embeddable text per node from
 * {label, description, keyPoints[], examples[]}, calls OpenAI text-embedding-3-small,
 * and writes data/<slug>/embeddings.json = { model, dim, vectors: { nodeId: [...] } }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { embed } from '../backend/llm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SLUG = process.argv[2];
if (!SLUG) {
  console.error('Usage: node scripts/embed-dataset.mjs <slug>');
  process.exit(1);
}

const GRAPH_PATH = path.join(ROOT, 'data', SLUG, 'graph.json');
const EMB_PATH   = path.join(ROOT, 'data', SLUG, 'embeddings.json');

if (!fs.existsSync(GRAPH_PATH)) {
  console.error('[embed] graph.json not found at', GRAPH_PATH);
  process.exit(1);
}

function embeddableText(node) {
  const parts = [];
  if (node.label) parts.push(node.label);
  if (node.description) parts.push(node.description);
  if (Array.isArray(node.keyPoints)) parts.push(...node.keyPoints);
  if (Array.isArray(node.examples))  parts.push(...node.examples);
  // Fall back to the id if we have nothing — better than empty text.
  if (parts.length === 0 && node.id) parts.push(node.id.replace(/_/g, ' '));
  return parts.join('. ').slice(0, 4000);
}

const graph = JSON.parse(fs.readFileSync(GRAPH_PATH, 'utf8'));
const nodes = graph.nodes || [];
if (nodes.length === 0) {
  console.error('[embed] graph.json has no nodes');
  process.exit(1);
}

const ids = [];
const texts = [];
for (const n of nodes) {
  if (!n.id) continue;
  ids.push(n.id);
  texts.push(embeddableText(n));
}

console.log(`[embed] embedding ${texts.length} nodes for slug=${SLUG}`);
const { vectors, model } = await embed({ texts });
console.log(`[embed] model=${model} dim=${vectors[0].length}`);

const out = {
  slug: SLUG,
  model,
  dim: vectors[0].length,
  vectors: {},
  builtAt: new Date().toISOString(),
};
for (let i = 0; i < ids.length; i++) out.vectors[ids[i]] = vectors[i];

fs.writeFileSync(EMB_PATH, JSON.stringify(out));
console.log(`[embed] wrote ${EMB_PATH}`);
