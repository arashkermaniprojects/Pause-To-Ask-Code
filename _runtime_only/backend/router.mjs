/*
 * Question router. Phase 1 ships with a keyword-matching stub. Phase 2 swaps
 * the scoring function for cosine similarity against embeddings.json. Phase 3
 * adds dynamic node generation when no existing node is similar enough.
 *
 * Contract:
 *   routeQuestion(session, text) → {
 *     type:     'answer' | 'navigate_to' | 'graph_delta',
 *     answer?:  string,           // text shown to the user
 *     nodeId?:  string,           // for navigate_to
 *     payload?: { addedNodes, addedEdges, originConcept },  // for graph_delta
 *     autoResume?: boolean,
 *   }
 */
import { readDatasetGraph, readDatasetEmbeddings, getFigureCaptions, readDatasetFormulas, readSubEdgeMap, persistEmergentNode } from './datasets.mjs';
import { embed } from '../../backend/llm.mjs';
import { generateInsertedNode } from './agents/dynamic-node-inserter.mjs';
import { generateAudio } from './agents/tts-agent.mjs';
import { renderFor, clearSession } from '../../backend/svggpt-client.mjs';

// Per-slug cache of figure pseudo-captions + their embeddings.
// Built lazily the first time a question lands for that slug.
const figureCaptionCache = new Map();

async function getFigureCaptionEmbeddings(slug) {
  if (figureCaptionCache.has(slug)) return figureCaptionCache.get(slug);
  const captions = await getFigureCaptions(slug);
  if (!captions.length) {
    figureCaptionCache.set(slug, []);
    return [];
  }
  let vectors = [];
  try {
    const e = await embed({ texts: captions.map((c) => c.caption) });
    vectors = e.vectors;
  } catch (err) {
    console.warn('[router] figure caption embed failed:', err.message);
    figureCaptionCache.set(slug, []);
    return [];
  }
  const entries = captions.map((c, i) => ({ idx: c.idx, caption: c.caption, vec: vectors[i] }));
  figureCaptionCache.set(slug, entries);
  return entries;
}

const FIGURE_MATCH_THRESHOLD = 0.3;
const FORMULA_MATCH_THRESHOLD = 0.35;

function pickBestFigure(queryVec, entries) {
  if (!queryVec || !entries.length) return null;
  let best = null;
  for (const e of entries) {
    const s = cosine(queryVec, e.vec);
    if (!best || s > best.score) best = { idx: e.idx, caption: e.caption, score: s };
  }
  if (!best || best.score < FIGURE_MATCH_THRESHOLD) return null;
  return best;
}

// Per-slug cache of formulas + their embeddings (built from name + description).
const formulaEmbCache = new Map();

async function getFormulaEmbeddings(slug) {
  if (formulaEmbCache.has(slug)) return formulaEmbCache.get(slug);
  const f = await readDatasetFormulas(slug);
  const list = f?.formulas || [];
  if (!list.length) {
    formulaEmbCache.set(slug, []);
    return [];
  }
  const texts = list.map((x) => `${x.name}. ${x.description || ''}`.trim());
  let vectors = [];
  try {
    const e = await embed({ texts });
    vectors = e.vectors;
  } catch (err) {
    console.warn('[router] formula embed failed:', err.message);
    formulaEmbCache.set(slug, []);
    return [];
  }
  const entries = list.map((x, i) => ({ ...x, vec: vectors[i] }));
  formulaEmbCache.set(slug, entries);
  return entries;
}

function pickBestFormula(queryVec, entries) {
  if (!queryVec || !entries.length) return null;
  let best = null;
  for (const e of entries) {
    const s = cosine(queryVec, e.vec);
    if (!best || s > best.score) best = { ...e, score: s };
  }
  if (!best || best.score < FORMULA_MATCH_THRESHOLD) return null;
  return best;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about',
  'what', 'why', 'how', 'does', 'do', 'is', 'are', 'can', 'should', 'would',
  'a', 'an', 'to', 'of', 'in', 'on', 'at', 'by', 'as', 'or', 'if',
]);

function tokenize(text) {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9√\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

function keywordScore(text, node) {
  const blob = ((node.label || '') + ' ' + (node.description || '') + ' ' + (node.id || '')).toLowerCase();
  const words = tokenize(text);
  if (words.length === 0) return 0;
  let hits = 0;
  for (const w of words) {
    if (blob.includes(w)) hits++;
  }
  return hits / words.length;
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

async function rankByEmbedding(text, mergedNodes, mergedVectors) {
  if (!mergedVectors || Object.keys(mergedVectors).length === 0) return null;
  let queryVec;
  try {
    const e = await embed({ texts: [text] });
    queryVec = e.vectors[0];
  } catch (err) {
    console.warn('[router] embedding query failed, falling back to keywords:', err.message);
    return null;
  }
  const scored = [];
  for (const node of mergedNodes) {
    const v = mergedVectors[node.id];
    if (!v) continue;
    scored.push({ node, score: cosine(queryVec, v) });
  }
  scored.sort((a, b) => b.score - a.score);
  return { scored, queryVec };
}

function rankByKeywords(text, graph) {
  const scored = [];
  for (const node of graph.nodes) {
    scored.push({ node, score: keywordScore(text, node) });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function shortId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
}

const BRIDGE_TEMPLATES = [
  'Now, let\'s pick up where we left off with "{label}".',
  'With that covered, back to our discussion of "{label}".',
  'Alright, continuing with "{label}".',
  'Good question. Returning now to "{label}".',
];
function bridgeLine(currentConcept) {
  if (!currentConcept) return '';
  const label = currentConcept.label || currentConcept.id;
  const tpl = BRIDGE_TEMPLATES[Math.floor(Math.random() * BRIDGE_TEMPLATES.length)];
  return tpl.replace('{label}', label);
}
function joinWithBridge(narration, currentConcept) {
  const bridge = bridgeLine(currentConcept);
  if (!bridge) return narration;
  return (narration || '').trim() + ' ' + bridge;
}

function stubInsertedNode(text) {
  const id = shortId('q');
  // Truncate the label to fit the visual
  const label = text.length > 50 ? text.slice(0, 48) + '…' : text;
  return {
    id,
    label,
    description: text,
    origin: 'question',
    emergent: true,
    visual: '<svg width="90" height="70" viewBox="0 0 90 70">'
          + '<circle cx="45" cy="35" r="26" fill="#FFB74D" stroke="#c07800" stroke-width="3"/>'
          + '<text x="45" y="45" text-anchor="middle" font-size="30" font-weight="bold" fill="#fff">?</text>'
          + '</svg>',
  };
}

async function computeTriggerSubs(slug, anchorIds, graph) {
  const subMap = await readSubEdgeMap(slug);
  if (!subMap || !graph || !graph.edges) return [];
  const anchors = new Set(anchorIds.filter(Boolean));
  if (anchors.size === 0) return [];
  const out = [];
  for (let i = 0; i < subMap.length; i++) {
    const edgeIdx = subMap[i];
    const edge = graph.edges[edgeIdx];
    if (!edge) continue;
    if (anchors.has(edge.from) || anchors.has(edge.to)) out.push(i);
  }
  return out;
}

function stubEdgesTo(newNode, neighbors) {
  const edges = [];
  for (let i = 0; i < neighbors.length && i < 3; i++) {
    edges.push({
      from: i === 0 ? neighbors[i].id : newNode.id,
      to:   i === 0 ? newNode.id : neighbors[i].id,
      verb: i === 0 ? 'raises' : (i === 1 ? 'relates to' : 'contrasts with'),
      type: 'emergent',
    });
  }
  return edges;
}

async function generateQuestionSvg(narration, { onReady } = {}) {
  if (!narration) return null;
  const sid = 'qa_' + Date.now().toString(36);
  let fired = false;
  try {
    let svg = null;
    const sentences = narration.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 10);
    if (!sentences.length) sentences.push(narration);
    for (const sent of sentences) {
      const result = await renderFor(sent, { sessionId: sid });
      if (result?.svg && result.svg.includes('data-eid')) {
        svg = result.svg;
        if (onReady && !fired) { fired = true; onReady(svg); }
      }
    }
    await clearSession(sid).catch(() => {});
    return svg;
  } catch (e) {
    console.warn('[router] question svg failed:', e.message);
    return null;
  }
}

export async function routeQuestion(session, text, { onSvgReady } = {}) {
  if (!session.slug) {
    return { type: 'answer', answer: 'Dataset not loaded yet — please wait a moment and try again.', autoResume: false };
  }

  const graph = await readDatasetGraph(session.slug);
  const emb   = await readDatasetEmbeddings(session.slug);

  // Merge canonical dataset with session-local delta so emergent nodes are searchable too.
  const mergedNodes = session.mergedNodes(graph.nodes);
  const mergedVectors = { ...(emb?.vectors || {}) };
  for (const [id, vec] of Object.entries(session.deltaEmbeddings || {})) {
    mergedVectors[id] = vec;
  }

  // Try embedding-based ranking; fall back to keyword scoring.
  const embRanked = await rankByEmbedding(text, mergedNodes, mergedVectors);
  const usingEmbeddings = embRanked !== null;
  const ranked = usingEmbeddings ? embRanked.scored : rankByKeywords(text, { nodes: mergedNodes });
  const queryVec = usingEmbeddings ? embRanked.queryVec : null;

  const top = ranked[0];
  const SIMILARITY_THRESHOLD = usingEmbeddings ? 0.5 : 0.5;

  if (top && top.score >= SIMILARITY_THRESHOLD) {
    const navNarration = `This relates to "${top.node.label}". ${top.node.description || ''}`.trim();
    const [audio] = await Promise.all([
      generateAudio(navNarration).catch(() => null),
      generateQuestionSvg(navNarration, { onReady: onSvgReady }),
    ]);
    return {
      type: 'navigate_to',
      nodeId: top.node.id,
      answer: navNarration,
      audio,
      autoResume: true,
    };
  }

  // ─── Insert path: LLM generates the new node, router wires it in ───
  const currentId = session.currentEdge >= 0 && graph.edges[session.currentEdge]
    ? graph.edges[session.currentEdge].to
    : null;
  const currentConcept = currentId ? mergedNodes.find((n) => n.id === currentId) : null;
  const originConcept = currentId || (mergedNodes[0] && mergedNodes[0].id);

  // Nearest nodes = top 5 purely by semantic similarity.
  // We deliberately do NOT inject currentConcept here — it's passed separately
  // to the inserter as playback context. Injecting it used to bias every new
  // node toward whatever scene the lecture happened to be paused on (e.g.
  // "joystick" getting wired to the CNN node because that's where playback was).
  const nearest = ranked.slice(0, 5).map((r) => r.node);

  // Pick the best matching paper asset (formula or figure) before calling the
  // inserter, so the inserter can reference it and we can render the real
  // asset as the new node's visual instead of an LLM-drawn SVG.
  let selectedFormula = null;
  let selectedFigure = null;
  try {
    const [formulaEntries, figureEntries] = await Promise.all([
      getFormulaEmbeddings(session.slug),
      getFigureCaptionEmbeddings(session.slug),
    ]);
    selectedFormula = pickBestFormula(queryVec, formulaEntries);
    selectedFigure  = pickBestFigure(queryVec, figureEntries);
    // When a formula matches strongly, prefer it — formulas are usually a
    // more specific hit than figures whose captions are aggregated scene titles.
    if (selectedFormula && selectedFigure && selectedFormula.score >= selectedFigure.score) {
      selectedFigure = null;
    }
    if (selectedFormula) {
      console.log(`[router] matched formula ${selectedFormula.id} (score=${selectedFormula.score.toFixed(3)})`);
    }
    if (selectedFigure) {
      console.log(`[router] matched figure ${selectedFigure.idx} (score=${selectedFigure.score.toFixed(3)})`);
    }
  } catch (e) {
    console.warn('[router] asset matching failed:', e.message);
  }

  let generated = null;
  try {
    generated = await generateInsertedNode({
      text,
      currentConcept,
      nearest,
      selectedFigure,
      selectedFormula,
    });
  } catch (e) {
    console.error('[router] inserter threw:', e);
  }

  let newNode, addedEdges, narration;
  if (generated) {
    newNode = generated.node;
    addedEdges = generated.edges;
    narration = generated.narration;
    // Make sure the generated id doesn't collide
    if (mergedNodes.find((n) => n.id === newNode.id)) {
      newNode.id = newNode.id + '_' + Date.now().toString(36);
      // Rewrite edges to use the new id
      for (const e of addedEdges) {
        if (e.from === generated.node.id) e.from = newNode.id;
        if (e.to === generated.node.id) e.to = newNode.id;
      }
    }
  } else {
    // Fallback: stub node
    console.warn('[router] using stub insertion (LLM unavailable or invalid output)');
    newNode = stubInsertedNode(text);
    addedEdges = stubEdgesTo(newNode, nearest);
    narration = `I don't see this directly in the lecture. I've added a placeholder near "${nearest[0] ? nearest[0].label : 'the current topic'}" so we can come back to it.`;
  }

  // Compute an embedding for the new node so subsequent questions can navigate to it.
  let newNodeEmbedding = null;
  try {
    const embedText = [
      newNode.label,
      newNode.description,
      ...(newNode.keyPoints || []),
    ].filter(Boolean).join('. ');
    const r = await embed({ texts: [embedText] });
    newNodeEmbedding = r.vectors[0];
    session.deltaEmbeddings = session.deltaEmbeddings || {};
    session.deltaEmbeddings[newNode.id] = newNodeEmbedding;
  } catch (e) {
    console.warn('[router] could not embed new node:', e.message);
  }

  session.addDelta([newNode], addedEdges);

  // Build the persistable entry but DO NOT write to disk yet — the user
  // must explicitly click "Add to knowledge graph" in the UI. We stash it
  // in session.pendingEmergent keyed by node id, and the WS handler in
  // server.mjs will commit it when a confirm message arrives.
  let triggerSubs = [];
  let pendingEntry = null;
  try {
    const anchorIds = nearest.slice(0, 2).map((n) => n.id);
    triggerSubs = await computeTriggerSubs(session.slug, anchorIds, graph);
    pendingEntry = {
      id: newNode.id,
      label: newNode.label,
      description: newNode.description,
      type: newNode.type || 'concept',
      keyPoints: newNode.keyPoints || [],
      visual: newNode.visual || '',
      edges: addedEdges.map((e) => ({ from: e.from, to: e.to, verb: e.verb })),
      anchorIds,
      triggerSubs,
      originQuestion: text,
      embedding: newNodeEmbedding,
      figureIdx: selectedFigure ? selectedFigure.idx : null,
      formula: selectedFormula ? {
        id: selectedFormula.id,
        name: selectedFormula.name,
        latex: selectedFormula.latex,
      } : null,
      createdAt: Date.now(),
    };
    session.pendingEmergent[newNode.id] = pendingEntry;
    console.log(`[router] pending emergent node ${newNode.id} (awaiting user confirm) → trigger subs [${triggerSubs.join(',')}]`);
  } catch (e) {
    console.warn('[router] could not build pending emergent entry:', e.message);
  }

  // Append a short bridge line so the narration naturally returns the user to
  // their place in the lecture before the main timeline resumes.
  const narrationWithBridge = joinWithBridge(narration, currentConcept);
  const [audio] = await Promise.all([
    generateAudio(narrationWithBridge).catch(() => null),
    generateQuestionSvg(narrationWithBridge, { onReady: onSvgReady }),
  ]);

  return {
    type: 'graph_delta',
    answer: narrationWithBridge,
    audio,
    payload: {
      originConcept,
      addedNodes: [newNode],
      addedEdges,
      tentative: !!pendingEntry,
      figureIdx: selectedFigure ? selectedFigure.idx : null,
      formula: selectedFormula ? {
        id: selectedFormula.id,
        name: selectedFormula.name,
        latex: selectedFormula.latex,
      } : null,
    },
    autoResume: true,
  };
}
