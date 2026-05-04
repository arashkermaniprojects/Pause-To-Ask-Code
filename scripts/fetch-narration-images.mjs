#!/usr/bin/env node
/**
 * Extract key technical terms from narration subtitles and fetch Wikipedia
 * images for them. This enriches the bottom panel with contextual images
 * matching what the narrator is actually saying.
 *
 * Usage: node scripts/fetch-narration-images.mjs <slug>
 *
 * Output:
 *   data/<slug>/narration_images.json — { termImages: { "term": { file, caption, wiki_title } }, subTerms: [[terms for sub 0], [terms for sub 1], ...] }
 *   data/<slug>/wiki/narr_<term>.jpg  — downloaded images
 */
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import https from 'https';
import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/fetch-narration-images.mjs <slug>'); process.exit(2); }

const subs = JSON.parse(await readFile(join(ROOT, 'data', slug, 'subtitles.json'), 'utf-8'));
const wikiDir = join(ROOT, 'data', slug, 'wiki');
if (!existsSync(wikiDir)) await mkdir(wikiDir, { recursive: true });

// HTTP helper
const _sleep = (ms) => new Promise(r => setTimeout(r, ms));
let _lastReqAt = 0;
function _httpsGetOnce(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      family: 4,
      headers: { 'User-Agent': '2D-Interactive/0.1', 'Accept': opts.accept || 'application/json' },
      timeout: 15000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(_httpsGetOnce(new URL(res.headers.location, url).toString(), opts));
      }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); resolve(opts.asBuffer ? buf : buf.toString('utf-8')); });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}
async function httpsGet(url, opts = {}) {
  const since = Date.now() - _lastReqAt;
  if (since < 300) await _sleep(300 - since);
  _lastReqAt = Date.now();
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await _httpsGetOnce(url, opts); }
    catch (ex) { if (ex.message.includes('429')) { await _sleep(2000 * (attempt + 1)); continue; } throw ex; }
  }
  return null;
}

// Step 1: Extract technical terms from subtitles using LLM
console.log('[narr] Extracting technical terms from', subs.length, 'subtitles...');

const BATCH = 8;
const allSubTerms = [];

for (let b = 0; b < subs.length; b += BATCH) {
  const batch = subs.slice(b, b + BATCH);
  const numbered = batch.map((s, i) => `[${b + i}] "${(s.text || '').substring(0, 150)}"`).join('\n');

  let parsed;
  try {
    const { text } = await chat({
      messages: [{ role: 'user', content: `Extract key TECHNICAL/SCIENTIFIC terms from these narration sentences that would benefit from a Wikipedia illustration. Only include terms that have a clear visual representation (diagrams, architectures, formulas, etc.) — NOT generic words.

Sentences:
${numbered}

Return JSON: {"terms": {"${b}": ["term1", "term2"], "${b+1}": ["term1"], ...}}

Rules:
- Only include specific technical concepts (e.g., "convolutional neural network", "Q-learning", "Markov decision process", "Bellman equation", "experience replay")
- Skip generic phrases like "deep learning model", "training data", "neural network" (too vague)
- Each term should be a Wikipedia-searchable concept
- Maximum 2 terms per sentence
- If a sentence has no visualizable technical terms, use an empty array` }],
      temperature: 0.1,
      maxTokens: 500,
      json: true,
    });
    parsed = parseJsonLoose(text);
  } catch (ex) {
    console.warn(`  Batch ${b} failed: ${ex.message}`);
    for (let i = 0; i < batch.length; i++) allSubTerms.push([]);
    continue;
  }

  const terms = parsed?.terms || {};
  for (let i = 0; i < batch.length; i++) {
    const idx = String(b + i);
    const t = Array.isArray(terms[idx]) ? terms[idx].filter(t => typeof t === 'string') : [];
    allSubTerms.push(t);
    if (t.length > 0) console.log(`  Sub ${b + i}: ${t.join(', ')}`);
  }
}

// Step 2: Deduplicate terms and fetch Wikipedia images
const uniqueTerms = new Set();
for (const terms of allSubTerms) {
  for (const t of terms) uniqueTerms.add(t.toLowerCase());
}
console.log(`\n[narr] ${uniqueTerms.size} unique terms to fetch images for`);

const termImages = {};

for (const term of uniqueTerms) {
  const safeName = term.replace(/[^a-z0-9]/g, '_').substring(0, 40);
  const localFile = `narr_${safeName}.jpg`;
  const localPath = join(wikiDir, localFile);

  // Skip if already downloaded
  if (existsSync(localPath)) {
    console.log(`  [cache] ${term} → ${localFile}`);
    termImages[term] = { file: localFile, caption: term, wiki_title: term };
    continue;
  }

  // Search Wikipedia
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=3&search=${encodeURIComponent(term)}`;
    const searchText = await httpsGet(searchUrl);
    if (!searchText) continue;
    const searchData = JSON.parse(searchText);
    const titles = searchData[1] || [];
    if (titles.length === 0) { console.log(`  [skip] ${term}: no Wikipedia results`); continue; }

    // Get page image — try lead image thumbnail, then search article images
    const pageUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&prop=pageimages|images&titles=${encodeURIComponent(titles[0])}&piprop=thumbnail|original&pithumbsize=800&imlimit=15`;
    const pageText = await httpsGet(pageUrl);
    if (!pageText) continue;
    const pageData = JSON.parse(pageText);
    const pages = pageData?.query?.pages || {};
    const page = Object.values(pages)[0];

    let imgUrl = null;
    // Try lead image thumbnail first
    if (page?.thumbnail?.source) {
      imgUrl = page.thumbnail.source;
    } else if (page?.original?.source && !/\.svg$/i.test(page.original.source)) {
      imgUrl = page.original.source;
    }
    // If no lead image, search article images for a suitable PNG/JPG
    if (!imgUrl && page?.images) {
      const ICON_RE = /^File:(Edit-|Noun-|Octicons|Nuvola|Commons|Symbol|Crystal|Question_|Stub|Wiki|Ambox|Folder|OOjs|Clock|Yes_check|X_mark|Padlock|Arrow|Disambig|category|icon)/i;
      for (const img of page.images) {
        if (!img.title) continue;
        if (ICON_RE.test(img.title)) continue;
        if (/\.svg$/i.test(img.title)) continue;
        // Resolve image URL
        const infoUrl = 'https://en.wikipedia.org/w/api.php?action=query&format=json&prop=imageinfo&titles=' + encodeURIComponent(img.title) + '&iiprop=url|size|mime&iiurlwidth=800';
        try {
          const infoText = await httpsGet(infoUrl);
          if (!infoText) continue;
          const infoData = JSON.parse(infoText);
          const infoPages = infoData?.query?.pages || {};
          const infoPage = Object.values(infoPages)[0];
          const ii = infoPage?.imageinfo?.[0];
          if (!ii?.url) continue;
          if (ii.mime && !/image\/(png|jpe?g|webp|gif)/i.test(ii.mime)) continue;
          if (ii.width && ii.width < 100) continue;
          // Use thumburl if available (rasterized), else original
          imgUrl = ii.thumburl || ii.url;
          console.log(`    found article image: ${img.title}`);
          break;
        } catch { continue; }
      }
    }

    if (!imgUrl) { console.log(`  [skip] ${term}: no usable image`); continue; }

    // Download
    const buf = await httpsGet(imgUrl, { asBuffer: true, accept: 'image/*' });
    if (!buf) continue;
    await writeFile(localPath, buf);
    termImages[term] = { file: localFile, caption: titles[0], wiki_title: titles[0] };
    console.log(`  [ok] ${term} → ${localFile} (${titles[0]})`);
  } catch (ex) {
    console.warn(`  [err] ${term}: ${ex.message}`);
  }
}

// Step 3: Write output
const output = {
  termImages,
  subTerms: allSubTerms,
};
const outPath = join(ROOT, 'data', slug, 'narration_images.json');
await writeFile(outPath, JSON.stringify(output, null, 2));
console.log(`\n[narr] Done: ${Object.keys(termImages).length} term images, ${allSubTerms.filter(t => t.length > 0).length} subtitles with terms`);
console.log(`[narr] → ${outPath}`);
