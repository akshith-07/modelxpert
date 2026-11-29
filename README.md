# ModelXpert

**Experiment with any AI model. Measure the lift. Ship the winner.**

ModelXpert is an AI experimentation platform built on **Flagsmith Experimentation**. It doesn't depend on any particular model, prompt, dataset or use case. Teams compare **Prompt vs Prompt**, **Model vs Model** and **Model + Prompt** configurations with real randomized A/B/n experiments. Flagsmith assigns every input to exactly one variant and computes the statistics. Then a person approves releasing the winner, and the rollout goes through Flagsmith flags with no code change and no redeploy.

> Built for WeMakeDevs **Toggle Wars: The Flagsmith Experimentation Hackathon**, Track 01: *Test Something Real*.

## Demo video

▶️ **Watch the demo on YouTube:** https://youtu.be/_Tysdg6CLiM

[![ModelXpert demo video](https://img.youtube.com/vi/_Tysdg6CLiM/hqdefault.jpg)](https://youtu.be/_Tysdg6CLiM)

A 6-minute walkthrough of the whole workflow (connect, build, try, prove, ship), three real experiments, and the results inside Flagsmith.

---

## The problem

Teams change prompts and models based on a handful of examples: *"the new prompt looked better on three tickets."* Those changes then go to production with a redeploy, and nobody knows whether quality went up, whether cost doubled, or whether one kind of input quietly got worse. Rolling back means another deploy.

ModelXpert turns every AI change into a controlled experiment:

1. **Define** immutable AI configurations: model + versioned prompt + parameters.
2. **Experiment.** Flagsmith assigns each input (or user) to one configuration. ModelXpert makes exactly one model call per input, evaluates the output with frozen, independent evaluators, and reports outcomes back to Flagsmith as events.
3. **Decide.** Flagsmith's Bayesian engine computes lift, credible intervals, chance to beat control and a sample-ratio check. ModelXpert adds AI-specific evidence: accuracy by category, input-balance checks, latency, cost and errors. It never declares a winner on weak evidence.
4. **Ship.** A person approves the release. ModelXpert updates a Flagsmith routing flag: canary, gradual stages or full rollout, with a one-click kill switch. Applications call one gateway endpoint, and the model or prompt changes without a redeploy.

---

## How Flagsmith is used

Flagsmith does real work at every step, not just storing a toggle.

| Flagsmith feature | What ModelXpert uses it for |
|---|---|
| **Multivariate flags with keyed variants** | One flag per experiment (`mx_exp_<slug>`). The control value and each variant's value is an **immutable AI configuration id**. |
| **Identity-based assignment** (Python SDK, `get_identity_flags`) | Flagsmith, not ModelXpert, decides which configuration each input or user gets. Assignment is fixed by the identity, so retries and resumes never reshuffle. |
| **Experimentation: native experiments and metrics** (Management API) | ModelXpert creates the experiment, its hypothesis, rollout and five metrics through the API, then starts it. The primary metric is task success (occurrence); the others are quality, latency, cost and errors. Event names are specific to each experiment. |
| **Events API** | `$flag_exposure` exposures and outcome events go through an outbox with retries and a delivery status per event, so nothing is silently lost. |
| **Bayesian results** | Lift, 95% credible interval, chance to beat control, sample-ratio p-value and exposures over time are read from Flagsmith and shown alongside ModelXpert's own metrics. |
| **Production routing flags** | `mx_route_<project>` (stable vs candidate configuration with a rollout %), `mx_force_stable_<project>` (kill switch), `mx_enabled_<project>`. |
| **Self-hosted Flagsmith** | Runs in Docker, storing experiment events in Flagsmith's own Postgres. All URLs and keys are configurable, so Flagsmith Cloud works too. |

Verified behaviour and the issues found along the way are documented in [`docs/flagsmith-notes.md`](docs/flagsmith-notes.md). For example, self-hosted events need a `postgres` warehouse with `{"source": "flagsmith_database"}`, and Flagsmith's Postgres needs `ANALYZE` to avoid a pathological query plan.

---

## Headline experiment: support ticket routing, Model vs Model

**Hypothesis (written before launch):** *With the same routing prompt, the larger gpt-oss-120b routes support tickets more accurately than gpt-oss-20b (control), raising task success by at least 3% relative, without pushing P95 latency above 3 seconds. qwen3.8-27b is a third candidate.*

**Setup:**
- **Data:** 400 synthetic support tickets with verified routing labels across 8 teams. Metadata: category, complexity (easy/medium/hard), channel, typos. Hard tickets mention several topics, bury the real request, or use sarcasm.
- **Variants:** gpt-oss-20b (control, 34%), gpt-oss-120b (33%) and qwen3.8-27b (33%), all through Groq, all with the same prompt version, temperature 0.
- **Success:** the predicted label exactly matches the verified label (classification evaluator, the same for every variant).
- Flagsmith assigned every ticket. Each ticket got exactly one model call.

**Results (from Flagsmith):**

| Variant | Exposed | Successes | Success rate | Lift vs control | 95% credible interval | Chance to beat control |
|---|---|---|---|---|---|---|
| gpt-oss-20b (control) | 114 | 112 | 98.2% | | | |
| gpt-oss-120b | 144 | 141 | 97.9% | −0.3% | −3.8% to +3.1% | 42% |
| qwen3.8-27b | 142 | 139 | 97.9% | −0.4% | −3.8% to +3.1% | 42% |

**Verdict:** the hypothesis is **not supported**. The 120b model is no more accurate than the 20b model on this task: the credible interval is centred on zero and the chance to beat control is 42%. It does cost about **2× more per request** ($0.000033 vs $0.000016 at Groq list prices). ModelXpert's decision layer returns *"Inconclusive: continue collecting data"* and does not recommend promoting anything. The practical decision is to keep the cheaper control.

Category-level results show where the few errors happen: general inquiries were the hardest label for every model. No input-balance warning was raised; every variant received a comparable mix of complexity levels.

**Honesty notes from this run, all shown in the product:**
- qwen3.8-27b has no published price, so its cost is **unknown**, not $0. Flagsmith averages mean metrics over every exposed identity, which would have shown its cost as $0, so ModelXpert marks such metrics *incomplete* and doesn't compare them.
- Groq's free tier allows qwen3.8-27b only 1,000 output tokens per minute. Those rate limits forced 158 retries. One request still failed after all retries and stays in the denominator as an error. Retry waits are tracked separately from model latency.
- 20 inputs could not be assigned while self-hosted Flagsmith was overloaded. No variant had been assigned and no events had been sent for them, so they were re-queued, and the experiment record says so.

---

## Other experiments (versatility)

| Project | Input | Experiment type | Success criteria |
|---|---|---|---|
| Invoice Extraction | 120 synthetic GST invoice **PDFs**, 3 layouts | Prompt vs Prompt (same model, key-list prompt vs schema and rules prompt) | Valid JSON schema, at least 90% of fields correct, and GSTIN, invoice number and total all correct |
| Meeting Summaries | 120 synthetic transcripts | Model + Prompt (combination) | Covers the decisions, owners and deadlines. An independent judge model (not one of the compared models) rates faithfulness. |

### Invoice Extraction: Prompt vs Prompt (gpt-oss-20b for both variants)

*Hypothesis:* prompt v2 (explicit schema, date and amount formats, tax, freight and total rules) raises the share of invoices extracted fully correctly by at least 10% relative to the key-list-only prompt v1.

| Variant | Invoices | Fully correct | Chance to beat control (Flagsmith) | 95% credible interval |
|---|---|---|---|---|
| prompt v1 (control) | 64 | 5 (7.8%) | | |
| prompt v2 | 56 | 55 (98.2%) | 98.3% | +90% to +2,224% |

**Verdict:** hypothesis **supported**, and the win holds on every layout (classic, receipt and split CGST/SGST). v1 mostly failed on formats (dates such as `06/02/2026`, rates as `"2.5%"`) and on split-tax totals. v2 costs about 57% more per invoice ($0.000108 vs $0.000069) because its prompt is longer. ModelXpert recommends promoting v2, which still needs an admin to approve the release. During this run an overlapping worker restart processed 6 invoices twice; the duplicates are kept but marked *excluded*, and a run lock plus a unique index now prevent this.

### Meeting Summaries: Model + Prompt combination

*Hypothesis:* the structured-notes configuration (gpt-oss-120b + summarizer v2) covers the required decisions, owners and deadlines in at least 15% more meetings than the baseline (gpt-oss-20b + one-line summarizer v1).

| Variant | Meetings | Coverage ≥ 80% | Chance to beat control (Flagsmith) | 95% credible interval |
|---|---|---|---|---|
| gpt-oss-20b + v1 (control) | 55 | 27 (49.1%) | | |
| gpt-oss-120b + v2 | 65 | 60 (92.3%) | 99.9% | +35% to +141% |

**Verdict:** hypothesis **supported**, with the improvement at every complexity level. On hard meetings, which contain rejected options and small talk, coverage was 90% vs 37%. As a combination experiment it measures the complete configuration and cannot say whether the model or the prompt caused the gain. The independent judge (qwen3.8-27b, optional evaluator) rated both configurations as faithful: mean 1.00 vs 0.97, passing 65 of 65 vs 53 of 55 summaries. So the gain comes from completeness, not from fewer invented facts. The combined quality score (coverage and judge) was 0.98 vs 0.85. One caution, reported honestly: control received slightly more hard transcripts (standardized difference 0.19, just under the 0.2 warning threshold), which the category breakdown accounts for.

---

## Product tour

- **Overview:** requests, success rate, known spend (and how many requests have unknown cost), latency, active experiments, deployments, alerts.
- **Model Providers:** OpenAI, Gemini, Anthropic, xAI, DeepSeek, Groq, Mistral, OpenRouter, Ollama, Bedrock, Azure, or any OpenAI-compatible endpoint, through LiteLLM. Includes connection tests with a real request, model discovery, capabilities and prices. Keys are encrypted.
- **Prompt Studio:** versioned prompts with `{{variables}}` and few-shot examples. Published versions are immutable. Includes diffs and render previews.
- **AI Configurations:** immutable model + prompt version + parameters + output schema + input processing.
- **Datasets:** JSON/JSONL, CSV/XLSX with column mapping, ZIP of documents, PDF, DOCX, images. Metadata, versions, freeze, export.
- **Evaluators:** JSON schema, exact or normalized match, field accuracy with critical fields, numeric tolerance, classification, regex, keyword coverage, LLM-as-a-judge (the judge must not be a compared model), webhook, latency, cost, human review. *Unknown* is never counted as a pass or a fail.
- **Experiments:** a 7-step wizard with preflight checks (credentials, modalities, frozen versions, sample size, budget, Flagsmith warehouse and event delivery). Results include Flagsmith statistics, category breakdowns, input balance, AI metrics and traces.
- **Playground:** run one input on several configurations side by side. Clearly labelled as a *paired comparison, not an experiment*; nothing is sent to Flagsmith.
- **Deployments:** release requests with an evidence snapshot, admin approval, canary, gradual or full rollout, rollback, and a kill switch. All of it is applied through Flagsmith flags.
- **AI Gateway:** `POST /api/v1/execute` with a project API key and idempotency key, routed by Flagsmith. `POST /api/v1/events` handles outcomes that arrive later, such as "answer accepted".
- **Traces, Review Queue (blind review), Alerts, Team roles, Audit Log.**

---

## Rules ModelXpert enforces

- **One variant = one model + one prompt.** Each input gets exactly one variant and exactly one primary model call. ModelXpert never runs every configuration on every input in a randomized experiment.
- **Experiment types are validated:** Prompt vs Prompt requires the same model, Model vs Model requires the same prompt, and combinations are labelled as measuring whole configurations.
- **Fixed inputs:** stable identities, frozen dataset versions, immutable configurations and published prompts. The evaluation suite is frozen once an experiment launches.
- **Occurrence events only when the outcome happens.** Mean metrics are sent only when the value is known. Retries, judge calls and their cost, unknown evaluations and unknown costs are tracked separately.
- **Failed model calls stay in the denominator.** Unknown cost is never $0.
- **Flagsmith's 50 identities and 5 conversions per variant is a reporting threshold**, not proof of significance.
- **No winner on weak evidence.** A promotion is recommended only with at least 95% chance to beat control, a credible interval above zero, the minimum meaningful effect reached, guardrails respected and no integrity problems. Even then, a person must approve the release.
- **Never silently switch models.** If Flagsmith is unreachable, the gateway uses an explicitly recorded last-known-good configuration and never invents an experiment assignment.

---

## Verified end to end: from experiment to production

Run against the local stack with real model calls:

1. **Baseline:** production runs extractor v1. Releasing a configuration with no experiment evidence is blocked until an admin records an explicit override reason.
2. **Release request:** v2 is requested as a 25% canary, attached to the invoice experiment. The request stores an evidence snapshot: the Flagsmith decision, sample sizes, guardrails and integrity checks.
3. **Admin approval:** ModelXpert updates the Flagsmith routing flag `mx_route_invoice_extraction`, setting stable = v1, candidate = v2 and weight = 25%, and confirms the flag is in sync.
4. **Gateway traffic:** `POST /api/v1/execute` with a project API key. Flagsmith routed `customer-1` to stable and `customer-2`, `-3` and `-4` to the candidate. Every response names the configuration and the routing reason.
5. **Retries are safe:** repeating a request with the same `Idempotency-Key` returns the stored result without a second model call.
6. **Late outcomes:** `POST /api/v1/events` forwards an outcome such as "invoice approved by finance" to Flagsmith under the same identity.
7. **Kill switch:** turning on `mx_force_stable_invoice_extraction` sends the next request to stable v1 immediately, recorded as routing `kill_switch`. No redeploy was needed at any step.
8. **Access control:** an invalid key gets `401`, and revoked keys stop working.

## Known limitations

- **Data is synthetic:** every dataset is generated, so no real customer data is used. The track allows simulated users. The model calls, Flagsmith assignments, events and statistics are all real.
- **Groq free tier:** rate limits made one comparison slower (see the honesty notes). Retries are tracked separately and never counted as model quality.
- **Stored but not enforced:** project budgets, data retention and provider spend limits are saved, but nothing automatically caps spend or purges data yet. The UI says so.
- **Blind review:** it hides configurations from reviewers in the API and UI. Engineers and above always see them.
- **Flagsmith Cloud:** identity overrides use core identities, which suits self-hosted Flagsmith. Flagsmith Cloud's edge identities aren't wired up.

## Architecture

```
apps/web (Next.js 15, TypeScript, Tailwind, TanStack Query, Recharts)
        │  /api (rewrite)
        ▼
apps/api (FastAPI, SQLAlchemy 2, Postgres) ──► Redis + RQ worker (experiment runner, event delivery)
   │            │
   │            └─► LiteLLM ─► Groq / OpenAI / Gemini / Anthropic / Ollama / any OpenAI-compatible
   └─► Flagsmith adapter
         ├─ Python SDK: identity flag resolution (assignment + routing)
         ├─ Events API: exposures and outcome events (outbox, retries, per-event status)
         └─ Management API: flags, keyed variants, metrics, experiments, results, routing flags
                  ▼
        Flagsmith (self-hosted, Docker, Postgres experiment warehouse)
```

---

## Setup

Requirements: Docker, Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 20+ with pnpm.

1. Start Flagsmith (self-hosted) and the ModelXpert services:
   ```bash
   docker compose -f infra/flagsmith/docker-compose.yml up -d
   docker compose -f infra/docker-compose.yml up -d
   ```
2. Create `.env` and bootstrap Flagsmith. This creates the organisation, project, environment, keys and experiment warehouse, then runs ANALYZE:
   ```bash
   cp .env.example .env
   python3 scripts/flagsmith_bootstrap.py
   ```
   Add at least one model provider key to `.env` (for example `GROQ_API_KEY=`). Providers can also be connected in the UI.
3. Backend:
   ```bash
   cd apps/api
   uv sync
   uv run python ../../scripts/seed.py
   uv run uvicorn app.main:app --port 8100
   ```
   The seed loads the three example projects. Regenerate their data with `scripts/gen_*.py`.
4. Worker, in another terminal:
   ```bash
   cd apps/api
   uv run rq worker -u redis://localhost:6390/0 --worker-class rq.worker.SimpleWorker modelxpert
   ```
5. Web app:
   ```bash
   cd apps/web
   pnpm install
   pnpm dev
   ```
   Then open http://localhost:3100. Sign in with the demo account written to `.env` (`MODELXPERT_DEMO_EMAIL` / `MODELXPERT_DEMO_PASSWORD`), or register a new workspace.

To use Flagsmith Cloud instead, point `FLAGSMITH_API_URL`, `FLAGSMITH_EVENTS_API_URL` and the keys in `.env` at your Cloud environment, and connect a warehouse there.

## Tests

```bash
cd apps/api
uv run pytest
```

The tests cover experiment-type validation, evaluator semantics (unknown is never a pass or a fail), the event-honesty rules, balance checks, the decision layer, the chi-square implementation and GSTIN checksums.

## Repository layout

```
apps/api/app/api/           REST routers (auto-mounted)
apps/api/app/services/      flagsmith/, experiments/ (validate, preflight, provision, runner, results),
                            evaluators/, providers/, processors/, deployments/, alerts/, execution.py, events.py
apps/web/app/(app)/         product pages
infra/                      docker compose for Flagsmith and the backing services
scripts/                    Flagsmith bootstrap, seed, synthetic data generators
seed/                       synthetic datasets (support tickets, GST invoice PDFs, meetings)
docs/flagsmith-notes.md     verified Flagsmith behaviour
```

All datasets are synthetic: no real customer, company or meeting data is used.
