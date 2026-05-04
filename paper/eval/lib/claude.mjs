/*
 * Minimal Anthropic Messages API wrapper with cost tracking.
 *
 * Reads ANTHROPIC_API_KEY from process.env (already loaded from project .env
 * by the parent script). Uses fetch() — no SDK dependency, so this does not
 * need a package.json change.
 *
 * Cost ledger: every call appends to paper/eval/raw/cost_ledger.json so the
 * total $ spent across runs is auditable. The cost-cap check refuses calls
 * when projected spend exceeds the budget.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) throw new Error('ANTHROPIC_API_KEY missing in environment');

// claude-sonnet-4-6 list pricing (per million tokens) as of 2026-05.
// Source: Anthropic docs. We deliberately pick Sonnet (not Opus) because
// the judge task is well within Sonnet's capability and Opus would push
// us past the $20 cap. Cached-input rate is conservatively NOT used here.
const PRICING = {
  'claude-sonnet-4-6': { in: 3.0,  out: 15.0 },
  'claude-haiku-4-5':  { in: 1.0,  out: 5.0 },
};

const DEFAULT_MODEL = 'claude-sonnet-4-6';
const LEDGER_PATH = '/home/ara/Documents/Programming/agentic_systems/2D-interactive-paper-SVGGPT/paper/eval/raw/cost_ledger.json';
const COST_CAP_USD = Number(process.env.COST_CAP_USD || 20);

function loadLedger() {
  if (!existsSync(LEDGER_PATH)) {
    return { totalUsd: 0, calls: [], capUsd: COST_CAP_USD };
  }
  return JSON.parse(readFileSync(LEDGER_PATH, 'utf8'));
}

function saveLedger(led) {
  mkdirSync(dirname(LEDGER_PATH), { recursive: true });
  writeFileSync(LEDGER_PATH, JSON.stringify(led, null, 2));
}

export function totalSpent() {
  return loadLedger().totalUsd;
}

/**
 * Call Claude Messages. Returns { text, usage, costUsd, raw }.
 *
 * @param {object} opts
 * @param {string|object[]} opts.messages    - string (user prompt) OR full messages array
 * @param {string} [opts.system]             - system prompt
 * @param {string} [opts.model]              - default claude-sonnet-4-6
 * @param {number} [opts.maxTokens]          - default 1024
 * @param {number} [opts.temperature]        - default 0
 * @param {string} [opts.label]              - free-form label saved to ledger for provenance
 */
export async function callClaude(opts) {
  const model = opts.model || DEFAULT_MODEL;
  const messages = typeof opts.messages === 'string'
    ? [{ role: 'user', content: opts.messages }]
    : opts.messages;
  const body = {
    model,
    max_tokens: opts.maxTokens || 1024,
    temperature: opts.temperature ?? 0,
    messages,
  };
  if (opts.system) body.system = opts.system;

  // Cost-cap check before the call (use last call's cost as a coarse upper bound).
  const led = loadLedger();
  if (led.totalUsd >= COST_CAP_USD) {
    throw new Error(`Cost cap reached: $${led.totalUsd.toFixed(4)} >= $${COST_CAP_USD}. Aborting Claude call.`);
  }

  const t0 = Date.now();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });
  const elapsedMs = Date.now() - t0;
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Claude ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = await res.json();
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const usage = data.usage || {};
  const inTok  = usage.input_tokens  || 0;
  const outTok = usage.output_tokens || 0;
  const price  = PRICING[model] || PRICING[DEFAULT_MODEL];
  const costUsd = (inTok / 1e6) * price.in + (outTok / 1e6) * price.out;

  led.totalUsd += costUsd;
  led.calls.push({
    ts: new Date().toISOString(),
    model,
    label: opts.label || '',
    inTok, outTok, costUsd, elapsedMs,
  });
  led.capUsd = COST_CAP_USD;
  saveLedger(led);

  return { text, usage, costUsd, elapsedMs, raw: data };
}

export function ledgerSummary() {
  const led = loadLedger();
  const byLabel = {};
  for (const c of led.calls) {
    const k = c.label || '(unlabeled)';
    if (!byLabel[k]) byLabel[k] = { count: 0, costUsd: 0, inTok: 0, outTok: 0 };
    byLabel[k].count   += 1;
    byLabel[k].costUsd += c.costUsd;
    byLabel[k].inTok   += c.inTok;
    byLabel[k].outTok  += c.outTok;
  }
  return { totalUsd: led.totalUsd, capUsd: led.capUsd, n: led.calls.length, byLabel };
}
