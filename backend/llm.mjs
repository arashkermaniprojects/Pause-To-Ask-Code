/*
 * LLM + embeddings wrapper.
 *
 * Strategy (defaults tuned for zero cost on this host):
 *   - chat()   → local Qwen at http://127.0.0.1:8000/v1 via the OpenAI SDK.
 *                Override with { backend: 'openai', model: 'gpt-...' } to hit the cloud.
 *   - embed()  → OpenAI text-embedding-3-small (no reliable local alternative wired up).
 *                Requires OPENAI_API_KEY in the environment or .env file.
 *
 * Env vars:
 *   OPENAI_API_KEY        — cloud OpenAI key (loaded from .env automatically)
 *   LIVE_LLM_BACKEND=local  (default) or  =openai
 *   LOCAL_VLLM_BASE_URL   — default http://127.0.0.1:8000/v1
 *   LOCAL_VLLM_MODEL      — default Qwen/Qwen2.5-14B-Instruct-AWQ
 *   OPENAI_CHAT_MODEL     — default gpt-4o-mini
 *   OPENAI_EMBED_MODEL    — default text-embedding-3-small
 *
 * The wrapper exposes:
 *   - chat({ messages, model?, temperature?, maxTokens?, json?, backend? })
 *   - embed({ texts, model? })
 *   - isConfigured()  — diagnostic
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenAI from 'openai';

// ─── Dotenv loader (follows symlinks) ───
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.resolve(__dirname, '..', '.env');
try {
  if (fs.existsSync(ENV_PATH)) {
    const content = fs.readFileSync(ENV_PATH, 'utf8');
    for (const raw of content.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (!process.env[k]) process.env[k] = v;
    }
  }
} catch (e) {
  console.warn('[llm] .env load failed:', e.message);
}

const DEFAULT_BACKEND    = (process.env.LIVE_LLM_BACKEND || 'local').toLowerCase();
const LOCAL_BASE_URL     = process.env.LOCAL_VLLM_BASE_URL || 'http://127.0.0.1:8000/v1';
const LOCAL_MODEL        = process.env.LOCAL_VLLM_MODEL || 'Qwen/Qwen2.5-14B-Instruct-AWQ';
const OPENAI_CHAT_MODEL  = process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini';
const OPENAI_EMBED_MODEL = process.env.OPENAI_EMBED_MODEL || 'text-embedding-3-small';

let localClient = null;
let openaiClient = null;
let localReachable = null;   // null = unknown, true/false = probed result

function getLocalClient() {
  if (localClient) return localClient;
  localClient = new OpenAI({ apiKey: 'local-vllm', baseURL: LOCAL_BASE_URL });
  return localClient;
}

async function probeLocal() {
  if (localReachable !== null) return localReachable;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1200);
    const res = await fetch(LOCAL_BASE_URL + '/models', { signal: ctrl.signal });
    clearTimeout(t);
    localReachable = res.ok;
  } catch {
    localReachable = false;
  }
  return localReachable;
}

function getOpenAIClient() {
  if (openaiClient) return openaiClient;
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  openaiClient = new OpenAI({ apiKey: key });
  return openaiClient;
}

export function isConfigured() {
  return {
    localBaseUrl: LOCAL_BASE_URL,
    localModel: LOCAL_MODEL,
    openaiKey: !!process.env.OPENAI_API_KEY,
    defaultBackend: DEFAULT_BACKEND,
  };
}

/**
 * chat({ messages, model?, temperature?, maxTokens?, json?, backend? })
 * Returns { text, usage? } on success, or throws on failure.
 */
export async function chat({
  messages,
  model,
  temperature = 0.2,
  maxTokens = 1024,
  json = false,
  backend,
} = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('chat: messages must be a non-empty array');
  }
  let effectiveBackend = (backend || DEFAULT_BACKEND).toLowerCase();

  // Auto-fallback: if the user asked for local but vLLM is unreachable, silently
  // fall back to OpenAI. Only probe once per process.
  if (effectiveBackend === 'local' && !(await probeLocal())) {
    if (getOpenAIClient()) {
      console.warn('[llm] local vLLM unreachable at', LOCAL_BASE_URL, '— falling back to OpenAI');
      effectiveBackend = 'openai';
    } else {
      throw new Error(`local vLLM unreachable at ${LOCAL_BASE_URL} and OPENAI_API_KEY not set`);
    }
  }

  let client;
  let effectiveModel;
  if (effectiveBackend === 'openai') {
    client = getOpenAIClient();
    if (!client) throw new Error('OPENAI_API_KEY not set');
    effectiveModel = model || OPENAI_CHAT_MODEL;
  } else {
    client = getLocalClient();
    effectiveModel = model || LOCAL_MODEL;
  }

  const params = {
    model: effectiveModel,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  if (json) {
    params.response_format = { type: 'json_object' };
  }

  const res = await client.chat.completions.create(params);
  const text = res?.choices?.[0]?.message?.content ?? '';
  return { text, usage: res?.usage };
}

/**
 * embed({ texts }) → { vectors: Array<number[]>, model }
 * Uses OpenAI text-embedding-3-small. Throws if no OPENAI_API_KEY.
 * Batches automatically up to 96 texts per request.
 */
export async function embed({ texts, model } = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    throw new Error('embed: texts must be a non-empty array');
  }
  const client = getOpenAIClient();
  if (!client) throw new Error('embed: OPENAI_API_KEY not set');
  const effectiveModel = model || OPENAI_EMBED_MODEL;

  const BATCH = 96;
  const vectors = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const res = await client.embeddings.create({
      model: effectiveModel,
      input: batch,
    });
    for (const d of res.data) vectors.push(d.embedding);
  }
  return { vectors, model: effectiveModel };
}

/**
 * Parse JSON from LLM output, tolerating code fences and leading prose.
 */
export function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  let t = text.trim();
  // Strip ```json ... ``` fences
  if (t.startsWith('```')) {
    t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  }
  // Find the first { or [ and the matching closer
  const start = t.search(/[{[]/);
  if (start < 0) return null;
  t = t.slice(start);
  // Try full parse
  try { return JSON.parse(t); } catch {}
  // Greedy shrink from the end
  for (let end = t.length; end > 1; end--) {
    try { return JSON.parse(t.slice(0, end)); } catch {}
  }
  return null;
}
