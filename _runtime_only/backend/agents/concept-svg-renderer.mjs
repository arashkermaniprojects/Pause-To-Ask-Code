/*
 * Runtime port of scripts/render-concept-diagrams.mjs.
 *
 * Two-step structured visual generator:
 *   1. getStructuredSpec(term, hint)      — LLM produces a JSON layout spec.
 *   2. renderStructuredSpec(spec)         — deterministic SVG from the spec.
 *
 * The deterministic step guarantees a meaningful, well-laid-out diagram
 * regardless of how terse or chaotic the LLM's freehand SVG would be.
 *
 * Marker ids are randomised per call so multiple emergent cards on the
 * same page don't collide on the same <defs id="arrow">.
 */
import { chat, parseJsonLoose } from '../../../backend/llm.mjs';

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

let _markerCounter = 0;
function nextMarkerId() {
  _markerCounter = (_markerCounter + 1) >>> 0;
  return `arr_${Date.now().toString(36)}_${_markerCounter}`;
}

function escapeXml(s) {
  return String(s || '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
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

function svgHeader(title, markerId) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
<text x="${W / 2}" y="28" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="${COLORS.title}">${escapeXml(title)}</text>
<defs>
  <marker id="${markerId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
    <path d="M0,0 L10,5 L0,10 z" fill="${COLORS.arrow}"/>
  </marker>
</defs>`;
}

function renderBoxText(x, y, w, h, text, opts = {}) {
  const fs = opts.fontSize || 13;
  const maxChars = Math.floor(w / (fs * 0.55));
  const lines = wrapText(text, maxChars);
  const lineH = fs * 1.3;
  const totalH = lines.length * lineH;
  const startY = y + h / 2 - totalH / 2 + fs;
  return lines.map((ln, i) =>
    `<text x="${x + w / 2}" y="${startY + i * lineH}" text-anchor="middle" font-family="sans-serif" font-size="${fs}" fill="${opts.color || COLORS.text}" font-weight="${opts.weight || '500'}">${escapeXml(ln)}</text>`,
  ).join('\n');
}

function renderFlow(spec) {
  const steps = (spec.steps || []).slice(0, 5);
  if (steps.length === 0) return null;
  const markerId = nextMarkerId();
  const n = steps.length;
  const margin = 25;
  const availW = W - 2 * margin;
  const arrowW = 26;
  const minBoxW = 85;
  const maxBoxW = 110;
  const horizBoxW = (availW - (n - 1) * arrowW) / n;
  if (horizBoxW >= minBoxW) {
    const boxW = Math.min(maxBoxW, horizBoxW);
    const boxH = 80;
    const totalW = n * boxW + (n - 1) * arrowW;
    const startX = (W - totalW) / 2;
    const boxY = (H - boxH) / 2 + 20;
    let out = svgHeader(spec.title || '', markerId);
    for (let i = 0; i < n; i++) {
      const x = startX + i * (boxW + arrowW);
      const fillColor = i === 0 ? COLORS.primaryFill : i === n - 1 ? COLORS.successFill : COLORS.accentFill;
      const strokeColor = i === 0 ? COLORS.primary : i === n - 1 ? COLORS.success : COLORS.accent;
      out += `<rect x="${x}" y="${boxY}" width="${boxW}" height="${boxH}" rx="8" fill="${fillColor}" stroke="${strokeColor}" stroke-width="2"/>`;
      out += renderBoxText(x + 6, boxY, boxW - 12, boxH, steps[i].label, { fontSize: 12, weight: '700' });
      if (i < n - 1) {
        const ax1 = x + boxW + 3;
        const ax2 = x + boxW + arrowW - 5;
        const ay = boxY + boxH / 2;
        out += `<line x1="${ax1}" y1="${ay}" x2="${ax2}" y2="${ay}" stroke="${COLORS.arrow}" stroke-width="2.5" marker-end="url(#${markerId})"/>`;
      }
    }
    return out + '</svg>';
  }
  // Vertical flow when too many steps
  const boxW = 280;
  const boxH = 40;
  const gap = 15;
  const startX = (W - boxW) / 2;
  const totalH = n * boxH + (n - 1) * gap;
  const startY = Math.max(55, (H - totalH) / 2 + 15);
  let out = svgHeader(spec.title || '', markerId);
  for (let i = 0; i < n; i++) {
    const y = startY + i * (boxH + gap);
    const fillColor = i === 0 ? COLORS.primaryFill : i === n - 1 ? COLORS.successFill : COLORS.accentFill;
    const strokeColor = i === 0 ? COLORS.primary : i === n - 1 ? COLORS.success : COLORS.accent;
    out += `<rect x="${startX}" y="${y}" width="${boxW}" height="${boxH}" rx="6" fill="${fillColor}" stroke="${strokeColor}" stroke-width="2"/>`;
    out += renderBoxText(startX + 6, y, boxW - 12, boxH, steps[i].label, { fontSize: 12, weight: '700' });
    if (i < n - 1) {
      const cx = W / 2;
      out += `<line x1="${cx}" y1="${y + boxH + 2}" x2="${cx}" y2="${y + boxH + gap - 4}" stroke="${COLORS.arrow}" stroke-width="2.5" marker-end="url(#${markerId})"/>`;
    }
  }
  return out + '</svg>';
}

function renderCycle(spec) {
  const steps = (spec.steps || []).slice(0, 6);
  if (steps.length < 2) return null;
  const markerId = nextMarkerId();
  const cx = W / 2, cy = H / 2 + 15;
  const r = Math.min(cx - 50, cy - 50, 110);
  const n = steps.length;
  let out = svgHeader(spec.title || '', markerId);
  const positions = [];
  for (let i = 0; i < n; i++) {
    const angle = (-Math.PI / 2) + (i * 2 * Math.PI / n);
    positions.push({ x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) });
  }
  for (let i = 0; i < n; i++) {
    const a = positions[i], b = positions[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    const pad = 40;
    const x1 = a.x + (dx / len) * pad, y1 = a.y + (dy / len) * pad;
    const x2 = b.x - (dx / len) * pad, y2 = b.y - (dy / len) * pad;
    out += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${COLORS.arrow}" stroke-width="2" marker-end="url(#${markerId})"/>`;
  }
  for (let i = 0; i < n; i++) {
    const p = positions[i];
    const bw = 100, bh = 50;
    out += `<rect x="${p.x - bw / 2}" y="${p.y - bh / 2}" width="${bw}" height="${bh}" rx="8" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
    out += renderBoxText(p.x - bw / 2 + 4, p.y - bh / 2, bw - 8, bh, steps[i].label, { fontSize: 12, weight: '600' });
  }
  return out + '</svg>';
}

function renderHierarchy(spec) {
  const children = (spec.children || []).slice(0, 5);
  if (!spec.root || children.length === 0) return null;
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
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
    out += `<line x1="${W / 2}" y1="${rootY + rootH}" x2="${x + childW / 2}" y2="${childY}" stroke="${COLORS.arrow}" stroke-width="1.5"/>`;
    out += `<rect x="${x}" y="${childY}" width="${childW}" height="${childH}" rx="6" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
    out += renderBoxText(x + 3, childY, childW - 6, childH, children[i].label, { fontSize: 11, weight: '600' });
  }
  return out + '</svg>';
}

function latexToPlain(tex) {
  if (!tex) return '';
  let s = tex;
  s = s.replace(/^\$+|\$+$/g, '');
  const greek = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
    eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
    nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
    phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
    Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };
  for (const [k, v] of Object.entries(greek)) s = s.replace(new RegExp('\\\\' + k + '\\b', 'g'), v);
  s = s.replace(/\\sum\b/g, 'Σ').replace(/\\prod\b/g, '∏').replace(/\\int\b/g, '∫');
  s = s.replace(/\\infty\b/g, '∞').replace(/\\partial\b/g, '∂').replace(/\\nabla\b/g, '∇');
  s = s.replace(/\\cdot\b/g, '·').replace(/\\times\b/g, '×').replace(/\\div\b/g, '÷');
  s = s.replace(/\\leq\b/g, '≤').replace(/\\geq\b/g, '≥').replace(/\\neq\b/g, '≠');
  s = s.replace(/\\approx\b/g, '≈').replace(/\\equiv\b/g, '≡').replace(/\\pm\b/g, '±');
  s = s.replace(/\\rightarrow\b/g, '→').replace(/\\leftarrow\b/g, '←').replace(/\\Rightarrow\b/g, '⇒');
  s = s.replace(/\\in\b/g, '∈').replace(/\\notin\b/g, '∉').replace(/\\subset\b/g, '⊂');
  s = s.replace(/\\mathbb\{E\}/g, 'E').replace(/\\mathbb\{R\}/g, 'ℝ').replace(/\\mathbb\{N\}/g, 'ℕ');
  s = s.replace(/\\mathbf\{([^}]*)\}/g, '$1').replace(/\\mathrm\{([^}]*)\}/g, '$1');
  const subs = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '=': '₌', a: 'ₐ', e: 'ₑ', i: 'ᵢ', o: 'ₒ', t: 'ₜ', n: 'ₙ' };
  const sups = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '=': '⁼', n: 'ⁿ', i: 'ⁱ' };
  s = s.replace(/_\{([^}]+)\}/g, (m, c) => c.split('').map((ch) => subs[ch] || ch).join(''));
  s = s.replace(/_([a-zA-Z0-9])/g, (m, c) => subs[c] || '_' + c);
  s = s.replace(/\^\{([^}]+)\}/g, (m, c) => c.split('').map((ch) => sups[ch] || ch).join(''));
  s = s.replace(/\^([a-zA-Z0-9])/g, (m, c) => sups[c] || '^' + c);
  s = s.replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)');
  s = s.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').replace(/\\/g, '');
  return s.trim();
}

function renderFormula(spec) {
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
  const formulaText = latexToPlain(spec.latex || '');
  const fBox = { x: 30, y: 60, w: W - 60, h: 80 };
  out += `<rect x="${fBox.x}" y="${fBox.y}" width="${fBox.w}" height="${fBox.h}" rx="8" fill="${COLORS.accentFill}" stroke="${COLORS.accent}" stroke-width="2"/>`;
  const fs = formulaText.length > 40 ? 14 : formulaText.length > 25 ? 18 : 22;
  out += `<text x="${W / 2}" y="${fBox.y + fBox.h / 2 + fs / 3}" text-anchor="middle" font-family="serif" font-size="${fs}" font-weight="700" font-style="italic" fill="${COLORS.title}">${escapeXml(formulaText)}</text>`;
  const vars = (spec.variables || []).slice(0, 4);
  const vY = 170;
  const vW = (W - 60) / Math.max(vars.length, 1);
  for (let i = 0; i < vars.length; i++) {
    const x = 30 + i * vW;
    const symClean = latexToPlain(vars[i].symbol || '');
    out += `<text x="${x + vW / 2}" y="${vY + 20}" text-anchor="middle" font-family="serif" font-size="18" font-style="italic" font-weight="700" fill="${COLORS.primary}">${escapeXml(symClean)}</text>`;
    const meaning = vars[i].meaning || '';
    const lines = wrapText(meaning, Math.floor(vW / 6.5));
    lines.slice(0, 4).forEach((ln, j) => {
      out += `<text x="${x + vW / 2}" y="${vY + 40 + j * 13}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${COLORS.subtle}">${escapeXml(ln)}</text>`;
    });
  }
  return out + '</svg>';
}

function renderDefinition(spec) {
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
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

function renderCompare(spec) {
  if (!spec.left || !spec.right) return null;
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
  const colW = (W - 50) / 2;
  const colH = 220;
  const colY = 55;
  out += `<rect x="15" y="${colY}" width="${colW}" height="${colH}" rx="8" fill="${COLORS.primaryFill}" stroke="${COLORS.primary}" stroke-width="2"/>`;
  out += `<text x="${15 + colW / 2}" y="${colY + 22}" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="${COLORS.primary}">${escapeXml(spec.left.label || '')}</text>`;
  const lPts = (spec.left.points || []).slice(0, 4);
  lPts.forEach((p, i) => {
    const y = colY + 50 + i * 32;
    out += `<circle cx="30" cy="${y}" r="4" fill="${COLORS.primary}"/>`;
    out += renderBoxText(40, y - 15, colW - 30, 30, p, { fontSize: 11 });
  });
  const rX = 35 + colW;
  out += `<rect x="${rX}" y="${colY}" width="${colW}" height="${colH}" rx="8" fill="${COLORS.accentFill}" stroke="${COLORS.accent}" stroke-width="2"/>`;
  out += `<text x="${rX + colW / 2}" y="${colY + 22}" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="${COLORS.accent}">${escapeXml(spec.right.label || '')}</text>`;
  const rPts = (spec.right.points || []).slice(0, 4);
  rPts.forEach((p, i) => {
    const y = colY + 50 + i * 32;
    out += `<circle cx="${rX + 15}" cy="${y}" r="4" fill="${COLORS.accent}"/>`;
    out += renderBoxText(rX + 25, y - 15, colW - 30, 30, p, { fontSize: 11 });
  });
  return out + '</svg>';
}

// ─── network: nodes connected by edges (topology) ───
// variant: "bipartite" | "complete" | "feedforward" | "recurrent"
function renderNetwork(spec) {
  const variant = spec.variant || 'complete';
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
  const nodeR = 11;
  const nodeFill = COLORS.primaryFill;
  const nodeStroke = COLORS.primary;
  const edgeStroke = '#9aa';
  const drawNode = (x, y) =>
    `<circle cx="${x}" cy="${y}" r="${nodeR}" fill="${nodeFill}" stroke="${nodeStroke}" stroke-width="2"/>`;
  const drawEdge = (x1, y1, x2, y2, op = 0.6) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${edgeStroke}" stroke-width="1.2" opacity="${op}"/>`;
  const colLabel = (x, y, text, color) =>
    `<text x="${x}" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="700" fill="${color || COLORS.subtle}">${escapeXml(text)}</text>`;

  if (variant === 'bipartite') {
    const left = spec.left || { count: 4, label: 'Visible' };
    const right = spec.right || { count: 3, label: 'Hidden' };
    const nL = Math.max(2, Math.min(8, left.count || 4));
    const nR = Math.max(2, Math.min(8, right.count || 3));
    const xL = 130, xR = W - 130;
    const colTop = 90, colBot = H - 60;
    const stepL = (colBot - colTop) / Math.max(nL - 1, 1);
    const stepR = (colBot - colTop) / Math.max(nR - 1, 1);
    const ptsL = [], ptsR = [];
    for (let i = 0; i < nL; i++) ptsL.push({ x: xL, y: colTop + i * stepL });
    for (let i = 0; i < nR; i++) ptsR.push({ x: xR, y: colTop + i * stepR });
    for (const a of ptsL) for (const b of ptsR) out += drawEdge(a.x, a.y, b.x, b.y, 0.5);
    for (const p of ptsL) out += drawNode(p.x, p.y);
    for (const p of ptsR) out += drawNode(p.x, p.y);
    out += colLabel(xL, colTop - 14, left.label || 'Visible', COLORS.primary);
    out += colLabel(xR, colTop - 14, right.label || 'Hidden', COLORS.accent);
    if (spec.caption) out += `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
    return out + '</svg>';
  }

  if (variant === 'complete') {
    const n = Math.max(3, Math.min(8, spec.count || 6));
    const cx = W / 2, cy = H / 2 + 15;
    const r = 95;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const angle = (-Math.PI / 2) + (i * 2 * Math.PI / n);
      pts.push({ x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) });
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out += drawEdge(pts[i].x, pts[i].y, pts[j].x, pts[j].y, 0.45);
    for (const p of pts) out += drawNode(p.x, p.y);
    if (spec.caption) out += `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
    return out + '</svg>';
  }

  if (variant === 'feedforward') {
    const layers = (spec.layers || []).slice(0, 6);
    if (layers.length < 2) return null;
    const margin = 70;
    const usableW = W - 2 * margin;
    const colTop = 90, colBot = H - 60;
    const cols = layers.map((L, i) => {
      const n = Math.max(1, Math.min(7, L.count || 3));
      const x = margin + (layers.length === 1 ? usableW / 2 : (i * usableW / (layers.length - 1)));
      const step = n === 1 ? 0 : (colBot - colTop) / (n - 1);
      const yStart = n === 1 ? (colTop + colBot) / 2 : colTop;
      const pts = [];
      for (let j = 0; j < n; j++) pts.push({ x, y: yStart + j * step });
      return { pts, label: L.label || `L${i + 1}`, x };
    });
    for (let i = 0; i < cols.length - 1; i++) {
      for (const a of cols[i].pts) for (const b of cols[i + 1].pts) out += drawEdge(a.x, a.y, b.x, b.y, 0.45);
    }
    for (const col of cols) for (const p of col.pts) out += drawNode(p.x, p.y);
    for (const col of cols) out += colLabel(col.x, colTop - 14, col.label, COLORS.primary);
    if (spec.caption) out += `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
    return out + '</svg>';
  }

  if (variant === 'recurrent') {
    const n = Math.max(2, Math.min(5, spec.count || 3));
    const cy = H / 2 + 10;
    const margin = 90;
    const step = (W - 2 * margin) / Math.max(n - 1, 1);
    const pts = [];
    for (let i = 0; i < n; i++) pts.push({ x: margin + i * step, y: cy });
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      out += `<line x1="${a.x + nodeR}" y1="${a.y}" x2="${b.x - nodeR - 4}" y2="${b.y}" stroke="${COLORS.arrow}" stroke-width="2" marker-end="url(#${markerId})"/>`;
    }
    // Self-loops above each node
    for (const p of pts) {
      out += `<path d="M ${p.x - nodeR + 2} ${p.y - nodeR + 2} C ${p.x - 22} ${p.y - 50}, ${p.x + 22} ${p.y - 50}, ${p.x + nodeR - 2} ${p.y - nodeR + 2}" fill="none" stroke="${COLORS.accent}" stroke-width="1.6" marker-end="url(#${markerId})"/>`;
    }
    for (const p of pts) out += drawNode(p.x, p.y);
    // Sequence labels (t-1, t, t+1, ...) if 3+ steps
    if (n >= 3) {
      const labels = ['t−1', 't', 't+1', 't+2', 't+3'];
      for (let i = 0; i < n; i++) out += colLabel(pts[i].x, cy + nodeR + 22, labels[i] || `t${i}`, COLORS.subtle);
    }
    if (spec.caption) out += `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
    return out + '</svg>';
  }
  return null;
}

// ─── curve: 2D function plot ───
// function: "sigmoid" | "relu" | "tanh" | "step" | "linear" | "softplus" | "gaussian" | "exponential" | "log"
function renderCurve(spec) {
  const fn = spec.function || 'sigmoid';
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
  // Plot region
  const px = 70, py = 60, pw = W - 140, ph = H - 130;
  // Domain mapping; each function picks its own x range and y range.
  const ranges = {
    sigmoid:     { xmin: -6, xmax: 6, ymin: -0.05, ymax: 1.05, f: (x) => 1 / (1 + Math.exp(-x)) },
    relu:        { xmin: -6, xmax: 6, ymin: -0.5, ymax: 6,    f: (x) => Math.max(0, x) },
    tanh:        { xmin: -3, xmax: 3, ymin: -1.1, ymax: 1.1,  f: (x) => Math.tanh(x) },
    step:        { xmin: -6, xmax: 6, ymin: -0.1, ymax: 1.1,  f: (x) => x >= 0 ? 1 : 0 },
    linear:      { xmin: -6, xmax: 6, ymin: -6, ymax: 6,      f: (x) => x },
    softplus:    { xmin: -6, xmax: 6, ymin: -0.5, ymax: 6.5,  f: (x) => Math.log(1 + Math.exp(x)) },
    gaussian:    { xmin: -3, xmax: 3, ymin: -0.05, ymax: 0.45, f: (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI) },
    exponential: { xmin: -3, xmax: 3, ymin: -0.5, ymax: 8,     f: (x) => Math.exp(x) },
    log:         { xmin: 0.05, xmax: 6, ymin: -3, ymax: 2,    f: (x) => Math.log(x) },
  };
  const r = ranges[fn] || ranges.sigmoid;
  const X = (x) => px + ((x - r.xmin) / (r.xmax - r.xmin)) * pw;
  const Y = (y) => py + ph - ((y - r.ymin) / (r.ymax - r.ymin)) * ph;
  // Axes (drawn at zero if visible, else at the bottom/left of the plot box)
  const x0 = (r.xmin <= 0 && r.xmax >= 0) ? X(0) : px;
  const y0 = (r.ymin <= 0 && r.ymax >= 0) ? Y(0) : py + ph;
  out += `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" fill="#fafbfc" stroke="#dde2e7" stroke-width="1"/>`;
  out += `<line x1="${px}" y1="${y0}" x2="${px + pw}" y2="${y0}" stroke="${COLORS.subtle}" stroke-width="1.2"/>`;
  out += `<line x1="${x0}" y1="${py}" x2="${x0}" y2="${py + ph}" stroke="${COLORS.subtle}" stroke-width="1.2"/>`;
  // Curve
  const samples = 80;
  const pts = [];
  for (let i = 0; i <= samples; i++) {
    const x = r.xmin + (i / samples) * (r.xmax - r.xmin);
    let y;
    try { y = r.f(x); } catch { continue; }
    if (!isFinite(y)) continue;
    pts.push(`${X(x).toFixed(1)},${Y(Math.max(r.ymin, Math.min(r.ymax, y))).toFixed(1)}`);
  }
  out += `<polyline points="${pts.join(' ')}" fill="none" stroke="${COLORS.primary}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  // Labels
  out += `<text x="${px + pw + 4}" y="${y0 + 4}" font-family="sans-serif" font-size="11" fill="${COLORS.subtle}">${escapeXml(spec.xLabel || 'x')}</text>`;
  out += `<text x="${x0 - 4}" y="${py - 6}" text-anchor="end" font-family="sans-serif" font-size="11" fill="${COLORS.subtle}">${escapeXml(spec.yLabel || 'y')}</text>`;
  if (spec.caption) out += `<text x="${W / 2}" y="${H - 18}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
  return out + '</svg>';
}

// ─── layers: stacked architecture slabs with proportional heights ───
function renderLayers(spec) {
  const layers = (spec.layers || []).slice(0, 7);
  if (layers.length === 0) return null;
  const markerId = nextMarkerId();
  let out = svgHeader(spec.title || '', markerId);
  // Map units → height via log so a 16384-unit input layer doesn't dwarf the others
  const minH = 60, maxH = 200;
  const logs = layers.map((L) => Math.log(Math.max(2, L.units || 32)));
  const lo = Math.min(...logs), hi = Math.max(...logs);
  const heightOf = (u) => {
    if (hi === lo) return (minH + maxH) / 2;
    return minH + ((Math.log(Math.max(2, u || 32)) - lo) / (hi - lo)) * (maxH - minH);
  };
  const margin = 30;
  const usableW = W - 2 * margin;
  const slotW = usableW / layers.length;
  const slabW = Math.min(60, slotW * 0.65);
  const baseY = H / 2 + 50;
  const palette = [COLORS.primary, COLORS.accent, COLORS.success, '#9C27B0', '#00ACC1', '#E91E63', '#795548'];
  // Connector lines under the slabs
  for (let i = 0; i < layers.length - 1; i++) {
    const x1 = margin + slotW * (i + 0.5) + slabW / 2;
    const x2 = margin + slotW * (i + 1.5) - slabW / 2;
    out += `<line x1="${x1}" y1="${baseY}" x2="${x2}" y2="${baseY}" stroke="${COLORS.arrow}" stroke-width="1.5" marker-end="url(#${markerId})"/>`;
  }
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    const h = heightOf(L.units);
    const cx = margin + slotW * (i + 0.5);
    const x = cx - slabW / 2;
    const y = baseY - h;
    const color = palette[i % palette.length];
    const fill = color + '22';
    out += `<rect x="${x}" y="${y}" width="${slabW}" height="${h}" rx="4" fill="${fill}" stroke="${color}" stroke-width="2"/>`;
    if (L.units) {
      out += `<text x="${cx}" y="${y - 6}" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="${color}">${escapeXml(String(L.units))}</text>`;
    }
    // Label below slab — wrap to slot width
    const labelLines = wrapText(L.label || '', Math.floor(slotW / 6));
    labelLines.slice(0, 3).forEach((ln, j) => {
      out += `<text x="${cx}" y="${baseY + 18 + j * 12}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${COLORS.text}">${escapeXml(ln)}</text>`;
    });
  }
  if (spec.caption) out += `<text x="${W / 2}" y="${H - 12}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${COLORS.subtle}">${escapeXml(spec.caption)}</text>`;
  return out + '</svg>';
}

export function renderStructuredSpec(spec) {
  if (!spec || !spec.type) return null;
  switch (spec.type) {
    case 'flow': return renderFlow(spec);
    case 'cycle': return renderCycle(spec);
    case 'hierarchy': return renderHierarchy(spec);
    case 'formula': return renderFormula(spec);
    case 'definition': return renderDefinition(spec);
    case 'compare': return renderCompare(spec);
    case 'network': return renderNetwork(spec);
    case 'curve': return renderCurve(spec);
    case 'layers': return renderLayers(spec);
    default: return null;
  }
}

/**
 * Ask the LLM for a JSON layout spec for a concept.
 * Mirrors scripts/render-concept-diagrams.mjs but uses the runtime chat
 * wrapper so it transparently falls through to the local vLLM when set.
 */
export async function getStructuredSpec({ term, hint }) {
  const userPrompt =
`Create a JSON diagram specification for explaining "${term}" in machine learning / AI.
${hint ? `Context: ${hint}\n` : ''}
Pick ONE layout type. PREFER topology/curve/layers types when they fit — they show real shape, not just text in boxes.

Topology and visual types (PREFER THESE when applicable):
- "network": a graph of nodes connected by edges. Best for any neural network, graphical model, or topology.
  Fields: {type, title, variant, ..., caption?}
  Variants:
    * "bipartite"  — two columns of nodes fully connected. Use for RBM, Boltzmann machine, single MLP layer, attention between two sets.
      Extra fields: left: {count, label}, right: {count, label}
    * "complete"   — nodes on a ring, all-pairs edges. Use for Hopfield network, fully-connected graph, undirected graphical model.
      Extra fields: count
    * "feedforward" — N columns of nodes, edges between consecutive columns. Use for MLP, deep feedforward net, perceptron.
      Extra fields: layers: [{count, label}, ...]   (2 to 5 layers)
    * "recurrent"  — a row of nodes with self-loops + sequential arrows. Use for RNN, LSTM, GRU, time-unrolled networks.
      Extra fields: count
- "curve": a 2D function plot with axes. Use for activation functions, loss curves, distributions, probability functions.
  Fields: {type, title, function, xLabel?, yLabel?, caption?}
  function ∈ {sigmoid, relu, tanh, step, linear, softplus, gaussian, exponential, log}
- "layers": stacked architecture slabs whose heights show layer size. Use for CNN, transformer, deep network architectures.
  Fields: {type, title, layers: [{label, units}, ...], caption?}   (units = approx neuron count, drives slab height)

Text/structure types (use only when no visual type fits):
- "flow":       Fields: {type, title, steps: [{label, description}]}      — linear pipeline
- "cycle":      Fields: {type, title, steps: [{label}]}                   — closed loop (e.g. RL agent ↔ env)
- "hierarchy":  Fields: {type, title, root, children: [{label}]}          — taxonomy / tree
- "formula":    Fields: {type, title, latex, variables: [{symbol, meaning}]}
- "definition": Fields: {type, title, definition, properties: [string]}   — fallback for atomic concepts
- "compare":    Fields: {type, title, left: {label, points}, right: {label, points}}

Rules:
- Every element must have meaningful, specific content — no placeholders.
- Keep labels short (2-5 words).
- The diagram must teach something specific about "${term}".
- PREFER network/curve/layers when applicable. Examples:
    Boltzmann machine → network/bipartite (or complete if not restricted)
    Hopfield network  → network/complete
    Multilayer perceptron → network/feedforward
    LSTM, RNN, GRU    → network/recurrent
    Sigmoid, ReLU, tanh, softmax → curve
    AlexNet, ResNet, DQN architecture → layers
    Backpropagation, training loop → flow
    RL agent–environment loop → cycle
    Loss function, Bellman equation → formula

Return valid JSON only.`;

  let raw;
  try {
    const res = await chat({
      messages: [
        { role: 'system', content: 'You produce concise, accurate JSON diagram specifications. Always respond with a single valid JSON object.' },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      maxTokens: 500,
      json: true,
    });
    raw = res.text;
  } catch (e) {
    return null;
  }
  return parseJsonLoose(raw);
}
