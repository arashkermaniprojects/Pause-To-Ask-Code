#!/usr/bin/env node
/**
 * Fetch Wikipedia images for graph nodes in a 2D-interactive dataset.
 *
 * Usage:
 *   node scripts/fetch-wiki-images.mjs <slug>
 *
 * Pipeline per node:
 *   1. LLM rewrites node label + neighbor context → 3 Wikipedia search queries
 *   2. Wikipedia opensearch → candidate pages
 *   3. Wikipedia query API → page intro, categories, lead image + article images
 *   4. LLM text inspector verifies candidate matches the node concept (score >= 7)
 *   5. Downloads best image to data/<slug>/wiki/
 *   6. If multiple image candidates, LLM picks the best one
 *
 * Output:
 *   data/<slug>/wiki_assets.json   — { assets: [ { id, node_id, kind, caption, file, wiki_title } ] }
 *   data/<slug>/wiki/              — downloaded PNG/JPG files
 */
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync, createWriteStream } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// ─── HTTP helper (IPv4-forced, rate-limited, retrying) ───
const _sleep = (ms) => new Promise(r => setTimeout(r, ms));
let _lastReqAt = 0;

function _httpsGetOnce(url, { accept = 'application/json', asBuffer = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      family: 4,
      headers: {
        'User-Agent': '2D-Interactive/0.1 (research prototype)',
        'Accept': accept,
      },
      timeout: 15000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(_httpsGetOnce(new URL(res.headers.location, url).toString(), { accept, asBuffer }));
      }
      if (res.statusCode >= 400) {
        res.resume();
        const err = new Error(`HTTP ${res.statusCode}`);
        err.status = res.statusCode;
        err.retryAfter = parseFloat(res.headers['retry-after']) || null;
        return reject(err);
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve(asBuffer ? buf : buf.toString('utf-8'));
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

async function httpsGet(url, opts = {}) {
  const since = Date.now() - _lastReqAt;
  if (since < 200) await _sleep(200 - since);
  _lastReqAt = Date.now();
  let delay = 1000;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await _httpsGetOnce(url, opts);
    } catch (ex) {
      if (ex.status === 429) {
        const rawWait = ex.retryAfter ? ex.retryAfter * 1000 : delay;
        const waitMs = Math.min(rawWait, 15000) + 200;
        console.warn(`  [wiki] 429 rate-limited, waiting ${waitMs}ms (attempt ${attempt + 1})`);
        await _sleep(waitMs);
        delay = Math.min(delay * 2, 15000);
        continue;
      }
      throw ex;
    }
  }
  console.warn(`  [wiki] giving up after 4 retries: ${url}`);
  return null;
}

// ─── LLM helpers ───
async function llmJson(prompt, maxTokens = 220) {
  const { text } = await chat({
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
    maxTokens,
    json: true,
  });
  return parseJsonLoose(text);
}

async function llmText(prompt, maxTokens = 220) {
  const { text } = await chat({
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.2,
    maxTokens,
  });
  return text;
}

// ─── Wikipedia API helpers ───
async function wikipediaOpenSearch(query, limit = 6) {
  const url = `https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=${limit}&search=${encodeURIComponent(query)}`;
  const text = await httpsGet(url);
  if (!text) return [];
  const data = JSON.parse(text);
  return (data[1] || []).map((title, i) => ({ title, description: data[2]?.[i] || '', url: data[3]?.[i] || '' }));
}

const ICON_RE = /^File:(Edit-|Noun-|Octicons|Nuvola|Commons|Symbol|Crystal|Question_|Stub|Wiki|Ambox|Folder|OOjs|Clock|Yes_check|X_mark|Padlock|Arrow|Disambig|Wiktionary|Gnome)/i;

async function resolveImageInfo(fileTitle) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=imageinfo&titles=${encodeURIComponent(fileTitle)}&iiprop=url|size|mime`;
  try {
    const t = await httpsGet(url);
    if (!t) return null;
    const d = JSON.parse(t);
    const p = d?.query?.pages || {};
    const f = Object.values(p)[0];
    const info = f?.imageinfo?.[0];
    if (!info?.url) return null;
    if (info.mime && !/image\/(png|jpe?g|webp|gif)/i.test(info.mime)) return null;
    if (info.width && info.width < 120) return null;
    return { title: fileTitle, url: info.url, width: info.width, height: info.height, mime: info.mime };
  } catch {
    return null;
  }
}

async function wikipediaPageInfo(title) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages|categories|extracts|images&titles=${encodeURIComponent(title)}&exintro=1&explaintext=1&piprop=original&cllimit=10&imlimit=30`;
  const text = await httpsGet(url);
  if (!text) return null;
  const data = JSON.parse(text);
  const pages = data?.query?.pages || {};
  const first = Object.values(pages)[0];
  if (!first || first.missing !== undefined) return null;

  const imageCandidates = [];
  if (first.original?.source) {
    imageCandidates.push({ title: '(lead)', url: first.original.source });
  }
  const imageFiles = (first.images || [])
    .map(im => im.title)
    .filter(t => !ICON_RE.test(t))
    .slice(0, 10);
  for (const fileTitle of imageFiles) {
    if (imageCandidates.length >= 5) break;
    const info = await resolveImageInfo(fileTitle);
    if (!info) continue;
    imageCandidates.push(info);
  }

  return {
    title: first.title,
    extract: (first.extract || '').substring(0, 700),
    categories: (first.categories || []).map(c => c.title).slice(0, 10),
    image_url: imageCandidates[0]?.url || null,
    image_candidates: imageCandidates,
  };
}

// ─── Main pipeline ───
const slug = process.argv[2];
if (!slug) {
  console.error('usage: node scripts/fetch-wiki-images.mjs <slug>');
  process.exit(2);
}

const graphPath = join(ROOT, 'data', slug, 'graph.json');
const graph = JSON.parse(await readFile(graphPath, 'utf-8'));
const nodes = graph.nodes;
const edges = graph.edges;

const nodeById = new Map(nodes.map(n => [n.id, n]));
const edgesByNode = new Map();
for (const e of edges) {
  for (const nid of [e.from, e.to]) {
    if (!edgesByNode.has(nid)) edgesByNode.set(nid, []);
    edgesByNode.get(nid).push(e);
  }
}

// Infer paper domain from graph title and first few node labels
const paperDomain = graph.title
  ? graph.title.replace(/\(\d+s?\)/, '').trim()
  : nodes.slice(0, 5).map(n => n.label).join(', ');

function nodeContext(nid) {
  const related = (edgesByNode.get(nid) || [])
    .slice(0, 6)
    .map(e => {
      const other = e.from === nid ? e.to : e.from;
      return nodeById.get(other)?.label || other;
    });
  return related.length ? related.join(', ') : '(none)';
}

// Step 1: LLM query rewriting
async function rewriteQueries(nid) {
  const n = nodeById.get(nid);
  const label = n?.label || nid;
  const related = nodeContext(nid);
  const parsed = await llmJson(`You are rewriting ONE concept label into Wikipedia article titles that describe the SAME concept.

PAPER DOMAIN: ${paperDomain}

CONCEPT TO REWRITE: "${label}"

Surrounding neighbor concepts (context only — do NOT rewrite these):
${related}

Produce 3 candidate Wikipedia article titles naming the SAME concept as "${label}". Ranked best to worst.

Return COMPACT JSON only:
{"queries":["Best Title","Second Title","Third Title"]}

Rules:
- Each must be a plausible Wikipedia article title (Title Case, spaces, 1-5 words).
- Each must describe the SAME concept, just under its canonical name.
- NEVER use underscores.`);

  let queries = Array.isArray(parsed?.queries) ? parsed.queries.filter(q => typeof q === 'string' && q.trim()) : [];
  queries = queries.map(q => q.replace(/_/g, ' ').trim()).filter(Boolean);

  // Always try cleaned original label as fallback
  const literal = label.replace(/_/g, ' ').replace(/\s+/g, ' ').replace(/s$/i, '').trim();
  if (literal && !queries.some(q => q.toLowerCase() === literal.toLowerCase())) {
    queries.push(literal);
  }
  return queries.length ? queries.slice(0, 4) : [label];
}

// Step 2: Text inspector
async function textInspect(nid, candidate) {
  const label = nodeById.get(nid)?.label || nid;
  const related = nodeContext(nid);
  const parsed = await llmJson(`You are checking if a Wikipedia page represents a concept from a research paper.

PAPER DOMAIN: ${paperDomain}

CONCEPT FROM PAPER: "${label}"
Neighboring concepts: ${related}

WIKIPEDIA CANDIDATE:
  Title: ${candidate.title}
  Summary: ${(candidate.extract || '').substring(0, 500)}
  Categories: ${(candidate.categories || []).join(', ').substring(0, 300)}

Does this Wikipedia article represent the SAME THING as the concept? Accept if:
  (a) exactly the same concept, OR
  (b) the canonical named version in this domain, OR
  (c) a direct parent concept with no more specific page.

Return COMPACT JSON: {"accept":true_or_false,"score":0_to_10,"reason":"short"}`, 200);

  if (!parsed) return { accept: false, score: 0, reason: 'parse_fail' };
  return parsed;
}

// Step 3: Image picker (when multiple candidates)
async function pickBestImage(nodeLabel, wikiTitle, downloadedImages) {
  if (downloadedImages.length <= 1) return 0;
  const filenameList = downloadedImages
    .map((im, i) => `  [${i}] ${(im.title || '').replace(/^File:/, '')}`)
    .join('\n');
  const parsed = await llmJson(`Given a Wikipedia article about "${wikiTitle}" (paper concept: "${nodeLabel}"), pick which ONE image best visually represents the concept.

Images (by filename):
${filenameList}

Return COMPACT JSON: {"index":N,"reason":"short"}

Rules:
- Prefer architecture diagrams, canonical illustrations, schematics, flowcharts.
- Avoid benchmark charts, cost tables, or trivial icons.`, 160);

  if (typeof parsed?.index === 'number' && parsed.index >= 0 && parsed.index < downloadedImages.length) {
    return parsed.index;
  }
  return 0;
}

// ─── Run ───
const wikiDir = join(ROOT, 'data', slug, 'wiki');
if (!existsSync(wikiDir)) await mkdir(wikiDir, { recursive: true });

const assets = [];
let successCount = 0;

console.log(`[wiki] processing ${nodes.length} nodes for "${slug}"`);
console.log(`[wiki] paper domain: ${paperDomain}\n`);

for (const node of nodes) {
  const nid = node.id;
  console.log(`[wiki] === ${nid} (${node.label}) ===`);

  // Rewrite queries
  let queries;
  try {
    queries = await rewriteQueries(nid);
  } catch (ex) {
    console.error(`  rewrite failed: ${ex.message}`);
    continue;
  }
  console.log(`  queries: ${queries.map(q => `"${q}"`).join(', ')}`);

  // Search Wikipedia
  const seenTitles = new Set();
  const candidates = [];
  for (const query of queries) {
    let hits;
    try {
      hits = await wikipediaOpenSearch(query, 6);
    } catch (ex) {
      console.error(`  opensearch("${query}") failed: ${ex.message}`);
      continue;
    }
    for (const hit of hits.slice(0, 4)) {
      if (seenTitles.has(hit.title)) continue;
      seenTitles.add(hit.title);
      const info = await wikipediaPageInfo(hit.title);
      if (!info) continue;
      candidates.push(info);
    }
  }

  if (candidates.length === 0) {
    console.log(`  no candidates found`);
    continue;
  }

  // Text inspect candidates
  let pick = null;
  for (const cand of candidates) {
    if (!cand.image_url) continue;
    let verdict;
    try {
      verdict = await textInspect(nid, cand);
    } catch (ex) {
      console.warn(`  text inspect failed: ${ex.message}`);
      continue;
    }
    console.log(`  inspect "${cand.title}": accept=${verdict.accept} score=${verdict.score}`);
    if (verdict.accept && verdict.score >= 7) {
      pick = { ...cand, text_score: verdict.score };
      break;
    }
  }

  if (!pick) {
    console.log(`  no accepted candidate`);
    continue;
  }

  // Download image candidates
  const downloaded = [];
  for (let ii = 0; ii < (pick.image_candidates || []).length; ii++) {
    const img = pick.image_candidates[ii];
    if (!img?.url) continue;
    const raw = img.url.split('?')[0];
    const ext = raw.split('.').pop()?.toLowerCase() || 'jpg';
    const safeExt = ['jpg', 'jpeg', 'png', 'gif', 'webp'].includes(ext) ? ext : 'jpg';
    if (safeExt === 'svg') continue;
    const localName = `wiki_${nid}_${ii}.${safeExt}`;
    const localPath = join(wikiDir, localName);
    try {
      const buf = await httpsGet(img.url, { asBuffer: true, accept: 'image/*' });
      if (!buf) continue;
      await writeFile(localPath, buf);
      downloaded.push({ ...img, local_name: localName, local_path: localPath });
      console.log(`  downloaded [${ii}] → ${localName}`);
    } catch (ex) {
      console.error(`  download [${ii}] failed: ${ex.message}`);
    }
  }

  if (downloaded.length === 0) {
    console.log(`  no images downloaded`);
    continue;
  }

  // Pick best image
  let chosenIndex = 0;
  try {
    chosenIndex = await pickBestImage(node.label, pick.title, downloaded);
  } catch (ex) {
    console.warn(`  image picker failed: ${ex.message}`);
  }
  const chosen = downloaded[chosenIndex];
  console.log(`  ✓ chosen: ${chosen.local_name}`);

  assets.push({
    id: `wiki_${nid}`,
    node_id: nid,
    kind: 'wiki_image',
    caption: `${pick.title}`,
    file: chosen.local_name,
    wiki_title: pick.title,
  });
  successCount++;
}

// Write output
const outPath = join(ROOT, 'data', slug, 'wiki_assets.json');
await writeFile(outPath, JSON.stringify({ assets }, null, 2));

console.log(`\n[wiki] Done: ${successCount}/${nodes.length} nodes got images`);
console.log(`[wiki] → ${outPath}`);
