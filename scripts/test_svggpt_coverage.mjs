/**
 * SVGGPT coverage test — for every "generated" term in a slug's
 * narration_images.json, ask the local Qwen to expand it into a
 * relation-rich sentence, then ask SVGGPT for a diagram. Reports
 * coverage (how many got a real SVGGPT visual) + latency stats.
 *
 * Run:  SVGGPT_ENABLED=1 node scripts/test_svggpt_coverage.mjs <slug> [limit]
 *
 * No OpenAI calls — only local vllm Qwen-14B + SVGGPT.
 */
import { readFile, writeFile, mkdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { renderFor, health } from '../backend/svggpt-client.mjs';
import { chat as localChat } from '../backend/llm.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const slug = process.argv[2];
const limit = process.argv[3] ? Number(process.argv[3]) : null;
if (!slug) { console.error('usage: node scripts/test_svggpt_coverage.mjs <slug> [limit]'); process.exit(2); }
if (process.env.SVGGPT_ENABLED !== '1') { console.error('set SVGGPT_ENABLED=1'); process.exit(3); }
if (!(await health())) { console.error('SVGGPT shim at :8003 is down'); process.exit(4); }

async function expand(term) {
  const { text } = await localChat({
    messages: [{
      role: 'user',
      content: `Write one short sentence (15-25 words) explaining "${term}" in machine learning or algorithms. The sentence MUST use at least one of these verbs to name a concrete relation: uses, requires, causes, is part of, is an example of, reduces to, is similar to. Return only the sentence.`,
    }],
    temperature: 0, maxTokens: 80,
  });
  return text.trim().replace(/^["'`]+|["'`]+$/g, '');
}

const narr = JSON.parse(await readFile(join(ROOT, 'data', slug, 'narration_images.json'), 'utf-8'));
let generated = Object.entries(narr.termImages)
  .filter(([, info]) => info.source === 'generated')
  .map(([term]) => term);
if (limit) generated = generated.slice(0, limit);

const outDir = join(ROOT, 'runs', 'svggpt_coverage', slug);
await mkdir(outDir, { recursive: true });

const times = [];
let hit = 0, miss = 0;
const samples = { hit: [], miss: [] };

for (const term of generated) {
  const t0 = Date.now();
  let sentence = '';
  try { sentence = await expand(term); } catch { /* miss */ }
  const r = sentence ? await renderFor(sentence) : null;
  const dt = Date.now() - t0;
  times.push(dt);
  if (r?.svg) {
    hit++;
    if (samples.hit.length < 5) samples.hit.push({ term, rels: r.ir.edges.map(e => e.relation), sentence });
    const safeName = term.replace(/[^a-z0-9]/gi, '_').slice(0, 40);
    await writeFile(join(outDir, `${safeName}.svg`), r.svg);
  } else {
    miss++;
    if (samples.miss.length < 10) samples.miss.push({ term, sentence });
  }
}

times.sort((a, b) => a - b);
const p = q => times[Math.min(times.length - 1, Math.floor(q * (times.length - 1)))];

console.log(`slug: ${slug}   generated: ${generated.length}`);
console.log(`hits: ${hit}   miss: ${miss}   coverage: ${Math.round((hit / generated.length) * 100)}%`);
console.log(`per-term latency (expand + render): p50=${p(0.5)}ms  p95=${p(0.95)}ms  p99=${p(0.99)}ms`);
console.log(`\nsample hits:`);
for (const s of samples.hit) console.log(`  ${s.term.padEnd(22)}  [${s.rels.join(',')}]  «${s.sentence.slice(0,80)}…»`);
console.log(`\nsample misses:`);
for (const s of samples.miss.slice(0, 5)) console.log(`  ${s.term.padEnd(22)}  «${(s.sentence || '').slice(0, 80)}…»`);
console.log(`\nSVGs: ${outDir}/`);
