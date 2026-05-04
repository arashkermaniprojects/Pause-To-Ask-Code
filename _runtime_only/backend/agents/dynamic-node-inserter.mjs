/*
 * Dynamic node inserter (Phase 3b/3c).
 *
 * Given a student question that could not be answered by any existing node,
 * ask the LLM to produce a new ConceptNode that answers it, grounded in the
 * surrounding concepts. Return the node + edges + a short narration.
 *
 * The router will merge the result into the session's graph delta and push
 * a graph_delta message to the frontend.
 */
import { chat, parseJsonLoose } from '../../../backend/llm.mjs';
import { getStructuredSpec, renderStructuredSpec } from './concept-svg-renderer.mjs';
import { renderFor as svggptRender, svggptEnabled } from '../../../backend/svggpt-client.mjs';

function safeDesc(node) {
  return (node && (node.description || node.label || node.id)) || '';
}
function shortId(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
}

const DEFAULT_VISUAL_SVG =
  '<svg width="90" height="70" viewBox="0 0 90 70">'
  + '<circle cx="45" cy="35" r="26" fill="#FFB74D" stroke="#c07800" stroke-width="3"/>'
  + '<text x="45" y="45" text-anchor="middle" font-size="30" font-weight="bold" fill="#fff">?</text>'
  + '</svg>';

// Type-keyed fallback templates scraped from the canonical graph's visual style.
// Used when the LLM either omits `visual` or returns something that fails validation.
const TYPE_TEMPLATES = {
  architecture:
    '<svg width="90" height="70" viewBox="0 0 90 70">'
    + '<rect x="25" y="5" width="40" height="14" rx="3" fill="rgba(255,255,255,0.08)" stroke="#4FC3F7" stroke-width="1.5"/>'
    + '<rect x="15" y="25" width="28" height="14" rx="3" fill="rgba(255,255,255,0.08)" stroke="#FFB74D" stroke-width="1.5"/>'
    + '<rect x="47" y="25" width="28" height="14" rx="3" fill="rgba(255,255,255,0.08)" stroke="#81C784" stroke-width="1.5"/>'
    + '<rect x="25" y="45" width="40" height="14" rx="3" fill="rgba(255,255,255,0.08)" stroke="#CE93D8" stroke-width="1.5"/>'
    + '<line x1="35" y1="19" x2="29" y2="25" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>'
    + '<line x1="55" y1="19" x2="61" y2="25" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>'
    + '<line x1="29" y1="39" x2="35" y2="45" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>'
    + '<line x1="61" y1="39" x2="55" y2="45" stroke="rgba(255,255,255,0.5)" stroke-width="1"/>'
    + '</svg>',
  algorithm:
    '<svg width="65" height="50" viewBox="0 0 65 44">'
    + '<polygon points="32,6 52,22 32,38 12,22" fill="rgba(255,255,255,0.08)" stroke="#80CBC4" stroke-width="2"/>'
    + '<circle cx="32" cy="22" r="4" fill="#80CBC4" opacity="0.6"/>'
    + '</svg>',
  formula:
    '<svg width="80" height="50" viewBox="0 0 80 50">'
    + '<rect x="6" y="12" width="68" height="26" rx="4" fill="rgba(255,255,255,0.08)" stroke="#CE93D8" stroke-width="1.5"/>'
    + '<text x="40" y="32" text-anchor="middle" font-size="16" font-family="serif" font-style="italic" fill="#CE93D8">f(x)</text>'
    + '</svg>',
  process:
    '<svg width="90" height="50" viewBox="0 0 90 50">'
    + '<circle cx="15" cy="25" r="8" fill="rgba(255,255,255,0.1)" stroke="#4FC3F7" stroke-width="1.5"/>'
    + '<circle cx="45" cy="25" r="8" fill="rgba(255,255,255,0.1)" stroke="#81C784" stroke-width="1.5"/>'
    + '<circle cx="75" cy="25" r="8" fill="rgba(255,255,255,0.1)" stroke="#FFB74D" stroke-width="1.5"/>'
    + '<line x1="23" y1="25" x2="37" y2="25" stroke="rgba(255,255,255,0.6)" stroke-width="1.5"/>'
    + '<line x1="53" y1="25" x2="67" y2="25" stroke="rgba(255,255,255,0.6)" stroke-width="1.5"/>'
    + '<polygon points="34,21 40,25 34,29" fill="rgba(255,255,255,0.6)"/>'
    + '<polygon points="64,21 70,25 64,29" fill="rgba(255,255,255,0.6)"/>'
    + '</svg>',
  data:
    '<svg width="70" height="55" viewBox="0 0 70 55">'
    + '<ellipse cx="35" cy="12" rx="24" ry="7" fill="rgba(255,255,255,0.1)" stroke="#4FC3F7" stroke-width="1.5"/>'
    + '<path d="M11,12 L11,42 A24,7 0 0 0 59,42 L59,12" fill="rgba(255,255,255,0.08)" stroke="#4FC3F7" stroke-width="1.5"/>'
    + '<ellipse cx="35" cy="25" rx="24" ry="7" fill="none" stroke="#4FC3F7" stroke-width="1" opacity="0.5"/>'
    + '<ellipse cx="35" cy="38" rx="24" ry="7" fill="none" stroke="#4FC3F7" stroke-width="1" opacity="0.5"/>'
    + '</svg>',
  concept:
    '<svg width="70" height="60" viewBox="0 0 70 60">'
    + '<circle cx="35" cy="30" r="22" fill="rgba(255,255,255,0.08)" stroke="#FFB74D" stroke-width="2"/>'
    + '<circle cx="35" cy="30" r="10" fill="rgba(255,183,77,0.2)" stroke="#FFB74D" stroke-width="1.2"/>'
    + '</svg>',
};

function templateForType(type) {
  if (type && TYPE_TEMPLATES[type]) return TYPE_TEMPLATES[type];
  return TYPE_TEMPLATES.concept;
}

function validateSvg(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s.length < 20 || s.length > 4000) return null;
  if (!/^<svg\b/i.test(s) || !/<\/svg>\s*$/i.test(s)) return null;
  if (!/\bwidth\s*=/.test(s) || !/\bheight\s*=/.test(s)) return null;
  // Ban event handlers and script tags, which would otherwise be injected into innerHTML.
  if (/<script|on[a-z]+\s*=/i.test(s)) return null;
  return s;
}

// Heuristic: does the SVG contain enough distinct shape/text elements to
// actually depict a concept, or is it the kind of two-circles-and-a-line
// placeholder the LLM tends to produce when it doesn't know what to draw?
function isRichSvg(svg) {
  if (!svg || typeof svg !== 'string') return false;
  // Skip the shell tags so the marker doesn't inflate the count.
  const inner = svg.replace(/<\/?svg[^>]*>/gi, '');
  const shapeMatches = inner.match(/<(rect|circle|ellipse|line|polyline|polygon|path|text|use)\b/gi) || [];
  const textMatches  = inner.match(/<text\b/gi) || [];
  // Need a meaningful drawing AND at least one label.
  return shapeMatches.length >= 5 && textMatches.length >= 1;
}

const ALLOWED_TYPES = ['architecture', 'algorithm', 'formula', 'process', 'data', 'concept'];

function escapeHtmlAttr(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Frontend-rendered marker: handleGraphDelta will find the div, read data-latex,
// and call katex.render() on the inserted node's visual box.
function buildFormulaVisual(formula) {
  const latex = escapeHtmlAttr(formula.latex);
  const name = escapeHtmlAttr(formula.name || '');
  return `<div class="emergent-formula" data-latex="${latex}" title="${name}">${name}</div>`;
}

// Frontend-rendered marker: handleGraphDelta replaces this with an <img> from
// the already-loaded refFigures dict so the base64 stays on the client.
function buildFigureVisual(figureIdx) {
  return `<div class="emergent-fig-slot" data-fig="${Number(figureIdx)}"></div>`;
}

function buildPrompt({ text, currentConcept, nearest, selectedFigure, selectedFormula }) {
  const lines = [];
  lines.push('You are extending an interactive knowledge-graph lecture with a new concept requested by a student.');
  lines.push('');
  if (currentConcept) {
    lines.push('CURRENT CONCEPT (what the lecture is showing right now):');
    lines.push(`  id: ${currentConcept.id}`);
    lines.push(`  label: ${currentConcept.label || currentConcept.id}`);
    lines.push(`  description: ${safeDesc(currentConcept)}`);
    lines.push('');
  }
  lines.push('NEAREST EXISTING CONCEPTS in the graph (by semantic similarity to the question):');
  for (let i = 0; i < nearest.length && i < 5; i++) {
    const n = nearest[i];
    lines.push(`  ${i + 1}. id=${n.id}, label="${n.label || n.id}", description="${safeDesc(n)}"`);
  }
  lines.push('');
  if (selectedFormula) {
    lines.push('PAPER FORMULA chosen to be the new node\'s visual (rendered as LaTeX on screen):');
    lines.push(`  ${selectedFormula.name} — LaTeX: ${selectedFormula.latex}`);
    if (selectedFormula.description) lines.push(`  Description: ${selectedFormula.description}`);
    lines.push('');
  }
  if (selectedFigure) {
    lines.push('PAPER FIGURE chosen to accompany the new node (image from the paper):');
    lines.push(`  Figure ${selectedFigure.idx + 1} — ${selectedFigure.caption}`);
    lines.push('');
  }
  lines.push('STUDENT QUESTION:');
  lines.push(`  ${text}`);
  lines.push('');
  lines.push('Your task: design a new ConceptNode that directly answers the student, and wire it into the graph.');
  lines.push('Return ONLY a JSON object with this shape:');
  lines.push('{');
  lines.push('  "node": {');
  lines.push('    "id": "snake_case_identifier",');
  lines.push('    "label": "Short capitalized label under 60 chars",');
  lines.push('    "description": "One or two sentences, readable aloud",');
  lines.push('    "type": "one of: architecture | algorithm | formula | process | data | concept",');
  lines.push('    "keyPoints": ["key fact 1", "key fact 2"],');
  lines.push('    "narration": "2-3 sentences, lecturer voice, under 60 words",');
  lines.push('    "visual": "<svg width=\'90\' height=\'70\' viewBox=\'0 0 90 70\'> ... </svg>"');
  lines.push('  },');
  lines.push('  "edges": [');
  lines.push('    { "from": "<existing_or_new_id>", "to": "<existing_or_new_id>", "verb": "short relation verb" }');
  lines.push('  ],');
  lines.push('  "rationale": "one sentence explaining why it belongs where you placed it"');
  lines.push('}');
  lines.push('');
  lines.push('Rules:');
  lines.push('- edges[] MUST have at least one edge connecting the new node to one of the NEAREST EXISTING CONCEPTS.');
  lines.push('- edges[].from and edges[].to MUST reference ids from the nearest concepts OR the new node id. No other ids.');
  lines.push('- Prefer concise, specific verbs like "explains", "extends", "contrasts with", "requires", "answers".');
  lines.push('- If the question is off-topic, still create a node but connect it to the single best existing concept with verb "tangential to".');
  lines.push('- node.type MUST be one of the six listed values.');
  if (selectedFormula) {
    lines.push('- You do NOT need to return node.visual — the system will render the PAPER FORMULA above as the node\'s visual. Omit it or set it to "".');
    lines.push('- The narration MUST explain the formula in plain language (what the symbols mean, what it computes). Do not recite the LaTeX.');
  } else if (selectedFigure) {
    lines.push('- You do NOT need to return node.visual — the system will render the PAPER FIGURE above as the node\'s visual. Omit it or set it to "".');
    lines.push(`- The narration MUST briefly reference the figure (e.g., "as Figure ${selectedFigure.idx + 1} shows" or "as illustrated below").`);
  } else {
    lines.push('- node.visual should be a single inline SVG element, no <script> and no event handlers, width and height attributes set, viewBox recommended, max ~1500 characters. For physical objects (joystick, monitor, brain, controller, CPU, robot, etc.), use a single large emoji inside an <svg><text> element — this looks far better than hand-drawn primitives. Example: <svg width="70" height="70" viewBox="0 0 70 70"><text x="35" y="52" text-anchor="middle" font-size="44">🕹️</text></svg>. For abstract concepts, use simple geometric shapes (rect, circle, line, polygon) styled with subtle fills like rgba(255,255,255,0.08) and colored strokes (#4FC3F7 blue, #81C784 green, #FFB74D orange, #CE93D8 violet). Do NOT embed raster images or external references.');
  }
  lines.push('- Do NOT include fields named "origin", "emergent", "x", or "y" — the system fills those in.');
  lines.push('- Output MUST be valid JSON with no extra commentary.');
  return lines.join('\n');
}

function validateAndRepair(parsed, nearest, fallbackQuestion) {
  if (!parsed || typeof parsed !== 'object') return null;
  const node = parsed.node;
  if (!node || typeof node !== 'object') return null;

  // id
  let id = typeof node.id === 'string' ? node.id.trim() : '';
  id = id.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();
  if (!id || id === '_') id = shortId('q');
  node.id = id;

  // label
  if (typeof node.label !== 'string' || !node.label.trim()) {
    node.label = fallbackQuestion.slice(0, 60);
  } else if (node.label.length > 80) {
    node.label = node.label.slice(0, 77) + '…';
  }

  // description / narration / keyPoints
  if (typeof node.description !== 'string') node.description = node.label;
  if (typeof node.narration !== 'string' || !node.narration.trim()) {
    node.narration = node.description;
  }
  if (!Array.isArray(node.keyPoints)) node.keyPoints = [];

  // type — constrain to the allowed set so the fallback template picker behaves.
  if (typeof node.type !== 'string' || !ALLOWED_TYPES.includes(node.type)) {
    node.type = 'concept';
  }

  // visual — validate the LLM's SVG; fall back to the type-keyed template.
  const validSvg = validateSvg(node.visual);
  node.visual = validSvg || templateForType(node.type);

  // edges
  const nearestIds = new Set(nearest.map((n) => n.id));
  nearestIds.add(id);
  const edges = Array.isArray(parsed.edges) ? parsed.edges : [];
  const cleaned = [];
  for (const e of edges) {
    if (!e || typeof e !== 'object') continue;
    if (typeof e.from !== 'string' || typeof e.to !== 'string') continue;
    if (!nearestIds.has(e.from) || !nearestIds.has(e.to)) continue;
    if (e.from === e.to) continue;
    cleaned.push({
      from: e.from,
      to: e.to,
      verb: (typeof e.verb === 'string' && e.verb.trim()) ? e.verb.trim() : 'relates to',
      type: 'emergent',
    });
  }

  // Ensure at least one edge connects the new node to a nearest existing concept.
  const touchesNew = cleaned.some((e) => e.from === id || e.to === id);
  if (!touchesNew && nearest.length > 0) {
    cleaned.unshift({
      from: nearest[0].id,
      to: id,
      verb: 'raises',
      type: 'emergent',
    });
  }
  if (cleaned.length === 0 && nearest.length > 0) {
    cleaned.push({
      from: nearest[0].id,
      to: id,
      verb: 'raises',
      type: 'emergent',
    });
  }

  return { node, edges: cleaned, rationale: parsed.rationale || '' };
}

/**
 * Generate a new ConceptNode + edges for a student question.
 * Inputs:
 *   text             — the student question
 *   currentConcept   — the node the lecture was showing (may be null)
 *   nearest          — array of nearest existing nodes (by embedding or keyword)
 * Returns:
 *   { node, edges, narration, rationale } on success, or null on failure.
 */
export async function generateInsertedNode({ text, currentConcept, nearest, selectedFigure, selectedFormula }) {
  const prompt = buildPrompt({ text, currentConcept, nearest, selectedFigure, selectedFormula });

  let raw;
  try {
    const res = await chat({
      messages: [
        { role: 'system', content: 'You design concise, accurate concept nodes for an educational knowledge graph. Always respond with a single JSON object.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0.4,
      maxTokens: 700,
      json: true,
    });
    raw = res.text;
  } catch (e) {
    console.error('[inserter] chat failed:', e.message);
    return null;
  }

  const parsed = parseJsonLoose(raw);
  if (!parsed) {
    console.warn('[inserter] could not parse LLM output:', raw?.slice(0, 200));
    return null;
  }

  const repaired = validateAndRepair(parsed, nearest, text);
  if (!repaired) return null;

  // Asset-backed visuals take precedence over whatever the LLM drew.
  // Formula > figure > rich freehand SVG > structured renderer > type template.
  if (selectedFormula) {
    repaired.node.visual = buildFormulaVisual(selectedFormula);
    repaired.node.type = 'formula';
  } else if (selectedFigure) {
    repaired.node.visual = buildFigureVisual(selectedFigure.idx);
  } else if (!isRichSvg(repaired.node.visual)) {
    // Fallback order when the freehand SVG is too thin:
    //   1. SVGGPT (deterministic, 12-relation ontology) — preferred when
    //      SVGGPT_ENABLED=1 and the shim at :8003 is reachable.
    //   2. Structured LLM-spec renderer (the original path).
    //   3. Type-keyed template / default visual.
    let placed = false;
    if (svggptEnabled()) {
      try {
        const queryText = [
          repaired.node.narration,
          repaired.node.description,
          text,
        ].filter(Boolean).join(' ');
        const svggptOut = await svggptRender(queryText, {
          sessionId: currentConcept?.id || 'dyn_insert',
        });
        if (svggptOut?.svg) {
          repaired.node.visual = svggptOut.svg;
          repaired.node.visualKind = 'svggpt';
          repaired.node.svggptIR = svggptOut.ir;
          placed = true;
          console.log(`[inserter] used SVGGPT for "${repaired.node.label}" `
                    + `(${svggptOut.ir.edges.length} edges)`);
        }
      } catch (e) {
        console.warn('[inserter] svggpt render failed:', e.message);
      }
    }
    if (!placed) {
      try {
        const spec = await getStructuredSpec({
          term: repaired.node.label,
          hint: repaired.node.description || '',
        });
        const structured = spec ? renderStructuredSpec(spec) : null;
        if (structured) {
          repaired.node.visual = structured;
          repaired.node.visualKind = 'structured';
          console.log(`[inserter] used structured ${spec.type} renderer for "${repaired.node.label}"`);
        } else if (!repaired.node.visual) {
          repaired.node.visual = DEFAULT_VISUAL_SVG;
        }
      } catch (e) {
        console.warn('[inserter] structured renderer failed:', e.message);
        if (!repaired.node.visual) repaired.node.visual = DEFAULT_VISUAL_SVG;
      }
    }
  }
  repaired.node.origin = 'question';
  repaired.node.emergent = true;

  return {
    node: repaired.node,
    edges: repaired.edges,
    narration: repaired.node.narration,
    rationale: repaired.rationale,
  };
}
