# Implementation Plan: repo-quickstart-docs

## Overview

Implementation is in TypeScript (the language used by the design). The order is: pure functions in `config.ts`, wiring in `index.ts`, `.env.example` rewrite, README rewrite, `.gitignore` hygiene, then static consistency tests. Property tests sit next to the functions they check. Static tests read the real repository files, so they come after the artifacts they check.

## Tasks

- [x] 1. Add pure startup and mode functions to `apps/agent/src/config.ts`
  - [x] 1.1 Implement `resolveAgentMode`, `isKeyMissing`, `formatStartupSummary` and `formatMissingKeyMessage`
    - Export the `ModeResolution` interface and the four pure functions with the signatures from the design
    - Empty or whitespace-only `AGENT_MODE` resolves to `playwright` with no warning
    - An invalid non-empty value resolves to `playwright` with a warning containing the raw value and the word `playwright`
    - `formatStartupSummary` returns one line with mode, host, port and `OpenAI_API_Key: present|absent`, and accepts only a boolean for key presence
    - `formatMissingKeyMessage` returns `null` unless mode is `playwright` and the key is missing; otherwise it names `OPENAI_API_KEY` and the env file path, or says no `.env` file was found
    - _Requirements: 1.9, 2.1, 2.5, 3.1, 3.3, 3.4, 3.5_

  - [x] 1.2 Update `loadConfig()` and the env-file search to use the new functions
    - Replace the silent fallback to `mock` with `resolveAgentMode(process.env.AGENT_MODE)` and one `console.warn` when a warning is returned
    - Change the `AGENT_HEADED` default to `false`
    - Keep the `OPENAI_MODEL` default in sync with `.env.example` (`gpt-6.2-sol`)
    - Export `loadedEnvFilePath` (string or `null`), captured by the existing walk-up search for `.env`
    - Keep the `AgentConfig` shape unchanged so existing callers and tests still work
    - Update any existing tests that assume the old `mock` or `AGENT_HEADED` defaults
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 3.1_

  - [x]* 1.3 Write property test for AGENT_MODE resolution
    - Create `apps/agent/src/config.prop.mode.test.ts` using fast-check with at least 100 runs
    - Seed the boundary corpus: `''`, `'   '`, `'\t'`, `'mock'`, `'playwright'`, `'debug'`, `'Playwright'`, `'playwright '`
    - **Property 1: AGENT_MODE resolution is total and correctly partitioned**
    - **Validates: Requirements 2.1, 2.5**

  - [x]* 1.4 Write property tests for startup messages
    - Create `apps/agent/src/config.prop.startupMessages.test.ts` using fast-check with at least 100 runs per property
    - **Property 2: Missing-key stderr message presence matches mode and key state exactly**
    - **Validates: Requirements 3.1, 3.5, 1.9**
    - **Property 3: Startup summary line always contains the four required tokens and is a single line**
    - **Validates: Requirements 3.3**
    - **Property 4: Startup message builders never leak the API key**
    - **Validates: Requirements 3.4**

- [x] 2. Wire the startup messages into `apps/agent/src/index.ts`
  - [x] 2.1 Call the new functions from `index.ts`
    - After `loadConfig()` and `startAgentServer(config)`, call `formatMissingKeyMessage` and print the result with `console.error` when it is non-null
    - Print `formatStartupSummary` output with one `console.log`
    - Keep the existing multi-line descriptive log as a separate call
    - Make sure no log line contains the API key
    - _Requirements: 1.9, 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x]* 2.2 Write startup smoke test
    - Create `apps/agent/src/config.startupSmoke.test.ts`
    - Load the real `.env.example` with `OPENAI_API_KEY` overridden to a non-empty value, call `loadConfig()`, and assert `mode === 'playwright'` and that no field is undefined or NaN
    - Start `startAgentServer` with an empty key and assert it listens within 10 seconds and that the suggester gets `openAiApiKey: null`, with the OpenAI client boundary mocked as in the existing suggester tests
    - _Requirements: 1.3, 3.2_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Rewrite `.env.example`
  - [x] 4.1 Rewrite `.env.example` following the design's section order
    - Header within the first 10 lines: project name, "copy to `.env`", and a sentence that `.env` must not be committed
    - Sections in order: local agent (`AGENT_HOST`, `AGENT_PORT`), agent mode, display (`AGENT_HEADED=false`), browser (`AGENT_BROWSER_PATH=` with NixOS note, `AGENT_BROWSER_DRIVER=playwright`), data dir (`PMH_DATA_DIR=.pmh`), LLM, web UI (`WEB_PORT=5173`, `VITE_AGENT_URL=ws://127.0.0.1:6767`)
    - The agent mode comment has one line each for `mock`, `playwright` and `debug`, with `debug` labelled "DEV ONLY"; then an uncommented `AGENT_MODE=playwright`
    - In the LLM section, put the OpenAI API-key URL comment directly above `OPENAI_API_KEY=` (the only uncommented empty setting); the line must fall within the first 20 non-blank lines
    - Follow it with `OPENAI_MODEL=gpt-6.2-sol`, `OPENAI_REASONING_EFFORT=high` and `AGENT_VISION=true`
    - Remove `AGENT_USE_REAL_DISPLAY` entirely
    - Give every setting or group a one-sentence purpose comment of at most 160 characters
    - Verify each default against the real code in `config.ts`, `vite.config`, and any `import.meta.env` uses before writing it
    - Contain no real credential
    - _Requirements: 1.1, 1.2, 1.4, 1.5, 1.6, 1.7, 1.8, 2.2, 2.3, 2.4, 2.6, 10.3_

  - [x]* 4.2 Write static test for `.env.example` structure
    - Create `apps/agent/src/config.envExample.static.test.ts` with a small `.env.example` parser (the `ParsedEnvExample` shape)
    - Check: exactly one uncommented empty setting and it is `OPENAI_API_KEY=`; exactly one uncommented `AGENT_MODE=playwright`; key line within the first 20 non-blank lines with a URL comment above it
    - Check: a purpose comment of at most 160 characters for every setting; mode descriptions with `DEV ONLY`; "do not commit" comment within the first 10 lines; zero occurrences of `AGENT_USE_REAL_DISPLAY`; no real credential values
    - _Requirements: 1.1, 1.2, 1.5, 1.6, 1.7, 1.8, 2.6, 10.3_

- [x] 5. Rewrite `README.md`
  - [x] 5.1 Write the introduction, Quick Start and capabilities
    - Within the first 40 lines: title, one-sentence description of at most 200 characters, a 2 to 5 sentence problem paragraph, and a status sentence naming the Agent and Web_UI as implemented
    - Remove every "design-only" or "not yet implemented" statement
    - Quick Start comes immediately after the introduction, with prerequisites (Node.js 20 or later, pnpm 10) before the numbered steps
    - Steps (at most 8): clone, `pnpm install`, `cp .env.example .env`, set `OPENAI_API_KEY`, `pnpm exec playwright install chromium` (state it runs in `apps/agent`), `pnpm dev` from the repository root
    - State that `OPENAI_API_KEY` is the only value to change, give `http://localhost:5173` as the URL, say the Web_UI shows the Agent as online, and add the check-the-terminal / `AGENT_PORT` 6767 tip
    - Core capabilities list of 3 to 10 single-line items of at most 120 characters
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_

  - [x] 5.2 Write the Configuration and Repository Map sections
    - Configuration table with columns Setting, Default, Description, one row per setting in `.env.example` (single-sentence descriptions of at most 120 characters, `OPENAI_API_KEY` default shown as empty)
    - One sentence each for `mock`, `playwright` and `debug` (at most 200 characters), with `playwright` marked default
    - State that browsers run on a private virtual display, or headless if it is unavailable, and that the live session streams into the Web_UI
    - Link to `.env.example` and state it is the authoritative list
    - Directory map with `apps/agent`, `apps/web`, `packages/core`, `docs` and `.kiro/specs`, each with a one-sentence description of at most 150 characters
    - Command list with `pnpm dev`, `pnpm dev:web`, `pnpm dev:agent`, `pnpm build`, `pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm format`, each with a one-sentence description; verify these scripts exist in the root `package.json`, and state `pnpm test` is the non-watch full-suite command (confirm it runs without watch mode)
    - State that runtime data goes to `PMH_DATA_DIR` (default `.pmh`) and is excluded from version control
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.6, 7.1, 7.2, 7.3, 7.4_

  - [x] 5.3 Write Troubleshooting, Docs Index, Safety Invariants, license and footer
    - Troubleshooting with exactly four entries: Agent offline, port in use, Chromium missing or failing to start, API key missing or rejected
    - Each entry has one observable symptom and at least one executable corrective step
    - Include the NixOS `AGENT_BROWSER_PATH` note, the port setting and how to find the occupying process, and the variable name plus restart note for the key
    - Docs Index linking every file in or below `docs/` and `.kiro/specs/pick-my-handle/design.md`, using only relative links to existing files
    - Safety Invariants bulleted list (1 to 10 items) matching `docs/architecture.md` in both directions
    - Name Playwright as the automation technology and list every value `AGENT_BROWSER_DRIVER` accepts, read from `SUPPORTED_BROWSER_DRIVERS` in `apps/agent/src/drivers/browserDriver.ts`
    - Add a sentence that no license has been chosen yet, plus the tech-stack footer
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 9.1, 9.2, 9.4, 9.5, 10.5_

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Repository hygiene
  - [x] 7.1 Update `.gitignore` and untrack stray files
    - Ensure `.env` and `.pmh` patterns match at the root and at every nested path (for example `**/.pmh/` and `.env`), while `.env.example` stays un-ignored
    - Run `git ls-files` to find any tracked `.env` or `.pmh` files; if there are any, run `git rm --cached` on them and keep the local copies on disk
    - _Requirements: 10.1, 10.2, 10.4_

  - [x]* 7.2 Write gitignore static test
    - Create `gitignore.static.test.ts` at the repo root (add a small root vitest config or include it from the root `test` script if none exists)
    - Run `git check-ignore -q` for `.env`, `.pmh/x`, `apps/agent/.pmh/x`, `apps/web/.pmh/x` and `a/b/c/.pmh/x` and expect exit code 0; expect exit code 1 for `.env.example`
    - Run `git ls-files` and assert nothing matches `/(^|\/)\.pmh\//` and no `.env` other than `.env.example` is tracked
    - _Requirements: 10.1, 10.2, 10.4_

- [x] 8. Static consistency tests
  - [x] 8.1 Write the settings consistency test
    - Create `apps/agent/src/settingsConsistency.static.test.ts`
    - Build the shared `SettingRow` table from `loadConfig()` defaults (clear the relevant `process.env` keys first), the parsed `.env.example`, and the parsed README configuration table
    - Assert every `.env.example` value equals its `config.ts` default, every README table row exists in `.env.example` with a matching default, and every `.env.example` setting has a README row
    - Report every mismatching row, naming the setting and each differing value
    - Reuse the `.env.example` parser from task 4.2 and put shared parsers in a helper module
    - _Requirements: 1.4, 2.2, 2.3, 2.4, 2.7, 6.1, 6.5, 6.6, 9.6, 9.7_

  - [x]* 8.2 Write the README static test
    - Create `README.static.test.ts` at the repo root with a `ParsedReadme` parser
    - Check: intro order and line limits, Quick Start position and at most 8 steps, key commands and URL, capability list size, absence of "design-only" language
    - Check: directory map and script entries exist on disk or in the root `package.json`, one-sentence description limits, `PMH_DATA_DIR` statement, exactly four troubleshooting entries with symptom and action
    - Check: every relative link resolves (report link text and missing target), Docs Index covers every file under `docs/` plus `.kiro/specs/pick-my-handle/design.md`, driver list equals `SUPPORTED_BROWSER_DRIVERS`, Safety Invariants match `docs/architecture.md` in both directions
    - Check: no real secret in the README, `OPENAI_API_KEY` default shown as empty, license sentence present
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 6.2, 6.3, 6.4, 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2, 8.3, 8.4, 8.5, 9.1, 9.2, 9.3, 9.4, 9.5, 10.5_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Requirement 10.6 (clean-clone Quick Start run) is a manual or CI smoke check and has no task here
- Property tests validate the four correctness properties from the design; static tests read the real repository files
- Tasks 5.1, 5.2 and 5.3 all edit `README.md`, so they run in separate waves

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "7.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4", "4.1"] },
    { "id": 2, "tasks": ["2.1", "4.2", "5.1"] },
    { "id": 3, "tasks": ["2.2", "5.2", "7.2"] },
    { "id": 4, "tasks": ["5.3"] },
    { "id": 5, "tasks": ["8.1", "8.2"] }
  ]
}
```
