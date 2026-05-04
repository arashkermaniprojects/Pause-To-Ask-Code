# Session checkpoint — 2026-04-14

This file is the resume-here point for the 2D-interactive project. It describes what was built during the 2026-04-14 session, where every artifact lives, how to rebuild, and what still needs fixing.

## What got built in this session

1. **A 29-page paper draft** targeting IEEE Transactions on Learning Technologies (TLT), in `paper/main.pdf` and `paper/main.tex`. Full section-by-section source tree at `paper/sections/`. Compiles clean with `pdflatex + bibtex + pdflatex + pdflatex`, 0 undefined references, 0 orphan bibkeys, 3 overfull hboxes (max 12 pt).
2. **Eight substrates** built end-to-end from primary-source PDFs. Each `data/<slug>/` has `graph.json`, `embeddings.json`, `formulas.json`, `refs.json`, `subtitles.json`, and (for some) `audio/`. Substrates span 1905 → 2024 and eight disciplines.
3. **A 48-question evaluation measurement** driving the runtime via WebSocket, with per-question routing branch, visual fallback level, and latency recorded in `paper/figures/eval-results.json`.
4. **A 1,298-line audit** of the runtime implementation at `paper/AUDIT.md` — authoritative ground-truth for every methodology claim in the paper.
5. **A re-runnable eval harness** at `paper/figures/run-eval.mjs` and **a screenshot-capture harness** at `paper/figures/screenshots/capture.mjs`.

## Substrate inventory

| Slug                     | Paper                                               | Year | Nodes | Edges | Dur (s) |
|--------------------------|-----------------------------------------------------|------|-------|-------|---------|
| einstein_1905            | Einstein, Electrodynamics of Moving Bodies           | 1905 | 37    | 24    | 161     |
| shannon_1948             | Shannon, Mathematical Theory of Communication        | 1948 | 78    | 64    | 392     |
| dna_watson_crick         | Watson & Crick, DNA Structure                        | 1953 | 71    | 47    | 351     |
| kahneman_tversky_1979    | Kahneman & Tversky, Prospect Theory                  | 1979 | 91    | 80    | 537     |
| atari_dqn                | Mnih et al., Playing Atari with Deep RL              | 2013 | 78    | 68    | 616     |
| vaswani_2017             | Vaswani et al., Attention Is All You Need            | 2017 | 81    | 104   | 844     |
| psych_nudges             | Psychology of Marketing Nudges (Nature)              | 2023 | 99    | 71    | 521     |
| price_optimization       | Algorithmic Pricing (NBER)                           | 2024 | 89    | 90    | 639     |

## Measurement headline numbers

- **48 questions** across 8 substrates (6 per substrate: 3 in-substrate, 3 out-of-substrate)
- **46 / 48 correct routings** after re-classifying L1 paper-asset surfacing as correct behaviour
- **2 true routing errors**: rotary positional embedding on `vaswani_2017` (over-eager match to `positional_encoding`); default option effect on `psych_nudges` (in-substrate query embedded too distantly from the existing nudge nodes)
- **Visual fallback chain**: L1 = 11 (35 %), L2 = 0, L3 = 20 (65 %), L4 = 0
- **Layout distribution**: 9 paper-formula, 2 paper-figure, 9 structured-other, 6 flow/cycle, 3 curve, 2 network
- **Latency**: mean 6.6 s (navigate 3.4 s, insert 8.3 s) — local vLLM Qwen 2.5 14B AWQ for all chat, OpenAI for embeddings + TTS
- **Cost**: $0.24 per full 48-question run (OpenAI, TTS-dominated); $0.21–0.47 to build a new substrate

Full per-question log: `paper/figures/eval-results.json`

## How to rebuild everything

```bash
cd /home/ara/Documents/Programming/agentic_systems/2D-interactive

# 1. Start the backend (uses local vLLM if reachable, else OpenAI)
npm start                           # → http://localhost:3030

# 2. Rebuild the paper
cd paper
pdflatex -interaction=nonstopmode main.tex
bibtex main
pdflatex -interaction=nonstopmode main.tex
pdflatex -interaction=nonstopmode main.tex
# → main.pdf, 29 pages

# 3. Re-run the 48-question eval against the live backend
cd ..
node paper/figures/run-eval.mjs
# → paper/figures/eval-results.json is overwritten

# 4. Re-capture the 5 live screenshots (requires Chromium + software WebGL)
rm -rf /tmp/chrome-paper-capture
node paper/figures/screenshots/capture.mjs
# → paper/figures/screenshots/0{1..5}-*.png are overwritten
```

## How to rebuild a substrate from a PDF

The upstream watcher (Pass 1 + Pass 2) lives in the sibling project `TextVis 3D/agents/article-watcher-v2.mjs`, not in this repo. It needs local Qwen 2.5 14B AWQ on vLLM at `http://127.0.0.1:8000/v1`. The sequence is:

```bash
# Step 1 (sibling project): PDF → watcher HTML
cd "/home/ara/Documents/Programming/agentic_systems/TextVis 3D"
TEXTVIS_LLM_BACKEND=local node agents/article-watcher-v2.mjs \
  --input /path/to/paper.pdf \
  --output /home/ara/Documents/Programming/agentic_systems/TextVis\ 3D/data/<slug>_watcher.html

# Step 2+ (this project): watcher HTML → substrate
cd /home/ara/Documents/Programming/agentic_systems/2D-interactive
node scripts/extract-watcher.mjs \
  "/home/ara/Documents/Programming/agentic_systems/TextVis 3D/data/<slug>_watcher.html" \
  <slug> "<display title>"
LIVE_LLM_BACKEND=openai node scripts/embed-dataset.mjs <slug>
LIVE_LLM_BACKEND=openai node scripts/extract-formulas.mjs /path/to/paper.pdf <slug>
```

`extract-watcher.mjs` currently emits `audio=0` for watcher v2 outputs — see F2 below.

## Paper source tree

```
paper/
├── main.tex                         IEEE TLT root, IEEEtran journal class
├── references.bib                   75 entries, 37 in use, all verified
├── Makefile                         make all / make clean / make view
├── paper-overleaf.tar.gz            757 KB upload-ready tarball
├── main.pdf                         29 pages, 1.2 MB
├── AUDIT.md                         1298-line ground-truth audit (authoritative)
├── sections/
│   ├── 00-abstract.tex
│   ├── 01-intro.tex                 thesis box + 8-item contributions
│   ├── 02-related-work.tex          6 chronological subsections + positioning + "where we sit in this lineage"
│   ├── 03-system-overview.tex       substrate files + origin-of-narration + build table
│   ├── 04-runtime-architecture.tex  WS protocol table, session state, frontend
│   ├── 05-question-routing.tex      embedding ranker, threshold, branches, LLM budget
│   ├── 06-dynamic-insertion.tex     prompt, validation, 4-level fallback chain
│   ├── 07-structured-visuals.tex    9 layouts, "programmed not generated" subsection
│   ├── 08-anchoring-and-consent.tex trigger-subs algorithm, consent flow
│   ├── 09-models-services.tex       models table, negative list, experiment stack, cost
│   ├── 10-challenges.tex            13 challenges, text/visual/architecture clusters
│   ├── 11-evaluation.tex            8-substrate corpus, routing, fallback, latency tables
│   ├── 12-discussion.tex            4-objection defence
│   ├── 13-limitations.tex           19 limitations, 3 clusters
│   └── 14-conclusion.tex
├── figures/
│   ├── fig-pipeline.tex             TikZ end-to-end architecture, explicit named coordinates
│   ├── fig-screenshots.tex          figure envs for 5 PNGs
│   ├── eval-results.json            48-question measurement log
│   ├── run-eval.mjs                 the measurement harness
│   └── screenshots/
│       ├── 01-initial.png
│       ├── 02-playing.png
│       ├── 03-qa-open.png
│       ├── 04-emergent.png
│       ├── 05-confirmed.png
│       └── capture.mjs              the screenshot harness
```

## Outstanding items (cleanup the paper already commits to)

The paper documents 19 limitations in §13. The nine below are code-level fixes the paper describes as future work:

- **F1** — Replace `.env` symlink with `.env.example` (5 min; L15)
- **F2** — Fix `extract-watcher.mjs` audio-regex for watcher v2 format (30 min; L14)
- **F3** ⭐ — Inject the consent-button UI into `scripts/extract-watcher.mjs` template so it survives rebuilds (30 min; L19). This is the biggest gap: the backend consent flow is intact but the live frontend has no visible button.
- **F4** — Delete dead `scripts/render-concept-diagrams.mjs` (1 min; L16)
- **F5** — Clean hidden Three.js layer in `frontend/index.html` (moderate; L17)
- **F6** — VLM-as-judge quality scoring pass on the 20 L3 visuals (1–2 h; L10)
- **F7** — Ablation tables (drop inserter context; drop structured renderer; drop routing) (2–4 h; L11)
- **F8** — Replace cloud embedding API with open-weight encoder (moderate; L5)
- **F9** — Wire Kokoro local TTS in the runtime (L6)
- **F10** — Larger question battery with held-out learners (long; L8, L9)

## Overleaf upload

`paper/paper-overleaf.tar.gz` is ready to drop into Overleaf as a new project. 757 KB, 24 files. Set compiler to pdfLaTeX and main document to `main.tex`.

## Reference papers for further experiments

`/home/ara/Downloads/Articles/` has 16 PDFs. Eight are already built; the remaining eight (AlphaFold, fuzzy logic, AWS cloud practitioner, ayurvedic medicine, critical inquiry, gravitational waves, marketing generative AI, Turing 1936) can be added by running the build sequence above.

## Memory bootstrap

For a future Claude Code session starting on this project:

1. The auto-memory at `/home/ara/.claude/projects/-home-ara-Documents-Programming-agentic-systems-2D-interactive/memory/MEMORY.md` lists the memory files.
2. Start with `current_state.md` and `paper_state.md` for the where-are-we.
3. Read `feedback_session_2026-04-14.md` before writing any paper prose so the framing rules land first.
4. Read `known_fixes_needed.md` before touching code.
5. For methodology claims, trust `paper/AUDIT.md` over anything in memory — the audit was generated from source on 2026-04-14 and is the ground truth.

*Last updated: 2026-04-14, end of session.*
