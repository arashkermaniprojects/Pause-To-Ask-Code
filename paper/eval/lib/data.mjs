/*
 * Substrate I/O helpers shared by every baseline. Keeps every baseline
 * reading the same files in the same way.
 */
import { readFileSync, existsSync } from 'node:fs';

const PROJECT_ROOT = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT';

export const SUBSTRATES = [
  'einstein_1905', 'shannon_1948', 'dna_watson_crick', 'kahneman_tversky_1979',
  'atari_dqn', 'vaswani_2017', 'psych_nudges', 'price_optimization',
];

export function loadGraph(slug) {
  return JSON.parse(readFileSync(`${PROJECT_ROOT}/data/${slug}/graph.json`, 'utf8'));
}

export function loadEmbeddings(slug) {
  const p = `${PROJECT_ROOT}/data/${slug}/embeddings.json`;
  if (!existsSync(p)) return { vectors: {} };
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function loadSubtitles(slug) {
  return JSON.parse(readFileSync(`${PROJECT_ROOT}/data/${slug}/subtitles.json`, 'utf8'));
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na  += a[i] * a[i];
    nb  += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export function topByCosine(queryVec, items, getVec, k = 5) {
  const scored = items
    .map(it => ({ item: it, score: cosine(queryVec, getVec(it)) }))
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}
