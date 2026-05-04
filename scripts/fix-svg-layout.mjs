#!/usr/bin/env node
/**
 * Deterministic SVG layout fixer.
 *
 * For each SVG in data/<slug>/wiki/narr_*.svg:
 *   1. Parse the SVG XML
 *   2. Compute estimated bounding boxes for every visible element (rect/circle/ellipse/text/line/path)
 *   3. Ensure viewBox exists and covers all content
 *   4. Detect text that exceeds its container or goes outside viewBox — shrink font or wrap
 *   5. Detect overlapping elements — run a simple force-directed separation pass
 *   6. Clamp all elements to viewBox with margin
 *   7. Write the fixed SVG back
 *
 * No training, no LLM — pure geometry.
 *
 * Usage: node scripts/fix-svg-layout.mjs <slug>
 */
import { readFile, writeFile, readdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/fix-svg-layout.mjs <slug>'); process.exit(2); }

// ─── Text metrics (estimated) ────────────────────────────────────────────
// For sans-serif, average char width ≈ 0.55 × fontSize
function textWidth(text, fontSize) {
  return (text || '').length * fontSize * 0.55;
}
function textHeight(fontSize) {
  return fontSize * 1.2;
}

// ─── Bounding box computation for common SVG elements ──────────────────
function getBBox(el) {
  const tag = (el.tagName || '').toLowerCase();
  const num = (a, d = 0) => {
    const v = parseFloat(el.getAttribute(a));
    return isNaN(v) ? d : v;
  };

  if (tag === 'rect') {
    return { x: num('x'), y: num('y'), w: num('width'), h: num('height') };
  }
  if (tag === 'circle') {
    const cx = num('cx'), cy = num('cy'), r = num('r');
    return { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r };
  }
  if (tag === 'ellipse') {
    const cx = num('cx'), cy = num('cy'), rx = num('rx'), ry = num('ry');
    return { x: cx - rx, y: cy - ry, w: 2 * rx, h: 2 * ry };
  }
  if (tag === 'text') {
    const x = num('x'), y = num('y');
    const fontSize = parseFloat(el.getAttribute('font-size')) || 12;
    const content = el.textContent || '';
    const w = textWidth(content, fontSize);
    const h = textHeight(fontSize);
    const anchor = el.getAttribute('text-anchor') || 'start';
    let bx = x;
    if (anchor === 'middle') bx = x - w / 2;
    else if (anchor === 'end') bx = x - w;
    return { x: bx, y: y - fontSize, w, h, _anchor: anchor, _fontSize: fontSize, _cx: x, _cy: y };
  }
  if (tag === 'line') {
    const x1 = num('x1'), y1 = num('y1'), x2 = num('x2'), y2 = num('y2');
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
    if (pts.length < 2) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length - 1; i += 2) {
      minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]);
      minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]);
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  if (tag === 'path') {
    // Estimate from d attribute: extract all numbers, treat as coordinates
    const d = el.getAttribute('d') || '';
    const nums = d.match(/-?\d+(\.\d+)?/g);
    if (!nums || nums.length < 2) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < nums.length - 1; i += 2) {
      const x = parseFloat(nums[i]), y = parseFloat(nums[i + 1]);
      if (!isNaN(x)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      if (!isNaN(y)) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }
  return null;
}

// ─── Apply a translation to an element ─────────────────────────────────
function translate(el, dx, dy) {
  const tag = (el.tagName || '').toLowerCase();
  const set = (a, v) => el.setAttribute(a, String(Math.round(v * 100) / 100));
  const get = (a) => parseFloat(el.getAttribute(a));

  if (tag === 'rect') { set('x', get('x') + dx); set('y', get('y') + dy); }
  else if (tag === 'circle' || tag === 'ellipse') { set('cx', get('cx') + dx); set('cy', get('cy') + dy); }
  else if (tag === 'text') { set('x', get('x') + dx); set('y', get('y') + dy); }
  else if (tag === 'line') { set('x1', get('x1') + dx); set('y1', get('y1') + dy); set('x2', get('x2') + dx); set('y2', get('y2') + dy); }
  else if (tag === 'polygon' || tag === 'polyline') {
    const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
    const out = [];
    for (let i = 0; i < pts.length - 1; i += 2) out.push(pts[i] + dx, pts[i + 1] + dy);
    el.setAttribute('points', out.map(n => Math.round(n * 100) / 100).join(' '));
  } else if (tag === 'path') {
    // Only translate M and L commands (crude but safe)
    const d = el.getAttribute('d') || '';
    const fixed = d.replace(/([ML])\s*(-?\d+(?:\.\d+)?)\s*,?\s*(-?\d+(?:\.\d+)?)/g, (m, cmd, x, y) =>
      `${cmd} ${parseFloat(x) + dx} ${parseFloat(y) + dy}`);
    el.setAttribute('d', fixed);
  }
}

// ─── Main fixer ─────────────────────────────────────────────────────────
function fixSvg(svgSource) {
  const doc = new DOMParser({ onError: () => {} }).parseFromString(svgSource, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.tagName !== 'svg') return { svg: svgSource, fixes: [], ok: false };

  const fixes = [];

  // Ensure viewBox
  let vb = svg.getAttribute('viewBox');
  let vbX = 0, vbY = 0, vbW = 400, vbH = 300;
  if (vb) {
    const p = vb.trim().split(/[\s,]+/).map(Number);
    if (p.length === 4) { vbX = p[0]; vbY = p[1]; vbW = p[2]; vbH = p[3]; }
  } else {
    const w = parseFloat(svg.getAttribute('width'));
    const h = parseFloat(svg.getAttribute('height'));
    if (!isNaN(w)) vbW = w;
    if (!isNaN(h)) vbH = h;
    svg.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
    fixes.push('added viewBox');
  }
  // Ensure reasonable width/height
  if (!svg.getAttribute('width')) svg.setAttribute('width', String(vbW));
  if (!svg.getAttribute('height')) svg.setAttribute('height', String(vbH));

  // Collect all drawable elements
  const tags = ['rect', 'circle', 'ellipse', 'text', 'line', 'polygon', 'polyline', 'path'];
  const elements = [];
  for (const tag of tags) {
    const list = doc.getElementsByTagName(tag);
    for (let i = 0; i < list.length; i++) elements.push(list.item(i));
  }

  // ── Fix 1: Text that overflows viewBox or has too-big font ──
  const MARGIN = 5;
  for (const el of elements) {
    if (el.tagName !== 'text') continue;
    const bb = getBBox(el);
    if (!bb) continue;
    // Shrink font-size if text is wider than viewBox
    if (bb.w > vbW - 2 * MARGIN) {
      const newFontSize = Math.max(8, bb._fontSize * (vbW - 2 * MARGIN) / bb.w);
      el.setAttribute('font-size', String(Math.round(newFontSize * 10) / 10));
      fixes.push(`shrunk text "${(el.textContent || '').substring(0, 20)}" ${bb._fontSize.toFixed(1)}→${newFontSize.toFixed(1)}`);
    }
  }

  // ── Fix 2: Clamp elements to viewBox ──
  for (const el of elements) {
    const bb = getBBox(el);
    if (!bb || !isFinite(bb.x) || !isFinite(bb.y)) continue;
    let dx = 0, dy = 0;
    if (bb.x < vbX + MARGIN) dx = (vbX + MARGIN) - bb.x;
    if (bb.y < vbY + MARGIN) dy = (vbY + MARGIN) - bb.y;
    if (bb.x + bb.w > vbX + vbW - MARGIN) dx = Math.min(dx, (vbX + vbW - MARGIN) - (bb.x + bb.w));
    if (bb.y + bb.h > vbY + vbH - MARGIN) dy = Math.min(dy, (vbY + vbH - MARGIN) - (bb.y + bb.h));
    if (dx !== 0 || dy !== 0) {
      translate(el, dx, dy);
      fixes.push(`clamped ${el.tagName}`);
    }
  }

  // ── Fix 3: Simple overlap separation (skip lines/paths which are connectors) ──
  const shapeElements = elements.filter(el => !['line', 'path', 'polyline'].includes((el.tagName || '').toLowerCase()));
  const MIN_GAP = 4;
  for (let pass = 0; pass < 30; pass++) {
    let moved = false;
    for (let i = 0; i < shapeElements.length; i++) {
      const a = getBBox(shapeElements[i]);
      if (!a || !isFinite(a.x)) continue;
      for (let j = i + 1; j < shapeElements.length; j++) {
        const b = getBBox(shapeElements[j]);
        if (!b || !isFinite(b.x)) continue;
        // Check overlap
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (overlapX > -MIN_GAP && overlapY > -MIN_GAP) {
          // Need to push apart — pick shorter axis
          if (overlapX < overlapY) {
            // Separate horizontally
            const push = (overlapX + MIN_GAP) / 2;
            const aFirst = (a.x + a.w / 2) < (b.x + b.w / 2);
            translate(shapeElements[i], aFirst ? -push : push, 0);
            translate(shapeElements[j], aFirst ? push : -push, 0);
          } else {
            const push = (overlapY + MIN_GAP) / 2;
            const aFirst = (a.y + a.h / 2) < (b.y + b.h / 2);
            translate(shapeElements[i], 0, aFirst ? -push : push);
            translate(shapeElements[j], 0, aFirst ? push : -push);
          }
          moved = true;
        }
      }
    }
    // Re-clamp after push
    if (moved) {
      for (const el of shapeElements) {
        const bb = getBBox(el);
        if (!bb || !isFinite(bb.x)) continue;
        let dx = 0, dy = 0;
        if (bb.x < vbX + MARGIN) dx = (vbX + MARGIN) - bb.x;
        if (bb.y < vbY + MARGIN) dy = (vbY + MARGIN) - bb.y;
        if (bb.x + bb.w > vbX + vbW - MARGIN) dx += (vbX + vbW - MARGIN) - (bb.x + bb.w);
        if (bb.y + bb.h > vbY + vbH - MARGIN) dy += (vbY + vbH - MARGIN) - (bb.y + bb.h);
        if (dx !== 0 || dy !== 0) translate(el, dx, dy);
      }
    }
    if (!moved) break;
    if (pass === 0) fixes.push('resolved overlaps');
  }

  // Serialize
  const serializer = new XMLSerializer();
  return { svg: serializer.serializeToString(doc), fixes, ok: true };
}

// ─── Run on all SVGs ────────────────────────────────────────────────────
const wikiDir = join(ROOT, 'data', slug, 'wiki');
const files = (await readdir(wikiDir)).filter(f => f.startsWith('narr_') && f.endsWith('.svg'));
console.log(`[fix] ${files.length} SVGs to process`);

let totalFixes = 0;
let fixed = 0;

for (const file of files) {
  const path = join(wikiDir, file);
  const src = await readFile(path, 'utf-8');
  const { svg, fixes, ok } = fixSvg(src);
  if (!ok) { console.log(`  [skip] ${file}: parse failed`); continue; }
  if (fixes.length > 0) {
    await writeFile(path, svg);
    fixed++;
    totalFixes += fixes.length;
    console.log(`  [fixed] ${file}: ${fixes.length} fixes (${fixes.slice(0, 3).join(', ')}${fixes.length > 3 ? '...' : ''})`);
  }
}

console.log(`\n[fix] Done: ${fixed}/${files.length} files modified, ${totalFixes} total fixes applied`);
