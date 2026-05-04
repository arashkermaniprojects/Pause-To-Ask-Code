#!/usr/bin/env node
/**
 * Structured diagram renderer:
 * 1. LLM produces a JSON description of each concept (layout type + elements)
 * 2. Deterministic renderer draws the SVG from JSON with proper spacing
 *
 * Layout types supported:
 *   - flow: linear pipeline with arrows (A → B → C → D)
 *   - cycle: circular flow (A → B → C → A)
 *   - hierarchy: tree (parent → children)
 *   - grid: labeled cells in a grid
 *   - formula: centered equation with variable explanations
 *   - definition: term + short explanation box
 *
 * Usage: node scripts/render-concept-diagrams.mjs <slug>
 */
import { readFile, writeFile, readdir, unlink } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import OpenAI from 'openai';
import { renderFor as svggptRender, svggptEnabled } from '../backend/svggpt-client.mjs';
import { chat as localChat } from '../backend/llm.mjs';

// Expand a bare term into a relation-rich sentence using the LOCAL
// Qwen-14B-Instruct at :8000. SVGGPT operates on propositions; a lone
// noun phrase yields zero triples. We prompt Qwen to produce a single
// sentence that uses "uses", "requires", "causes", "is part of", or
// "is an example of" — the verbs SVGGPT can map to visual relations.
async function expandTermForSvggpt(term) {
  try {
    const { text } = await localChat({
      messages: [{
        role: 'user',
        content: `Write 3-5 short simple sentences about "${term}" in machine learning. They form a small diagram together.

Rules:
- Each sentence: ONE subject, ONE verb, ONE object. No "that" / "which" / commas / conjunctions.
- Each subject and object must be 1-3 words.
- Use at least THREE DIFFERENT verbs across the sentences, drawn from this list:
  "is part of", "contains", "uses", "requires", "causes", "is an example of",
  "reduces to", "is similar to", "opposes".
- The sentences should be connected: re-use at least one noun from a previous sentence as the subject of the next.
- Prefer containment ("contains" / "is part of") when describing structure.

Example good output for "convolutional network":
A convolutional network contains convolutional layers.
Convolutional layers contain learnable filters.
Filters require training data.
Training uses gradient descent.

Return the sentences separated by newlines, nothing else.`,
      }],
      temperature: 0,
      maxTokens: 200,
    });
    // Flatten newlines back into one string — SVGGPT's clause splitter will
    // segment them again, but now each clause is a standalone proposition.
    return text
      .split('\n')
      .map(s => s.trim().replace(/^["'`\-*\d.\s)]+|["'`]+$/g, '').trim())
      .filter(s => s.length > 0)
      .join(' ');
  } catch (ex) {
    console.warn(`    local expand failed: ${ex.message}`);
    return null;
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/render-concept-diagrams.mjs <slug>'); process.exit(2); }

try {
  const envContent = await readFile(join(ROOT, '.env'), 'utf-8');
  for (const line of envContent.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

// Kept for legacy/opt-out. Not used when SVGGPT_STRICT_LOCAL=1 (default here).
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || 'unset' });
const STRICT_LOCAL = process.env.SVGGPT_STRICT_LOCAL !== '0';  // default ON

const narrPath = join(ROOT, 'data', slug, 'narration_images.json');
const narr = JSON.parse(await readFile(narrPath, 'utf-8'));
const wikiDir = join(ROOT, 'data', slug, 'wiki');

// ─── LLM: request structured diagram spec ──────────────────────────────
async function getDiagramSpec(term) {
  if (STRICT_LOCAL) {
    // Route through the local Qwen-14B-Instruct-AWQ on :8000.
    const { text } = await localChat({
      messages: [{
        role: 'user',
        content: `Create a JSON diagram specification for explaining "${term}" in machine learning/AI.

Pick ONE layout type that best fits the concept:
- "flow": linear pipeline (input → process → output). Fields: {type, title, steps: [{label, description}]}
- "cycle": repeating loop (e.g., RL cycle). Fields: {type, title, steps: [{label}]}
- "hierarchy": parent with children (e.g., types of something). Fields: {type, title, root, children: [{label}]}
- "formula": an equation or mathematical expression. Fields: {type, title, latex, variables: [{symbol, meaning}]}
- "definition": term + 2-3 key properties. Fields: {type, title, definition, properties: [string]}
- "compare": two things side by side. Fields: {type, title, left: {label, points: [string]}, right: {label, points: [string]}}

Rules:
- Every element must have meaningful content
- Keep labels short (2-5 words)
- Max 6 elements total
- Return valid JSON only, nothing else.`,
      }],
      maxTokens: 500, temperature: 0.2, json: true,
    });
    try { return JSON.parse(text); } catch { return null; }
  }
  const res = await openai.chat.completions.create({
    model: 'gpt-4o',
    messages: [{
      role: 'user',
      content: `Create a JSON diagram specification for explaining "${term}" in machine learning/AI.

Pick ONE layout type that best fits the concept:
- "flow": linear pipeline (input → process → output). Fields: {type, title, steps: [{label, description}]}
- "cycle": repeating loop (e.g., RL cycle). Fields: {type, title, steps: [{label}]}
- "hierarchy": parent with children (e.g., types of something). Fields: {type, title, root, children: [{label}]}
- "formula": an equation or mathematical expression. Fields: {type, title, latex, variables: [{symbol, meaning}]}
- "definition": term + 2-3 key properties. Fields: {type, title, definition, properties: [string]}
- "compare": two things side by side. Fields: {type, title, left: {label, points: [string]}, right: {label, points: [string]}}

Rules:
- Every element must have meaningful content — no placeholder text
- Keep labels short (2-5 words)
- Max 6 elements total
- The diagram must actually teach something about "${term}"

Return valid JSON only.`,
    }],
    max_tokens: 500,
    temperature: 0.2,
    response_format: { type: 'json_object' },
  });
  try {
    return JSON.parse(res.choices[0].message.content);
  } catch { return null; }
}

// ─── SVG renderers (deterministic, perfect layout) ─────────────────────
const W = 500, H = 320;
const COLORS = {
  bg: '#ffffff',
  title: '#1a1a1a',
  primary: '#2196F3',
  primaryFill: '#E3F2FD',
  accent: '#FF9800',
  accentFill: '#FFF3E0',
  success: '#4CAF50',
  successFill: '#E8F5E9',
  text: '#333',
  subtle: '#666',
  arrow: '#666',
};

function svgHeader(title) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
<text x="${W/2}" y="28" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="${COLORS.title}">${escapeXml(title)}</text>
<defs>
  <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
    <path d="M0,0 L10,5 L0,10 z" fill="${COLORS.arrow}"/>
  </marker>
</defs>`;
}

function escapeXml(s) {
  return String(s || '').replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]));
}

function wrapText(text, maxChars) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) {
      lines.push(cur.trim());
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function renderBoxText(x, y, w, h, text, opts = {}) {
  const fs = opts.fontSize || 13;
  const maxChars = Math.floor(w / (fs * 0.55));
  const lines = wrapText(text, maxChars);
  const lineH = fs * 1.3;
  const totalH = lines.length * lineH;
  const startY = y + h / 2 - totalH / 2 + fs;
  return lines.map((ln, i) =>
    `<text x="${x + w/2}" y="${startY + i*lineH}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" fill="${opts.color || COLORS.text}" font-weight="${opts.weight || '500'}">${escapeXml(ln)}</text>`
  ).join('\n');
}

// ── flow layout (adaptive — vertical if too many for width) ──
function renderFlow(spec) {
  let steps = (spec.steps || []).slice(0, 5);
  if (steps.length === 0) return null;
  const n = steps.length;
  const margin = 25;
  const availW = W - 2 * margin;
  const arrowW = 26;
  const minBoxW = 85;
  const maxBoxW = 110;
  // Check if boxes fit horizontally with minimum width
  const horizBoxW = (availW - (n - 1) * arrowW) / n;
  if (horizBoxW >= minBoxW) {
    // Horizontal flow
    const boxW = Math.min(maxBoxW, horizBoxW);
    const boxH = 80;
    const totalW = n * boxW + (n - 1) * arrowW;
    const startX = (W - totalW) / 2;
    const boxY = (H - boxH) / 2 + 20;
    let out = svgHeader(spec.title || '');
    for (let i = 0; i < n; i++) {
      const x = startX + i * (boxW + arrowW);
      const fillColor = i === 0 ? COLORS.primaryFill : i === n-1 ? COLORS.successFill : COLORS.accentFill;
      const strokeColor = i === 0 ? COLORS.primary : i === n-1 ? COLORS.success : COLORS.accent;
      out += `<rect x="${x}" y="${boxY}" width="${boxW}" height="${boxH}" rx="8" fill="${fillColor}" stroke="${strokeColor}" stroke-width="2"/>`;
      out += renderBoxText(x + 6, boxY, boxW - 12, boxH, steps[i].label, { fontSize: 12, weight: '700' });
      if (i < n - 1) {
        const ax1 = x + boxW + 3;
        const ax2 = x + boxW + arrowW - 5;
        const ay = boxY + boxH / 2;
        out += `<line x1="${ax1}" y1="${ay}" x2="${ax2}" y2="${ay}" stroke="${COLORS.arrow}" stroke-width="2.5" marker-end="url(#arrow)"/>`;
      }
    }
    return out + '</svg>';
  } else {
    // Vertical flow (too many steps for horizontal)
    const boxW = 280;
    const boxH = 40;
    const gap = 15;
    const startX = (W - boxW) / 2;
    const totalH = n * boxH + (n - 1) * gap;
    const startY = Math.max(55, (H - totalH) / 2 + 15);
    let out = svgHeader(spec.title || '');
    for (let i = 0; i < n; i++) {
      const y = startY + i * (boxH + gap);
      const fillColor = i === 0 ? COLORS.primaryFill : i === n-1 ? COLORS.successFill : COLORS.accentFill;
      const strokeColor = i === 0 ? COLORS.primary : i === n-1 ? COLORS.success : COLORS.accent;
      out += `<rect x="${startX}" y="${y}" width="${boxW}" height="${boxH}" rx="6" fill="${fillColor}" stroke="${strokeColor}" stroke-width="2"/>`;
      out += renderBoxText(startX + 6, y, boxW - 12, boxH, steps[i].label, { fontSize: 12, weight: '700' });
      if (i < n - 1) {
        const cx = W / 2;
        out += `<line x1="${cx}" y1="${y + boxH + 2}" x2="${cx}" y2="${y + boxH + gap - 4}" stroke="${COLORS.arrow}" stroke-width="2.5" marker-end="url(#arrow)"/>`;
      }
    }
    return out + '</svg>';
  }
}

// ── cycle layout ──
function renderCycle(spec) {
  const steps = (spec.steps || []).slice(0, 6);
  if (steps.length < 2) return null;
  const cx = W / 2, cy = H / 2 + 15;
  const r = Math.min(cx - 50, cy - 50, 110);
  const n = steps.length;
  let out = svgHeader(spec.title || '');
  const positions = [];
  for (let i = 0; i < n; i++) {
    const angle = (-Math.PI / 2) + (i * 2 * Math.PI / n);
    positions.push({ x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) });
  }
  // Arrows first (so boxes draw on top)
  for (let i = 0; i < n; i++) {
    const a = positions[i], b = positions[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.sqrt(dx*dx + dy*dy);
    const pad = 40;
    const x1 = a.x + (dx/len)*pad, y1 = a.y + (dy/len)*pad;
    const x2 = b.x - (dx/len)*pad, y2 = b.y - (dy/len)*pad;
    out += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${COLORS.arrow}" stroke-width="2" marker-end="url(#arrow)"/>`;
  }
  // Boxes
  for (let i = 0; i < n; i++) {
    const p = positions[i];
    const bw = 100, bh = 50;
    out += `<rect x="${p.x - bw/2}" y="${p.y - bh/2}" width="${bw}" height="${bh}" rx="8" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
    out += renderBoxText(p.x - bw/2 + 4, p.y - bh/2, bw - 8, bh, steps[i].label, { fontSize: 12, weight: '600' });
  }
  return out + '</svg>';
}

// ── hierarchy layout ──
function renderHierarchy(spec) {
  const children = (spec.children || []).slice(0, 5);
  if (!spec.root || children.length === 0) return null;
  let out = svgHeader(spec.title || '');
  const rootW = 200, rootH = 50;
  const rootX = (W - rootW) / 2, rootY = 60;
  out += `<rect x="${rootX}" y="${rootY}" width="${rootW}" height="${rootH}" rx="8" fill="${COLORS.accentFill}" stroke="${COLORS.accent}" stroke-width="2.5"/>`;
  out += renderBoxText(rootX, rootY, rootW, rootH, spec.root, { fontSize: 14, weight: '700' });
  const n = children.length;
  const margin = 20;
  const childW = Math.min(110, (W - 2 * margin - (n - 1) * 10) / n);
  const childH = 60;
  const childY = 180;
  const totalW = n * childW + (n - 1) * 10;
  const startX = (W - totalW) / 2;
  for (let i = 0; i < n; i++) {
    const x = startX + i * (childW + 10);
    out += `<line x1="${W/2}" y1="${rootY + rootH}" x2="${x + childW/2}" y2="${childY}" stroke="${COLORS.arrow}" stroke-width="1.5"/>`;
    out += `<rect x="${x}" y="${childY}" width="${childW}" height="${childH}" rx="6" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
    out += renderBoxText(x + 3, childY, childW - 6, childH, children[i].label, { fontSize: 11, weight: '600' });
  }
  return out + '</svg>';
}

// LaTeX → plain text with Unicode math symbols (best-effort)
function latexToPlain(tex) {
  if (!tex) return '';
  let s = tex;
  // Strip $ delimiters
  s = s.replace(/^\$+|\$+$/g, '');
  // Greek letters
  const greek = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
    eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
    nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
    phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
    Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  for (const [k, v] of Object.entries(greek)) s = s.replace(new RegExp('\\\\' + k + '\\b', 'g'), v);
  // Operators and symbols
  s = s.replace(/\\sum\b/g, 'Σ').replace(/\\prod\b/g, '∏').replace(/\\int\b/g, '∫');
  s = s.replace(/\\infty\b/g, '∞').replace(/\\partial\b/g, '∂').replace(/\\nabla\b/g, '∇');
  s = s.replace(/\\cdot\b/g, '·').replace(/\\times\b/g, '×').replace(/\\div\b/g, '÷');
  s = s.replace(/\\leq\b/g, '≤').replace(/\\geq\b/g, '≥').replace(/\\neq\b/g, '≠');
  s = s.replace(/\\approx\b/g, '≈').replace(/\\equiv\b/g, '≡').replace(/\\pm\b/g, '±');
  s = s.replace(/\\rightarrow\b/g, '→').replace(/\\leftarrow\b/g, '←').replace(/\\Rightarrow\b/g, '⇒');
  s = s.replace(/\\in\b/g, '∈').replace(/\\notin\b/g, '∉').replace(/\\subset\b/g, '⊂');
  s = s.replace(/\\mathbb\{E\}/g, 'E').replace(/\\mathbb\{R\}/g, 'ℝ').replace(/\\mathbb\{N\}/g, 'ℕ');
  s = s.replace(/\\mathbf\{([^}]*)\}/g, '$1').replace(/\\mathrm\{([^}]*)\}/g, '$1');
  // Subscripts/superscripts (basic)
  const subs = {'0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋','=':'₌','a':'ₐ','e':'ₑ','i':'ᵢ','o':'ₒ','t':'ₜ','n':'ₙ'};
  const sups = {'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻','=':'⁼','n':'ⁿ','i':'ⁱ'};
  s = s.replace(/_\{([^}]+)\}/g, (m, c) => c.split('').map(ch => subs[ch] || ch).join(''));
  s = s.replace(/_([a-zA-Z0-9])/g, (m, c) => subs[c] || '_' + c);
  s = s.replace(/\^\{([^}]+)\}/g, (m, c) => c.split('').map(ch => sups[ch] || ch).join(''));
  s = s.replace(/\^([a-zA-Z0-9])/g, (m, c) => sups[c] || '^' + c);
  // Fractions → a/b
  s = s.replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)');
  // Remove remaining backslashes and curly braces
  s = s.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').replace(/\\/g, '');
  return s.trim();
}

// ── formula layout ──
function renderFormula(spec) {
  let out = svgHeader(spec.title || '');
  // Convert LaTeX to plain math
  const formulaText = latexToPlain(spec.latex || '');
  const fBox = { x: 30, y: 60, w: W - 60, h: 80 };
  out += `<rect x="${fBox.x}" y="${fBox.y}" width="${fBox.w}" height="${fBox.h}" rx="8" fill="${COLORS.accentFill}" stroke="${COLORS.accent}" stroke-width="2"/>`;
  // Adaptive font size based on length
  const fs = formulaText.length > 40 ? 14 : formulaText.length > 25 ? 18 : 22;
  out += `<text x="${W/2}" y="${fBox.y + fBox.h/2 + fs/3}" text-anchor="middle" font-family="serif" font-size="${fs}" font-weight="700" font-style="italic" fill="${COLORS.title}">${escapeXml(formulaText)}</text>`;
  // Variables
  const vars = (spec.variables || []).slice(0, 4);
  const vY = 170;
  const vW = (W - 60) / Math.max(vars.length, 1);
  for (let i = 0; i < vars.length; i++) {
    const x = 30 + i * vW;
    const symClean = latexToPlain(vars[i].symbol || '');
    out += `<text x="${x + vW/2}" y="${vY + 20}" text-anchor="middle" font-family="serif" font-size="18" font-style="italic" font-weight="700" fill="${COLORS.primary}">${escapeXml(symClean)}</text>`;
    const meaning = vars[i].meaning || '';
    const lines = wrapText(meaning, Math.floor(vW / 6.5));
    lines.slice(0, 4).forEach((ln, j) => {
      out += `<text x="${x + vW/2}" y="${vY + 40 + j*13}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${COLORS.subtle}">${escapeXml(ln)}</text>`;
    });
  }
  return out + '</svg>';
}

// ── definition layout ──
function renderDefinition(spec) {
  let out = svgHeader(spec.title || '');
  const defBox = { x: 30, y: 60, w: W - 60, h: 60 };
  out += `<rect x="${defBox.x}" y="${defBox.y}" width="${defBox.w}" height="${defBox.h}" rx="8" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
  out += renderBoxText(defBox.x + 8, defBox.y, defBox.w - 16, defBox.h, spec.definition || '', { fontSize: 13, color: COLORS.text });
  const props = (spec.properties || []).slice(0, 4);
  const pY = 140;
  for (let i = 0; i < props.length; i++) {
    const y = pY + i * 32;
    out += `<circle cx="50" cy="${y + 10}" r="5" fill="${COLORS.accent}"/>`;
    out += `<text x="65" y="${y + 15}" font-family="sans-serif" font-size="13" fill="${COLORS.text}">${escapeXml(String(props[i]).substring(0, 60))}</text>`;
  }
  return out + '</svg>';
}

// ── compare layout ──
function renderCompare(spec) {
  if (!spec.left || !spec.right) return null;
  let out = svgHeader(spec.title || '');
  const colW = (W - 50) / 2;
  const colH = 220;
  const colY = 55;
  // Left
  out += `<rect x="15" y="${colY}" width="${colW}" height="${colH}" rx="8" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
  out += `<text x="${15 + colW/2}" y="${colY + 22}" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="${COLORS.primary}">${escapeXml(spec.left.label || '')}</text>`;
  const lPts = (spec.left.points || []).slice(0, 4);
  lPts.forEach((p, i) => {
    const y = colY + 50 + i * 32;
    out += `<circle cx="30" cy="${y}" r="4" fill="${COLORS.primary}"/>`;
    out += renderBoxText(40, y - 15, colW - 30, 30, p, { fontSize: 11 });
  });
  // Right
  const rX = 35 + colW;
  out += `<rect x="${rX}" y="${colY}" width="${colW}" height="${colH}" rx="8" fill="${COLORS.accentFill}" stroke="${COLORS.accent}" stroke-width="2"/>`;
  out += `<text x="${rX + colW/2}" y="${colY + 22}" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="${COLORS.accent}">${escapeXml(spec.right.label || '')}</text>`;
  const rPts = (spec.right.points || []).slice(0, 4);
  rPts.forEach((p, i) => {
    const y = colY + 50 + i * 32;
    out += `<circle cx="${rX + 15}" cy="${y}" r="4" fill="${COLORS.accent}"/>`;
    out += renderBoxText(rX + 25, y - 15, colW - 30, 30, p, { fontSize: 11 });
  });
  return out + '</svg>';
}

function render(spec) {
  if (!spec || !spec.type) return null;
  switch (spec.type) {
    case 'flow': return renderFlow(spec);
    case 'cycle': return renderCycle(spec);
    case 'hierarchy': return renderHierarchy(spec);
    case 'formula': return renderFormula(spec);
    case 'definition': return renderDefinition(spec);
    case 'compare': return renderCompare(spec);
    default: return null;
  }
}

// ─── Process all generated SVG terms ───────────────────────────────────
const generatedTerms = Object.entries(narr.termImages)
  .filter(([, info]) => info.source === 'generated')
  .map(([term]) => term);

console.log(`[render] ${generatedTerms.length} terms to re-render with structured layouts`);

let done = 0, failed = 0, viaSvggpt = 0, viaStructured = 0;
for (const term of generatedTerms) {
  const safeName = term.replace(/[^a-z0-9]/g, '_').substring(0, 40);
  const svgPath = join(wikiDir, `narr_${safeName}.svg`);

  console.log(`  [${term}]`);

  // 1. SVGGPT first (gated on SVGGPT_ENABLED=1). Expand the bare term
  //    into a relation-rich sentence via local Qwen first, since SVGGPT
  //    needs a proposition to extract triples from.
  if (svggptEnabled()) {
    try {
      const sentence = await expandTermForSvggpt(term);
      if (sentence) {
        const out = await svggptRender(sentence);
        if (out?.svg) {
          await writeFile(svgPath, out.svg);
          viaSvggpt++; done++;
          console.log(`    ✓ svggpt (${out.ir.edges.length} rel)  src: ${sentence.slice(0, 60)}…`);
          continue;
        }
      }
    } catch (ex) {
      console.log(`    svggpt error: ${ex.message}`);
    }
  }

  // 2. Structured LLM-spec renderer (the original path).
  let spec;
  try {
    spec = await getDiagramSpec(term);
  } catch (ex) {
    console.log(`    LLM failed: ${ex.message}`);
    failed++;
    continue;
  }
  if (!spec) { console.log(`    no spec`); failed++; continue; }

  const svg = render(spec);
  if (!svg) { console.log(`    render failed (type: ${spec.type})`); failed++; continue; }

  await writeFile(svgPath, svg);
  viaStructured++; done++;
  console.log(`    ✓ structured ${spec.type}`);
}

console.log(`\n[render] Done: ${done} rendered (${viaSvggpt} via SVGGPT, ${viaStructured} via structured), ${failed} failed`);
