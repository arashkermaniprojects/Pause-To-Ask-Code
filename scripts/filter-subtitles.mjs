#!/usr/bin/env node
/**
 * Filter subtitles to remove non-content text (author names, affiliations,
 * email addresses, journal/arxiv references, figure captions, page headers/footers).
 *
 * Usage:
 *   node scripts/filter-subtitles.mjs <slug>
 *
 * Reads:  data/<slug>/subtitles.json
 * Writes: data/<slug>/subtitles.json (filtered, original backed up to subtitles.json.bak)
 */
import { readFile, writeFile, copyFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { chat, parseJsonLoose } from '../backend/llm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const slug = process.argv[2];
if (!slug) {
  console.error('usage: node scripts/filter-subtitles.mjs <slug>');
  process.exit(2);
}

const subsPath = join(ROOT, 'data', slug, 'subtitles.json');
const subs = JSON.parse(await readFile(subsPath, 'utf-8'));

// Back up original
await copyFile(subsPath, subsPath + '.bak');
console.log(`[filter] backed up to subtitles.json.bak`);

// ── Quick regex pre-filter for obvious junk ──
const JUNK_PATTERNS = [
  /^arXiv:\d/i,                          // arxiv ID
  /^\{.*@.*\}$/,                         // email block like {vlad,koray}@deepmind
  /@\s*(deepmind|google|openai|meta|microsoft|facebook)/i, // email domains
  /^(Figure|Table|Fig\.)\s*\d+\s*[:.]/i, // figure/table captions
  /^\d+\s*:\s*Screen\s*shots?\s/i,       // "1: Screen shots from..."
  /^(Proceedings|Published|Accepted|Submitted|arXiv|NIPS|NeurIPS|ICML|ICLR|AAAI|IJCAI|Journal|Conference)/i,
];

function isObviousJunk(text) {
  if (!text || text.trim().length < 3) return true;
  for (const pat of JUNK_PATTERNS) {
    if (pat.test(text.trim())) return true;
  }
  return false;
}

// ── LLM batch inspector for borderline cases ──
// Process in batches of 15
const BATCH_SIZE = 15;
const filtered = [];
let removedCount = 0;

// First pass: regex filter
const candidates = [];
for (let i = 0; i < subs.length; i++) {
  if (isObviousJunk(subs[i].text)) {
    console.log(`  [regex] REMOVE [${i}]: ${subs[i].text?.substring(0, 80)}`);
    removedCount++;
  } else {
    candidates.push({ idx: i, sub: subs[i] });
  }
}

// Second pass: LLM inspector on remaining candidates in batches
const kept = [];
for (let b = 0; b < candidates.length; b += BATCH_SIZE) {
  const batch = candidates.slice(b, b + BATCH_SIZE);
  const numbered = batch.map((c, i) => `[${i}] "${c.sub.text?.substring(0, 150)}"`).join('\n');

  let parsed;
  try {
    const { text } = await chat({
      messages: [{
        role: 'user',
        content: `You are filtering subtitles from a narrated academic paper presentation. Remove lines that are NOT actual content from the paper. Remove:
- Author names, affiliations, institutions
- Email addresses or contact info
- Journal names, conference names, arxiv references
- Figure/table captions that just describe an image (like "Screen shots from five Atari games")
- Page numbers, headers, footers
- Fragments that are clearly OCR artifacts or broken text

KEEP lines that contain actual scientific content, explanations, methodology, results, or arguments from the paper.

Here are the subtitle lines:
${numbered}

Return COMPACT JSON: {"remove":[list of indices to remove],"reasons":{"index":"short reason"}}
If ALL lines should be kept, return {"remove":[],"reasons":{}}`,
      }],
      temperature: 0.1,
      maxTokens: 500,
      json: true,
    });
    parsed = parseJsonLoose(text);
  } catch (ex) {
    console.warn(`  [llm] batch ${b} failed: ${ex.message}, keeping all`);
    for (const c of batch) kept.push(c.sub);
    continue;
  }

  const removeSet = new Set(Array.isArray(parsed?.remove) ? parsed.remove : []);
  const reasons = parsed?.reasons || {};

  for (let i = 0; i < batch.length; i++) {
    if (removeSet.has(i)) {
      console.log(`  [llm] REMOVE [${batch[i].idx}]: ${batch[i].sub.text?.substring(0, 80)} — ${reasons[String(i)] || ''}`);
      removedCount++;
    } else {
      kept.push(batch[i].sub);
    }
  }
}

// Write filtered subtitles
await writeFile(subsPath, JSON.stringify(kept, null, 2));
console.log(`\n[filter] Done: removed ${removedCount}/${subs.length}, kept ${kept.length}`);
console.log(`[filter] → ${subsPath}`);
