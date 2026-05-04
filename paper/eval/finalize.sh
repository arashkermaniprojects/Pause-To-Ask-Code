#!/usr/bin/env bash
# Run after judge.mjs has produced raw/judge_results.json.
# Computes objective metrics, emits LaTeX tables, prints final cost.
set -e
cd "$(dirname "$0")/../.."

echo "=== compute_metrics ==="
node paper/eval/compute_metrics.mjs

echo
echo "=== emit_tables ==="
node paper/eval/emit_tables.mjs

echo
echo "=== cost summary ==="
node -e "
const d=require('./paper/eval/raw/cost_ledger.json');
console.log('total USD spent:', d.totalUsd.toFixed(4), 'over', d.calls.length, 'API calls');
const labs={};
const usd={};
for(const c of d.calls){
  const k=(c.label||'').split('/')[0];
  labs[k]=(labs[k]||0)+1;
  usd[k]=(usd[k]||0)+c.costUsd;
}
for(const k of Object.keys(labs)) console.log('  ', k.padEnd(12), labs[k].toString().padStart(4), 'calls   \$' + usd[k].toFixed(4));
"

echo
echo "=== generated table fragments ==="
ls -la paper/eval/tables/
