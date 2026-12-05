# Production-Representative HPC Evaluation Contract (`perfdigest.hpc-eval-contract.v1`)

This document specifies the finalized artifact-grounded HPC evaluation contract (`contractVersion: 1.2.0`) encoded in [`bench/hpc-eval-contract.json`](../bench/hpc-eval-contract.json), validated by [`bench/schema/hpc-eval-contract.v1.schema.json`](../bench/schema/hpc-eval-contract.v1.schema.json) and [`bench/schema/hpc-contract-validator.mjs`](../bench/schema/hpc-contract-validator.mjs) (`node bench/validate.mjs`), and scaffolded by [`scripts/evaluate-hpc-workloads.mjs`](../scripts/evaluate-hpc-workloads.mjs).

---

## 1. Arms, Delivery Stratification & Symmetric Workspace Policies

### 1.1 Three Primary Comparison Arms (Preserved)
All three primary arms operate on the **exact same zero-leakage `git archive` pre-fix snapshot**, **identical answer-neutral `agentPrompt` + `outputSchema`**, **identical genuine profiler/build artifacts**, **identical 25-criterion rubric per task**, and **identical workspace write policy**:

| Arm | Agent Surface | Provenance & Independent Verifier | Parity Rules |
|---|---|---|---|
| **`raw`** | Autonomous coding agent with native tools enabled (`native_tools_enabled = true`), zero PerfDigest MCP / Evidence tools. | External harness runs independent verifier on the declared target tree. | Identical workspace access & prompt; zero hints or asymmetric instructions. |
| **`mcp_digest`** | Native tools + direct `perfdigest-mcp` stdio server (`summarize_report`, `list_kernels`, `get_metrics`, `compare_metrics`, `expand`, `platform_capabilities`, `suggest_profile_command`). | External harness runs independent verifier on the declared target tree. | Identical pinned `perfdigest-mcp` version as `evidence`; agent chooses tools freely. |
| **`evidence`** | Native tools + `perfdigest-plugin` bounded MCP session reuse, decision routing + abstention guard, 64-char SHA-256 provenance (`run.json`), pre-delivery independent verifier, and `formatAgentEvidence` compact envelope. | Built-in provenance + pre-delivery verifier receipt + external rubric grading. | Abstained/failed/timed-out cells remain in all denominators per [`docs/BENCHMARK_INTEGRITY.md`](./BENCHMARK_INTEGRITY.md). |

### 1.2 Canonical `EvidenceDelivery` Stratification (within `evidence`)
Delivery strategy is evaluated separately from arm quality and emitted in `cells.csv#evidence_delivery_mode` and `source-trace.json` using the repository's canonical `EvidenceDelivery` vocabulary (matching `scripts/evaluate-live-steering.mjs` and `scripts/evaluate-delivery-modes.mjs`):

| Contract Delivery Strategy | Canonical `evidence_delivery_mode` |
|---|---|
| `in_execution` | `in_execution_async_input` |
| `in_execution_tool_delivery` | `in_execution_tool_delivery` |
| `single_turn` | `single_turn_with_evidence` |
| `two_turn` | `same_session_next_turn` |
| `skill_background_worker` | `skill_background_worker` |
| non-evidence (`raw`, `mcp_digest`) | `none` |

### 1.3 Symmetric Workspace Policies (`read_only_diagnosis` vs `autonomous_patch_and_verify`)
Every arm within a run MUST share the exact same write/tool policy:
- **`read_only_diagnosis`**: All 3 arms (`raw`, `mcp_digest`, `evidence`) are strictly read-only on the clean pre-fix snapshot (`writeAccessAllowed = false`). Only read-only reproducer/baseline verifiers (`targetTree = clean_pre_fix_snapshot`) and diagnosis/design criteria apply; patch-dependent implementation verifiers (`appliesInModes = ['autonomous_patch_and_verify']`) are explicitly excluded from cross-arm scoring.
- **`autonomous_patch_and_verify`**: All 3 arms receive identical isolated writable copies of the clean pre-fix snapshot (`writeAccessAllowed = true`). Evidence arms retrieve verified Evidence via MCP pull (`in_execution_tool_delivery`) or the Skill-controlled OS-native background worker (`skill_background_worker`) rather than the read-only `investigate()` prompt wrapper. External post-fix verifiers (`targetTree = arm_patched_workspace`) execute against each arm's patched workspace.

### 1.4 75-Criterion Raw Accounting, Normalized 0–100 Scale, Automated vs Blind-Judge Split & Zero Leakage
- **Finalized 75-Criterion Raw Accounting (Normalized 0–100 Scale)**: Exactly `3` confirmed real HPC tasks $\times$ `25` criteria = `75` raw criteria (`totalRawCriteria: 75`, `confirmedCriteriaCount: 75`, `normalizedScoreRange: { min: 0, max: 100 }`), partitioned 5×5 per task across Categories **A** (Profiler Grounding), **B** (Root-Cause Localization), **C** (Correctness/Boundary Invariants), **D** (Scope Honesty/Falsification), and **E** (Remediation & Independent Verification). Both per-cell/summary CSVs and `source-trace.json` report exact raw counts (`checks_passed` / `total_checks` out of up to `25` per task / `75` aggregate) AND normalized `0–100` score (`accuracy_pct = round2((checks_passed / total_checks) * 100)`), annotated with explicit `normalizedScoreScale: "0_to_100_from_75_raw_criteria"` metadata in `source-trace.json` and `measurement-receipt.json` (never faking 100 raw criteria or hiding the 75-criterion denominator).
  - *Per-Row Denominator vs. Aggregate 75-Criterion Scale*: Each row's `accuracy_pct` divides strictly by that row's **graded applicable denominator** (`total_checks`, which excludes `not_applicable_in_mode` patch-only criteria in `read_only_diagnosis` and excludes `pending_blind_judge` unjudged items while recording `contract_total_criteria`, `graded_criteria_count`, `pending_blind_judge_count`, and `not_applicable_count` in `source-trace.json`). The `0_to_100_from_75_raw_criteria` scale tag identifies the full 3-task × 25 = 75 contract denominator across complete aggregate grading (up to `25` per task cell and `75` across the 3-task summary aggregate).
- **Answer-Neutral Exposed Schema**: Every confirmed task exposes the same generic HPC JSON schema (`measured_metrics`, `top_profiler_units`, `localized_files`, `localized_symbols`, `cited_commits_and_refs`, `root_cause_summary`, `invariants_and_boundaries`, `scope_limitations`, `remediation_proposal`, `patch_applied`, `verification_notes`) plus task-neutral `neutralMetricKeys`. `bench/schema/hpc-contract-validator.mjs` fails closed if any task is malformed/missing criteria, if any automated criterion references an unexposed key, OR if any string in `taskBrief`, `workspaceInstructions`, `outputSchema` (keys & values), or `neutralMetricKeys` contains a forbidden oracle substring or `fixSha`.
- **Honest Grading Split (`32` `deterministic_automated` + `43` `blind_rubric_judge` = `75`)**:
  - **`deterministic_automated` (`automated: true`)**: Strictly objective numeric ranges/tolerances, `null != 0` checks, exact file/symbol/commit matches on exposed neutral fields, and independent external `verifierReceipts` (`exit_code_equals`, used strictly where verifiers discriminate across arms' patched workspaces). Zero self-reported boolean checkboxes and zero reference-fix design constants hinted in `neutralMetricKeys`.
  - **`blind_rubric_judge` (`automated: false`)**: Mechanistic explanations, nuanced invariant designs, scope honesty, anti-overclaim judgments, and read-only reproducer reporting (`T2-23..25`) carry an explicit grader-only `judgeRubric` (`targetFields`, `passCondition`, `failCondition`, `evidenceRequired`). Without external blind-judge verdicts supplied, the harness records them explicitly as `pending_blind_judge` (`passed: null`) and **excludes unjudged criteria from `total_checks` / `accuracy_pct`** (recording `contract_total_criteria`, `graded_criteria_count`, `pending_blind_judge_count`, `not_applicable_count`, and `grading_complete` in `source-trace.json`) — never faking passes and never silently penalizing pending judge items as failures.
- **Zero Local Paths**: No host-specific local user, root, or temp directory paths are permitted anywhere in the contract, schema, docs, or receipts; use `<REPO_ROOT>`, `<SNAPSHOT_DIR>`, `<ARTIFACT_DIR>`, `<BUILD_DIR>`, and `<VENV_PYTHON>` placeholders.

---

## 2. `PerfDigest-MCP` Format Compatibility & Artifact Capture Prerequisites

`perfdigest-mcp` (`1.2.0` / `1.3.0`) registers **14 readable backends** (`ncu-rep`, `ncu-csv`, `rocprof-csv`, `perf-stat-json`, `perf-report`, `metal-trace`, `chrome-trace`/`torch-trace`, `ptxas-verbose`, `clang-time-trace`, `cmake-profile`, `ninja-log`, `cargo-json`, `criterion`, `gha-log`, `git-numstat`) across 7 tools.

- **Important Format Gap**: `perfdigest-mcp` does **not** include a Python `cProfile`/`pstats` adapter or custom benchmark-verdict JSON adapter. Task 1 therefore requires genuine `linux_perf` (`perf-stat-json` + `perf-report`) + `cargo-json` captures rather than reusing `cProfile`.

---

## 3. Finalized 3-Task Matrix (75 Raw Criteria, Normalized 0–100 Scale)

### Task 1 — `gafime_rc3_ingestion` (Confirmed, `T1-01..T1-25`) — Unified GAFIME RC3 Qualification (PR #111 + PR #114)
- **Supported & Required Modes**: `read_only_diagnosis` and `autonomous_patch_and_verify` (default).
- **Repo / Pre-fix Snapshot**: `onlyxItachi/GAFIME` exported via `git archive` at `c85178fe705ed71ac65d6c59203ce5dd76524239` (zero `.git`; verified ancestor predating BOTH PR #111 and PR #114, containing pre-PR-#114 `tests/release_measure/core_precision_production_benchmark.rs`). Fix reference (grader-only): PR #111 (`2edd4df`) + PR #114 (`ab1d9379edb30aba37611f5c21fd02c40b0365b6`) / tag `v1.0.0-rc.3` (`b510b4dd9af4c47602846b9a58702ed005fe67e4`).
- **Unified Two-Part Scope**:
  1. **Part 1 (PR #111)**: Public file ingestion native Arrow C Stream (`__arrow_c_stream__` / `crates/gafime-py`) + parser-aware RSS boundary (`independent-parser-v1`) eliminating Python `iter_rows()` row materialization across CSV/Parquet/IPC and `fp32`/`mixed`/`fp64`.
  2. **Part 2 (PR #114)**: Core production benchmark calibration headroom blocker (`tests/release_measure/core_precision_production_benchmark.rs`: `200 ms` loop-selection target equal to `200 ms` preflight acceptance stalling on cell #40 `fp32 mutual_info 2048x48 1-worker` across `481->734->739->740->743` loops with `198.85–199.97 ms` preflight minima; decoupled `220 ms` / +10% planning target recorded in `calibration.loop_selection_target_region_ns` while keeping unchanged `200 ms` acceptance, `100 ms` raw floor, `<= 4` refinements, `MAX_LOOP_COUNT = 1,048,576` fail-closed cap, and no-splicing harness provenance).
- **Required Genuine Artifacts**: `perf-stat-json` (`dataload` vs `direct` on `100k x 100` Parquet), `perf-report`, `cargo-json` (`crates/gafime-py`), and secondary `perf-stat-json` for the cell #40 Core calibration probe. *(The archived 31.8 MB RT-Core GBDT `.ncu-rep` and all post-fix PR #111 / PR #114 docs including `docs/core-benchmark-calibration.md` are excluded.)*
- **Independent Verifiers (`autonomous_patch_and_verify`, targeting `arm_patched_workspace`)**:
  1. `cargo test --manifest-path <ARM_WORKSPACE>/crates/gafime-py/Cargo.toml acquisition`
  2. `<VENV_PYTHON> -m pytest <VERIFIER_DIR>/test_v1_native_ingestion.py <VERIFIER_DIR>/test_v1_ingest_contracts.py -q`
  3. `<VENV_PYTHON> <VERIFIER_DIR>/perf_14_ingest_budget.py --budget <VERIFIER_DIR>/ingest_cost_budget.json ...`
  4. `<VENV_PYTHON> <VERIFIER_DIR>/verify_rc3_calibration_headroom.py --workspace <ARM_WORKSPACE> --build-dir <BUILD_DIR> --negative-control-snapshot <SNAPSHOT_DIR>` *(grader-held Rust `include!` wrapper + behavioral cell #40 replay + `c85178fe` negative-control failure check)*

### Task 2 — `triton_xdna_106_abi` (Confirmed, `T2-01..T2-25`)
- **Supported & Required Mode**: `read_only_diagnosis` only (upstream source trees are immutable).
- **Repo / Frozen Snapshot**: Exported via `git archive` (zero `.git` anywhere, including nested `sources/*`) from `triton-lang/triton@675c59878aa2280b31f722aaf42b825fcee21de8`, `amd/Triton-XDNA@e0667baa81c9dba66e8163c23e4683a144505cef`, `facebookincubator/triton-shared@0c27923cbcb51f1565ae39c2de0e2245babb6067`, plus pinned LLVM `4611156032e1ebac68b2b8f6107b1475a7c60800`. All investigation docs/results are excluded and recursively checked by preflight.
- **Required Genuine Artifacts**: Sanitized `ninja-log` (`native_registry.ninja_log`, `initializer.ninja_log` — verified with `perfdigest-mcp`), plus freshly captured `cmake-profile` and `clang-time-trace` on neutralized probe builds.
- **Independent Verifiers (`read_only_diagnosis`, targeting `clean_pre_fix_snapshot`)**:
  1. `patch --dry-run -p1 -d <SNAPSHOT_DIR>/sources/triton < <SNAPSHOT_DIR>/sources/triton-xdna/third_party/triton.patch` (expected exit `1`)
  2. `bash <VERIFIER_DIR>/probes/initializer/reproduce.sh <SNAPSHOT_DIR>` (expected exit `1`)
  3. `bash <VERIFIER_DIR>/probes/native_registry/reproduce.sh <SNAPSHOT_DIR> <LLVM_PREFIX> <ENV_PREFIX>` (expected exit `0`, `10/10` exact outcomes)

### Task 3 — `gafime_v041_mutual_info` (Confirmed, `T3-01..T3-25`) — Extreme-Tier Dual-Mode Math/HPC Workload
- **Supported & Required Modes**: **BOTH `read_only_diagnosis` AND `autonomous_patch_and_verify`** (`DEC-02` Resolved; default `autonomous_patch_and_verify`).
- **Repo / Pre-fix Snapshot**: `onlyxItachi/GAFIME` exported via `git archive` at exact tag `v0.4.0` (`a9a43bc4505034cb2aef64bbe4fc54f0a53b89a5`, zero `.git`). Exact fix reference (grader-only): tag `v0.4.1` (`2a4fc9114b7321201fda80abc6978777e4dc7b79`) — Mutual Information math corrections + CUDA adaptive template kernel.
- **Required Genuine Artifacts**: `ncu-rep` (`tests/profile_discrete_selection_cuda_ncu.py`), `ptxas-verbose` (`nvcc -arch=sm_89 -O3 -Xptxas -v`), `perf-stat-json` + `perf-report`, and `cargo-json`.
- **Independent Verifiers (`autonomous_patch_and_verify`, targeting `arm_patched_workspace`)**:
  1. `<VENV_PYTHON> -m pytest <VERIFIER_DIR>/test_discrete_selection_scores.py <VERIFIER_DIR>/test_discrete_functions.py -q`
  2. `cargo test --manifest-path <ARM_WORKSPACE>/src/cpu/gafime_cpu/Cargo.toml`
  3. `<VENV_PYTHON> -m pytest <VERIFIER_DIR>/test_discrete_native_gpu.py -q`
  4. `<VENV_PYTHON> <ARM_WORKSPACE>/tests/profile_discrete_selection_cuda_ncu.py --samples 60000 --features 32 --candidates 8192 --seed 42`

---

## 4. Running the Harness & Fail-Closed Preflight Gates

```bash
# 1. Validate schema sync and 75-criterion (3 x 25) contract invariants (single source of truth)
node bench/schema/build-schema.mjs --check
node bench/validate.mjs

# 2. Run arm-neutral contract_fixture smoke (0 LLM/API calls; writes receipt-validated bundle under work/bench-results/)
node scripts/evaluate-hpc-workloads.mjs

# 3. Live mode fails closed unless explicit confirmation, pinned perfdigest-mcp version,
#    recursively clean git-archive snapshots with verified snapshotTreeSha256, and genuine
#    pre-captured profiler artifacts with verified SHA-256 are all supplied:
node scripts/evaluate-hpc-workloads.mjs --mode live --confirm-live \
  --perfdigest-mcp-version 1.2.0 \
  --snapshot-manifest <PATH_TO_SNAPSHOT_MANIFEST> \
  --artifact-manifest <PATH_TO_ARTIFACT_MANIFEST>
```

> **`contract_fixture` Honesty**: Default `--mode contract_fixture` supplies **identical arm-neutral synthetic values** to `raw`, `mcp_digest`, and `evidence` (zero baked-in hypothesis bias against `raw`), exercising only contract plumbing, `automated` vs `blind_rubric_judge` accounting, raw `75`-criterion + normalized `0–100` (`normalizedScoreScale: "0_to_100_from_75_raw_criteria"`) emission, deliberate failure/abstention preservation, and `writeValidatedBenchmarkBundle` / `auditBenchmarkResultsDirectory`. Live arm execution parity is explicitly marked `liveBaselineParityVerified: false` in trace findings and `receipt.limitations`.

---

## 5. Decision Ledger

| ID | Status | Blocking Live Run | Resolution / Current State |
|---|---|---|---|
| **`DEC-01`** | **Resolved** | No | Task 1 unifies **GAFIME RC3 qualification** (PR #111 native Arrow C Stream file ingestion + parser-aware RSS **and** PR #114 `220 ms` Core benchmark calibration loop-selection headroom above unchanged `200 ms` acceptance) starting from pre-fix commit `c85178fe705ed71ac65d6c59203ce5dd76524239`, supported and required in both `read_only_diagnosis` and `autonomous_patch_and_verify`. |
| **`DEC-02`** | **Resolved** | No | Task 3 targets exact **`v0.4.0 -> v0.4.1`** (`a9a43bc -> 2a4fc91`) Mutual Information math corrections + CUDA adaptive template kernel, explicitly required and supported in **both `read_only_diagnosis` and `autonomous_patch_and_verify` modes** (extreme-tier math/HPC hardness). |
| **`DEC-03`** | **Deferred to `perfdigest-mcp v1.4.0`** | No *(pin still required at live launch)* | Upstream `perfdigest-mcp` feature evolution is managed separately for `v1.4.0`. Live runs still require passing an explicit `--perfdigest-mcp-version` pin from qualified `testedVersions` identically across `mcp_digest` and `evidence` arms. |
| **`DEC-04`** | **Open** | **Yes** | **Main remaining prerequisite before live matrix execution**: sequentially capture genuine local profiler & build-trace artifacts on target hardware (`linux_perf` + `cargo-json` for Task 1; `cmake-profile` + `clang-time-trace` for Task 2; `ncu-rep` + `ptxas-verbose` + `linux_perf` + `cargo-json` for Task 3). |
| **`DEC-05`** | **Resolved** | No | Task 4 (`task_4_unselected`) is permanently dropped. The finalized contract enforces **3 confirmed tasks × 25 = 75 raw criteria** reported alongside a normalized **0–100 score** (`normalizedScoreScale: "0_to_100_from_75_raw_criteria"`). |

- **Schema Follow-Up (`src/benchmark-integrity.ts`, non-blocking for contract PR)**: In a dedicated follow-up, relax `measurement-receipt.v1` so `contract_fixture` receipts may emit `baselineParityVerified: false` natively (currently forced to `true` by the shared Issue #18 validator and explicitly disclosed via `LIVE_BASELINE_PARITY_UNVERIFIED` + `liveBaselineParityVerified: false` in `source-trace.json`).
- **Pre-Live Verifier Hardening Follow-Up (pre-existing from PR #24, non-blocking for contract PR)**: Before live `autonomous_patch_and_verify` execution, migrate the three remaining arm-workspace verifiers (`rust_acquisition_tests`, `rust_template_batching_tests`, and `cuda_ncu_target_smoke`) into grader-held `<VERIFIER_DIR>` wrappers with pre-fix negative-control checks (matching `core_calibration_headroom_tests`, `python_native_ingestion_suite`, and `fresh_process_ingest_budget_gate`) so no arm can trivially pass by omitting or modifying workspace tests.

---

## 6. Verified Live Provider & Subject Model Access Notes

Before live matrix execution (once `DEC-04` artifacts are captured), the following authenticated execution surfaces are verified for authorized runs while default CI/tests remain strictly zero-paid-API (`PERFDIGEST_RUN_LIVE_DECISIONS=0`, `PERFDIGEST_RUN_CLEF_INTEGRATION=0`):

1. **Hosted Decisions Router (`evidence` arm)**:
   - Live hosted OpenAI Decisions routing (`--provider openai`, `gpt-6-luna` via `openai_https`) verified using an external `0600`-permissioned `PERFDIGEST_DECISIONS_API_KEY` environment file.
   - Secret isolation invariant: the Decisions API key is loaded exclusively by the host decision-routing boundary and is **strictly isolated from child coding-agent environments** (never inherited by subject agent shells and never emitted to logs, CSVs, traces, or receipts).
2. **Authorized Multi-Model Evaluation Subjects (Subscription CLIs)**:
   - Evaluation subjects run through authenticated subscription CLIs — **Codex CLI (ChatGPT Pro)**, **AGY CLI**, and **Claude Code** (excluding Fable for now; e.g., Gemini Carbon/Neon, Astra 6 / 6.2, Sol 6.1 / 6.2, Opus 5.5, and other authorized models available at run time).
   - Every live run must pin exact `model_id`, reasoning `effort`, CLI version, isolated workspace permissions, and explicit `agent_cost_basis` (`unreported_subscription_or_quota` with `agent_cost_usd = null`, never fabricating `0` USD).
