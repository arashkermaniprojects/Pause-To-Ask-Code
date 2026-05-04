# 3D-interactive — progress state

This file is the **canonical resumable state** for this project. It is updated after every meaningful step. If you open a new Claude Code session anywhere in the project directory, **read this file first** to know exactly what is done, what is next, and what is stubbed.

Last updated: 2026-04-11 — Swapped dataset to the DQN paper, moved runtime Q&A files into `_runtime_only/` for clarity, added paper-asset extraction (formulas from PDF), and rebuilt the dynamic-node visual path so emergent nodes show real paper assets (LaTeX-rendered formulas, paper figures) instead of LLM-drawn SVG. **Session ended here.** Backend was stopped before shutdown. To resume: start the backend (`npm start`, which now points at `_runtime_only/backend/server.mjs`), open `http://localhost:3030/`, and pick the next item from "Known stubs / TODOs" below.

---

## The goal (one paragraph)

Build an **interactive** 3D knowledge-graph lecture player. A user loads an article's knowledge graph, watches the narrated traversal in 3D (Three.js viewer inherited from TextVis 3D's watcher HTML), and can **pause at any moment to ask a question**. The system either (a) **navigates to an existing related node** in the graph or (b) **generates a brand-new node, wires it into the graph at the best position, and narrates it**. The newly inserted node literally appears in the 3D scene — the graph grows in front of the viewer.

## The decision (architectural)

- **HTML / Three.js viewer only.** No Blender in the interactive path. Blender is parked as an optional "export this session to mp4" feature for later.
- **TextVis 3D provides the visual surface** (watcher HTML's Three.js scene). Its existing per-edge narration (base64 WAV clips) is the baseline lecture.
- **Interactive Video Lecture Creator inspired the live infrastructure pattern** — WS session, pause/interruption, bridging narration. We implemented a lightweight version here rather than importing IVLC code directly.
- **Session-scoped graph deltas.** Inserted nodes live only in the current session by default. A future "📌 keep this" button can promote them to `graph.json`.

## What exists right now

```
3D-interactive/
├── PROGRESS.md                   ← this file
├── .env                          → symlink to ../TextVis 3D/.env (OPENAI_API_KEY, ANTHROPIC_API_KEY)
├── package.json                  type=module, deps: openai, ws ; "start": "node _runtime_only/backend/server.mjs"
├── scripts/
│   ├── extract-watcher.mjs       source-of-truth: watcher HTML → data files + stripped frontend + Q&A injection
│   ├── embed-dataset.mjs         generate embeddings.json for a slug (OpenAI text-embedding-3-small)
│   └── extract-formulas.mjs      NEW: pdftotext + LLM → data/<slug>/formulas.json (paper equations as LaTeX)
├── backend/
│   └── llm.mjs                   chat + embed wrapper; local Qwen default, auto-fallback to OpenAI
│                                   (imported by embed-dataset.mjs AND by _runtime_only/backend/* via ../../backend/llm.mjs)
├── _runtime_only/                RUNTIME Q&A layer — moved here 2026-04-11 so 3D-interactive/backend/ only
│   └── backend/                    holds lecture-creation code (llm.mjs). Still fully wired up via package.json.
│       ├── server.mjs            http + ws + dataset API + session dispatch  (ROOT = ../../..)
│       ├── session.mjs           LiveSession: slug, cursor, delta layer, qaHistory, deltaEmbeddings
│       ├── datasets.mjs          cached reader for graph.json / embeddings.json / refs.json / formulas.json + getFigureCaptions()
│       ├── router.mjs            embedding cosine → navigate_to OR dynamic insert path; matches formulas + figures
│       └── agents/
│           ├── dynamic-node-inserter.mjs   LLM → ConceptNode JSON; asset-backed visual path (formula/figure) + emoji-SVG fallback
│           └── tts-agent.mjs               OpenAI tts-1-hd nova (LIVE_TTS=none to disable)
├── frontend/
│   └── index.html                stripped watcher + Q&A panel + handleGraphDelta + KaTeX/figure post-processing for emergent nodes
└── data/
    ├── attention_30s/            original 30-second slice (14 nodes / 12 edges / 81s) — ARCHIVED; no longer the live slug
    │   └── ...
    └── atari_dqn/                CURRENT LIVE SLUG — "Playing Atari with Deep Reinforcement Learning" (arxiv 1312.5602)
        ├── graph.json            78 nodes, 68 edges, duration=616s (10:16), sceneEpisodes linked to figureIdx
        ├── commands.json         274 time-ordered commands
        ├── subtitles.json        graphSubs
        ├── refs.json             formulas: [] (empty — upstream pipeline didn't extract), figures: {0..7} base64 PNGs
        ├── formulas.json         NEW: 7 LaTeX formulas extracted by scripts/extract-formulas.mjs from the PDF
        │                           (future_discounted_return, optimal_action_value_function, bellman_equation,
        │                            q_learning_update, loss_function, target_for_iteration, gradient_of_loss)
        ├── embeddings.json       78 × 1536-dim node embeddings
        └── audio/ea-0.wav .. ea-67.wav
```

## How to run

Requires a live OpenAI key (already wired via the symlinked `.env`). If the local Qwen vLLM at `http://127.0.0.1:8000/v1` is reachable, chat calls use it automatically; otherwise `llm.mjs` probes once and falls back to OpenAI for the rest of the process lifetime.

```
# Start the backend (npm start points at _runtime_only/backend/server.mjs)
cd /home/ara/Documents/Programming/agentic_systems/3D-interactive && npm start

# → http://localhost:3030
# Ports: HTTP 3030, WS /ws
# Current slug baked into frontend/index.html: atari_dqn
```

Optional env vars:
- `PORT=3030` (default)
- `LIVE_LLM_BACKEND=openai|local` (default: local, with auto-fallback)
- `LIVE_TTS=openai|none` (default: openai)
- `LIVE_TTS_VOICE=nova` (any OpenAI TTS voice)
- `LIVE_TEST_DELTA=1` — on each WS connect, push a hardcoded fake graph_delta after 5s for quick visual debugging

## How to regenerate from source

Three-step flow for a new paper: (1) extract a watcher HTML in upstream TextVis 3D, (2) extract data files here, (3) build embeddings and asset files.

```
# 1. Re-extract the watcher HTML (e.g. the atari_dqn lecture currently in use)
node /home/ara/Documents/Programming/agentic_systems/3D-interactive/scripts/extract-watcher.mjs \
  "/home/ara/Documents/Programming/agentic_systems/TextVis 3D/data/atari_dqn_watcher.html" \
  atari_dqn "Playing Atari with Deep Reinforcement Learning"

# 2. Regenerate node embeddings (requires OPENAI_API_KEY)
LIVE_LLM_BACKEND=openai node scripts/embed-dataset.mjs atari_dqn

# 3. Extract paper formulas as LaTeX (requires the original PDF + pdftotext installed)
LIVE_LLM_BACKEND=openai node scripts/extract-formulas.mjs /home/ara/Downloads/1312.5602v1.pdf atari_dqn
```

To load a different paper, point step 1 at any `*_watcher.html` from `TextVis 3D/data/`. The extractor handles 10–80 MB files fine. **extract-watcher.mjs rewrites `frontend/index.html`** with the slug baked into the boot() call, so switching slugs overwrites the frontend — intentional single-source-of-truth behavior. If you need multiple datasets live at once, either (a) accept the overwrite and re-extract, or (b) rework the extractor to make the slug dynamic via a query parameter and drop the boot-time bake.

## Phase status

| phase | name | status | notes |
|---|---|---|---|
| 0 | Spike: data externalized, WS wired | **done** | |
| 1a | Frontend `handleGraphDelta()` | **done** | CSS2DObject at centroid, edge fade-in, camera pan, emergent styling |
| 1b | Frontend question UI | **done** | Side panel, text input, keyboard `?` shortcut |
| 1c | Backend WS message routing | **done** | ready / pause / resume / user_message dispatch |
| 2a | Router keyword stub | **done** | still there as fallback |
| 2b | Embeddings per dataset | **done** | atari_dqn = 78 × 1536-dim, OpenAI text-embedding-3-small |
| 2c | Router cosine similarity | **done** | threshold 0.5; merges session delta embeddings |
| 3a | LLM client wrapper | **done** | local Qwen default + OpenAI fallback probe; embed via OpenAI |
| 3b | Dynamic node generator | **done** | JSON-mode LLM call + schema validation + fallback to stub |
| 3c | Insertion placement | **done** | kNN-only nearest list (currentConcept no longer biases position — fixed 2026-04-11, was causing "joystick" to wire to CNN scene) |
| 3d | Narrate + TTS | **done** | OpenAI tts-1-hd nova; base64 MP3 streamed in WS response; frontend plays and auto-resumes |
| 3e | Bridge narration on resume | **done** | Templated bridge line appended to inserted-node narration; single TTS call |
| 3f | Module stack push/pop | **not needed** | only necessary if we add multi-module jumps (like IVLC). |
| 5a | Paper-asset extraction (formulas) | **done 2026-04-11** | `scripts/extract-formulas.mjs` → `data/<slug>/formulas.json` |
| 5b | Paper-asset extraction (figures) | **partial** | Watcher HTML already carries refFigures (base64 PNGs). Captions are NOT extracted — we build pseudo-captions by aggregating scene titles that referenced each figureIdx (`datasets.mjs:getFigureCaptions`). |
| 5c | Paper-asset extraction (tables)  | **not started** | DQN paper has Table 1 (results). Needs pdfplumber or vision pass. See TODOs. |
| 5d | Router asset matching | **done 2026-04-11** | Embeds formula name+description (threshold 0.35) and figure pseudo-captions (threshold 0.3). Formula wins ties over figure. Caches per slug. |
| 5e | Inserter asset-backed visuals | **done 2026-04-11** | `buildFormulaVisual()` → `<div class="emergent-formula" data-latex="...">`; `buildFigureVisual()` → `<div class="emergent-fig-slot" data-fig="N">`. LLM prompt explicitly skipped when an asset was pre-selected. |
| 5f | Frontend asset rendering | **done 2026-04-11** | `postProcessEmergentVisual()` calls `katex.render()` on `.emergent-formula[data-latex]` and replaces `.emergent-fig-slot[data-fig]` with an `<img>` from the already-loaded `refFigures` dict. `showEmergentFormulaInPanel()` docks the formula into `#ref-panel`. Mirror edit applied to `scripts/extract-watcher.mjs` so re-extraction preserves the changes. |
| 5g | Inserter prompt: emoji for objects | **done 2026-04-11** | When no asset matches, the LLM is told to use a single large emoji in `<svg><text>` for physical objects (joystick → 🕹️) rather than drawing primitives. |
| 4  | Blender export of a session | **parked** | out of scope; see note below |

## Verified end-to-end behavior

Tested 2026-04-10 with live backend on port 3030, slug `attention_30s` (now archived):

**Question 1:** "What is a transformer?" → `navigate_to → transformer`
**Question 2:** "How does an attention mechanism compute weights from queries and keys?" → dynamic insert with edge `rnn --extends--> attention_mechanism_weights_computation`
**Question 3:** "tell me more about softmax normalization" (after previously inserting a softmax_attention node) → `navigate_to → softmax_attention` via merged-delta embedding lookup.

2026-04-11 with slug `atari_dqn`:

**Data pipeline verified.** 78 nodes / 68 edges / 616s narration extracted cleanly from `atari_dqn_watcher.html`. Embeddings rebuilt. 7 formulas extracted from the PDF (bellman_equation, q_learning_update, loss_function, etc.). Server endpoints: `/healthz` ok; `/api/dataset/atari_dqn/{graph,formulas,embeddings,refs}.json` all 200; `audio/ea-0.wav` 200.

**What is NOT yet verified at runtime** (session ended before live testing): whether a live Q&A of "what is the Bellman equation?" actually threads through the new asset path — i.e. router matches `bellman_equation`, inserter produces `<div class="emergent-formula" data-latex="...">`, frontend `postProcessEmergentVisual()` runs KaTeX, and the equation shows in the inserted node AND docks into `#ref-panel`. The unit wiring is in place and compiles, but a real WS test is the next thing to do when resuming. Good first smoke-test questions to try in order:

- *"what is the bellman equation?"* — expect formula path (bellman_equation hit).
- *"what is a joystick?"* — expect no-asset path with emoji 🕹️ visual, connected to `atari_game` (NOT CNN — previous bias is fixed).
- *"how does experience replay work?"* — expect either a navigate_to an existing node or a dynamic insert with a templated shape (likely no asset match).
- *"show me the Q-learning update rule"* — expect formula path (q_learning_update hit).

## Known stubs / TODOs / polish items

### High-priority next up (direct continuations of what just shipped)

- **Runtime verification of the asset path.** Start the backend and actually ask "what is the bellman equation?" via the Q&A UI. Confirm the router logs `[router] matched formula bellman_equation (score=...)`, the graph_delta payload contains `formula: {...}`, the inserted CSS2D node shows a KaTeX-rendered equation in place of its visual, and `#ref-panel` docks the formula in display-mode. If any step misfires, trace from `_runtime_only/backend/router.mjs:pickBestFormula` forward.
- **Scaffolding-node pruning in atari_dqn graph.** Some nodes are narration-scaffolding junk, not real concepts: `introduction`, `problem`, `challenge`, `scene_5` (the last one looks like an extraction bug from the upstream pipeline — should NOT be a node at all). Consider either filtering them out in `scripts/extract-watcher.mjs` (post-load) or upstream in TextVis 3D's pipeline.
- **Figure 0 catch-all risk.** In `atari_dqn`, 60+ scenes reference `figureIdx=0` — its pseudo-caption is a diluted blob of 60 scene titles. Its embedding may dominate or underperform. If figure 0 keeps winning (or keeps losing) inappropriately, deprioritize it explicitly in `_runtime_only/backend/router.mjs:getFigureCaptionEmbeddings` (e.g. skip figureIdx=0, or apply a penalty).
- **Tables extraction (5c).** The DQN paper has Table 1 (results comparison). Pipeline idea: either `pdfplumber` extraction into a structured `tables.json` with cells, or a vision-model pass over table pages. Then extend `router.mjs` with a third asset pool and `dynamic-node-inserter.mjs` with a `buildTableVisual()` that renders the table (small `<table>` HTML) into the emergent node and/or ref-panel.

### Older items (still valid)

- **Kokoro (local) TTS.** Not wired. `_runtime_only/backend/agents/tts-agent.mjs` only supports OpenAI. To add: mirror `TextVis 3D/agents/kokoro-tts-agent.mjs` and branch on `LIVE_TTS=kokoro`.
- **Source units not plumbed.** `datasets.mjs:readSourceUnits()` exists as a hook but the extractor does not yet produce `source-units.json`. When present, `dynamic-node-inserter.mjs` should receive them via `generateInsertedNode({..., sourceUnits})` and the prompt should include a few nearest text spans so generated nodes stay grounded. The upstream `article-watcher-v2.mjs` already segments source text (`TextVis 3D/agents/article-watcher-v2.mjs:151 buildSourceUnits`).
- **Promote-to-canonical button.** Inserted nodes live in the session only. To persist, add a frontend "📌 Save this to the graph" button that sends `{type: 'accept_delta', nodeId}`, and a backend handler that writes the node into `data/<slug>/graph.json` plus re-embeds it into `embeddings.json`. Protect against blindly appending to the canonical graph without review.
- **Multiple datasets served simultaneously.** Currently the extractor bakes the slug into `boot()`. To serve multiple, make the frontend read the slug from `?slug=` and update `extract-watcher.mjs` to emit one HTML that does not hardcode the slug.
- **Pause cursor resume fidelity.** The frontend auto-resumes via `togglePlay()` which continues from the last paused time. Might want a "resume from X" confirmation for long narrations.
- **Phase 4 Blender export.** If you want to render the session-plus-inserted-node graph as a polished mp4, feed the merged graph (`graph.nodes + session.delta.nodes`) through `TextVis 3D/tools/watcher-to-blender-data.mjs` then `godot-viz/blender_animated.py`. Nothing in 3D-interactive needs to change for this — it's just a new CLI script in `scripts/`.

### User preferences observed this session (keep in mind)

- **Do NOT delete files without asking.** When cleaning up, MOVE things to a safety folder (`_runtime_only/`) preserving structure, and update imports/paths so the code still runs. Destructive deletes require explicit confirmation; user values reversibility because the project isn't under git.
- **Q&A interactivity is non-negotiable.** Any refactor must keep the live Q&A + dynamic-node-insertion loop working. "Cleanup" means organizing, not removing capability.
- **Prefer paper-extracted assets over LLM-generated graphics.** Asking an LLM to draw SVG is brittle and hallucinatory (the "clock face for joystick" and "rectangle for Bellman" bugs). Default path: pull real formulas/figures/tables out of the source paper and match them to questions by embedding, then render via KaTeX / img / HTML. LLM-drawn SVG is only the fallback when no asset matches (and even then, prefer emoji for physical objects over drawn primitives).
- **Current TextVis 3D narration style is preferred over other renderers.** Don't port narration logic from `TextVis 3D/{teaching,session,frontend,learning}/` (stale per earlier note) or from `Scenelet-Lab`. The existing `attention_30s`/`atari_dqn` walkthrough pattern is what the user likes.

## How to resume work in a new session

1. **Read this file top to bottom.** (You are here.)
2. Run `ls 3D-interactive/` and verify the tree matches the layout above — note especially the `_runtime_only/` dir and the presence of `data/atari_dqn/formulas.json`.
3. Start the backend: `cd 3D-interactive && npm start` — should print `[http] listening on http://localhost:3030` and `[ws]   /ws`. (If port 3030 is held by a stale process from a prior session, `lsof -ti:3030 | xargs -r kill` first.)
4. Smoke-test in one line:
   ```
   curl -s http://localhost:3030/healthz && echo && \
   curl -s -o /dev/null -w 'graph: %{http_code}\nformulas: %{http_code}\nindex: %{http_code}\n' \
     http://localhost:3030/api/dataset/atari_dqn/graph.json \
     http://localhost:3030/api/dataset/atari_dqn/formulas.json \
     http://localhost:3030/
   ```
   Expect `ok` and three `200`s.
5. Open `http://localhost:3030/` in a browser. The 10-minute DQN lecture should auto-play. Click "Ask a question" (top-right) or press `?`, and use the **smoke-test questions listed in "Verified end-to-end behavior"** above to check the new formula/figure asset path.
6. For polish or new features, start from the **"Known stubs / TODOs"** list above — the "High-priority next up" items are direct continuations of the 2026-04-11 work.

## Design notes for future sessions (things you would otherwise have to re-derive)

- The watcher HTML was originally a self-contained artifact. The extractor strips `var graphNodes/graphEdges/clusters/precomputedHierarchy/sceneEpisodes/graphSubs/refFormulas/refFigures/commands/duration` plus the `<audio id="ea-N">` tags, and replaces the bottom init block (lines ~2085-2089 of the source) with an async `boot()` that fetches the extracted data over HTTP. If the upstream `article-watcher-v2.mjs` changes its output format, the extractor regex may need updating — check `scripts/extract-watcher.mjs`.
- `handleGraphDelta()` computes new node positions as the centroid of their existing-node neighbors, plus a random outward nudge so the node doesn't land on top of something. It also bumps `seenNodes[id] = true` so the spotlight system doesn't hide the inserted node during playback.
- The router merges `session.delta` nodes and `session.deltaEmbeddings` with the canonical graph/embeddings before ranking, so follow-up questions can find previously-inserted session nodes.
- `dynamic-node-inserter.mjs` calls the LLM in JSON mode and aggressively validates the output: it lowercases and normalizes the id, clamps label length, coerces missing fields, filters edges to only reference existing-or-new ids, and guarantees at least one edge connects the new node to a nearest existing concept. If validation or the LLM itself fails, the router falls back to a stub node so the loop never deadlocks.
- TextVis 3D's `teaching/`, `session/`, `frontend/`, `learning/` directories are STALE (last touched Apr 4-5). Do NOT port code from them. If you need additional live infrastructure, mirror from `Interactive Video Lecture Creator/` which is current.
- TextVis 3D's `godot-viz/` directory uses **Blender**, not Godot. See `memory/textvis3d_renderer.md`.
