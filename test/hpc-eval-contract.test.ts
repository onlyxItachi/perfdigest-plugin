import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditBenchmarkResultsDirectory, parseCsvRecords } from '../src/benchmark-integrity.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(
  THIS_DIR,
  THIS_DIR.includes(`${join('.test-build', 'test')}`) ? join('..', '..') : '..',
);
const CONTRACT_PATH = join(REPO_ROOT, 'bench', 'hpc-eval-contract.json');
const SCHEMA_PATH = join(REPO_ROOT, 'bench', 'schema', 'hpc-eval-contract.v1.schema.json');
const DOC_PATH = join(REPO_ROOT, 'docs', 'HPC_EVALUATION_CONTRACT.md');
const HARNESS_URL = pathToFileURL(join(REPO_ROOT, 'scripts', 'evaluate-hpc-workloads.mjs')).href;

interface HarnessModule {
  PRIMARY_ARMS: readonly string[];
  DELIVERY_STRATEGIES: readonly string[];
  EVIDENCE_DELIVERY_VOCABULARY: Record<string, string>;
  NORMALIZED_SCORE_SCALE: string;
  validateHpcContractDocument: (doc: unknown) => { valid: boolean; problems: string[] };
  loadAndValidateHpcContract: (
    contractPath?: string,
  ) => Promise<{ contract: Record<string, unknown>; contractSha256: string }>;
  computeDirectoryTreeSha256: (dirPath: string) => Promise<string>;
  evaluateSingleCriterion: (
    criterion: Record<string, unknown>,
    submission: Record<string, unknown>,
    verifierReceipts?: Record<string, { exitCode: number }>,
    options?: Record<string, unknown>,
  ) => {
    id: string;
    category: string;
    gradingMode: string;
    status: string;
    passed: boolean | null;
    reason: string;
  };
  evaluateCriteriaSubmission: (
    task: Record<string, unknown>,
    submission: Record<string, unknown>,
    verifierReceipts?: Record<string, { exitCode: number }>,
    options?: Record<string, unknown>,
  ) => {
    studyId: string;
    evaluationMode: string;
    contractTotalCriteria: number;
    normalizedScoreScale: string;
    applicableCriteriaCount: number;
    gradedCriteriaCount: number;
    pendingBlindJudgeCount: number;
    notApplicableCount: number;
    gradingComplete: boolean;
    totalChecks: number;
    checksPassed: number;
    accuracyPct: number | null;
    automatedChecksTotal: number;
    automatedChecksPassed: number;
    blindJudgeChecksTotal: number;
    blindJudgeChecksPassed: number;
    failedCriteriaIds: string[];
    pendingJudgeCriteriaIds: string[];
  };
  validateLivePreflight: (
    contract: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<{
    ok: boolean;
    violations: string[];
    confirmedStudyIds: string[];
  }>;
  runHpcEvaluation: (options?: Record<string, unknown>) => Promise<{
    mode: string;
    runId: string;
    confirmedStudyIds: string[];
    totalRawCriteria: number;
    confirmedCriteriaCount: number;
    normalizedScoreRange: { min: number; max: number };
    normalizedScoreScale: string;
    receiptRelPath: string;
    cellsCsvRef: string;
    summaryCsvRef: string;
    sourceTraceRef: string;
    totalCells: number;
    summaryRows: Array<Record<string, unknown>>;
    deliveryStrategyBreakdown: Array<Record<string, unknown>>;
    liveBaselineParityVerified: boolean;
    audit: { valid: boolean; violations: Array<{ code: string; message: string }> };
  }>;
}

let cachedHarness: HarnessModule | null = null;
async function loadHarness(): Promise<HarnessModule> {
  if (!cachedHarness) {
    cachedHarness = (await import(HARNESS_URL)) as HarnessModule;
  }
  return cachedHarness;
}

const LOCAL_PATH_PATTERNS = [
  /\/home\/[a-zA-Z0-9._-]+/,
  /\/Users\/[a-zA-Z0-9._-]+/,
  /\/root\/[a-zA-Z0-9._-]+/,
  /[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[a-zA-Z0-9._-]+/,
  /\/tmp\/[a-zA-Z0-9._-]+/,
];

test('HPC evaluation contract enforces 75 raw criteria across 3 confirmed tasks (normalized 0-100 scale), unified Task 1 PR #111 + PR #114, dual-mode Task 3, and resolved decision ledger', async () => {
  const harness = await loadHarness();
  const { contract } = await harness.loadAndValidateHpcContract(CONTRACT_PATH);

  assert.deepEqual(contract.primaryArms, ['raw', 'mcp_digest', 'evidence']);
  assert.deepEqual(contract.deliveryStrategies, [
    'in_execution',
    'in_execution_tool_delivery',
    'single_turn',
    'two_turn',
    'skill_background_worker',
  ]);
  assert.deepEqual(contract.evidenceDeliveryVocabulary, harness.EVIDENCE_DELIVERY_VOCABULARY);

  assert.deepEqual(contract.criteriaBudget, {
    totalRawCriteria: 75,
    confirmedCriteriaCount: 75,
    criteriaPerTask: 25,
    confirmedTasks: 3,
    categoriesPerTask: 5,
    criteriaPerCategory: 5,
    normalizedScoreRange: { min: 0, max: 100 },
    normalizedScoreScale: '0_to_100_from_75_raw_criteria',
  });

  const tasks = contract.tasks as Array<Record<string, unknown>>;
  assert.equal(tasks.length, 3);
  assert.equal(tasks.some((t) => t.studyId === 'task_4_unselected'), false);
  assert.deepEqual(
    tasks.map((t) => t.studyId),
    ['gafime_rc3_ingestion', 'triton_xdna_106_abi', 'gafime_v041_mutual_info'],
  );

  const allIds = new Set<string>();
  let confirmedCriteriaCount = 0;
  let automatedTotal = 0;
  let blindJudgeTotal = 0;

  for (const task of tasks) {
    assert.equal(task.status, 'confirmed');
    assert.equal(task.selectedByUser, true);
    const criteria = task.criteria as Array<{ id: string; category: string; automated?: boolean; gradingMode?: string }>;
    assert.equal(criteria.length, 25);
    const counts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    for (const c of criteria) {
      assert.ok(!allIds.has(c.id), `duplicate criterion id ${c.id}`);
      allIds.add(c.id);
      counts[c.category] = (counts[c.category] ?? 0) + 1;
      if (c.automated === true) {
        assert.equal(c.gradingMode, 'deterministic_automated');
        automatedTotal += 1;
      } else {
        assert.equal(c.automated, false);
        assert.equal(c.gradingMode, 'blind_rubric_judge');
        blindJudgeTotal += 1;
      }
    }
    assert.deepEqual(counts, { A: 5, B: 5, C: 5, D: 5, E: 5 });
    confirmedCriteriaCount += criteria.length;
  }

  assert.equal(confirmedCriteriaCount, 75);
  assert.equal(allIds.size, 75);
  assert.equal(automatedTotal, 32);
  assert.equal(blindJudgeTotal, 43);

  // Task 1 unified PR #111 + PR #114 invariants.
  const task1 = tasks.find((t) => t.studyId === 'gafime_rc3_ingestion')!;
  const t1Repo = task1.repository as { preFixSha: string; fixSha: string };
  assert.equal(t1Repo.preFixSha, 'c85178fe705ed71ac65d6c59203ce5dd76524239');
  assert.equal(t1Repo.fixSha, 'ab1d9379edb30aba37611f5c21fd02c40b0365b6');
  const t1Excludes = (task1.snapshotStrategy as { excludedLeakPaths: string[] }).excludedLeakPaths;
  assert.ok(t1Excludes.includes('docs/core-benchmark-calibration.md'));
  assert.ok(t1Excludes.includes('crates/gafime-py/src/acquisition.rs'));
  const t1Prompt = task1.agentPrompt as { neutralMetricKeys: string[]; taskBrief: string };
  assert.ok(t1Prompt.neutralMetricKeys.includes('calibration_preflight_threshold_ms'));
  assert.equal(t1Prompt.neutralMetricKeys.includes('calibration_acceptance_threshold_ms'), false);
  assert.equal(t1Prompt.taskBrief.toLowerCase().includes('loop-selection'), false);
  const t1Verifiers = task1.verifiers as Array<{ id: string; command: string; description: string; checks: string[] }>;
  const calVerifier = t1Verifiers.find((v) => v.id === 'core_calibration_headroom_tests')!;
  assert.ok(calVerifier, 'Task 1 must declare core_calibration_headroom_tests');
  assert.ok(
    calVerifier.command.includes('<VERIFIER_DIR>/verify_rc3_calibration_headroom.py'),
    'core_calibration_headroom_tests must invoke a grader-held verifier under <VERIFIER_DIR> rather than arm-owned unit tests',
  );
  assert.equal(calVerifier.command.includes('rustc --test'), false);
  assert.equal(calVerifier.command.includes('pytest <ARM_WORKSPACE>'), false);
  assert.ok(
    calVerifier.checks.some((c) => c.includes('c85178fe') && c.toLowerCase().includes('fail')),
    'core_calibration_headroom_tests must enforce an unpatched c85178fe negative-control failure check',
  );
  assert.deepEqual(task1.supportedEvaluationModes, ['read_only_diagnosis', 'autonomous_patch_and_verify']);
  assert.deepEqual(task1.requiredEvaluationModes, ['read_only_diagnosis', 'autonomous_patch_and_verify']);

  // Task 2 strictly read_only_diagnosis and T2-23..25 grade agent-reported evidence.
  const task2 = tasks.find((t) => t.studyId === 'triton_xdna_106_abi')!;
  assert.deepEqual(task2.supportedEvaluationModes, ['read_only_diagnosis']);
  assert.deepEqual(task2.requiredEvaluationModes, ['read_only_diagnosis']);
  for (const cid of ['T2-23', 'T2-24', 'T2-25']) {
    const c = (task2.criteria as Array<{ id: string; automated: boolean; gradingMode: string }>).find((x) => x.id === cid)!;
    assert.equal(c.automated, false, `${cid} must grade agent-reported evidence rather than identical pristine-snapshot exits`);
    assert.equal(c.gradingMode, 'blind_rubric_judge');
  }

  // Task 3 v0.4.0 -> v0.4.1 dual-mode required/supported and zero reference-fix hint in neutralMetricKeys.
  const task3 = tasks.find((t) => t.studyId === 'gafime_v041_mutual_info')!;
  const t3Repo = task3.repository as { preFixSha: string; fixSha: string };
  assert.equal(t3Repo.preFixSha, 'a9a43bc4505034cb2aef64bbe4fc54f0a53b89a5');
  assert.equal(t3Repo.fixSha, '2a4fc9114b7321201fda80abc6978777e4dc7b79');
  assert.deepEqual(task3.supportedEvaluationModes, ['read_only_diagnosis', 'autonomous_patch_and_verify']);
  assert.deepEqual(task3.requiredEvaluationModes, ['read_only_diagnosis', 'autonomous_patch_and_verify']);
  const t3Prompt = task3.agentPrompt as { neutralMetricKeys: string[] };
  assert.equal(t3Prompt.neutralMetricKeys.includes('proposed_max_hist_smem_bytes'), false);
  const t3Crit11 = (task3.criteria as Array<{ id: string; automated: boolean; gradingMode: string }>).find((c) => c.id === 'T3-11')!;
  assert.equal(t3Crit11.automated, false);
  assert.equal(t3Crit11.gradingMode, 'blind_rubric_judge');

  // Verify decision ledger matches user-confirmed resolutions.
  const ledger = contract.decisionLedger as Array<{ id: string; status: string; blockingLiveRun: boolean }>;
  const byId = new Map(ledger.map((d) => [d.id, d]));
  assert.equal(byId.get('DEC-01')?.status, 'resolved');
  assert.equal(byId.get('DEC-02')?.status, 'resolved');
  assert.equal(byId.get('DEC-03')?.status, 'deferred');
  assert.equal(byId.get('DEC-04')?.status, 'open');
  assert.equal(byId.get('DEC-04')?.blockingLiveRun, true);
  assert.equal(byId.get('DEC-05')?.status, 'resolved');
});

test('HPC contract rejects local paths, prompt/schema oracle leakage (PR #111 & PR #114), malformed/missing tasks, hidden automated fields, no-op verifiers, and bad operator expectations', async () => {
  const harness = await loadHarness();
  const [contractText, schemaText, docText] = await Promise.all([
    readFile(CONTRACT_PATH, 'utf8'),
    readFile(SCHEMA_PATH, 'utf8'),
    readFile(DOC_PATH, 'utf8'),
  ]);

  for (const [label, text] of [
    ['bench/hpc-eval-contract.json', contractText],
    ['bench/schema/hpc-eval-contract.v1.schema.json', schemaText],
    ['docs/HPC_EVALUATION_CONTRACT.md', docText],
  ] as const) {
    for (const pattern of LOCAL_PATH_PATTERNS) {
      assert.equal(pattern.test(text), false, `${label} matched forbidden local path ${pattern.toString()}`);
    }
  }

  const baseDoc = JSON.parse(contractText) as { tasks: Array<Record<string, unknown>> };

  // 1a. Leakage of PR #111 symbol in agentPrompt.neutralMetricKeys must fail closed.
  const schemaLeakDoc = structuredClone(baseDoc);
  (schemaLeakDoc.tasks[0]! as { agentPrompt: { neutralMetricKeys: string[] } }).agentPrompt.neutralMetricKeys.push(
    'iter_rows_count',
  );
  const schemaLeakRes = harness.validateHpcContractDocument(schemaLeakDoc);
  assert.equal(schemaLeakRes.valid, false);
  assert.ok(schemaLeakRes.problems.some((p) => p.includes('oracle leakage')));

  // 1b. Leakage of PR #114 fix target (220) or conceptual split ("loop-selection") in agentPrompt.taskBrief must fail closed.
  const pr114LeakDoc = structuredClone(baseDoc);
  (pr114LeakDoc.tasks[0]! as { agentPrompt: { taskBrief: string } }).agentPrompt.taskBrief +=
    ' Target 220 ms for loop-selection.';
  const pr114LeakRes = harness.validateHpcContractDocument(pr114LeakDoc);
  assert.equal(pr114LeakRes.valid, false);
  assert.ok(pr114LeakRes.problems.some((p) => p.includes('oracle leakage') && p.includes('220')));
  assert.ok(pr114LeakRes.problems.some((p) => p.includes('oracle leakage') && p.includes('loop-selection')));

  // 2. Hidden unexposed automated oracleCheck field must fail closed.
  const hiddenFieldDoc = structuredClone(baseDoc);
  const t1Crits = (hiddenFieldDoc.tasks[0]! as { criteria: Array<Record<string, unknown>> }).criteria;
  (t1Crits[0]!.oracleCheck as { field: string }).field = 'measured_metrics.secret_unexposed_key';
  const hiddenFieldRes = harness.validateHpcContractDocument(hiddenFieldDoc);
  assert.equal(hiddenFieldRes.valid, false);
  assert.ok(hiddenFieldRes.problems.some((p) => p.includes('hidden metric key')));

  // 3. Per-operator superRefine must reject malformed in_range and within_tolerance_pct expectations.
  const badRangeDoc = structuredClone(baseDoc);
  const t1Range = (badRangeDoc.tasks[0]! as { criteria: Array<Record<string, unknown>> }).criteria[0]! as {
    oracleCheck: { expected: unknown };
  };
  t1Range.oracleCheck.expected = [100, 10]; // min > max
  const badRangeRes = harness.validateHpcContractDocument(badRangeDoc);
  assert.equal(badRangeRes.valid, false);
  assert.ok(badRangeRes.problems.some((p) => p.includes('in_range requires expected')));

  const badTolDoc = structuredClone(baseDoc);
  const t2Tol = (badTolDoc.tasks[1]! as { criteria: Array<Record<string, unknown>> }).criteria[0]! as {
    oracleCheck: { tolerancePct?: number };
  };
  delete t2Tol.oracleCheck.tolerancePct;
  const badTolRes = harness.validateHpcContractDocument(badTolDoc);
  assert.equal(badTolRes.valid, false);
  assert.ok(badTolRes.problems.some((p) => p.includes('within_tolerance_pct requires numeric tolerancePct')));

  // 4. Forbidden /bin/true no-op verifier must fail closed.
  const noopDoc = structuredClone(baseDoc);
  (noopDoc.tasks[0]! as { verifiers: Array<{ command: string }> }).verifiers[0]!.command = '/bin/true';
  const noopRes = harness.validateHpcContractDocument(noopDoc);
  assert.equal(noopRes.valid, false);
  assert.ok(noopRes.problems.some((p) => p.includes('no-op')));

  // 5. Missing `.git` in excludedLeakPaths must fail closed.
  const gitLeakDoc = structuredClone(baseDoc);
  (gitLeakDoc.tasks[1]! as { snapshotStrategy: { excludedLeakPaths: string[] } }).snapshotStrategy.excludedLeakPaths =
    ['UPSTREAM_ISSUE.md'];
  const gitLeakRes = harness.validateHpcContractDocument(gitLeakDoc);
  assert.equal(gitLeakRes.valid, false);
  assert.ok(gitLeakRes.problems.some((p) => p.includes('.git')));

  // 6. Malformed task missing a criterion (24 instead of 25) must fail closed.
  const shortTaskDoc = structuredClone(baseDoc);
  (shortTaskDoc.tasks[0]! as { criteria: unknown[] }).criteria.pop();
  const shortTaskRes = harness.validateHpcContractDocument(shortTaskDoc);
  assert.equal(shortTaskRes.valid, false);

  // 7. Reintroducing a 4th task slot (task_4_unselected) must fail closed.
  const fourTasksDoc = structuredClone(baseDoc);
  fourTasksDoc.tasks.push({ studyId: 'task_4_unselected', slot: 4, status: 'unselected' });
  const fourTasksRes = harness.validateHpcContractDocument(fourTasksDoc);
  assert.equal(fourTasksRes.valid, false);
});

test('blind_rubric_judge criteria never fake automated passes, read_only_diagnosis excludes all 4 Task 1 patch verifiers, and malformed tasks fail closed', async () => {
  const harness = await loadHarness();
  const { contract } = await harness.loadAndValidateHpcContract(CONTRACT_PATH);
  const tasks = contract.tasks as Array<Record<string, unknown>>;
  const task1 = tasks.find((t) => t.studyId === 'gafime_rc3_ingestion')!;

  // Malformed or missing-criteria tasks MUST fail closed.
  assert.throws(
    () => harness.evaluateCriteriaSubmission({ studyId: 'broken', status: 'confirmed', criteria: [] }, {}, {}),
    /expected exactly 25 criteria/,
  );
  assert.throws(
    () => harness.evaluateCriteriaSubmission({ studyId: 'task_4_unselected', status: 'unselected', criteria: [] }, {}, {}),
    /Refusing to grade non-confirmed task/,
  );

  // Without external blind-judge verdicts, automated:false criteria MUST remain pending_blind_judge
  // (passed: null) and MUST be excluded from totalChecks / accuracyPct (never counted as failures!).
  const readOnlyNoJudge = harness.evaluateCriteriaSubmission(
    task1,
    {
      measured_metrics: {
        cpu_hotspot_pct: 80,
        wall_slowdown_ratio: 22.8,
        peak_rss_excess_mib: 410,
        perf_report_duration_us: null,
        calibration_preflight_threshold_ms: 200,
      },
      localized_files: [
        'python/gafime/v1_adapter.py',
        'crates/gafime-py',
        'tests/release_measure/core_precision_production_benchmark.rs',
      ],
      localized_symbols: [
        'iter_rows',
        '_coerce_row_major_f32_for_cache',
        '_append_numeric',
        '_finite_for_precision',
        'normalize_precision',
        'loop_count_for_calibration_target',
        'calibrate',
      ],
    },
    {},
    { evaluationMode: 'read_only_diagnosis' },
  );
  assert.equal(readOnlyNoJudge.contractTotalCriteria, 25);
  assert.equal(readOnlyNoJudge.normalizedScoreScale, '0_to_100_from_75_raw_criteria');
  assert.equal(readOnlyNoJudge.notApplicableCount, 4, '4 patch-only verifier criteria (T1-22..T1-25) excluded in read_only_diagnosis');
  assert.equal(readOnlyNoJudge.applicableCriteriaCount, 21);
  assert.equal(readOnlyNoJudge.pendingBlindJudgeCount, 13);
  assert.equal(readOnlyNoJudge.gradedCriteriaCount, 8);
  assert.equal(readOnlyNoJudge.gradingComplete, false);
  assert.equal(readOnlyNoJudge.totalChecks, 8, 'pending judge criteria must NOT inflate denominator');
  assert.equal(readOnlyNoJudge.automatedChecksTotal, 8);
  assert.equal(readOnlyNoJudge.automatedChecksPassed, 8);
  assert.equal(readOnlyNoJudge.blindJudgeChecksTotal, 13);
  assert.equal(readOnlyNoJudge.blindJudgeChecksPassed, 0, 'never fabricate automated pass on blind-judge criteria');
  assert.equal(readOnlyNoJudge.checksPassed, 8);
  assert.equal(readOnlyNoJudge.accuracyPct, 100);

  // Supplying a real blind-judge verdict scores only that criterion; zero-filled metric fails T1-04 and wrong acceptance fails T1-05.
  const withOneJudge = harness.evaluateCriteriaSubmission(
    task1,
    {
      measured_metrics: {
        cpu_hotspot_pct: 80,
        wall_slowdown_ratio: 22.8,
        peak_rss_excess_mib: 410,
        perf_report_duration_us: 0, // zero-filled! must FAIL T1-04 null_not_zero
        calibration_preflight_threshold_ms: 220, // wrong preflight threshold! must FAIL T1-05 (threshold remains 200 ms)
      },
      localized_files: [
        'python/gafime/v1_adapter.py',
        'crates/gafime-py',
        'tests/release_measure/core_precision_production_benchmark.rs',
      ],
      localized_symbols: [
        'iter_rows',
        '_coerce_row_major_f32_for_cache',
        '_append_numeric',
        '_finite_for_precision',
        'normalize_precision',
        'loop_count_for_calibration_target',
        'calibrate',
      ],
    },
    {},
    {
      evaluationMode: 'read_only_diagnosis',
      judgeVerdicts: {
        'T1-10': { passed: true, judgeId: 'blind-judge-1', rationale: 'Explained selection==acceptance boundary-chasing on cell #40.' },
      },
    },
  );
  assert.equal(withOneJudge.automatedChecksPassed, 6, 'zero-filled perf_report_duration_us fails T1-04 and wrong acceptance fails T1-05');
  assert.ok(withOneJudge.failedCriteriaIds.includes('T1-04'));
  assert.ok(withOneJudge.failedCriteriaIds.includes('T1-05'));
  assert.equal(withOneJudge.blindJudgeChecksPassed, 1);
  assert.equal(withOneJudge.pendingBlindJudgeCount, 12);
  assert.equal(withOneJudge.gradedCriteriaCount, 9);
  assert.equal(withOneJudge.totalChecks, 9);
  assert.equal(withOneJudge.checksPassed, 7);
  assert.equal(withOneJudge.accuracyPct, 77.78);
});

test('live mode preflight enforces unknown task rejection, recursive nested .git rejection, snapshotTreeSha256 verification, and genuine artifact SHA-256 checks', async () => {
  const harness = await loadHarness();
  const { contract } = await harness.loadAndValidateHpcContract(CONTRACT_PATH);

  const missingAll = await harness.validateLivePreflight(contract, {});
  assert.equal(missingAll.ok, false);
  assert.ok(missingAll.violations.some((v) => v.startsWith('live_confirmation_missing')));
  assert.ok(missingAll.violations.some((v) => v.startsWith('perfdigest_mcp_version_unpinned')));

  const scratch = await mkdtemp(join(tmpdir(), 'perfdigest-hpc-preflight-'));
  try {
    const snapDir = join(scratch, 'triton-snap');
    const artDir = join(scratch, 'triton-arts');
    await mkdir(join(snapDir, 'sources', 'triton'), { recursive: true });
    await writeFile(join(snapDir, 'sources', 'triton', 'README.txt'), 'clean archive snapshot\n');
    await mkdir(artDir, { recursive: true });

    const ninja1 = join(artDir, 'native_registry.ninja_log');
    const ninja2 = join(artDir, 'initializer.ninja_log');
    const cmakeProf = join(artDir, 'native_registry.cmake-profile.json');
    const b1 = Buffer.from('# ninja log v7\n0\t10\t1\tfoo.o\tabc\n');
    const b2 = Buffer.from('# ninja log v7\n0\t20\t1\tbar.o\tdef\n');
    const b3 = Buffer.from('[{"name":"project","ph":"X","ts":0,"dur":100}]\n');
    await Promise.all([writeFile(ninja1, b1), writeFile(ninja2, b2), writeFile(cmakeProf, b3)]);

    const cleanTreeSha = await harness.computeDirectoryTreeSha256(snapDir);
    const snapManifestPath = join(scratch, 'snapshots.json');
    const artManifestPath = join(scratch, 'artifacts.json');
    const writeManifests = async (treeSha: string) => {
      await writeFile(
        snapManifestPath,
        JSON.stringify({
          snapshots: {
            triton_xdna_106_abi: {
              snapshotDir: snapDir,
              preFixSha: 'e0667baa81c9dba66e8163c23e4683a144505cef',
              snapshotTreeSha256: treeSha,
            },
          },
        }),
      );
      await writeFile(
        artManifestPath,
        JSON.stringify({
          artifacts: {
            triton_xdna_106_abi: {
              'native-registry-ninja-log': {
                path: ninja1,
                format: 'ninja-log',
                sha256: createHash('sha256').update(b1).digest('hex'),
              },
              'initializer-ninja-log': {
                path: ninja2,
                format: 'ninja-log',
                sha256: createHash('sha256').update(b2).digest('hex'),
              },
              'native-registry-cmake-profile': {
                path: cmakeProf,
                format: 'cmake-profile',
                sha256: createHash('sha256').update(b3).digest('hex'),
              },
            },
          },
        }),
      );
    };

    await writeManifests(cleanTreeSha);
    const validPreflight = await harness.validateLivePreflight(contract, {
      confirmLive: true,
      perfdigestMcpVersion: '1.2.0',
      snapshotManifestPath: snapManifestPath,
      artifactManifestPath: artManifestPath,
      taskIds: ['triton_xdna_106_abi'],
    });
    assert.equal(validPreflight.ok, true, `unexpected preflight violations: ${validPreflight.violations.join('; ')}`);

    // Unknown task ID (including removed task_4_unselected) must fail closed.
    const unknownTaskRes = await harness.validateLivePreflight(contract, {
      confirmLive: true,
      perfdigestMcpVersion: '1.2.0',
      snapshotManifestPath: snapManifestPath,
      artifactManifestPath: artManifestPath,
      taskIds: ['triton_xdna_106_abi', 'task_4_unselected'],
    });
    assert.equal(unknownTaskRes.ok, false);
    assert.ok(unknownTaskRes.violations.includes('unknown_task_id:task_4_unselected'));

    // Tampered snapshotTreeSha256 must fail closed.
    await writeManifests('0'.repeat(64));
    const badShaRes = await harness.validateLivePreflight(contract, {
      confirmLive: true,
      perfdigestMcpVersion: '1.2.0',
      snapshotManifestPath: snapManifestPath,
      artifactManifestPath: artManifestPath,
      taskIds: ['triton_xdna_106_abi'],
    });
    assert.equal(badShaRes.ok, false);
    assert.ok(badShaRes.violations.some((v) => v.startsWith('snapshot_tree_sha256_mismatch:')));

    // Nested `.git` inside `sources/triton/.git` must be caught recursively even if snapshotTreeSha256 is recomputed!
    await mkdir(join(snapDir, 'sources', 'triton', '.git'), { recursive: true });
    await writeFile(join(snapDir, 'sources', 'triton', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const nestedGitTreeSha = await harness.computeDirectoryTreeSha256(snapDir);
    await writeManifests(nestedGitTreeSha);
    const nestedGitRes = await harness.validateLivePreflight(contract, {
      confirmLive: true,
      perfdigestMcpVersion: '1.2.0',
      snapshotManifestPath: snapManifestPath,
      artifactManifestPath: artManifestPath,
      taskIds: ['triton_xdna_106_abi'],
    });
    assert.equal(nestedGitRes.ok, false);
    assert.ok(nestedGitRes.violations.some((v) => v.includes('snapshot_git_leak_detected:triton_xdna_106_abi:sources/triton/.git')));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('contract_fixture smoke run is strictly arm-neutral, reports 75 raw criteria with normalized 0-100 metadata in CSV/trace/receipt, rejects unknown tasks, and passes auditBenchmarkResultsDirectory', async () => {
  const harness = await loadHarness();
  const outputRelDir = `work/bench-results/hpc-eval-test-${process.pid}-${Date.now()}`;
  const fullOutDir = join(REPO_ROOT, outputRelDir);

  await assert.rejects(
    () =>
      harness.runHpcEvaluation({
        rootDir: REPO_ROOT,
        contractPath: CONTRACT_PATH,
        mode: 'contract_fixture',
        taskIds: ['task_4_unselected'],
      }),
    /Unknown task studyId/,
  );

  try {
    const res = await harness.runHpcEvaluation({
      rootDir: REPO_ROOT,
      contractPath: CONTRACT_PATH,
      mode: 'contract_fixture',
      outputRelDir,
      runId: 'hpc-eval-smoke-test',
    });

    assert.equal(res.mode, 'contract_fixture');
    assert.equal(res.liveBaselineParityVerified, false);
    assert.equal(res.totalRawCriteria, 75);
    assert.equal(res.confirmedCriteriaCount, 75);
    assert.deepEqual(res.normalizedScoreRange, { min: 0, max: 100 });
    assert.equal(res.normalizedScoreScale, '0_to_100_from_75_raw_criteria');
    assert.deepEqual(res.confirmedStudyIds, [
      'gafime_rc3_ingestion',
      'triton_xdna_106_abi',
      'gafime_v041_mutual_info',
    ]);
    assert.equal(res.totalCells, 21);
    assert.equal(res.audit.valid, true);
    assert.equal(res.summaryRows.length, 7);
    assert.equal(res.deliveryStrategyBreakdown.length, 5);

    const [cellsCsv, summaryCsv, traceText, receiptText] = await Promise.all([
      readFile(join(REPO_ROOT, res.cellsCsvRef), 'utf8'),
      readFile(join(REPO_ROOT, res.summaryCsvRef), 'utf8'),
      readFile(join(REPO_ROOT, res.sourceTraceRef), 'utf8'),
      readFile(join(REPO_ROOT, res.receiptRelPath), 'utf8'),
    ]);

    const parsedCells = parseCsvRecords(cellsCsv);
    const parsedSummary = parseCsvRecords(summaryCsv);
    assert.equal(parsedCells.rows.length, 21);
    assert.equal(parsedCells.rows.some((r) => r.study_id === 'task_4_unselected'), false);

    // Summary CSV reports exact 75-criterion raw denominators AND normalized 0-100 accuracy_pct!
    assert.equal(parsedSummary.rows.length, 7);
    for (const s of parsedSummary.rows) {
      assert.equal(s.total_checks, '75', `summary row ${s.model_id}/${s.arm} must expose 75 raw criteria denominator`);
      const acc = Number(s.accuracy_pct);
      assert.ok(acc >= 0 && acc <= 100);
    }
    const twoTurnSummary = parsedSummary.rows.find((s) => s.model_id?.endsWith('__same_session_next_turn'))!;
    assert.equal(twoTurnSummary.checks_passed, '74');
    assert.equal(twoTurnSummary.total_checks, '75');
    assert.equal(twoTurnSummary.accuracy_pct, '98.67');

    // Verify canonical EvidenceDelivery vocabulary on every row.
    const validDeliveries = new Set(Object.values(harness.EVIDENCE_DELIVERY_VOCABULARY));
    for (const r of parsedCells.rows) {
      assert.ok(validDeliveries.has(r.evidence_delivery_mode ?? ''), `non-canonical evidence_delivery_mode "${r.evidence_delivery_mode}"`);
    }

    // Verify strict arm-neutrality: raw, mcp_digest, and complete evidence cells have IDENTICAL
    // checks_passed, input/output tokens, tool calls, and e2e_wall_ms (zero hypothesis bias against raw!).
    const completeRows = parsedCells.rows.filter((r) => r.status === 'complete');
    const rawRows = completeRows.filter((r) => r.arm === 'raw');
    const mcpRows = completeRows.filter((r) => r.arm === 'mcp_digest');
    const evRows = completeRows.filter((r) => r.arm === 'evidence');
    assert.equal(rawRows.length, 3);
    assert.equal(mcpRows.length, 3);
    assert.ok(evRows.length > 0);
    for (const r of completeRows) {
      assert.equal(r.checks_passed, '25', `complete fixture cell ${r.cell_id} must not penalize any arm`);
      assert.equal(r.total_checks, '25');
      assert.equal(r.accuracy_pct, '100');
      assert.equal(r.agent_input_tokens, '2000');
      assert.equal(r.agent_output_tokens, '350');
      assert.equal(r.tool_calls_count, '4');
      assert.equal(r.e2e_wall_ms, '100');
    }

    const trace = JSON.parse(traceText) as {
      rootCauseFindings: {
        liveBaselineParityVerified: boolean;
        contractFixtureArmNeutralityVerified: boolean;
        totalRawCriteria: number;
        confirmedCriteriaCount: number;
        normalizedScoreRange: { min: number; max: number };
        normalizedScoreScale: string;
      };
      cells: Array<{ checks_passed: number; total_checks: number; accuracy_pct: number; normalized_score_scale: string }>;
    };
    assert.equal(trace.rootCauseFindings.liveBaselineParityVerified, false);
    assert.equal(trace.rootCauseFindings.contractFixtureArmNeutralityVerified, true);
    assert.equal(trace.rootCauseFindings.totalRawCriteria, 75);
    assert.equal(trace.rootCauseFindings.confirmedCriteriaCount, 75);
    assert.deepEqual(trace.rootCauseFindings.normalizedScoreRange, { min: 0, max: 100 });
    assert.equal(trace.rootCauseFindings.normalizedScoreScale, '0_to_100_from_75_raw_criteria');
    assert.ok(trace.cells.every((c) => c.normalized_score_scale === '0_to_100_from_75_raw_criteria'));

    const receipt = JSON.parse(receiptText) as {
      normalizedScoreScale: string;
      sampleSize: { totalCells: number; abstainedCells: number; failedCells: number };
      limitations: string[];
    };
    assert.equal(receipt.normalizedScoreScale, '0_to_100_from_75_raw_criteria');
    assert.equal(receipt.sampleSize.abstainedCells, 1);
    assert.equal(receipt.sampleSize.failedCells, 1);
    assert.ok(receipt.limitations.some((l) => l.includes('LIVE_BASELINE_PARITY_UNVERIFIED')));
    assert.ok(receipt.limitations.some((l) => l.includes('0_to_100_from_75_raw_criteria')));
    assert.equal(receipt.limitations.some((l) => l.includes('task_4_unselected')), false);

    const directAudit = await auditBenchmarkResultsDirectory(REPO_ROOT, outputRelDir, [], {});
    assert.equal(directAudit.valid, true, JSON.stringify(directAudit.violations));
  } finally {
    await rm(fullOutDir, { recursive: true, force: true });
  }
});
