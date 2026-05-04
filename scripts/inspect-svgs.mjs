#!/usr/bin/env node
/**
 * Inspect and regenerate low-quality SVG diagrams.
 *
 * For each SVG:
 * 1. Ask GPT-4o (vision) to rate quality 1-10
 * 2. If quality < 7, regenerate using GPT-4o (full, not mini) with a better prompt
 * 3. Re-inspect regenerated version
 *
 * Usage: node scripts/inspect-svgs.mjs <slug>
 */
import { readFile, writeFile, readdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import OpenAI from 'openai';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const slug = process.argv[2];
if (!slug) { console.error('usage: node scripts/inspect-svgs.mjs <slug>'); process.exit(2); }

// Load .env
try {
  const envContent = await readFile(join(ROOT, '.env'), 'utf-8');
  for (const line of envContent.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch {}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const wikiDir = join(ROOT, 'data', slug, 'wiki');
const narrPath = join(ROOT, 'data', slug, 'narration_images.json');
const narr = JSON.parse(await readFile(narrPath, 'utf-8'));

// Build reverse map: filename → term
const fileToTerm = {};
for (const [term, info] of Object.entries(narr.termImages)) {
  fileToTerm[info.file] = term;
}

// List all SVG files
const allFiles = await readdir(wikiDir);
const svgFiles = allFiles.filter(f => f.startsWith('narr_') && f.endsWith('.svg'));
console.log(`[inspect] ${svgFiles.length} SVGs to inspect`);

// Inspect SVG by reading the source code directly (GPT-4o can parse SVG XML)
async function rateSvg(term, svgContent) {
  // Truncate very long SVGs to save tokens
  const svgForReview = svgContent.length > 4000 ? svgContent.substring(0, 4000) + '...' : svgContent;
  try {
    const res = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [{
        role: 'user',
        content: `Rate this SVG diagram as a visual explanation of "${term}" in machine learning/AI.

SVG source code:
\`\`\`svg
${svgForReview}
\`\`\`

Analyze:
- Does the structure clearly illustrate the concept?
- Are the labels readable and relevant?
- Do elements have enough spacing (no obvious overlaps based on x,y,width,height coords)?
- Is there a title, clear labels, and visual hierarchy?
- Is it semantically meaningful or just random shapes?

Return JSON: {"score": 1-10, "issues": ["issue1", "issue2"]}
- 1-4: confusing, broken, or wrong concept
- 5-6: weak — generic shapes without clear meaning
- 7-8: clear and useful — proper diagram with labeled parts
- 9-10: excellent, publication-quality`,
      }],
      max_tokens: 300,
      temperature: 0,
      response_format: { type: 'json_object' },
    });
    const content = res.choices[0]?.message?.content || '{}';
    return JSON.parse(content);
  } catch (ex) {
    console.warn(`    rating failed: ${ex.message}`);
    return { score: 5, issues: ['rating failed'] };
  }
}

// Regenerate SVG using gpt-4o (full) with better prompt
async function regenSvg(term, issues) {
  try {
    const res = await openai.chat.completions.create({
      model: 'gpt-4o',
      messages: [{
        role: 'user',
        content: `Create a clean, professional SVG diagram (viewBox="0 0 400 300") explaining "${term}" in machine learning.

${issues && issues.length ? 'Fix these issues from the previous version: ' + issues.join('; ') : ''}

Requirements:
- Clear title at top center
- 3-6 well-spaced shapes/elements (rect, circle, ellipse, line, path, text)
- No overlapping elements
- Readable labels with adequate spacing
- Colors: #2196F3 (blue), #FF9800 (orange), #4CAF50 (green), #666 (gray), white bg
- Use arrows (line with marker or polygon triangle) to show flow/relationships
- Font size >= 12 for all text
- Return ONLY the SVG markup, starting with <svg and ending with </svg>

The diagram should be EDUCATIONAL and immediately understandable.`,
      }],
      max_tokens: 2000,
      temperature: 0.4,
    });
    let svg = (res.choices[0]?.message?.content || '').trim();
    if (svg.includes('```')) {
      svg = svg.replace(/^```(?:svg|xml)?\s*/i, '').replace(/```\s*$/, '').trim();
    }
    if (svg.includes('<svg')) svg = svg.substring(svg.indexOf('<svg'));
    if (svg.includes('</svg>')) svg = svg.substring(0, svg.indexOf('</svg>') + 6);
    if (!svg.startsWith('<svg')) return null;
    return svg;
  } catch (ex) {
    console.warn(`    regen failed: ${ex.message}`);
    return null;
  }
}

// Stats
let inspected = 0, regenerated = 0, failed = 0;
const lowQuality = [];

for (const file of svgFiles) {
  const term = fileToTerm[file];
  if (!term) continue;
  const filePath = join(wikiDir, file);
  const svgContent = await readFile(filePath, 'utf-8');

  const rating = await rateSvg(term, svgContent);
  inspected++;
  const score = rating.score || 5;
  const issues = rating.issues || [];
  console.log(`  [${score}/10] ${term}${issues.length ? ' — ' + issues.join(', ') : ''}`);

  if (score < 7) {
    lowQuality.push({ term, file, score, issues });
    console.log(`    → regenerating with gpt-4o...`);
    const newSvg = await regenSvg(term, issues);
    if (newSvg) {
      await writeFile(filePath, newSvg);
      // Re-rate
      const rerating = await rateSvg(term, newSvg);
      console.log(`    new score: ${rerating.score}/10`);
      if (rerating.score >= 7) regenerated++;
      else failed++;
    } else {
      failed++;
    }
  }
}

console.log(`\n[inspect] Results:`);
console.log(`  Inspected: ${inspected}`);
console.log(`  Low quality (<7): ${lowQuality.length}`);
console.log(`  Successfully regenerated: ${regenerated}`);
console.log(`  Still low quality: ${failed}`);
