/*
 * Dataset loader: reads graph.json (and, when present, embeddings.json) from
 * data/<slug>/ on disk and caches the parsed object per slug.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(__dirname, '..', '..', 'data');

const graphCache = new Map();
const embCache = new Map();
const refsCache = new Map();
const formulasCache = new Map();
const subEdgeMapCache = new Map();
const emergentCache = new Map();

export async function readDatasetGraph(slug) {
  if (graphCache.has(slug)) return graphCache.get(slug);
  const fp = path.join(DATA, slug, 'graph.json');
  const raw = await fs.readFile(fp, 'utf8');
  const graph = JSON.parse(raw);

  // Merge persisted emergent nodes/edges so they participate in routing
  // and embedding lookup on subsequent boots.
  const persisted = await readEmergentNodes(slug);
  if (persisted && persisted.nodes && persisted.nodes.length) {
    const existingIds = new Set(graph.nodes.map((n) => n.id));
    for (const en of persisted.nodes) {
      if (!en || !en.id || existingIds.has(en.id)) continue;
      graph.nodes.push({
        id: en.id,
        label: en.label,
        description: en.description,
        type: en.type || 'concept',
        keyPoints: en.keyPoints || [],
        visual: en.visual || '',
        origin: 'question',
        emergent: true,
      });
      existingIds.add(en.id);
      const edges = Array.isArray(en.edges) ? en.edges : [];
      for (const e of edges) {
        if (!e || !e.from || !e.to) continue;
        graph.edges.push({ from: e.from, to: e.to, verb: e.verb || 'relates to', type: 'emergent' });
      }
    }
  }

  graphCache.set(slug, graph);
  return graph;
}

export async function readDatasetEmbeddings(slug) {
  if (embCache.has(slug)) return embCache.get(slug);
  const fp = path.join(DATA, slug, 'embeddings.json');
  let e = null;
  try {
    const raw = await fs.readFile(fp, 'utf8');
    e = JSON.parse(raw);
  } catch (err) {
    e = null;
  }

  // Merge persisted emergent embeddings so future questions can semantically
  // navigate to nodes added in earlier sessions.
  const persisted = await readEmergentNodes(slug);
  if (persisted && persisted.nodes && persisted.nodes.length) {
    if (!e) e = { slug, vectors: {} };
    if (!e.vectors) e.vectors = {};
    for (const en of persisted.nodes) {
      if (en && en.id && Array.isArray(en.embedding) && !e.vectors[en.id]) {
        e.vectors[en.id] = en.embedding;
      }
    }
  }

  embCache.set(slug, e);
  return e;
}

export async function readSubEdgeMap(slug) {
  if (subEdgeMapCache.has(slug)) return subEdgeMapCache.get(slug);
  const fp = path.join(DATA, slug, 'sub_edge_map.json');
  try {
    const raw = await fs.readFile(fp, 'utf8');
    const m = JSON.parse(raw);
    subEdgeMapCache.set(slug, m);
    return m;
  } catch {
    subEdgeMapCache.set(slug, null);
    return null;
  }
}

export async function readEmergentNodes(slug) {
  if (emergentCache.has(slug)) return emergentCache.get(slug);
  const fp = path.join(DATA, slug, 'emergent_nodes.json');
  try {
    const raw = await fs.readFile(fp, 'utf8');
    const j = JSON.parse(raw);
    emergentCache.set(slug, j);
    return j;
  } catch {
    const empty = { nodes: [] };
    emergentCache.set(slug, empty);
    return empty;
  }
}

export async function persistEmergentNode(slug, entry) {
  const fp = path.join(DATA, slug, 'emergent_nodes.json');
  let current;
  try {
    const raw = await fs.readFile(fp, 'utf8');
    current = JSON.parse(raw);
  } catch {
    current = { nodes: [] };
  }
  if (!current.nodes) current.nodes = [];
  // De-dupe by id; if a node with this id already exists, replace it.
  const idx = current.nodes.findIndex((n) => n && n.id === entry.id);
  if (idx >= 0) current.nodes[idx] = entry;
  else current.nodes.push(entry);
  await fs.writeFile(fp, JSON.stringify(current, null, 2), 'utf8');
  // Invalidate caches so the next read reflects the new state.
  emergentCache.delete(slug);
  graphCache.delete(slug);
  embCache.delete(slug);
}

export async function readDatasetFormulas(slug) {
  if (formulasCache.has(slug)) return formulasCache.get(slug);
  const fp = path.join(DATA, slug, 'formulas.json');
  try {
    const raw = await fs.readFile(fp, 'utf8');
    const f = JSON.parse(raw);
    formulasCache.set(slug, f);
    return f;
  } catch {
    formulasCache.set(slug, null);
    return null;
  }
}

export async function readDatasetRefs(slug) {
  if (refsCache.has(slug)) return refsCache.get(slug);
  const fp = path.join(DATA, slug, 'refs.json');
  try {
    const raw = await fs.readFile(fp, 'utf8');
    const r = JSON.parse(raw);
    refsCache.set(slug, r);
    return r;
  } catch {
    refsCache.set(slug, null);
    return null;
  }
}

/**
 * Aggregate per-figure pseudo-captions by scanning sceneEpisodes for
 * figureIdx references and joining the scene titles that referenced each
 * figure. Returns [{ idx, caption }] for figures that actually exist in
 * refs.figures. No figures extracted → empty array.
 */
export async function getFigureCaptions(slug) {
  const [graph, refs] = await Promise.all([
    readDatasetGraph(slug),
    readDatasetRefs(slug),
  ]);
  const figures = refs?.figures || {};
  const availableIdx = new Set(Object.keys(figures).map((k) => Number(k)));
  if (availableIdx.size === 0) return [];

  const titlesByIdx = new Map();
  for (const ep of graph.sceneEpisodes || []) {
    const idx = ep?.references?.figureIdx;
    if (idx == null || !availableIdx.has(Number(idx))) continue;
    const title = (ep.title || '').trim();
    if (!title) continue;
    if (!titlesByIdx.has(idx)) titlesByIdx.set(idx, []);
    const list = titlesByIdx.get(idx);
    if (!list.includes(title)) list.push(title);
  }

  const out = [];
  for (const idx of availableIdx) {
    const titles = titlesByIdx.get(idx) || [];
    const caption = titles.length ? titles.join('. ') : `Figure ${idx + 1}`;
    out.push({ idx, caption });
  }
  return out;
}

export function invalidateCache(slug) {
  graphCache.delete(slug);
  embCache.delete(slug);
  refsCache.delete(slug);
  formulasCache.delete(slug);
  subEdgeMapCache.delete(slug);
  emergentCache.delete(slug);
}

export async function readSourceUnits(slug) {
  // source-units.json is produced by article-watcher-v2 but not yet extracted
  // by our scripts/extract-watcher.mjs. When Phase 3 needs it, wire it up here.
  const fp = path.join(DATA, slug, 'source-units.json');
  try {
    const raw = await fs.readFile(fp, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
