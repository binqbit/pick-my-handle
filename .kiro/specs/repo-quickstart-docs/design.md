# Design Document

## Overview

This feature makes three coordinated changes so a first-time visitor can read the README, copy three commands, and have a working app within minutes:

1. **`.env.example` rewrite** — reduce the required input to one value (`OPENAI_API_KEY`), document every other setting with its real default, remove the unsupported `AGENT_USE_REAL_DISPLAY`, and change the documented default mode to `playwright`.
2. **`apps/agent/src/config.ts` default changes** — change the real default of `AGENT_MODE` from `mock` to `playwright` (with a fallback-and-warn path for invalid values instead of a silent fallback to `mock`), and add a one-line stdout startup summary and a conditional stderr missing-key message. `OPENAI_MODEL` (`gpt-6.2-sol`) and `AGENT_HEADED` (`false`) already match `.env.example`'s current values once `.env.example` is rewritten to those same values, so no code change is needed there beyond keeping them in sync.
3. **README rewrite** — introduction, Quick Start, configuration table, repository map, troubleshooting, and docs index, all cross-checked against the real repository instead of asserted independently.

A fourth, smaller change covers repository hygiene: `.gitignore` nested-path coverage for `.pmh`, confirming no `.env`/`.pmh` files are tracked, and a one-sentence "no license chosen" statement in the README (no `LICENSE` file exists today, and choosing one is a legal decision outside this feature's scope — see Design Decisions).

This is a documentation-and-configuration-defaults feature. There is no new runtime business logic beyond a handful of small, pure, newly-introduced functions in `config.ts` (mode resolution, missing-key detection, message formatting). Those pure functions are the right size and shape for property-based testing; the README and `.env.example` content is static prose checked with example-based structural tests that read the real files.

## Design Decisions

- **License**: add a sentence to the README stating no license has been chosen yet, rather than adding a `LICENSE` file. Picking an actual license is a legal/business decision for the maintainer, not something this docs feature should decide unilaterally. (Satisfies Requirement 10.5's second alternative.)
- **Invalid `AGENT_MODE` handling changes from "silent fallback to `mock`" to "fallback to `playwright` with a logged warning"**: Requirement 2.5 requires this explicitly. This is a behavior change, not just a docs change, so it is called out here and implemented in `config.ts`.
- **`OPENAI_MODEL` and `AGENT_HEADED` defaults**: the assumption confirmed during requirements review keeps `gpt-6.2-sol` as the documented/default model, and `.env.example`'s `AGENT_HEADED=false` is adopted as `config.ts`'s default (not `.env.example` changed to match code) — `false` headless-by-default is the right default for first run; the per-account visible session is still reachable through the Web_UI's live view regardless of this flag (see `docs/architecture.md` on the virtual-display behavior), so changing this default does not remove the "visible browser agent" capability.
- **Startup messages live in `config.ts` alongside the config it describes**, and are exposed as small pure functions (`resolveAgentMode`, `isKeyMissing`, `formatStartupSummary`, `formatMissingKeyMessage`) so `index.ts` only orchestrates calling them and printing the result. This keeps the testable logic out of `index.ts` and out of `console.log` call sites.
- **Settings consistency is enforced by one shared source-of-truth table**, not scattered assertions. A single test module builds `{ settingName: { configDefault, envExampleValue, readmeDefault? } }` by parsing `config.ts`'s defaults (via `loadConfig()` with `process.env` cleared), `.env.example` (via a small parser), and the README configuration table (via a small parser), then compares all three. Every "defaults must match" acceptance criterion (1.4, 2.2, 2.3, 2.4, 2.7, 6.1, 6.2, 6.3, 6.5, 6.6, 9.6, 9.7) is one row-set check against this table instead of a dozen near-duplicate tests.

## Architecture

No new services or processes. The change surface is three files plus their tests:

```mermaid
flowchart LR
    subgraph "Source of truth"
        CFG["apps/agent/src/config.ts\n(loadConfig, resolveAgentMode,\nisKeyMissing, formatStartupSummary,\nformatMissingKeyMessage)"]
    end
    subgraph "Generated/checked artifacts"
        ENV[".env.example"]
        README["README.md"]
    end
    subgraph "Consistency tests"
        T1["config.prop.mode.test.ts\n(Property 1)"]
        T2["config.prop.startup.test.ts\n(Properties 2-4)"]
        T3["settingsConsistency.static.test.ts\n(settings table, all three artifacts)"]
        T4["readme.static.test.ts\n(structure, links, directory map,\nscripts, troubleshooting)"]
        T5["gitignore.integration.test.ts\n(git check-ignore)"]
    end
    CFG --> T1
    CFG --> T2
    CFG --> T3
    ENV --> T3
    README --> T3
    README --> T4
    CFG -.default values must match.-> ENV
    ENV -.authoritative list.-> README
```

`index.ts` changes only to call the new formatting functions instead of building its summary string inline, and to print the missing-key message to `stderr` when applicable. `server.ts` is unaffected (it already builds the offline suggester correctly when `openAiApiKey` is `null`; Requirement 3.2's "offline suggester, no request sent" behavior already exists and is only re-verified by this feature's integration test, not reimplemented).

## Components and Interfaces

### `apps/agent/src/config.ts` additions

```ts
export type AgentMode = 'mock' | 'playwright' | 'debug';

/** Resolution of a raw AGENT_MODE string: the effective mode, plus a warning
 *  message when the raw value was invalid and non-empty (Req 2.1, 2.5). */
export interface ModeResolution {
  mode: AgentMode;
  /** Non-null exactly when the raw value was non-empty, non-whitespace, and
   *  not one of 'mock' | 'playwright' | 'debug'. Contains the raw value and
   *  the literal word "playwright". */
  warning: string | null;
}

/** Pure: for any raw string (including ''), resolve the effective AgentMode
 *  and an optional warning. Empty/whitespace-only -> playwright, no warning
 *  (the documented default, Req 2.1). 'mock' | 'playwright' | 'debug' ->
 *  identity, no warning. Anything else -> playwright, with a warning
 *  (Req 2.5). */
export function resolveAgentMode(raw: string | undefined): ModeResolution;

/** Pure: true when a value is unset, '', or only whitespace (Req 1.9, 3.1, 3.2). */
export function isKeyMissing(key: string | undefined | null): boolean;

/** Pure: builds the single stdout summary line (Req 3.3). Never contains the
 *  key value or any >3-char substring of it (Req 3.4) because it only ever
 *  receives the boolean presence, not the key. */
export function formatStartupSummary(info: {
  mode: AgentMode;
  host: string;
  port: number;
  openAiKeyPresent: boolean;
}): string;

/** Pure: builds the stderr missing-key message, or returns null when no
 *  message should be printed (mode !== 'playwright', or key present)
 *  (Req 3.1, 3.5). `envFilePath` is the absolute path that was loaded, or
 *  null when no .env file was found. */
export function formatMissingKeyMessage(info: {
  mode: AgentMode;
  keyMissing: boolean;
  envFilePath: string | null;
}): string | null;
```

`loadConfig()` changes its `mode` line from the current silent-fallback-to-`mock` to:

```ts
const { mode, warning } = resolveAgentMode(process.env.AGENT_MODE);
if (warning) console.warn(warning);
```

and its `AgentConfig` return value is unchanged in shape (still `mode: AgentMode`), so every existing caller (`server.ts`, tests) keeps working.

The `.env` file path resolution loop already in `config.ts` (the IIFE that walks up from `apps/agent/src`) is extended to capture and export the path it found (or `null`) as `loadedEnvFilePath` (a module-level export, read once at import time), so `index.ts` can pass it to `formatMissingKeyMessage` without re-implementing the search.

### `apps/agent/src/index.ts` changes

```ts
const config = loadConfig();
startAgentServer(config);

const missingKeyMsg = formatMissingKeyMessage({
  mode: config.mode,
  keyMissing: isKeyMissing(config.openAiApiKey),
  envFilePath: loadedEnvFilePath,
});
if (missingKeyMsg) console.error(missingKeyMsg);

console.log(
  formatStartupSummary({
    mode: config.mode,
    host: config.host,
    port: config.port,
    openAiKeyPresent: config.openAiApiKey !== null,
  }),
);
```

The existing multi-line descriptive log (mode/headed/browser/listen/data/openai/vision) is kept as a second, separate `console.log` call for operator convenience — Requirement 3.3 only requires that *one* line contain the four required tokens, not that it be the *only* output line.

### `.env.example` structure (rewrite)

Section order and content, each setting preceded by its own purpose comment:

1. Header comment block (first 10 lines): project name, "copy to `.env`", and the "never commit `.env`" sentence (Req 1.8).
2. **Local agent (Node)**: `AGENT_HOST`, `AGENT_PORT`.
3. **Agent mode** (Req 1.6, 1.7): one comment line per value of `mock` / `playwright` / `debug` (the latter labeled "DEV ONLY"), then `AGENT_MODE=playwright` uncommented (Req 1.2).
4. **Display / headed**: `AGENT_HEADED=false` uncommented (no more `AGENT_USE_REAL_DISPLAY` line at all — Req 2.6).
5. **Browser**: `AGENT_BROWSER_PATH=` (empty, commented purpose + NixOS note), `AGENT_BROWSER_DRIVER=playwright`.
6. **Data dir**: `PMH_DATA_DIR=.pmh`.
7. **LLM**: a comment with the OpenAI API-key URL directly above `OPENAI_API_KEY=` (Req 1.5), then `OPENAI_MODEL=gpt-6.2-sol`, `OPENAI_REASONING_EFFORT=high`, `AGENT_VISION=true`.
8. **Web UI**: `WEB_PORT=5173`, `VITE_AGENT_URL=ws://127.0.0.1:6767`.

`OPENAI_API_KEY=` must land within the first 20 non-blank lines (Req 1.5); the section ordering above is chosen so that holds (verified by the static test, not by hand-counting).

### README structure (rewrite)

Order, matching Requirements 4, 5, 6, 7, 8, 9:

1. Title, one-sentence description, 2–5 sentence problem paragraph, project-status sentence naming Agent and Web_UI as implemented (Req 4.1, 4.2, 4.5, 4.6) — all within the first 40 lines.
2. **Quick Start** (Req 5) — immediately after the introduction, no section between them (Req 4.3).
3. Core Capabilities list, 3–10 items (Req 4.4) — kept from the existing README, trimmed/rewritten to current reality.
4. **Configuration** table (Req 6).
5. **Repository Map & Commands** (Req 7).
6. **Troubleshooting** (Req 8).
7. **Documentation** (Docs_Index, Req 9.1–9.3).
8. Safety Invariants (Req 9.4) — kept, cross-checked against `docs/architecture.md`.
9. Tech stack / footer (kept from the existing README, unchanged in spirit).

## Data Models

This feature introduces no persisted data model. The only "data" are the three text artifacts and the small in-memory shapes used to compare them during tests:

```ts
/** One row of the settings consistency table, built by the test from the
 *  three real artifacts (not hand-written). */
interface SettingRow {
  name: string;               // e.g. "AGENT_HEADED"
  configDefault: string;      // loadConfig() value, stringified
  envExampleValue: string | null; // null if the setting has no default form in the file (shouldn't happen post-fix)
  readmeDefault: string | null;   // null if the setting has no README table row (allowed only for settings the README doesn't surface)
}
```

```ts
/** Parsed `.env.example`: ordered lines plus the settings found, for both the
 *  positional checks (Req 1.5, 1.8) and the value checks (Req 1.4, 2.*). */
interface ParsedEnvExample {
  lines: string[];
  settings: Array<{
    name: string;
    value: string;        // '' for empty uncommented, or the commented-out shown default
    commented: boolean;
    lineIndex: number;     // index into `lines`
    nonBlankIndex: number; // index counting only non-blank lines
  }>;
}
```

```ts
/** Parsed README sections used by the structural tests. */
interface ParsedReadme {
  headings: Array<{ level: number; text: string; lineIndex: number }>;
  configTable: Array<{ name: string; default: string; description: string }>;
  directoryMapEntries: Array<{ path: string; description: string }>;
  scriptEntries: Array<{ command: string; description: string }>;
  troubleshootingEntries: Array<{ title: string; body: string }>;
  docsIndexLinks: Array<{ text: string; target: string }>;
  allRelativeLinks: Array<{ text: string; target: string; lineIndex: number }>;
  safetyInvariants: string[];
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Most of this feature's acceptance criteria are static-content checks on two fixed documents (`.env.example`, `README.md`) and therefore have no meaningful input variation — they are implemented as example-based structural tests described in Testing Strategy, not as properties. The criteria below describe genuine pure functions over a real input space (arbitrary strings, arbitrary config shapes) introduced by this feature in `config.ts`, and are the right size for property-based testing.

### Property 1: `AGENT_MODE` resolution is total and correctly partitioned

*For any* string `raw` (including the empty string, whitespace-only strings, `'mock'`, `'playwright'`, `'debug'`, and any other string), `resolveAgentMode(raw)` SHALL return a `mode` that is always one of `'mock' | 'playwright' | 'debug'`, SHALL return `mode === 'playwright'` whenever `raw` is empty, whitespace-only, or not one of the three valid tokens, SHALL return `mode === raw` whenever `raw` is exactly `'mock'`, `'playwright'`, or `'debug'`, and SHALL return a non-null `warning` containing both `raw` and the literal text `playwright` if and only if `raw` is non-empty, non-whitespace, and not one of the three valid tokens.

**Validates: Requirements 2.1, 2.5**

### Property 2: Missing-key stderr message presence matches mode and key state exactly

*For any* `mode` ∈ `{'mock', 'playwright', 'debug'}`, any string-or-null/undefined `key` (covering present, empty, whitespace-only, unset), and any string-or-null `envFilePath`, `formatMissingKeyMessage` SHALL return a non-null message containing the literal text `OPENAI_API_KEY` and either `envFilePath` verbatim or a "no `.env` file was found" phrase when `envFilePath` is null, if and only if `mode === 'playwright'` and `isKeyMissing(key)` is true; in every other combination of `mode` and key state it SHALL return `null`.

**Validates: Requirements 3.1, 3.5, 1.9**

### Property 3: Startup summary line always contains the four required tokens and is a single line

*For any* `mode` ∈ `{'mock', 'playwright', 'debug'}`, any non-empty `host` string, any integer `port` in `[0, 65535]`, and any boolean `openAiKeyPresent`, `formatStartupSummary(...)` SHALL return a string containing no `\n` character, containing `mode`, containing `host`, containing `String(port)`, and containing exactly `'OpenAI_API_Key: present'` when `openAiKeyPresent` is `true` or exactly `'OpenAI_API_Key: absent'` when it is `false`.

**Validates: Requirements 3.3**

### Property 4: Startup message builders never leak the API key

*For any* non-empty string `secret` used as the value of `OPENAI_API_KEY`, and any `mode`/`envFilePath` combination, neither `formatStartupSummary` nor `formatMissingKeyMessage` SHALL be given the raw secret (their signatures only accept a boolean presence flag or an `isKeyMissing` boolean, never the key string itself), and consequently their output SHALL NOT contain `secret` nor any contiguous substring of `secret` longer than 3 characters.

**Validates: Requirements 3.4**

## Error Handling

- **Invalid `AGENT_MODE` value**: no longer a silent fallback. `resolveAgentMode` returns `{ mode: 'playwright', warning: '...' }`; `loadConfig()` logs the warning via `console.warn` once at startup and continues — the process does not exit (Req 2.5).
- **Missing/empty `OPENAI_API_KEY` in `playwright` mode**: `index.ts` prints one line to `stderr` via `formatMissingKeyMessage` and continues startup normally; the agent still binds its WebSocket server and serves the offline suggester (Req 3.1, 3.2). This is a warning-level condition, not a fatal error — the process does not exit non-zero.
- **Missing/empty `OPENAI_API_KEY` in `mock`/`debug` mode**: no stderr message is printed (Req 3.5); `config.openAiApiKey` is still `null` and downstream code (`Suggester`, `ChatResponder`) already handles `null` by using the offline/local path, unchanged by this feature.
- **No `.env` file found at all**: `loadedEnvFilePath` is `null`; `formatMissingKeyMessage` substitutes the "no `.env` file was found" phrase instead of a path, still satisfying the "contains `OPENAI_API_KEY` and names the file-or-absence" requirement (Req 3.1).
- **Documentation/consistency failures** (mismatched defaults, dead links, missing directories, missing scripts) are not runtime errors; they are test failures in the static/consistency test suite, each written to report every offending name/row rather than stopping at the first (Req 2.4, 2.7, 9.3, 9.6, 7.5), so a maintainer fixing the docs sees the whole list at once.

## Testing Strategy

**Property-based tests** (fast-check, already a dependency of `apps/agent`; minimum 100 runs each; each tagged with its design property per the project's existing convention, e.g. `src/pipeline/*.prop.*.test.ts`):

| File | Property |
|---|---|
| `apps/agent/src/config.prop.mode.test.ts` | Property 1: `AGENT_MODE` resolution |
| `apps/agent/src/config.prop.startupMessages.test.ts` | Property 2: missing-key message presence; Property 3: startup summary tokens; Property 4: no secret leakage |

Generators: `fc.string()` plus hand-seeded corpora for the partition boundaries (`''`, `'   '`, `'\t'`, `'mock'`, `'playwright'`, `'debug'`, and mutated near-misses like `'Playwright'`, `'playwright '`) to make sure the boundary cases are always sampled, not just probabilistically likely; `fc.constantFrom('mock','playwright','debug')` for mode; `fc.option(fc.webUrl())`-style or `fc.string()` for `envFilePath`/`host`; `fc.integer({min:0,max:65535})` for port; a dedicated secret-string generator (`fc.string({minLength: 4})`) for Property 4.

**Unit / example tests** (vitest), one file per concern, each reading the real repository files rather than fixtures, so a future edit to `.env.example` or `README.md` is checked against reality automatically:

- `apps/agent/src/config.envExample.static.test.ts` — Req 1.1, 1.2, 1.5, 1.6, 1.7, 1.8, 2.6, 10.3: parses `.env.example` and checks the structural/content rules listed above.
- `apps/agent/src/settingsConsistency.static.test.ts` — Req 1.4, 2.2, 2.3, 2.4, 2.7, 6.1, 6.2, 6.3, 6.5, 6.6, 9.6, 9.7: builds the one shared settings table from `loadConfig()` defaults (with `process.env` cleared of all relevant keys), the parsed `.env.example`, and the parsed README configuration table; asserts 0 mismatches across all three, with a failure message per row naming the setting and every differing value.
- `apps/agent/src/config.startupSmoke.test.ts` — Req 1.3, 3.2: loads the real `.env.example`, overrides `OPENAI_API_KEY` to a non-empty test value, calls `loadConfig()`, asserts `mode === 'playwright'` and every field is defined/non-NaN; separately starts `startAgentServer` with the key empty and asserts it begins listening within a few seconds and that the constructed `Suggester` receives `openAiApiKey: null` (offline path), with no network call made (mock the OpenAI client boundary the same way existing suggester tests already do).
- `README.static.test.ts` (repo root, run from the root `test` script or a small root-level vitest config) — Req 4.1–4.6, 5.1–5.9, 6.4, 7.1–7.5, 8.1–8.5, 9.1–9.5, 10.5: parses `README.md` once into the `ParsedReadme` shape and runs one `it(...)` per criterion against it; resolves every relative link and directory-map path against the real filesystem with `existsSync`; resolves every script name against the real root `package.json`; imports `SUPPORTED_BROWSER_DRIVERS` from `apps/agent/src/drivers/browserDriver.ts` and asserts set-equality with the README's listed driver values; compares the Safety Invariants bullets against `docs/architecture.md`'s invariants list for bidirectional coverage.
- `gitignore.static.test.ts` (repo root) — Req 10.1, 10.2, 10.4: shells out to `git check-ignore -q <path>` for a fixed representative set (`'.env'`, `'.pmh/x'`, `'apps/agent/.pmh/x'`, `'apps/web/.pmh/x'`, `'a/b/c/.pmh/x'`) asserting exit code 0, and for `'.env.example'` asserting exit code 1 (not ignored); runs `git ls-files` and asserts no result matches `/(^|\/)\.pmh\//` or is an `.env` path other than `.env.example`.

**Not automated as unit/property tests** (per Requirement 10.6 and the INTEGRATION/SMOKE classification in the prework): a documented manual or CI-smoke verification that a clean clone running the exact Quick Start commands (`pnpm install`, `cp .env.example .env`, set the key, `pnpm dev`, open `http://localhost:5173`) succeeds end-to-end, including the `pnpm exec playwright install chromium` step. This is expensive (network, browser download, real ports) and does not benefit from 100+ randomized iterations, so it stays a single scripted smoke check rather than a vitest property test.

**Why PBT is scoped narrowly here**: the bulk of this feature is prose and static configuration, which PBT cannot meaningfully exercise (there is exactly one `.env.example` and one `README.md` — no input space to randomize over). The four properties above are the only genuinely pure, input-varying functions this feature adds; everything else is checked with direct, repository-reading example tests so that documentation drift is caught the same way code regressions are.
