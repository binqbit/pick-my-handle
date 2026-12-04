# 🎃 PickMyHandle

> Check a brand name across dozens of services and claim it with a visible, isolated browser agent.

Securing a brand name means repeating the same chore on a dozen sites: check the name,
start a signup, fill the same fields, and hand over to a human for logins, codes and
CAPTCHAs. PickMyHandle gives you an honest per-service report of where a name is
**available**, **taken**, breaks a service's **naming rules**, or **could not be
verified**. It then walks each registration as far as the platform allows and hands you
the wheel when a human is required.

**Status:** the **Agent** (a local Node.js process that drives Playwright) and the
**Web_UI** (a React app that talks to the Agent) are both implemented and run together.

---

## Quick Start

**Prerequisites:** Node.js 20 or later and pnpm 10.

1. Clone the repository and enter it:
   `git clone <repository-url> pick-my-handle && cd pick-my-handle`
2. Install dependencies: `pnpm install`
3. Create your settings file: `cp .env.example .env`
4. Open `.env` and set `OPENAI_API_KEY` to your key.
5. Install the browser: `pnpm exec playwright install chromium`. Run it in `apps/agent`
   (for example `cd apps/agent && pnpm exec playwright install chromium`). It is needed
   when `AGENT_BROWSER_PATH` is empty, which is the default.
6. Start everything from the repository root: `pnpm dev`
7. Open <http://localhost:5173>. The Web_UI shows the Agent as online.

`OPENAI_API_KEY` is the only value you need to change; every other setting works at its
default.

> **Tip:** if the Agent is not shown as online, check the `pnpm dev` terminal for errors
> and make sure `AGENT_PORT` (default `6767`) is not used by another process.

---

## Core Capabilities

- Name search with live suggestions, or enter a handle directly
- Four-state availability per service: available, taken, invalid, unverified
- Coverage modes: mandatory only, mandatory plus future, or all supported services
- Plan preview and confirmation before anything runs
- Email onboarding: connect an existing brand email or open the official creation form
- Isolated browser sessions per service, with a live view in the Web_UI
- Action queue showing what is done and where a human is needed
- Three statuses per account: registration, brand setup, security setup
- Brand setup with avatar (uploaded or generated), description and links
- Registry import and export with no secrets

---

## Configuration

Settings live in `.env`, which you create from [`.env.example`](.env.example). That file
is the authoritative list of settings.

| Setting | Default | Description |
|---------|---------|-------------|
| `AGENT_HOST` | `127.0.0.1` | Host of the loopback control channel the Web_UI connects to. |
| `AGENT_PORT` | `6767` | Port of the loopback control channel the Web_UI connects to. |
| `AGENT_MODE` | `playwright` | How the Agent drives browsers: `mock`, `playwright` or `debug`. |
| `AGENT_HEADED` | `false` | Runs sandbox browsers without a visible window; watch them in the Web_UI live view. |
| `OPENAI_API_KEY` | empty | Key for live name suggestions and Agent reasoning; blank uses the offline suggester. |
| `OPENAI_MODEL` | `gpt-6.2-sol` | Model the Agent reasons with. |
| `OPENAI_REASONING_EFFORT` | `high` | Reasoning depth: low, medium, high, xhigh or max. |
| `AGENT_VISION` | `true` | Sends a viewport screenshot to the model; needs an image-capable model. |
| `AGENT_BROWSER_PATH` | empty | Path to a system browser executable; empty uses Playwright's bundled Chromium. |
| `AGENT_BROWSER_DRIVER` | `playwright` | Driver used to launch Chrome: playwright, patchright or rebrowser-playwright. |
| `PMH_DATA_DIR` | `.pmh` | Folder for checkpoints, browser profiles and debug traces on this machine. |
| `WEB_PORT` | `5173` | Port of the Vite dev server for the Web_UI. |
| `VITE_AGENT_URL` | `ws://127.0.0.1:6767` | WebSocket URL the Web_UI uses to reach the Agent; keep it matching host and port. |

**Agent modes** (`AGENT_MODE`):

- `mock`: runs no real browser and plays back scripted events.
- `playwright` (default): runs real isolated browser sessions driven by Playwright.
- `debug`: development only; runs real sessions one at a time and writes a full trace.

Browsers run on a private virtual display, or headless if it is unavailable. The live
session streams into the Web_UI.

Runtime data (checkpoints, browser profiles, debug traces) goes to `PMH_DATA_DIR`
(default `.pmh`) and is excluded from version control.

---

## Repository Map

- `apps/agent`: the local Node.js Agent that drives Playwright and serves the Web_UI.
- `apps/web`: the React Web_UI that talks to the Agent and shows the live session.
- `packages/core`: shared domain logic and types used by the Agent and the Web_UI.
- `docs`: concept, user journey, availability checking, debug mode and architecture.
- `.kiro/specs`: the specs, requirements and designs that drive the project.

## Commands

Run these from the repository root:

- `pnpm dev`: starts the Agent and the Web_UI together.
- `pnpm dev:web`: starts only the Web_UI dev server.
- `pnpm dev:agent`: starts only the Agent.
- `pnpm build`: builds every package in the workspace.
- `pnpm test`: runs the full test suite once, without watch mode.
- `pnpm typecheck`: runs the TypeScript type check in every package.
- `pnpm lint`: checks formatting in every package.
- `pnpm format`: rewrites all files with Prettier.

---

## Why PickMyHandle

PickMyHandle removes the busywork without pretending to be you where it shouldn't:

- **Honest availability.** Four clearly separated states. A failed check is never
  shown as "available".
- **You stay in control.** Secrets are always typed by you in a browser window you can
  see. The agent never types a password, code, or payment detail.
- **Nothing is lost on reload.** Progress is checkpointed; a refresh resumes exactly
  where you left off and never creates a duplicate registration.

---

## Browser Automation: the key technical choice

The agent is the heart — and the hardest part — of PickMyHandle, so the approach was
chosen deliberately. Candidates were compared on the four axes the project requires:
**isolation**, **visible manual control**, **session persistence**, and **TypeScript
compatibility**.

| Solution | Isolation | Visible manual control | Session persistence | TypeScript |
|----------|-----------|------------------------|---------------------|------------|
| **Playwright** ✅ | Strong — one browser context per service | Headed mode; user acts directly in the live page | `storageState` (cookies + localStorage) snapshot/restore | First-class TS API |
| Puppeteer | Good — incognito contexts | Headed; weaker handoff ergonomics | Manual cookie save/restore | Official TS types |
| Selenium WebDriver | Per-session profiles | Headed, but handoff is awkward | Profile dirs; heavier | TS bindings, less idiomatic |
| Browser extension (MV3) | Weak — shares the real profile | Native interaction | Shares the real session | TS supported |

**Chosen: Playwright**, in headed mode with one isolated `BrowserContext` per service.
It best satisfies all four axes: independent contexts for isolation, headed pages the
user can physically act in, `storageState` snapshot/restore for pause-and-resume, and
an idiomatic TypeScript API.

One important constraint shapes the whole architecture: **Playwright cannot run inside a
browser tab**. The agent therefore runs in a **local Node.js companion process** and the
React UI talks to it over a loopback control channel. See
[`docs/architecture.md`](docs/architecture.md) for the full topology.

Playwright is the automation technology. `AGENT_BROWSER_DRIVER` accepts these values
(from `SUPPORTED_BROWSER_DRIVERS` in `apps/agent/src/drivers/browserDriver.ts`):
`playwright` (default), `patchright`, `rebrowser-playwright`. Any other value is rejected
with an "Unsupported browser driver" error.

---

## Troubleshooting

### Agent shown offline

**Symptom:** the Web_UI shows "Agent offline" and prompts such as "The agent is offline.
Start it in a terminal, then try again."

**Fix:** from the repository root run `pnpm dev` (or `pnpm dev:agent`) and read the
terminal for errors. Then confirm `VITE_AGENT_URL` in `.env` matches `AGENT_HOST` and
`AGENT_PORT` (default `ws://127.0.0.1:6767`). Restart `pnpm dev` after changing `.env`.

### Port already in use

**Symptom:** the Agent fails to start with an address-in-use error (`EADDRINUSE`) for port `6767`, or the
Web_UI dev server cannot bind port `5173`.

**Fix:** find the process holding the port with `lsof -i :6767` or `ss -ltnp | grep 6767`
(use `5173` for the Web_UI), then stop it. Alternatively set a different `AGENT_PORT` or
`WEB_PORT` in `.env`. If you change `AGENT_PORT`, also update `VITE_AGENT_URL` to the same
port, then restart `pnpm dev`.

### Chromium missing or failing to start

**Symptom:** no browser session opens, or the Agent logs an error such as "Chrome exited
before DevTools was ready" or a Playwright message that the executable does not exist.

**Fix:** install the bundled browser with `cd apps/agent && pnpm exec playwright install chromium`.
On NixOS the downloaded Chromium usually cannot run, so set `AGENT_BROWSER_PATH` in `.env`
to the path of a system-installed Chrome binary (for example the output of
`which google-chrome-stable`), then restart `pnpm dev`.

### OpenAI API key missing or rejected

**Symptom:** the Agent logs `[agent] OPENAI_API_KEY is missing or empty ...; using the
offline suggester.`, or suggestions stay offline and OpenAI requests fail with an
authentication error.

**Fix:** set `OPENAI_API_KEY` in `.env` to a valid key. The Agent reads `.env` only at
startup, so restart it (stop and rerun `pnpm dev`) after the value changes.

---

## Documentation

| Document | What's inside |
|----------|---------------|
| [docs/concept.md](docs/concept.md) | The idea, the problem, principles, and non-goals |
| [docs/how-it-works.md](docs/how-it-works.md) | The end-to-end user journey and agent mechanics |
| [docs/availability-checking.md](docs/availability-checking.md) | The service catalog, check methods, and detection rules |
| [docs/debug-mode.md](docs/debug-mode.md) | Development-only debug mode: sequential runs, trace, reconciliation |
| [docs/architecture.md](docs/architecture.md) | System topology, components, data models, and invariants |
| [.kiro/specs/pick-my-handle/design.md](.kiro/specs/pick-my-handle/design.md) | The full combined high-level + low-level design |

---

## Safety Invariants (non-negotiable)

1. A failed, errored or ambiguous check is **never** shown as `available`; it is `unverified`.
2. Automation runs only after the launch plan is confirmed.
3. A reload **never** loses progress; each step runs at most once, so no duplicate registration.
4. Updating one status kind leaves the other two unchanged.
5. A manually confirmed status is distinguishable from a platform-confirmed one.
6. Exports contain **no secrets**, only a password-manager reference.
7. Every result is exactly one of the four states.
8. A registration is `done` only when positively confirmed; otherwise it is `unverified` or `failed`.
9. The agent **never** types a secret (password, code, 2FA, payment); the human does.
10. The agent auto-executes only steps classified as automatic (`AUTO`).

---

## Tech Stack

- **Frontend:** React + TypeScript, Halloween-themed UI
- **Automation:** Playwright (headed, isolated contexts, `storageState` persistence;
  optional `connectOverCDP` to attach to a running browser)
- **Agent runtime:** a local Node.js process hosting Playwright, packaged as a desktop
  shell (Electron/Tauri) or a locally launched helper daemon
- **Testing:** property-based testing with [fast-check](https://github.com/dubzzz/fast-check)
- **Secrets:** never stored by the app — only a reference to an entry in the user's own
  password manager

---

## License

No license has been chosen yet, and the repository has no `LICENSE` file.

---

<p align="center"><em>🎃 Claim your name before the ghosts of the internet do. 🎃</em></p>
