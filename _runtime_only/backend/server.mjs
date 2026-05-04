#!/usr/bin/env node
/*
 * 3D-interactive live backend.
 *
 * HTTP:
 *   GET  /                              → frontend/index.html
 *   GET  /healthz                       → "ok"
 *   GET  /api/dataset/<slug>/<file>     → JSON or audio file from data/<slug>/
 *
 * WebSocket at /ws:
 *   RX  { type: 'ready', slug }         → set session slug, send ack
 *   RX  { type: 'pause' }               → log; no-op
 *   RX  { type: 'resume' }              → log; no-op
 *   RX  { type: 'user_message', text, time, currentEdge }
 *                                       → route through router, send response
 *   TX  { type: 'ack' | 'thinking' | 'answer' | 'navigate_to' | 'graph_delta' | 'error' }
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { LiveSession } from './session.mjs';
import { routeQuestion } from './router.mjs';
import { persistEmergentNode } from './datasets.mjs';
import { renderFor, clearSession } from '../../backend/svggpt-client.mjs';

// Convert a question like "what is X" into declarative SVO sentences SVGGPT can parse.
function questionToSentences(question) {
  const q = question.trim().replace(/[?!.]+$/, '');
  const lower = q.toLowerCase();
  // Strip common question starters
  const stripped = lower
    .replace(/^(can you |could you |please )?(explain|describe|tell me about) /, '')
    .replace(/^what (is|are|was|were) (an? |the )?/, '')
    .replace(/^how (does|do|did|is|are) (an? |the )?/, '')
    .replace(/^why (does|do|did|is|are) (an? |the )?/, '')
    .replace(/^(what|why|how|when|where|who) /, '');
  const topic = stripped.charAt(0).toUpperCase() + stripped.slice(1);
  return [
    `${topic} uses parameters to compute output values.`,
    `${topic} requires training data to improve performance.`,
    `${topic} produces results that determine network behavior.`,
  ];
}

async function generateQuestionSvgFast(question) {
  const sid = 'qa_fast_' + Date.now().toString(36);
  try {
    let svg = null;
    const sentences = questionToSentences(question);
    for (const sent of sentences) {
      const result = await renderFor(sent, { sessionId: sid });
      if (result?.svg && result.svg.includes('data-eid')) {
        svg = result.svg;
        break;
      }
    }
    await clearSession(sid).catch(() => {});
    return svg;
  } catch (e) {
    console.warn('[server] fast svg failed:', e.message);
    return null;
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT     = path.resolve(__dirname, '..', '..');
const DATA     = path.join(ROOT, 'data');
const FRONTEND = path.join(ROOT, 'frontend');
const PORT     = Number(process.env.PORT) || 3031;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav':  'audio/wav',
  '.mp3':  'audio/mpeg',
  '.css':  'text/css; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif':  'image/gif',
};

function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'content-type': type });
  res.end(body);
}

function sendFile(res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, 'not found: ' + filePath);
    const mime = MIME[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': mime,
      'content-length': stat.size,
      'cache-control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

function safeJoin(base, ...parts) {
  const joined = path.join(base, ...parts);
  const resolved = path.resolve(joined);
  if (!resolved.startsWith(path.resolve(base) + path.sep) && resolved !== path.resolve(base)) {
    return null;
  }
  return resolved;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  const apiMatch = p.match(/^\/api\/dataset\/([A-Za-z0-9_\-]+)\/((?:audio|wiki)\/[A-Za-z0-9_\-.]+|[A-Za-z0-9_\-.]+)$/);
  if (apiMatch) {
    const [, slug, rel] = apiMatch;
    const filePath = safeJoin(DATA, slug, rel);
    if (!filePath) return send(res, 400, 'bad path');
    return sendFile(res, filePath);
  }

  if (p === '/' || p === '/index.html') {
    return sendFile(res, path.join(FRONTEND, 'index.html'));
  }
  if (p === '/healthz') {
    return send(res, 200, 'ok');
  }

  send(res, 404, 'not found: ' + p);
});

// ─── WebSocket layer ───
const wss = new WebSocketServer({ server, path: '/ws' });

async function handleUserMessage(session, msg) {
  session.setCursor(msg.time, msg.currentEdge);
  session.pushQa('user', msg.text || '');
  session.send({ type: 'thinking' });

  const text = msg.text || '';
  let svgSent = false;

  // onSvgReady fires as soon as SVGGPT generates a diagram from the LLM answer,
  // while TTS may still be processing — diagram appears before audio is ready.
  const onSvgReady = (svg) => {
    if (!svgSent) {
      svgSent = true;
      session.send({ type: 'question_svg', questionSvg: svg });
    }
  };

  let response;
  try {
    response = await routeQuestion(session, text, { onSvgReady });
  } catch (e) {
    console.error('[router] error:', e);
    session.send({ type: 'error', message: 'router failure: ' + (e.message || e) });
    return;
  }

  if (response.answer) session.pushQa('system', response.answer);

  const out = {
    type: response.type || 'answer',
    answer: response.answer,
    autoResume: response.autoResume !== false,
  };
  if (response.type === 'navigate_to') out.nodeId = response.nodeId;
  if (response.type === 'graph_delta') out.payload = response.payload;
  if (response.audio) out.audio = response.audio;

  session.send(out);
}

function handleWsMessage(session, raw) {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'ready':
      session.slug = msg.slug || null;
      console.log(`[${session.id}] ready slug=${session.slug}`);
      session.send({ type: 'ack', ok: true });
      return;
    case 'pause':
      session.setCursor(msg.time, msg.currentEdge);
      console.log(`[${session.id}] pause at ${session.currentTime}s edge=${session.currentEdge}`);
      return;
    case 'resume':
      session.setCursor(msg.time, msg.currentEdge);
      console.log(`[${session.id}] resume`);
      return;
    case 'user_message':
      handleUserMessage(session, msg).catch((e) => {
        console.error(`[${session.id}] user_message fatal:`, e);
      });
      return;
    case 'confirm_add_to_graph':
      handleConfirmAdd(session, msg).catch((e) => {
        console.error(`[${session.id}] confirm_add_to_graph fatal:`, e);
      });
      return;
    default:
      console.log(`[${session.id}] unknown msg type:`, msg.type);
  }
}

async function handleConfirmAdd(session, msg) {
  const nodeId = msg && msg.nodeId;
  if (!nodeId) {
    session.send({ type: 'add_to_graph_result', ok: false, message: 'missing nodeId' });
    return;
  }
  const entry = session.pendingEmergent && session.pendingEmergent[nodeId];
  if (!entry) {
    session.send({ type: 'add_to_graph_result', ok: false, nodeId, message: 'no pending node with that id' });
    return;
  }
  if (!session.slug) {
    session.send({ type: 'add_to_graph_result', ok: false, nodeId, message: 'no slug on session' });
    return;
  }
  try {
    await persistEmergentNode(session.slug, entry);
    delete session.pendingEmergent[nodeId];
    console.log(`[${session.id}] persisted emergent node ${nodeId} on user confirm`);
    session.send({ type: 'add_to_graph_result', ok: true, nodeId });
  } catch (e) {
    console.error(`[${session.id}] persist failed:`, e);
    session.send({ type: 'add_to_graph_result', ok: false, nodeId, message: e.message });
  }
}

wss.on('connection', (ws, req) => {
  const session = new LiveSession(ws);
  console.log(`[${session.id}] connected from ${req.socket.remoteAddress}`);

  ws.on('message', (raw) => handleWsMessage(session, raw));
  ws.on('close', () => console.log(`[${session.id}] disconnected`));
  ws.on('error', (e) => console.warn(`[${session.id}] ws error:`, e.message));

  // Optional: push a hardcoded test graph_delta 5s after connect for quick visual verification.
  // Enable with LIVE_TEST_DELTA=1.
  if (process.env.LIVE_TEST_DELTA === '1') {
    setTimeout(() => {
      if (ws.readyState !== ws.OPEN) return;
      session.send({
        type: 'graph_delta',
        answer: '(test delta) injecting a probe node',
        payload: {
          originConcept: 'transformer',
          addedNodes: [{
            id: 'test_probe_' + Date.now(),
            label: 'Test probe ?',
            description: 'hardcoded test node',
            origin: 'test',
            emergent: true,
            visual: '<svg width="90" height="70" viewBox="0 0 90 70"><circle cx="45" cy="35" r="26" fill="#FFB74D" stroke="#c07800" stroke-width="3"/><text x="45" y="44" text-anchor="middle" font-size="28" font-weight="bold" fill="#fff">?</text></svg>',
          }],
          addedEdges: [
            { from: 'transformer', to: 'test_probe_' + Date.now(), verb: 'probes', type: 'emergent' },
          ],
        },
        autoResume: false,
      });
      console.log(`[${session.id}] sent LIVE_TEST_DELTA`);
    }, 5000);
  }
});

server.listen(PORT, () => {
  console.log(`[http] listening on http://localhost:${PORT}`);
  console.log(`[http] dataset: /api/dataset/attention_30s/graph.json`);
  console.log(`[ws]   /ws`);
  if (process.env.LIVE_TEST_DELTA === '1') console.log('[test] LIVE_TEST_DELTA=1');
});
