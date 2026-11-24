# 🎃 PickMyHandle

> Launch your brand and lock in its name across the web — one handle, every platform.

PickMyHandle helps you pick a brand name and claim it everywhere that matters. You
enter a desired name (or ask for suggestions), choose how wide you want to cast the
net, and get an honest, per-service report of where the name is **available**,
**taken**, breaks a service's **naming rules**, or simply **could not be verified**.
From there a **visible, isolated browser agent** walks each registration as far as the
platform allows, fills the safe fields for you, and hands you the wheel the moment a
human is genuinely required (login, phone, code, CAPTCHA, payment, final confirm).

This repository currently contains the **design and documentation** that precede
implementation. Nothing here claims a result it cannot prove.

---

## Why PickMyHandle

Securing a brand identity means repeating the same tedious, error-prone dance on a
dozen sites: check the name, start a signup, fill the same fields, solve a CAPTCHA,
confirm an email, set up 2FA, upload an avatar. PickMyHandle removes the busywork
without ever pretending to be you where it shouldn't:

- **Honest availability.** Four clearly separated states. A failed check is never
  shown as "available".
- **You stay in control.** Secrets are always typed by you in a browser window you can
  see. The agent never types a password, code, or payment detail.
- **Nothing is lost on reload.** Progress is checkpointed; a refresh resumes exactly
  where you left off and never creates a duplicate registration.
- **Clear status at a glance.** Each account tracks three independent statuses:
  registration, brand setup, and security setup.

---

## Core Capabilities

| Capability | What it does |
|------------|--------------|
| Name search & suggestions | Enter a handle or ask for ideas |
| Four-state availability | `available` / `taken` / `invalid` / `unverified` per service |
| Coverage modes | Mandatory only · Mandatory + future · All supported |
| Plan preview & confirm | Review the exact service list before anything runs |
| Email onboarding | Connect an existing brand email or open the official creation form |
| Visible browser agent | Isolated, headed sessions do the allowed prep; you do the sensitive steps |
| Visible action queue | See what's done and exactly where a human is needed |
| Three per-account statuses | Registration · Brand setup · Security setup |
| Brand setup | Avatar (uploaded or generated, with preview), description, links |
| Security recommendations | Per-account 2FA and account-recovery guidance |
| Registry import/export | Service, handle, URL, login, statuses — **no secrets** |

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

## Project Status

🚧 **Design & documentation stage.** The design is complete and committed under
`.kiro/specs/pick-my-handle/`. The first build target is a complete demo path from name
selection to the per-account report, with live integration where supported and clearly
badged test scenarios elsewhere.

---

## Safety Invariants (non-negotiable)

1. A failed or ambiguous check is **never** shown as `available`.
2. The agent **never** types a secret (password, code, 2FA, payment) — those are always
   performed by the human in the visible browser.
3. A reload **never** loses progress and **never** creates a duplicate registration.
4. An unconfirmed registration is **never** reported as done — it stays `unverified` or
   `failed` with a reason.
5. Exports contain **no secrets** — only a password-manager reference (name or link).

---

<p align="center"><em>🎃 Claim your name before the ghosts of the internet do. 🎃</em></p>
