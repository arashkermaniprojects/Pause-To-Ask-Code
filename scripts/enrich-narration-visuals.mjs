#!/usr/bin/env node
/**
 * Comprehensive narration visual enrichment with VLM verification:
 * 1. LLM extracts technical terms from subtitles
 * 2. Domain-qualified Wikipedia search (prefix with paper domain)
 * 3. VLM (GPT-4o-mini vision) verifies image is relevant to concept
 * 4. Falls back to LLM-generated SVG diagram if no image passes verification
 *
 * Usage: node scripts/enrich-narration-visuals.mjs <slug>
 */
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import OpenAI from 'openai';
import { chat, parseJsonLoose } from '../backend/llm.mjs';
import { renderFor as svggptRender, svggptEnabled } from '../backend/svggpt-client.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/enrich-narration-visuals.mjs <slug>'); process.exit(2); }

// Load .env
try {
  const envContent = await readFile(join(ROOT, '.env'), 'utf-8');
  for (const line of envContent.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const graph = JSON.parse(await readFile(join(ROOT, 'data', slug, 'graph.json'), 'utf-8'));
const subs = JSON.parse(await readFile(join(ROOT, 'data', slug, 'subtitles.json'), 'utf-8'));
const wikiDir = join(ROOT, 'data', slug, 'wiki');
if (!existsSync(wikiDir)) await mkdir(wikiDir, { recursive: true });

// Infer paper domain from graph title
const paperDomain = (graph.title || '').replace(/\(\d+s?\)/, '').trim() || 'machine learning and reinforcement learning';
console.log(`[enrich] paper domain: "${paperDomain}"`);

// HTTP helper
const _sleep = (ms) => new Promise(r => setTimeout(r, ms));
let _lastReqAt = 0;
function _httpsGetOnce(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      family: 4, headers: { 'User-Agent': '2D-Interactive/0.1', 'Accept': opts.accept || 'application/json' }, timeout: 15000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve(_httpsGetOnce(new URL(res.headers.location, url).toString(), opts)); }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); resolve(opts.asBuffer ? buf : buf.toString('utf-8')); });
      res.on('error', reject);
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}
async function httpsGet(url, opts = {}) {
  const since = Date.now() - _lastReqAt;
  if (since < 300) await _sleep(300 - since);
  _lastReqAt = Date.now();
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await _httpsGetOnce(url, opts); }
    catch (ex) { if (ex.message.includes('429')) { await _sleep(3000 * (attempt + 1)); continue; } throw ex; }
  }
  return null;
}

const ICON_RE = /^File:(Edit-|Noun-|Octicons|Nuvola|Commons|Symbol|Crystal|Question_|Stub|Wiki|Ambox|Folder|OOjs|Clock|Yes_check|X_mark|Padlock|Arrow|Disambig|category|icon|Flag_of|Coat_of)/i;

// Wikipedia search with domain context
async function fetchWikiCandidates(term) {
  // Try 3 query variants: exact term, domain-qualified, canonical
  const queries = [
    term,
    `${term} ${paperDomain.split(' ').slice(-2).join(' ')}`, // e.g. "action reinforcement learning"
    `${term} (machine learning)`,
  ];
  const seenTitles = new Set();
  const candidates = [];

  for (const query of queries) {
    try {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=3&search=${encodeURIComponent(query)}`;
      const searchText = await httpsGet(searchUrl);
      if (!searchText) continue;
      const titles = JSON.parse(searchText)[1] || [];
      for (const title of titles) {
        if (seenTitles.has(title)) continue;
        seenTitles.add(title);
        candidates.push(title);
        if (candidates.length >= 6) break;
      }
    } catch {}
    if (candidates.length >= 6) break;
  }
  return candidates;
}

// Get page thumbnail or first article image URL
async function getPageImageUrl(title) {
  const pageUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages|images|extracts&titles=${encodeURIComponent(title)}&piprop=thumbnail&pithumbsize=800&imlimit=10&exintro=1&explaintext=1`;
  const pageText = await httpsGet(pageUrl);
  if (!pageText) return null;
  const page = Object.values(JSON.parse(pageText)?.query?.pages || {})[0];
  if (!page) return null;

  const extract = (page.extract || '').substring(0, 400);

  if (page.thumbnail?.source) {
    return { url: page.thumbnail.source, title: page.title, extract };
  }

  // Try article images
  if (page.images) {
    for (const img of page.images) {
      if (!img.title || ICON_RE.test(img.title) || /\.svg$/i.test(img.title)) continue;
      const infoUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=imageinfo&titles=${encodeURIComponent(img.title)}&iiprop=url|size|mime&iiurlwidth=800`;
      try {
        const infoText = await httpsGet(infoUrl);
        if (!infoText) continue;
        const ii = Object.values(JSON.parse(infoText)?.query?.pages || {})[0]?.imageinfo?.[0];
        if (!ii?.url || (ii.mime && !/image\/(png|jpe?g|webp|gif)/i.test(ii.mime))) continue;
        if (ii.width && ii.width < 100) continue;
        return { url: ii.thumburl || ii.url, title: page.title, extract };
      } catch { continue; }
    }
  }
  return null;
}

// VLM verification: does this image represent the concept in the paper domain?
async function verifyImage(term, imageUrl, candidateTitle) {
  try {
    const res = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: `Does this image represent "${term}" in the context of "${paperDomain}"?

The Wikipedia article is titled: "${candidateTitle}"

Answer strictly:
- "yes" if the image shows a technical/scientific diagram, illustration, or visualization of the concept in the machine learning / AI / computer science domain
- "no" if the image is unrelated (a musician, movie poster, random photo, person, building, landscape, etc.)
- "no" if it's about the same word but a different meaning (e.g., "action" as a movie genre instead of an RL action)

Return a single word: yes or no.` },
          { type: 'image_url', image_url: { url: imageUrl, detail: 'low' } },
        ],
      }],
      max_tokens: 10,
      temperature: 0,
    });
    const answer = (res.choices[0]?.message?.content || '').trim().toLowerCase();
    return answer.startsWith('y');
  } catch (ex) {
    console.warn(`    VLM failed: ${ex.message}`);
    return false;
  }
}

// Find a verified Wikipedia image
async function findVerifiedImage(term) {
  const candidates = await fetchWikiCandidates(term);
  if (candidates.length === 0) return null;

  for (const title of candidates) {
    const pageImg = await getPageImageUrl(title);
    if (!pageImg) continue;

    console.log(`    checking "${title}" image...`);
    const verified = await verifyImage(term, pageImg.url, title);
    if (verified) {
      console.log(`    ✓ VERIFIED: ${title}`);
      return pageImg;
    } else {
      console.log(`    ✗ rejected: ${title}`);
    }
  }
  return null;
}

// Generate SVG diagram
async function generateSvg(term) {
  // SVGGPT first (local, deterministic, ~25 ms); fall through to
  // LLM-generated raster-style SVG if no triple can be extracted.
  if (svggptEnabled()) {
    try {
      const out = await svggptRender(term);
      if (out?.svg) return out.svg;
    } catch (ex) {
      console.warn(`    svggpt failed: ${ex.message}`);
    }
  }
  try {
    const { text } = await chat({
      messages: [{ role: 'user', content: `Create a simple SVG diagram (400x300) explaining "${term}" in ${paperDomain}.

Requirements:
- Clean shapes: rect, circle, ellipse, line, path
- Colors: #2196F3, #64B5F6, #FF9800, #FFB74D, #666, #999 — white background
- Include a title text at the top
- 3-6 elements maximum, no overlap
- Return ONLY valid SVG code, starting with <svg and ending with </svg>
- Must be well-formed XML` }],
      temperature: 0.3,
      maxTokens: 1500,
    });
    let svg = text.trim();
    if (svg.includes('<svg')) svg = svg.substring(svg.indexOf('<svg'));
    if (svg.includes('</svg>')) svg = svg.substring(0, svg.indexOf('</svg>') + 6);
    if (!svg.startsWith('<svg')) return null;
    // Validate XML
    try { new (await import('xmldom')).DOMParser().parseFromString(svg); } catch {
      // Simple fallback check
      if (!/<svg[^>]*>[\s\S]*<\/svg>/.test(svg)) return null;
    }
    return svg;
  } catch (ex) {
    console.warn(`    SVG gen failed: ${ex.message}`);
    return null;
  }
}

// Identify junk subtitles to skip (author names, affiliations, etc.)
const JUNK_PATTERNS = [
  /^[A-Z][a-z]+ [A-Z][a-z]+ [A-Z][a-z]+ [A-Z][a-z]+/,
  /arXiv:\d/i,
  /^\{.*,/,
  /^[a-z]+,[a-z]+,[a-z]+/,
  /@\s*(deepmind|google|openai)/i,
  /riedmiller|kavukcuoglu|antonoglou|wierstra/i,
  /^(DeepMind|Google Brain|OpenAI|Meta AI|Microsoft Research)/i,
  /^\d+\s*:\s*(Screen\s*shot|Figure|Table)/i,
];
const titleLower = (graph.title || '').toLowerCase().trim();
function isJunk(text) {
  const t = (text || '').trim();
  if (!t || t.length < 25) return true;
  if (titleLower && t.toLowerCase() === titleLower) return true;
  for (const p of JUNK_PATTERNS) if (p.test(t)) return true;
  return false;
}

// Step 1: Extract terms from subtitles
console.log(`\n[enrich] Extracting terms from ${subs.length} subtitles...`);
const BATCH = 5;
const allSubTerms = [];

for (let b = 0; b < subs.length; b += BATCH) {
  const batch = subs.slice(b, b + BATCH);
  // Pre-mark junk subs as empty
  const junkFlags = batch.map(s => isJunk(s.text));
  const realBatch = batch.filter((_, i) => !junkFlags[i]);
  if (realBatch.length === 0) {
    for (let i = 0; i < batch.length; i++) allSubTerms.push([]);
    continue;
  }
  const numbered = batch.map((s, i) => junkFlags[i] ? null : `[${b + i}] "${(s.text || '').substring(0, 180)}"`).filter(Boolean).join('\n');

  let parsed;
  try {
    const { text } = await chat({
      messages: [{ role: 'user', content: `Extract technical/scientific terms from these ML paper narration sentences. Be aggressive — include every named concept, algorithm, architecture, technique, or mathematical object.

Sentences:
${numbered}

Return JSON: {"terms": {"${b}": ["term1", "term2", ...], ...}}

Rules:
- Include specific ML terms: "convolutional neural network", "Boltzmann machine", "LSTM", "Q-learning"
- Use canonical names (not plurals)
- Skip generic words: "method", "approach", "system", "data"
- Max 4 terms per sentence` }],
      temperature: 0.1, maxTokens: 600, json: true,
    });
    parsed = parseJsonLoose(text);
  } catch (ex) {
    console.warn(`  Batch ${b} failed: ${ex.message}`);
    for (let i = 0; i < batch.length; i++) allSubTerms.push([]);
    continue;
  }

  const terms = parsed?.terms || {};
  for (let i = 0; i < batch.length; i++) {
    if (junkFlags[i]) { allSubTerms.push([]); continue; }
    const t = Array.isArray(terms[String(b + i)]) ? terms[String(b + i)].filter(t => typeof t === 'string') : [];
    allSubTerms.push(t);
    if (t.length > 0) console.log(`  Sub ${b + i}: ${t.join(', ')}`);
  }
}

// Step 2: Process each unique term
const uniqueTerms = new Set();
for (const terms of allSubTerms) for (const t of terms) uniqueTerms.add(t.toLowerCase());
console.log(`\n[enrich] ${uniqueTerms.size} unique terms to process`);

const termImages = {};

for (const term of uniqueTerms) {
  const safeName = term.replace(/[^a-z0-9]/g, '_').substring(0, 40);
  const imgFile = `narr_${safeName}.jpg`;
  const svgFile = `narr_${safeName}.svg`;
  const imgPath = join(wikiDir, imgFile);
  const svgPath = join(wikiDir, svgFile);

  if (existsSync(imgPath)) { termImages[term] = { file: imgFile, caption: term, source: 'wikipedia' }; console.log(`  [cache] ${term}`); continue; }
  if (existsSync(svgPath)) { termImages[term] = { file: svgFile, caption: term, source: 'generated' }; console.log(`  [cache-svg] ${term}`); continue; }

  console.log(`  [${term}]`);
  const verified = await findVerifiedImage(term);
  if (verified) {
    try {
      const buf = await httpsGet(verified.url, { asBuffer: true, accept: 'image/*' });
      if (buf && buf.length > 500) {
        await writeFile(imgPath, buf);
        termImages[term] = { file: imgFile, caption: verified.title, source: 'wikipedia' };
        continue;
      }
    } catch (ex) { console.warn(`    download failed: ${ex.message}`); }
  }

  // Generate SVG
  console.log(`    generating SVG...`);
  const svg = await generateSvg(term);
  if (svg) {
    await writeFile(svgPath, svg);
    termImages[term] = { file: svgFile, caption: term, source: 'generated' };
    console.log(`    ✓ generated`);
  } else {
    console.log(`    ✗ no visual`);
  }
}

const output = { termImages, subTerms: allSubTerms };
const outPath = join(ROOT, 'data', slug, 'narration_images.json');
await writeFile(outPath, JSON.stringify(output, null, 2));

const wikiCount = Object.values(termImages).filter(v => v.source === 'wikipedia').length;
const svgCount = Object.values(termImages).filter(v => v.source === 'generated').length;
console.log(`\n[enrich] Done: ${wikiCount} verified Wikipedia + ${svgCount} generated SVGs`);
console.log(`[enrich] → ${outPath}`);
