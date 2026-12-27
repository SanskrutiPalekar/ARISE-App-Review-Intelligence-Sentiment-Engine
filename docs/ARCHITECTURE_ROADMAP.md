# AI App Review Insights Analyser — Architecture & 6-Phase Roadmap

## 1. High-Level Architecture

```
[Web UI (Multi-App Dashboard)]
        │  1. Save App URLs / Click "Re-run Analysis"
        ▼
[Node.js + Express Backend + SQLite DB]  ◄────────────────────────┐
   ├─ Dynamic URL Parser (Play Store + Apple App Store)           │
   ├─ Public Review Fetcher (rate-limited, 8–12 week window)      │
   ├─ Deterministic PII Anonymizer & Deduplicator                 │
   ├─ Excel 5-Sheet Generator (exceljs)                           │
   └─ One-Page PDF Pulse Generator (pdfkit)                       │
        │                                                         │
        │  2. Trigger Webhook (app_id, run_mode)                  │
        ▼                                                         │
[n8n Workflow Orchestrator]                                       │
   ├─ Webhook Node (receives app_id)                              │
   ├─ HTTP Request Node ──► Fetch & scrub new reviews ────────────┤
   ├─ Split In Batches / Code Node (chunk reviews safely)         │
   ├─ Google Gemini Node (Free Tier — JSON structured output)     │
   │    ├─ Classify into ≤ 5 themes                               │
   │    ├─ Per-review sentiment + recurring issue detection       │
   │    ├─ P0 / P1 / P2 priority scoring                          │
   │    └─ ≤ 250-word Weekly Product Pulse (3 themes/quotes/acts) │
   ├─ HTTP Request Node ──► Save analysis run & build Excel+PDF ──┘
   └─ Gmail Node (Create Draft + attach Excel & PDF)
```

---

## 2. Why Each Technology Is Needed (Free / Low-Cost First)

| Layer | Technology | Cost | Why It Is Needed |
|---|---|---|---|
| **Orchestration & Integrations** | **n8n** (Self-hosted local or n8n Cloud) | Free (self-hosted) | Visual workflow automation, built-in retry/error handling, native Gmail OAuth2 Draft creation, easy scheduling or webhook triggers for "Re-run Analysis". |
| **Backend & Worker API** | **Node.js + Express** | Free | Handles tasks n8n is weak at: rate-limited Play Store/App Store review fetching, deterministic regex PII scrubbing, styled 5-sheet Excel generation, and clean PDF rendering. |
| **Database** | **SQLite (`node:sqlite`)** | Free (built into Node) | Zero-setup relational DB stored as a single local file. Persists multiple apps, deduplicated reviews, and full weekly historical runs for trend comparisons. |
| **Public Review Sources** | `google-play-scraper` + Apple Official iTunes RSS JSON | Free | Fetches only publicly available reviews without paid third-party scraping SaaS; respects rate limits and supports any user-provided app URL dynamically. |
| **AI Insights Engine** | **Google Gemini API (`gemini-2.5-flash`)** | Free Tier (AI Studio) | Fast, large context window, supports strict JSON schemas for theme capping (≤ 5), P0/P1/P2 scoring, and 250-word pulse generation. |
| **Report Generators** | `exceljs` + `pdfkit` | Free (open-source) | Produces real styled `.xlsx` workbooks with 5 sheets/formulas and crisp 1-page `.pdf` briefs without needing headless Chrome. |
| **Email Delivery** | **Gmail API (via n8n Gmail Node)** | Free (Google OAuth2) | Safely creates a reviewable Gmail Draft with both Excel and PDF attached — never auto-sends unreviewed reports. |

---

## 3. Why Each n8n Node Is Needed (Built in Phases 3–5)

1. **Webhook Node**: Entry point triggered by our Web UI ("Analyze" or "Re-run Analysis") passing `{ appId, weeksLookback, recipientEmail }`.
2. **HTTP Request Node (Ingest Reviews)**: Calls our Node.js backend to fetch only new public reviews (8–12 weeks), scrub PII, and deduplicate into SQLite.
3. **IF Node**: Checks if there are reviews to analyze; stops gracefully if an app has 0 reviews instead of wasting AI tokens.
4. **Code Node (Prepare Prompt Payload)**: Formats scrubbed, anonymized reviews + previous week's metrics into a compact JSON payload to save LLM tokens.
5. **Google Gemini / HTTP Request Node (AI Analyzer)**: Calls Gemini Free Tier with strict JSON output for themes (max 5), sentiment, P0/P1/P2 issues, and the ≤ 250-word product pulse.
6. **Code Node (Validator & Guardrails)**: Enforces hard rules in code — max 5 themes, pulse ≤ 250 words, zero PII patterns, valid P0/P1/P2 labels.
7. **HTTP Request Node (Save & Build Reports)**: Persists the new `analysis_run` snapshot to SQLite (preserving history) and generates the 5-sheet `.xlsx` and 1-page `.pdf`.
8. **HTTP Request Nodes (Download Binaries)**: Pulls the generated `.xlsx` and `.pdf` into n8n binary properties (`excelFile`, `pdfFile`).
9. **Gmail Node (`Draft: Create`)**: Creates a fresh Gmail Draft containing the formatted Weekly Product Pulse and attaches both Excel and PDF files.
10. **Respond to Webhook Node**: Returns run status, report links, and Gmail Draft ID back to the Web UI.

---

## 4. Phase-Wise Implementation Roadmap

| Phase | Goal | Key Deliverables | Verification Gate |
|---|---|---|---|
| **Phase 1** *(Current)* | Foundation, Schema & URL Parser | Project structure, SQLite schema (6 tables), Play Store + App Store URL validator, Express REST API (`/health`, `/api/apps`) | Register multiple apps dynamically, reject invalid URLs, persist & reload from SQLite |
| **Phase 2** | Public Ingestion & PII Anonymization | Play Store & Apple RSS fetchers, 8–12 week filter, rate limiting, PII scrubber, deduplication engine | Fetch real public reviews for any app URL, verify 0 PII and 0 duplicates on re-fetch |
| **Phase 3** | n8n Workflow & AI Analysis Engine | Importable n8n workflow JSON, Gemini Free Tier structured prompt, ≤ 5 themes, P0/P1/P2 matrix, ≤ 250-word pulse | Run workflow end-to-end on real reviews; verify strict JSON schema & word limit |
| **Phase 4** | Excel (5 Sheets) & PDF Generators | `exceljs` 5-sheet workbook (`Executive Dashboard`, `Review Database`, `Priority Tracker`, `Theme Analysis`, `Weekly Comparison`) + `pdfkit` 1-page PDF | Open generated `.xlsx` and `.pdf`; verify all 5 sheets, formulas, and clean 1-page layout |
| **Phase 5** | Gmail Draft Integration | Google Cloud OAuth2 setup guide + n8n Gmail Draft node with Excel & PDF attachments | Trigger run and confirm draft appears in Gmail with both attachments |
| **Phase 6** | Multi-App Web UI & Re-run Trends | Web Dashboard to save apps, inspect past runs, download files, compare weekly trends, and click **Re-run Analysis** | Re-run saved app without re-entering URL; confirm history preserved & Weekly Comparison updated |
