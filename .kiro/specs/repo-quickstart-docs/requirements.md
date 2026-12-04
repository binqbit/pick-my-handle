# Requirements Document

## Introduction

This feature prepares the PickMyHandle repository for first-time visitors. A visitor must understand what the project is, and be able to run it, within a few minutes. The work covers three deliverables: a reworked `.env.example` in which the only value the user must supply is the OpenAI API key, a README with a Quick Start section, and brief repository documentation that matches the actual code.

Findings from the current repository that shape these requirements:

- `apps/agent/src/config.ts` is the single reader of agent settings. Its code defaults differ from `.env.example`: `AGENT_MODE` defaults to `mock`, `AGENT_HEADED` defaults to `true` (the example says `false`), and `OPENAI_MODEL` defaults to `gpt-4o-mini` (the example says `gpt-6.2-sol`).
- The agent loads the `.env` file found by walking up from `apps/agent/src` to the repository root. The web app reads `WEB_PORT` and `VITE_AGENT_URL` through Vite from the process working directory.
- `AGENT_MODE` accepts `mock`, `playwright` and `debug`. Any other value silently falls back to `mock`. "Agent mode" in this document means `AGENT_MODE=playwright`: real isolated browser sessions driven by the agent.
- `AGENT_USE_REAL_DISPLAY` is unsupported and is only warned about when set.
- The current README says the repository contains only design and documentation, but `apps/agent`, `apps/web` and `packages/core` exist. The root `package.json` provides `dev`, `dev:web`, `dev:agent`, `build`, `test`, `typecheck` and `lint` scripts and requires Node.js 20 or later and pnpm 10.

Assumptions to confirm during review:

- "Normal agent mode" means `AGENT_MODE=playwright`, not `debug` (development only) and not `mock`.
- The default model in `.env.example` and in the code is changed to a single value that the project documents as the recommended one. The value currently in `.env.example` (`gpt-6.2-sol`) is kept unless the reviewer says otherwise.
- Playwright's Chromium download is a required Quick Start step when `AGENT_BROWSER_PATH` is empty.

## Glossary

- **Repository**: The PickMyHandle monorepo at the project root.
- **Env_Example_File**: The file `.env.example` at the repository root.
- **Env_File**: The file `.env` at the repository root, created by copying the Env_Example_File. It is not committed.
- **README**: The file `README.md` at the repository root.
- **Quick_Start_Section**: The section of the README titled "Quick Start" that gives the shortest path from a fresh clone to a running application.
- **Agent**: The local Node.js process in `apps/agent` that drives browsers and talks to the web UI.
- **Web_UI**: The React application in `apps/web`.
- **Agent_Config**: The configuration loader in `apps/agent/src/config.ts`.
- **Agent_Mode**: The value of `AGENT_MODE`. Valid values are `mock`, `playwright` and `debug`.
- **Default_Mode**: `AGENT_MODE=playwright`, in which the Agent drives real isolated browser sessions.
- **OpenAI_API_Key**: The value of `OPENAI_API_KEY`, the only secret the user must provide.
- **Setting**: Any environment variable read by the Agent_Config, the Web_UI or the Vite configuration.
- **Docs_Index**: The list of documents under `docs/` and `.kiro/specs/` that the README links to.
- **Visitor**: A person opening the Repository for the first time who has not read any other project file.

## Requirements

### Requirement 1: Minimal-input environment file

**User Story:** As a Visitor, I want to supply only my OpenAI API key, so that I can run the application without understanding every setting.

#### Acceptance Criteria

1. THE Env_Example_File SHALL contain exactly one uncommented Setting line with an empty value, and that line SHALL be `OPENAI_API_KEY=`.
2. THE Env_Example_File SHALL contain exactly one uncommented `AGENT_MODE` line, and that line SHALL be `AGENT_MODE=playwright`.
3. WHEN the Env_File is a copy of the Env_Example_File with only the value of `OPENAI_API_KEY` changed from empty to a non-empty string, THE Agent SHALL start with Agent_Mode `playwright` and SHALL NOT exit with a configuration error caused by a missing or empty Setting.
4. THE Env_Example_File SHALL list every Setting other than `OPENAI_API_KEY` in exactly one of two forms: an uncommented line whose value equals the default used by the Agent_Config, the Web_UI or the Vite configuration, or a line commented out with `#` that shows the default value (or `<none>` when the default is no value).
5. THE Env_Example_File SHALL place the `OPENAI_API_KEY` line within the first 20 non-blank lines of the file, and SHALL place immediately above it a comment line that contains the URL where an OpenAI API key is obtained.
6. THE Env_Example_File SHALL have, for each Setting, at least one comment line directly above the Setting (or above its group, when Settings are grouped) that states the purpose of that Setting in one sentence of at most 160 characters.
7. THE Env_Example_File SHALL contain a comment that describes each of the three Agent_Mode values `mock`, `playwright` and `debug` in one line each, and SHALL label `debug` as "DEV ONLY" in that comment.
8. THE Env_Example_File SHALL contain, within the first 10 lines, a comment line stating that the Env_File must not be committed to version control.
9. IF the Env_File is a copy of the Env_Example_File with `OPENAI_API_KEY` left empty, THEN THE Agent SHALL report at startup an error or warning that names `OPENAI_API_KEY` as missing, and SHALL NOT silently continue as if a key were set.

### Requirement 2: Defaults consistent between code and example

**User Story:** As a maintainer, I want the documented defaults to equal the real defaults, so that the example file never misleads users.

#### Acceptance Criteria

1. WHEN `AGENT_MODE` is unset, empty, or contains only whitespace, THE Agent_Config SHALL use `playwright` as the value of `AGENT_MODE`.
2. THE Agent_Config SHALL default `OPENAI_MODEL` to a model name that is character-for-character identical to the `OPENAI_MODEL` value listed in the Env_Example_File.
3. THE Agent_Config SHALL default `AGENT_HEADED` to a boolean value equal to the `AGENT_HEADED` value listed in the Env_Example_File (`true` or `false`, compared after parsing as a boolean).
4. FOR ALL Settings that appear in both the Env_Example_File and the Agent_Config, THE Env_Example_File value SHALL equal the Agent_Config default, with 0 mismatches.
5. IF `AGENT_MODE` is set to a non-empty value other than `mock`, `playwright` or `debug`, THEN THE Agent SHALL select `playwright` mode and SHALL log exactly one warning at startup that contains the invalid value and the name `playwright`, without terminating.
6. THE Env_Example_File SHALL contain 0 occurrences of `AGENT_USE_REAL_DISPLAY`, whether as an active or a commented-out entry.
7. IF any Setting in the Env_Example_File differs from the corresponding Agent_Config default, THEN THE test suite SHALL fail when the unit tests run, and the failure output SHALL name the Setting, the Env_Example_File value, and the Agent_Config default.

### Requirement 3: Behavior when the OpenAI API key is missing

**User Story:** As a Visitor, I want a clear message when I forgot the API key, so that I can fix the problem without reading code.

#### Acceptance Criteria

1. WHEN the Agent starts AND Agent_Mode is `playwright` AND the OpenAI_API_Key is empty (unset, an empty string, or only whitespace), THE Agent SHALL print exactly one message to standard error that contains the literal text `OPENAI_API_KEY` and the absolute path of the Env_File that was loaded, or states that no Env_File was found if none was loaded.
2. IF the OpenAI_API_Key is empty (unset, an empty string, or only whitespace), THEN THE Agent SHALL complete startup, begin listening on the configured host and port within 10 seconds, and use the offline deterministic name suggester for all name suggestions, with no request sent to the OpenAI API.
3. WHEN the Agent starts, THE Agent SHALL print exactly one line to standard output containing the selected Agent_Mode, the host, the port, and the text `OpenAI_API_Key: present` or `OpenAI_API_Key: absent`.
4. THE Agent SHALL exclude the OpenAI_API_Key value, and any substring of it longer than 3 characters, from every log line, message, and error output it prints.
5. IF Agent_Mode is not `playwright` AND the OpenAI_API_Key is empty, THEN THE Agent SHALL NOT print the missing-key message described in criterion 1.

### Requirement 4: README introduction

**User Story:** As a Visitor, I want to understand what the project is in the first screen of the README, so that I can decide whether it is relevant to me.

#### Acceptance Criteria

1. THE README SHALL begin with the following elements in this order: the project name as the top-level heading, a one-sentence description of at most 200 characters, and a paragraph of 2 to 5 sentences that states the problem the project solves.
2. THE README SHALL place the project name, the one-sentence description and the problem paragraph within the first 40 lines of the file.
3. THE README SHALL place the Quick_Start_Section as the first section after the introduction, with no other section between the introduction and the Quick_Start_Section.
4. THE README SHALL contain one list of key capabilities with 3 to 10 items, where each item is a single line of at most 120 characters.
5. THE README SHALL state the current project status in the introduction, and the statement SHALL name the Agent and the Web_UI as implemented and SHALL match the code present in the Repository.
6. THE README SHALL contain no statement that describes the Repository as design-only, documentation-only, or not yet implemented.

### Requirement 5: Quick Start section

**User Story:** As a Visitor, I want a short numbered procedure, so that I can run the application by copying commands.

#### Acceptance Criteria

1. THE Quick_Start_Section SHALL list the prerequisites before the first numbered step: Node.js 20 or later and pnpm 10.
2. THE Quick_Start_Section SHALL give these steps in this order: clone the Repository, install dependencies with `pnpm install`, copy the Env_Example_File to the Env_File with `cp .env.example .env`, set the OpenAI_API_Key in the Env_File, and run the application.
3. THE Quick_Start_Section SHALL give `pnpm dev` as the single command that starts both the Agent and the Web_UI, and SHALL state that it is run from the Repository root.
4. THE Quick_Start_Section SHALL state `http://localhost:5173` as the URL at which the Web_UI is available after start, matching the default `WEB_PORT` value of 5173 in the Env_Example_File.
5. WHERE `AGENT_BROWSER_PATH` is empty, THE Quick_Start_Section SHALL include the command `pnpm exec playwright install chromium` and SHALL state that the command runs in the `apps/agent` directory of the Repository.
6. THE Quick_Start_Section SHALL state that the OpenAI_API_Key is the only value the user must change, and that all other Env_File values work unchanged at their defaults from the Env_Example_File.
7. THE Quick_Start_Section SHALL contain no more than eight numbered steps.
8. WHEN the Agent and the Web_UI have started, THE Quick_Start_Section SHALL describe the expected result: the Web_UI is reachable at the stated URL and shows the Agent as online.
9. IF the Web_UI does not show the Agent as online, THEN THE Quick_Start_Section SHALL tell the user to check that the terminal running `pnpm dev` shows no error output and that `AGENT_PORT` (default 6767) is not used by another process.

### Requirement 6: Configuration reference in the README

**User Story:** As a Visitor, I want a short table of the settings I may change, so that I can customize behavior later.

#### Acceptance Criteria

1. THE README SHALL contain a configuration table with one row for each Setting that is assigned a value, commented or uncommented, in the Env_Example_File, and with three columns: Setting name, default value, and description. An empty default SHALL be shown as "empty" or "(none)". Each description SHALL be a single sentence of no more than 120 characters.
2. THE README SHALL explain each of the `mock`, `playwright` and `debug` Agent_Mode values in exactly one sentence of no more than 200 characters, and SHALL identify `playwright` as the default.
3. THE README SHALL state that the Agent runs browsers on a private virtual display, or headless if the virtual display is unavailable, and that the live session is streamed into the Web_UI.
4. THE README SHALL contain a hyperlink to the Env_Example_File, and SHALL state that the Env_Example_File is the authoritative list of Settings.
5. IF a Setting's default value in the README configuration table differs from its value in the Env_Example_File, THEN THE README SHALL be treated as incorrect, and the table SHALL be corrected to match the Env_Example_File.
6. THE README SHALL NOT include any real secret value, and THE configuration table SHALL show the `OPENAI_API_KEY` default as empty.

### Requirement 7: Repository map and commands

**User Story:** As a Visitor, I want to know what each directory contains and which commands exist, so that I can navigate and contribute.

#### Acceptance Criteria

1. THE README SHALL contain a directory map in which each of `apps/agent`, `apps/web`, `packages/core`, `docs` and `.kiro/specs` appears as its own entry followed by a description of exactly one sentence (maximum 150 characters).
2. THE README SHALL list each of the root scripts `dev`, `dev:web`, `dev:agent`, `build`, `test`, `typecheck`, `lint` and `format` as its own entry, written as the command a Visitor types from the repository root, followed by a description of exactly one sentence (maximum 150 characters).
3. THE README SHALL state the single command that runs the full test suite from the repository root, and that command SHALL be one of the root scripts listed under criterion 2 and SHALL finish without watch mode.
4. THE README SHALL state that the Agent writes runtime data to the directory given by `PMH_DATA_DIR`, SHALL name the default directory used when `PMH_DATA_DIR` is unset, and SHALL state that this directory is excluded from version control.
5. IF a root script or directory named in the README does not exist in the repository, THEN THE README SHALL be treated as failing this requirement, and the verification check SHALL report each missing name.

### Requirement 8: Troubleshooting

**User Story:** As a Visitor, I want solutions for the most common start-up failures, so that I can recover without opening an issue.

#### Acceptance Criteria

1. THE README SHALL contain a troubleshooting section that covers exactly these four cases as separately titled entries: the Web_UI shows the Agent as offline, the port is already in use, the Chromium binary is missing or cannot start, and the OpenAI_API_Key is missing or rejected.
2. THE README SHALL give, for each troubleshooting case, one observable symptom (a message, status indicator, or behavior the Visitor sees in the Web_UI or terminal) and at least one corrective action written as an executable step, such as a command to run or a setting to change.
3. WHERE the host system is NixOS, THE README SHALL state that the `AGENT_BROWSER_PATH` environment variable must be set to the path of a system-installed Chrome binary.
4. THE README SHALL state, for the port-already-in-use case, which configuration setting changes the port and how the Visitor can identify the process occupying it.
5. THE README SHALL state, for the missing-or-rejected OpenAI_API_Key case, the name of the environment variable that holds the key and that the Agent must be restarted after the value changes.

### Requirement 9: Documentation index and consistency

**User Story:** As a Visitor, I want one place that links to all deeper documents, so that I can find details after the quick start.

#### Acceptance Criteria

1. THE README SHALL contain a Docs_Index section that includes one link to each file located directly in or below the `docs/` directory and one link to `.kiro/specs/pick-my-handle/design.md`.
2. THE README SHALL contain only relative links to Repository files whose target file exists at the linked path, with a missing-target count of 0.
3. IF a relative link in the README targets a Repository file that does not exist, THEN THE test suite SHALL fail and report the link text and the missing target path.
4. THE README SHALL list the safety invariants of the project as a bulleted list of 1 to 10 items, and each item SHALL match an invariant in `docs/architecture.md` in meaning, with no invariant in either document missing from the other.
5. THE README SHALL name the browser automation technology that `apps/agent` uses, and SHALL list every value that `AGENT_BROWSER_DRIVER` accepts in `apps/agent`, with no value listed that `apps/agent` rejects.
6. IF a Setting listed in the README configuration table is absent from the Env_Example_File, THEN THE test suite SHALL fail and report the name of each missing Setting.
7. WHEN every Setting listed in the README configuration table is present in the Env_Example_File, THE test suite SHALL pass the `.env.example`-to-README consistency check.

### Requirement 10: Repository hygiene for new visitors

**User Story:** As a maintainer, I want the repository to be safe and tidy for public viewing, so that no secrets or local artifacts leak.

#### Acceptance Criteria

1. THE `.gitignore` file SHALL contain patterns that match the Env_File (`.env`) and the `.pmh` directory (the default `PMH_DATA_DIR`) at the repository root and at every nested path, including `apps/agent/.pmh`, so that `git status` lists no file under any `.pmh` directory and no `.env` file as untracked or modified.
2. THE `.gitignore` file SHALL NOT match the Env_Example_File, so that the Env_Example_File remains tracked.
3. THE Env_Example_File SHALL contain, for every variable that holds a credential, either an empty value or a placeholder value that is not a working credential.
4. IF a file under a `.pmh` directory or an Env_File is already tracked by git, THEN THE Repository SHALL have it removed from the git index, and the local copy SHALL remain on disk.
5. THE Repository SHALL contain a `LICENSE` file at the repository root, or the README SHALL contain a sentence stating that no license has been chosen.
6. WHEN the Quick_Start_Section is followed on a clean clone, THE Repository SHALL require no file edits other than creating and filling in the Env_File, and every step in the Quick_Start_Section SHALL complete with exit code 0.
