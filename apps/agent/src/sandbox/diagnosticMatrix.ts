/**
 * Diagnostic_Matrix: fixed scenarios A-F for comparing browser configurations
 * (Requirement 11). Pure data and pure functions; no I/O and no dependency on
 * the production launch path.
 */

export type ScenarioId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export const SCENARIO_IDS: readonly ScenarioId[] = ['A', 'B', 'C', 'D', 'E', 'F'];

/** The six factors of which exactly one may differ in a comparison (Req 11.11). */
export const COMPARISON_FACTORS = [
  'driver',
  'engine',
  'fingerprintInjector',
  'egressIp',
  'profile',
  'inputMethod',
] as const;
export type ComparisonFactor = (typeof COMPARISON_FACTORS)[number];

export type ScenarioConfig = Record<ComparisonFactor, string>;

export interface ScenarioDefinition {
  id: ScenarioId;
  description: string;
  config: ScenarioConfig;
}

/** Fixed value used for factors that do not apply (e.g. no driver in plain Chrome). */
export const NONE = 'none';

const PROD_CONFIG: ScenarioConfig = {
  driver: 'playwright',
  engine: 'chrome-server',
  fingerprintInjector: NONE,
  egressIp: 'workspace-egress',
  profile: 'workspace-profile',
  inputMethod: 'screencast',
};

export const SCENARIOS: Readonly<Record<ScenarioId, ScenarioDefinition>> = {
  A: {
    id: 'A',
    description: "Local Chrome on the user's machine",
    config: {
      driver: NONE,
      engine: 'chrome-local',
      fingerprintInjector: NONE,
      egressIp: 'user-local',
      profile: 'local-profile',
      inputMethod: 'native',
    },
  },
  B: {
    id: 'B',
    description: 'Plain Chrome on the server via remote desktop, without Playwright',
    config: {
      driver: NONE,
      engine: 'chrome-server',
      fingerprintInjector: NONE,
      egressIp: 'workspace-egress',
      profile: 'workspace-profile',
      inputMethod: 'remote-desktop',
    },
  },
  C: {
    id: 'C',
    description: 'Same Chrome as B with Playwright attached',
    config: { ...PROD_CONFIG, inputMethod: 'remote-desktop' },
  },
  D: {
    id: 'D',
    description: 'Current production configuration',
    config: { ...PROD_CONFIG },
  },
  E: {
    id: 'E',
    description: 'D with Patchright as the driver',
    config: { ...PROD_CONFIG, driver: 'patchright' },
  },
  F: {
    id: 'F',
    description: 'D with Rebrowser-Playwright as the driver',
    config: { ...PROD_CONFIG, driver: 'rebrowser-playwright' },
  },
};

export function getScenario(id: ScenarioId): ScenarioDefinition {
  return SCENARIOS[id];
}

// ---------------------------------------------------------------------------
// Comparison (Req 11.11, 11.12)
// ---------------------------------------------------------------------------

export type CompareResult =
  | { ok: true; factor: ComparisonFactor }
  | { ok: false; error: string; differingFactors: ComparisonFactor[] };

export function differingFactors(a: ScenarioConfig, b: ScenarioConfig): ComparisonFactor[] {
  return COMPARISON_FACTORS.filter((f) => a[f] !== b[f]);
}

/** Allowed only when exactly one factor differs; otherwise lists all differing factors. */
export function compareScenarios(a: ScenarioConfig, b: ScenarioConfig): CompareResult {
  const diff = differingFactors(a, b);
  const [only] = diff;
  if (diff.length === 1 && only !== undefined) return { ok: true, factor: only };
  if (diff.length === 0) {
    return {
      ok: false,
      error: 'Comparison rejected: scenarios are identical, exactly one factor must differ',
      differingFactors: diff,
    };
  }
  return {
    ok: false,
    error: `Comparison rejected: ${diff.length} factors differ (${diff.join(', ')}), exactly one must differ`,
    differingFactors: diff,
  };
}

export function compareScenarioIds(a: ScenarioId, b: ScenarioId): CompareResult {
  return compareScenarios(SCENARIOS[a].config, SCENARIOS[b].config);
}

// ---------------------------------------------------------------------------
// Driver name check (Req 12.2). Local pure check to avoid depending on drivers/.
// ---------------------------------------------------------------------------

export const SUPPORTED_DRIVER_NAMES: readonly string[] = [
  'playwright',
  'patchright',
  'rebrowser-playwright',
];

export function isSupportedDriver(name: string): boolean {
  return SUPPORTED_DRIVER_NAMES.includes(name);
}

// ---------------------------------------------------------------------------
// Tests and results (Req 11.7, 11.13)
// ---------------------------------------------------------------------------

export type MatrixTestKind = 'reconnect-without-restart' | 'restart-with-persisted-profile';
export const MATRIX_TEST_KINDS: readonly MatrixTestKind[] = [
  'reconnect-without-restart',
  'restart-with-persisted-profile',
];

export type LoginSite = 'gmail' | 'instagram';
export const LOGIN_SITES: readonly LoginSite[] = ['gmail', 'instagram'];

export type TestOutcome = 'pass' | 'fail';

export interface MatrixTestSpec {
  scenario: ScenarioId;
  kind: MatrixTestKind;
  site: LoginSite;
}

/** Every scenario A-F x 2 test kinds x 2 sites = 24 login tests. */
export function listMatrixTests(): MatrixTestSpec[] {
  const out: MatrixTestSpec[] = [];
  for (const scenario of SCENARIO_IDS) {
    for (const kind of MATRIX_TEST_KINDS) {
      for (const site of LOGIN_SITES) out.push({ scenario, kind, site });
    }
  }
  return out;
}

export interface MatrixTestResult extends MatrixTestSpec {
  outcome: TestOutcome;
}

export type DiagnosticTool = 'creepjs' | 'rebrowser-bot-detector';

/** Diagnostic-only tool result; never counts as a login pass. */
export interface DiagnosticToolResult {
  scenario: ScenarioId;
  tool: DiagnosticTool;
  diagnosticOnly: true;
  data: unknown;
}

export function recordDiagnosticToolResult(
  scenario: ScenarioId,
  tool: DiagnosticTool,
  data: unknown,
): DiagnosticToolResult {
  return { scenario, tool, diagnosticOnly: true, data };
}

export interface MatrixReport {
  results: MatrixTestResult[];
  diagnosticTools: DiagnosticToolResult[];
}

export function createReport(): MatrixReport {
  return { results: [], diagnosticTools: [] };
}

/** Records a login test result (replaces an earlier result for the same test). */
export function recordTestResult(report: MatrixReport, result: MatrixTestResult): void {
  report.results = report.results.filter(
    (r) => !(r.scenario === result.scenario && r.kind === result.kind && r.site === result.site),
  );
  report.results.push(result);
}

export function recordToolResult(report: MatrixReport, r: DiagnosticToolResult): void {
  report.diagnosticTools.push(r);
}

/**
 * Number of login passes for a scenario. Counts only login test results;
 * CreepJS / Rebrowser Bot Detector entries are ignored by construction.
 */
export function countLoginPasses(report: MatrixReport, scenario?: ScenarioId): number {
  return report.results.filter(
    (r) => r.outcome === 'pass' && (scenario === undefined || r.scenario === scenario),
  ).length;
}
