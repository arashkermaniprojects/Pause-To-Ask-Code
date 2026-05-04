#!/usr/bin/env node
/*
 * Extract a TextVis 3D *_watcher.html artifact into:
 *   - data/<slug>/graph.json      (nodes, edges, clusters, hierarchy, episodes, duration, title, audioClips)
 *   - data/<slug>/commands.json   (time-ordered command stream)
 *   - data/<slug>/subtitles.json  (graphSubs)
 *   - data/<slug>/refs.json       (refFormulas, refFigures)
 *   - data/<slug>/audio/ea-N.wav  (decoded base64 audio clips)
 *   - frontend/index.html         (original HTML with data lines stripped + async boot + live Q&A layer)
 *
 * The extractor is the source of truth for the frontend. Re-running it regenerates
 * frontend/index.html from the upstream watcher HTML plus the inline injections below.
 * If you hand-edit frontend/index.html, those edits will be overwritten on the next run.
 *
 * Usage: node scripts/extract-watcher.mjs <input-html> <slug> [title]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const INPUT = process.argv[2];
const SLUG  = process.argv[3];
const TITLE = process.argv[4] || SLUG;

if (!INPUT || !SLUG) {
  console.error('Usage: node scripts/extract-watcher.mjs <input-html> <slug> [title]');
  process.exit(1);
}

const OUT_DATA     = path.join(ROOT, 'data', SLUG);
const OUT_AUDIO    = path.join(OUT_DATA, 'audio');
const OUT_FRONTEND = path.join(ROOT, 'frontend', 'index.html');

fs.mkdirSync(OUT_AUDIO, { recursive: true });
fs.mkdirSync(path.dirname(OUT_FRONTEND), { recursive: true });

console.log(`[extract] reading ${INPUT}`);
const raw = fs.readFileSync(INPUT, 'utf8');
const lines = raw.split('\n');
console.log(`[extract] ${lines.length} lines, ${(raw.length / 1e6).toFixed(1)} MB`);

const DATA_VARS = new Set([
  'graphNodes', 'graphEdges', 'clusters', 'precomputedHierarchy',
  'sceneEpisodes', 'graphSubs', 'refFormulas', 'refFigures',
  'commands', 'duration',
]);

const extracted = {};
const audioClips = [];
let outLines = [];

for (const line of lines) {
  // ─── Audio clip line: <audio id="ea-N" preload="auto"><source src="data:audio/wav;base64,..."></audio> ───
  if (line.startsWith('<audio id="ea-')) {
    const idMatch  = line.match(/id="(ea-\d+)"/);
    const srcMatch = line.match(/src="data:audio\/wav;base64,([A-Za-z0-9+/=]+)"/);
    if (idMatch && srcMatch) {
      const id = idMatch[1];
      const buf = Buffer.from(srcMatch[1], 'base64');
      fs.writeFileSync(path.join(OUT_AUDIO, `${id}.wav`), buf);
      audioClips.push(id);
      outLines.push(`<audio id="${id}" preload="auto"></audio>`);
      continue;
    }
  }

  // ─── var <dataName> = <JSON>; ───
  if (line.startsWith('var ')) {
    const m = line.match(/^var\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+);\s*$/);
    if (m && DATA_VARS.has(m[1])) {
      const name = m[1];
      const expr = m[2];
      try {
        extracted[name] = JSON.parse(expr);
      } catch {
        try {
          extracted[name] = Function(`"use strict"; return (${expr});`)();
        } catch (e) {
          console.error(`[extract] could not parse var ${name}:`, e.message);
          outLines.push(line);
          continue;
        }
      }
      outLines.push(`var ${name};`);
      continue;
    }
  }

  outLines.push(line);
}

// ─── Emit data files ───
const graph = {
  title: TITLE,
  nodes: extracted.graphNodes || [],
  edges: extracted.graphEdges || [],
  clusters: extracted.clusters || [],
  precomputedHierarchy: extracted.precomputedHierarchy || [],
  sceneEpisodes: extracted.sceneEpisodes || [],
  duration: extracted.duration || 0,
  audioClips,
};
fs.writeFileSync(path.join(OUT_DATA, 'graph.json'), JSON.stringify(graph));
fs.writeFileSync(path.join(OUT_DATA, 'commands.json'), JSON.stringify(extracted.commands || []));
fs.writeFileSync(path.join(OUT_DATA, 'subtitles.json'), JSON.stringify(extracted.graphSubs || []));
fs.writeFileSync(path.join(OUT_DATA, 'refs.json'), JSON.stringify({
  formulas: extracted.refFormulas || [],
  figures: extracted.refFigures || {},
}));

console.log(`[extract] nodes=${graph.nodes.length} edges=${graph.edges.length} audio=${audioClips.length} commands=${(extracted.commands || []).length}`);
console.log(`[extract] duration=${graph.duration}s`);

// ─── Inject CSS for Q&A panel right before </style> ───
const QA_CSS = `
/* ─── Live Q&A panel (injected by 3D-interactive) ─── */
#qa-toggle{position:fixed;right:20px;top:20px;z-index:401;padding:9px 16px;
  border:1px solid #1a6ea0;border-radius:22px;background:rgba(255,255,255,0.96);
  color:#1a6ea0;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;
  box-shadow:0 4px 14px rgba(0,0,0,0.12)}
#qa-toggle:hover{background:#e0e0d8}
#qa-toggle.hidden{display:none}
#qa-panel{position:fixed;right:20px;top:20px;width:380px;max-height:70vh;
  background:rgba(255,255,255,0.97);border:1px solid rgba(20,100,160,0.35);
  border-radius:12px;padding:14px;z-index:400;box-shadow:0 12px 40px rgba(0,0,0,0.18);
  display:flex;flex-direction:column;gap:10px;transform:translateX(420px);opacity:0;
  transition:transform 0.35s ease,opacity 0.35s ease;font-family:inherit}
#qa-panel.open{transform:translateX(0);opacity:1}
#qa-panel h4{font-size:13px;color:#1a6ea0;font-weight:800;display:flex;
  justify-content:space-between;align-items:center}
#qa-panel h4 .qa-close{color:#666;background:none;border:0;cursor:pointer;
  font-size:18px;padding:0 4px;line-height:1}
#qa-messages{flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:8px;
  max-height:50vh;padding-right:4px;min-height:60px}
.qa-msg{padding:8px 12px;border-radius:10px;font-size:13px;line-height:1.45;
  word-wrap:break-word}
.qa-msg.user{background:rgba(20,100,160,0.12);color:#0f3e5e;align-self:flex-end;max-width:88%}
.qa-msg.system{background:rgba(255,183,77,0.2);color:#5a2e00;align-self:flex-start;max-width:92%}
.qa-msg.thinking{color:#888;font-style:italic;background:rgba(200,200,200,0.15)}
.qa-msg.nav{background:rgba(120,180,120,0.18);color:#2e5f2e;font-weight:600}
.qa-msg.delta{background:rgba(239,108,0,0.15);color:#8a3a00;font-weight:600}
#qa-form{display:flex;gap:6px;margin-top:4px}
#qa-input{flex:1;padding:9px 11px;border:1px solid #bbb;border-radius:8px;
  font-size:13px;outline:none;font-family:inherit;background:#fff;color:#222}
#qa-input:focus{border-color:#1a6ea0;box-shadow:0 0 0 2px rgba(26,110,160,0.12)}
#qa-send{padding:9px 16px;border:0;background:#1a6ea0;color:#fff;border-radius:8px;
  cursor:pointer;font-weight:700;font-family:inherit;font-size:13px}
#qa-send:hover{background:#0f5a87}
#qa-send:disabled{opacity:0.55;cursor:not-allowed}
/* ─── Emergent (session-inserted) nodes ─── */
.gnode.emergent .gnode-label{color:#ef6c00;background:rgba(255,243,224,0.96);
  border:1px solid rgba(255,152,0,0.55);font-weight:800}
.gnode.emergent.active .gnode-label{color:#d84315;border-color:rgba(216,67,21,0.75)}
@keyframes emergentPulse{0%,100%{filter:drop-shadow(0 0 0 transparent)}
  50%{filter:drop-shadow(0 0 16px rgba(255,152,0,0.6))}}
.gnode.emergent.active{animation:emergentPulse 2s ease-in-out infinite}
`;

// ─── Inject HTML for the Q&A panel right before </body> ───
const QA_HTML = `
<button id="qa-toggle" onclick="window.openQaPanel && window.openQaPanel()">Ask a question</button>
<div id="qa-panel">
  <h4>Ask about the lecture <button class="qa-close" type="button" onclick="window.closeQaPanel && window.closeQaPanel()">×</button></h4>
  <div id="qa-messages"></div>
  <form id="qa-form" onsubmit="return window.submitQuestion && window.submitQuestion(event)">
    <input id="qa-input" type="text" placeholder="e.g. Why scale by √d_k?" autocomplete="off">
    <button id="qa-send" type="submit">Ask</button>
  </form>
</div>
`;

// ─── Inject helper JS + boot() at the init site ───
const HELPER_AND_BOOT = `
// ═════════════════════════════════════════════════════════════
// Live interactive layer (injected by 3D-interactive/scripts/extract-watcher.mjs)
// ═════════════════════════════════════════════════════════════

// ─── Q&A state ───
var qaMessages, qaInput, qaSend, qaPanel, qaToggleBtn;
var qaPending = false;
var qaResumeAfterAnswer = false;

window.openQaPanel = function() {
  if (!qaPanel) return;
  qaPanel.classList.add('open');
  if (qaToggleBtn) qaToggleBtn.classList.add('hidden');
  if (qaInput) qaInput.focus();
};
window.closeQaPanel = function() {
  if (!qaPanel) return;
  qaPanel.classList.remove('open');
  if (qaToggleBtn) qaToggleBtn.classList.remove('hidden');
};

function qaAppend(role, text, extraClass) {
  if (!qaMessages) return null;
  var div = document.createElement('div');
  div.className = 'qa-msg ' + role + (extraClass ? ' ' + extraClass : '');
  div.textContent = text;
  qaMessages.appendChild(div);
  qaMessages.scrollTop = qaMessages.scrollHeight;
  return div;
}
function qaClearThinking() {
  if (!qaMessages) return;
  var thinking = qaMessages.querySelectorAll('.qa-msg.thinking');
  for (var i = 0; i < thinking.length; i++) thinking[i].remove();
}
function qaCurrentPlaybackTime() {
  if (typeof audio !== 'undefined' && audio && !audio.paused) return audio.currentTime;
  if (typeof curEdgeAudio !== 'undefined' && curEdgeAudio && !curEdgeAudio.paused) return curEdgeAudio.currentTime;
  return 0;
}

window.submitQuestion = function(ev) {
  if (ev) ev.preventDefault();
  if (qaPending) return false;
  var text = qaInput ? qaInput.value.trim() : '';
  if (!text) return false;
  if (playing) {
    qaResumeAfterAnswer = true;
    togglePlay();
  }
  qaAppend('user', text);
  qaAppend('system', '…thinking', 'thinking');
  qaInput.value = '';
  qaPending = true;
  if (qaSend) qaSend.disabled = true;
  var payload = {
    type: 'user_message',
    text: text,
    currentEdge: (typeof currentEdgeIdx !== 'undefined') ? currentEdgeIdx : -1,
    time: qaCurrentPlaybackTime(),
  };
  if (window._liveWs && window._liveWs.readyState === 1) {
    window._liveWs.send(JSON.stringify(payload));
  } else {
    onAnswerArrived({ type: 'answer', answer: '(offline) no backend connection' });
  }
  return false;
};

// Shared audio element for answer narration. Created once, reused across questions.
var _qaAudio = null;
function ensureQaAudioEl() {
  if (_qaAudio) return _qaAudio;
  _qaAudio = document.createElement('audio');
  _qaAudio.id = 'qa-audio';
  _qaAudio.preload = 'auto';
  document.body.appendChild(_qaAudio);
  return _qaAudio;
}

function base64ToBlobUrl(base64, mime) {
  try {
    var bin = atob(base64);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    var blob = new Blob([bytes], { type: mime || 'audio/mpeg' });
    return URL.createObjectURL(blob);
  } catch (e) {
    console.error('[qa] bad base64:', e);
    return null;
  }
}

function playAnswerAudioAndMaybeResume(audioPayload, autoResume) {
  if (!audioPayload || !audioPayload.base64) {
    if (autoResume && qaResumeAfterAnswer) {
      setTimeout(function() {
        qaResumeAfterAnswer = false;
        if (!playing) togglePlay();
      }, 2500);
    }
    return;
  }
  var el = ensureQaAudioEl();
  var url = base64ToBlobUrl(audioPayload.base64, audioPayload.mime);
  if (!url) return;
  if (el._lastBlobUrl) {
    try { URL.revokeObjectURL(el._lastBlobUrl); } catch (e) {}
  }
  el._lastBlobUrl = url;
  el.src = url;
  var onEnded = function() {
    el.removeEventListener('ended', onEnded);
    if (autoResume && qaResumeAfterAnswer) {
      qaResumeAfterAnswer = false;
      setTimeout(function() {
        if (!playing) togglePlay();
      }, 500);
    }
  };
  el.addEventListener('ended', onEnded);
  el.play().catch(function(err) {
    console.warn('[qa] audio play failed:', err);
    onEnded();
  });
}

function onAnswerArrived(msg) {
  qaClearThinking();
  qaPending = false;
  if (qaSend) qaSend.disabled = false;

  if (msg.answer) qaAppend('system', msg.answer);

  if (msg.route === 'navigate_to' && msg.nodeId && idToNode[msg.nodeId]) {
    var target = idToNode[msg.nodeId];
    qaAppend('system', '↪ Going to: ' + (target.label || msg.nodeId), 'nav');
    setCameraTarget(target.x, target.y, 520);
    if (nodeElements[msg.nodeId]) {
      nodeElements[msg.nodeId].className = 'gnode active';
      if (nodeCss2dObjects[msg.nodeId]) nodeCss2dObjects[msg.nodeId].visible = true;
    }
    seenNodes[msg.nodeId] = true;
  }

  if (msg.route === 'graph_delta' && msg.payload) {
    qaAppend('system', '✦ New concept added to the graph', 'delta');
    handleGraphDelta(msg.payload);
  }

  playAnswerAudioAndMaybeResume(msg.audio, msg.autoResume === true);
}

// ─── Dynamic node insertion: spawn new node(s) in the live scene ───
function showEmergentFigure(figIdx) {
  if (figIdx == null) return;
  var panel = document.getElementById('ref-panel');
  if (!panel) return;
  var src = refFigures && refFigures[String(figIdx)];
  if (!src) return;
  panel.innerHTML = '';
  var figDiv = document.createElement('div');
  figDiv.className = 'ref-figure';
  var img = document.createElement('img');
  img.src = src;
  img.alt = 'Figure ' + (figIdx + 1);
  figDiv.appendChild(img);
  var label = document.createElement('div');
  label.className = 'ref-fig-label';
  label.textContent = 'Figure ' + (figIdx + 1) + ' (from the paper)';
  figDiv.appendChild(label);
  panel.appendChild(figDiv);
  panel.className = 'visible';
}

function showEmergentFormulaInPanel(name, latex) {
  var panel = document.getElementById('ref-panel');
  if (!panel) return;
  panel.innerHTML = '';
  var div = document.createElement('div');
  div.className = 'ref-formula';
  var nameSpan = document.createElement('div');
  nameSpan.className = 'ref-formula-name';
  nameSpan.textContent = (name || 'Formula') + ' (from the paper)';
  div.appendChild(nameSpan);
  var mathDiv = document.createElement('div');
  try { katex.render(latex, mathDiv, { displayMode: true, throwOnError: false }); }
  catch (e) { mathDiv.textContent = latex; }
  div.appendChild(mathDiv);
  panel.appendChild(div);
  panel.className = 'visible';
}

function postProcessEmergentVisual(root) {
  if (!root) return;
  var formulaNodes = root.querySelectorAll ? root.querySelectorAll('.emergent-formula[data-latex]') : [];
  for (var fi = 0; fi < formulaNodes.length; fi++) {
    var el = formulaNodes[fi];
    var tex = el.getAttribute('data-latex') || '';
    try { katex.render(tex, el, { displayMode: false, throwOnError: false }); }
    catch (e) { el.textContent = tex; }
    el.classList.add('rendered');
  }
  var figSlots = root.querySelectorAll ? root.querySelectorAll('.emergent-fig-slot[data-fig]') : [];
  for (var gi = 0; gi < figSlots.length; gi++) {
    var slot = figSlots[gi];
    var idx = slot.getAttribute('data-fig');
    var src = refFigures && refFigures[String(idx)];
    if (!src) continue;
    slot.innerHTML = '';
    var im = document.createElement('img');
    im.src = src;
    im.alt = 'Figure ' + (Number(idx) + 1);
    im.style.maxWidth = '100%';
    im.style.maxHeight = '100%';
    slot.appendChild(im);
  }
}

function handleGraphDelta(payload) {
  if (!payload) return;
  var addedNodes = payload.addedNodes || [];
  var addedEdges = payload.addedEdges || [];
  var originConcept = payload.originConcept;
  if (payload.formula) showEmergentFormulaInPanel(payload.formula.name, payload.formula.latex);
  else if (payload.figureIdx != null) showEmergentFigure(payload.figureIdx);

  // Snapshot for camera target later
  var firstInserted = null;

  for (var ni = 0; ni < addedNodes.length; ni++) {
    var nn = addedNodes[ni];
    if (idToNode[nn.id]) {
      console.warn('[delta] node id already exists, skipping:', nn.id);
      continue;
    }

    // Compute (x, y) as centroid of neighbors (from addedEdges that reference existing nodes)
    var neighborIds = [];
    for (var ei = 0; ei < addedEdges.length; ei++) {
      var edge = addedEdges[ei];
      if (edge.from === nn.id && idToNode[edge.to]) neighborIds.push(edge.to);
      if (edge.to === nn.id && idToNode[edge.from]) neighborIds.push(edge.from);
    }
    if (neighborIds.length === 0 && originConcept && idToNode[originConcept]) {
      neighborIds.push(originConcept);
    }
    var cx = 0, cy = 0, cnt = 0;
    for (var k = 0; k < neighborIds.length; k++) {
      var nb = idToNode[neighborIds[k]];
      if (nb) { cx += nb.x; cy += nb.y; cnt++; }
    }
    if (cnt === 0) {
      cx = graphBounds ? graphBounds.cx : 0;
      cy = graphBounds ? graphBounds.cy : 0;
    } else {
      cx /= cnt; cy /= cnt;
      // Push outward so it doesn't overlap an existing node
      var ang = Math.random() * Math.PI * 2;
      cx += Math.cos(ang) * 160;
      cy += Math.sin(ang) * 130;
    }
    nn.x = cx;
    nn.y = cy;
    nn.emergent = true;

    graphNodes.push(nn);
    idToNode[nn.id] = nn;

    var nodeDiv = document.createElement('div');
    nodeDiv.className = 'gnode emergent';
    nodeDiv.id = 'gnode-' + nn.id;
    nodeDiv.innerHTML = '<div class="gnode-visual">' + (nn.visual || '') + '</div>' +
                        '<div class="gnode-label">' + (nn.label || '') + '</div>';
    postProcessEmergentVisual(nodeDiv);
    nodeDiv.style.opacity = '0';
    nodeDiv.style.transform = 'scale(0.4)';
    nodeDiv.style.transition = 'opacity 0.7s ease, transform 0.7s cubic-bezier(0.2, 1.6, 0.3, 1)';

    var nodeObj = new CSS2DObject(nodeDiv);
    nodeObj.position.set(nn.x, -nn.y, 130);
    nodeObj.visible = true;
    scene.add(nodeObj);
    nodeCss2dObjects[nn.id] = nodeObj;
    nodeElements[nn.id] = nodeDiv;
    seenNodes[nn.id] = true;

    // Kick off the fade-in on the next frame so the browser applies initial styles first
    requestAnimationFrame(function(div) {
      return function() {
        requestAnimationFrame(function() {
          div.style.opacity = '1';
          div.style.transform = 'scale(1.2)';
          div.classList.add('active');
        });
      };
    }(nodeDiv));

    if (!firstInserted) firstInserted = nn;
  }

  // Add edges
  for (var ei2 = 0; ei2 < addedEdges.length; ei2++) {
    var edge2 = addedEdges[ei2];
    var fn = idToNode[edge2.from];
    var tn = idToNode[edge2.to];
    if (!fn || !tn) {
      console.warn('[delta] edge references missing node:', edge2);
      continue;
    }
    graphEdges.push(edge2);

    var route = routeEdge(fn, tn, graphNodes);
    var curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(fn.x, -fn.y, 100),
      new THREE.Vector3(route.cx, -route.cy, 40),
      new THREE.Vector3(tn.x, -tn.y, 100)
    );
    var curvePts = curve.getPoints(30);
    var lineGeo = new THREE.BufferGeometry().setFromPoints(curvePts);
    var lineMat = new THREE.LineBasicMaterial({
      color: 0xff9800,
      transparent: true,
      opacity: 0.0,
    });
    var line = new THREE.Line(lineGeo, lineMat);
    line.userData = { edgeType: 'emergent', defaultOpacity: 0.7, emergent: true };
    scene.add(line);
    edgeLines.push(line);
    edgeCurves.push(curve);

    var labelX = (fn.x + 2 * route.cx + tn.x) / 4;
    var labelY = -((fn.y + 2 * route.cy + tn.y) / 4 - 8);
    var lbl = document.createElement('div');
    lbl.className = 'edge-label active';
    lbl.style.borderColor = 'rgba(255,152,0,0.6)';
    if (edge2.verbSvg) {
      var icon = document.createElement('div');
      icon.className = 'edge-label-icon';
      icon.innerHTML = edge2.verbSvg;
      lbl.appendChild(icon);
    }
    var txt = document.createElement('div');
    txt.className = 'edge-label-text';
    txt.style.color = '#ef6c00';
    txt.textContent = edge2.verb || '';
    lbl.appendChild(txt);
    var lblObj = new CSS2DObject(lbl);
    lblObj.position.set(labelX, labelY, 80);
    lblObj.visible = true;
    scene.add(lblObj);
    edgeLabelObjects.push(lblObj);

    // Fade the edge in
    var startT = performance.now();
    (function(mat) {
      function step() {
        var t = Math.min(1, (performance.now() - startT) / 900);
        mat.opacity = t * 0.75;
        if (t < 1) requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    })(lineMat);
  }

  // Pan camera to the new node
  if (firstInserted) {
    setTimeout(function() {
      setCameraTarget(firstInserted.x, firstInserted.y, 580);
    }, 250);
  }

  console.log('[delta] inserted', addedNodes.length, 'node(s),', addedEdges.length, 'edge(s)');
}

function initQaUI() {
  qaMessages = document.getElementById('qa-messages');
  qaInput    = document.getElementById('qa-input');
  qaSend     = document.getElementById('qa-send');
  qaPanel    = document.getElementById('qa-panel');
  qaToggleBtn = document.getElementById('qa-toggle');

  document.addEventListener('keydown', function(e) {
    var ae = document.activeElement;
    var inInput = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
    if (e.key === '?' && !inInput) {
      e.preventDefault();
      window.openQaPanel();
    }
    if (e.key === 'Escape' && qaPanel && qaPanel.classList.contains('open')) {
      window.closeQaPanel();
    }
  });
}

async function boot() {
  const SLUG = ${JSON.stringify(SLUG)};
  const base = '/api/dataset/' + SLUG;
  try {
    const [graphData, cmdData, subsData, refsData] = await Promise.all([
      fetch(base + '/graph.json').then(function(r) { return r.json(); }),
      fetch(base + '/commands.json').then(function(r) { return r.json(); }),
      fetch(base + '/subtitles.json').then(function(r) { return r.json(); }),
      fetch(base + '/refs.json').then(function(r) { return r.json(); }),
    ]);
    graphNodes          = graphData.nodes;
    graphEdges          = graphData.edges;
    clusters            = graphData.clusters;
    precomputedHierarchy = graphData.precomputedHierarchy;
    sceneEpisodes       = graphData.sceneEpisodes;
    duration            = graphData.duration;
    commands            = cmdData;
    graphSubs           = subsData;
    refFormulas         = refsData.formulas;
    refFigures          = refsData.figures;

    var titleEl = document.getElementById('title');
    if (titleEl && graphData.title) titleEl.textContent = graphData.title;

    var clipsList = graphData.audioClips || [];
    for (var ci = 0; ci < clipsList.length; ci++) {
      var el = document.getElementById(clipsList[ci]);
      if (!el) continue;
      var s = document.createElement('source');
      s.src = base + '/audio/' + clipsList[ci] + '.wav';
      s.type = 'audio/wav';
      el.appendChild(s);
      el.load();
    }

    initScene();
    layoutGraph();
    renderGraph();
    zoomToOverview();
    animate();
    initQaUI();

    // WebSocket
    try {
      var wsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
      var ws = new WebSocket(wsUrl);
      window._liveWs = ws;
      ws.addEventListener('open', function() {
        console.log('[live] ws open');
        ws.send(JSON.stringify({ type: 'ready', slug: SLUG }));
      });
      ws.addEventListener('message', function(ev) {
        try {
          var msg = JSON.parse(ev.data);
          console.log('[live] recv', msg.type);
          if (msg.type === 'ack') return;
          if (msg.type === 'thinking') return;
          if (msg.type === 'answer' || msg.type === 'navigate_to' || msg.type === 'graph_delta') {
            onAnswerArrived({
              type: msg.type,
              answer: msg.answer || msg.narration || '',
              route: msg.type === 'answer' ? null : msg.type,
              nodeId: msg.nodeId,
              payload: msg.payload,
              audio: msg.audio,
              autoResume: msg.autoResume,
            });
            return;
          }
          if (msg.type === 'error') {
            qaClearThinking();
            qaAppend('system', '⚠ ' + (msg.message || 'error'));
            qaPending = false;
            if (qaSend) qaSend.disabled = false;
            return;
          }
        } catch (e) { console.error('[live] bad message', e); }
      });
      ws.addEventListener('close', function() { console.log('[live] ws closed'); });
      ws.addEventListener('error', function(e) { console.warn('[live] ws error', e); });
    } catch (e) {
      console.warn('[live] websocket unavailable:', e);
    }
  } catch (e) {
    console.error('[boot] failed:', e);
    var sub = document.getElementById('subtitle');
    if (sub) sub.textContent = 'Boot failed: ' + (e && e.message || e);
  }
}
boot();
`;

// ─── Line-based injections ───
// 1. CSS before </style>
let cssInjected = false;
outLines = outLines.map((l) => {
  if (!cssInjected && l.trim().startsWith('</style>')) {
    cssInjected = true;
    return QA_CSS + '\n' + l;
  }
  return l;
});
if (!cssInjected) throw new Error('could not find </style> to inject CSS');

// 2. HTML before </body>
let htmlInjected = false;
outLines = outLines.map((l) => {
  if (!htmlInjected && l.trim().startsWith('</body>')) {
    htmlInjected = true;
    return QA_HTML + '\n' + l;
  }
  if (!htmlInjected && l.includes('</body>')) {
    // Sometimes </body></html> is on the same line
    htmlInjected = true;
    return l.replace('</body>', QA_HTML + '\n</body>');
  }
  return l;
});
if (!htmlInjected) {
  // Fallback: inject before </script></body></html>
  for (let i = outLines.length - 1; i >= 0; i--) {
    if (outLines[i].includes('</body>') || outLines[i].includes('</html>')) {
      outLines.splice(i, 0, QA_HTML);
      htmlInjected = true;
      break;
    }
  }
}
if (!htmlInjected) console.warn('[extract] warning: did not inject Q&A HTML');

// 3. Replace the init sequence (initScene → animate) with the HELPER_AND_BOOT block
const initIdx = outLines.findIndex((l, i) => i > 2000 && l.trim() === 'initScene();');
if (initIdx === -1) throw new Error('could not find initScene() call site');
const animateIdx = outLines.findIndex((l, i) => i > initIdx && l.trim() === 'animate();');
if (animateIdx === -1) throw new Error('could not find animate() call site');
outLines.splice(initIdx, animateIdx - initIdx + 1, HELPER_AND_BOOT);

fs.writeFileSync(OUT_FRONTEND, outLines.join('\n'));
console.log(`[extract] wrote ${OUT_FRONTEND} (${outLines.length} lines)`);
console.log(`[extract] wrote ${OUT_DATA}/{graph,commands,subtitles,refs}.json`);
