#!/usr/bin/env node
/**
 * Align subtitles to edges using LLM in small batches.
 * For each subtitle, the LLM picks from the 10 most keyword-relevant edges.
 *
 * Usage: node scripts/align-subs-to-edges.mjs <slug>
 */
import { readFile, writeFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/align-subs-to-edges.mjs <slug>'); process.exit(2); }

const graph = JSON.parse(await readFile(join(ROOT, 'data', slug, 'graph.json'), 'utf-8'));
const subs = JSON.parse(await readFile(join(ROOT, 'data', slug, 'subtitles.json'), 'utf-8'));
const nodes = graph.nodes;
const edges = graph.edges;
const nodeById = new Map(nodes.map(n => [n.id, n]));

// Tokenize
const STOP = new Set('the a an is are was were be been being have has had do does did will would shall should may might can could of to in for on with at by from as into through during before after above below between under about against this that these those it its he she they them their we our you your i my which what who whom how where when why all each every both few more most other some such no not only own same so than too very just also already still even much many well back now here there'.split(' '));
function tokenize(text) {
  if (!text) return new Set();
  return new Set(text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)));
}

// Build edge token sets from node labels + descriptions + verb
const edgeTokens = edges.map(e => {
  const fn = nodeById.get(e.from);
  const tn = nodeById.get(e.to);
  const text = [fn?.label, fn?.description, tn?.label, tn?.description, e.verb].filter(Boolean).join(' ');
  return tokenize(text);
});

function overlapScore(subTokens, edgeIdx) {
  let score = 0;
  for (const w of subTokens) {
    if (edgeTokens[edgeIdx].has(w)) score++;
  }
  return score;
}

// For each subtitle, get top-10 keyword-matched edges, then LLM picks the best
const mapping = [];
let lastEdge = 0;

for (let s = 0; s < subs.length; s++) {
  const subText = (subs[s].text || '').trim();
  const subTokens = tokenize(subText);

  if (subTokens.size === 0) {
    mapping.push(lastEdge);
    continue;
  }

  // Score all edges
  const scored = edges.map((e, i) => ({ idx: i, score: overlapScore(subTokens, i) }));
  scored.sort((a, b) => b.score - a.score);
  const top10 = scored.slice(0, 10).filter(s => s.score > 0);

  if (top10.length === 0) {
    mapping.push(lastEdge);
    console.log(`Sub ${s} → Edge ${lastEdge} (no keyword match, keep last)`);
    continue;
  }

  if (top10.length === 1 || top10[0].score > top10[1].score * 2) {
    // Clear winner
    mapping.push(top10[0].idx);
    lastEdge = top10[0].idx;
    const fn = nodeById.get(edges[top10[0].idx].from);
    const tn = nodeById.get(edges[top10[0].idx].to);
    console.log(`Sub ${s} → Edge ${top10[0].idx}: ${fn?.label} → ${tn?.label} (keyword clear)`);
    continue;
  }

  // Ambiguous — ask LLM to pick from top candidates
  const candidates = top10.map(t => {
    const fn = nodeById.get(edges[t.idx].from);
    const tn = nodeById.get(edges[t.idx].to);
    return `  [${t.idx}] "${fn?.label}" —(${edges[t.idx].verb})→ "${tn?.label}"`;
  }).join('\n');

  let picked = top10[0].idx;
  try {
    const { text } = await chat({
      messages: [{ role: 'user', content: `Which edge is this sentence ABOUT?

Sentence: "${subText.substring(0, 200)}"

Candidate edges:
${candidates}

Return ONLY the edge index number, nothing else.` }],
      temperature: 0,
      maxTokens: 10,
    });
    const num = parseInt(text.trim().match(/\d+/)?.[0]);
    if (!isNaN(num) && num >= 0 && num < edges.length) picked = num;
  } catch (ex) {
    console.warn(`  LLM pick failed: ${ex.message}`);
  }

  mapping.push(picked);
  lastEdge = picked;
  const fn = nodeById.get(edges[picked].from);
  const tn = nodeById.get(edges[picked].to);
  console.log(`Sub ${s} → Edge ${picked}: ${fn?.label} → ${tn?.label} (LLM pick)`);
}

await writeFile(join(ROOT, 'data', slug, 'sub_edge_map.json'), JSON.stringify(mapping, null, 2));
console.log(`\nWrote ${mapping.length} mappings to sub_edge_map.json`);
