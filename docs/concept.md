# 🎃 Concept

## The idea

PickMyHandle turns "I want to launch a brand called X" into "X is now claimed and set up
everywhere it matters" — with as little manual drudgery as possible, and without ever
faking a result or acting as the user where it shouldn't.

A founder picks a name. PickMyHandle checks that name across many services, shows an
honest report of where it can be claimed, and then drives each registration as far as the
platform allows. When a step genuinely needs a human — a login, a phone number, a code, a
CAPTCHA, a payment, a final "create account" — it stops and hands the visible browser to
the user, then continues from where it paused.

## The problem it solves

Claiming a brand identity across the web is repetitive and fragile:

- The same availability question has to be asked on every site, with every site answering
  differently (and some not answering clearly at all).
- Every signup repeats the same fields, interrupted by CAPTCHAs, email confirmations, and
  2FA prompts.
- It's easy to lose track of which accounts exist, which are half-finished, and which
  still need security hardening.
- Doing this with naive automation is dangerous: tools that guess tend to report success
  that didn't happen, or type secrets they should never touch.

PickMyHandle addresses all of this while refusing to cut the corners that matter.

## Principles

1. **Honesty over optimism.** Availability has four distinct states —
   `available`, `taken`, `invalid` (breaks the service's naming rules), and `unverified`
   (the check could not be confirmed). A failure is never dressed up as availability.

2. **The human owns the secrets.** Passwords, one-time codes, 2FA, and payment details
   are always entered by the user in a browser window they can see. The agent never types,
   stores, or transmits a secret.

3. **Visible, not headless.** The automation runs in a visible browser so the user can
   watch the current action and take over instantly. Nothing happens behind a curtain.

4. **Resumable and idempotent.** Progress is checkpointed after every step. A reload or a
   restart resumes from the same place and never creates a duplicate registration.

5. **No fabricated success.** An outcome is only reported as done when it was positively
   confirmed — by a platform signal or an explicit user confirmation. Anything unconfirmed
   stays `unverified` or `failed`, with a reason.

6. **Clear separation of concerns.** Each account carries three independent statuses:
   registration, brand setup, and security setup. They progress on their own.

7. **Live where possible, honestly mocked otherwise.** Services with official APIs or
   supported browser flows run live. The rest use deterministic test scenarios that are
   visibly badged `TEST`, so a demo never confuses a mock with a real result.

## Coverage modes

The user chooses how wide to cast the net:

- **Mandatory only** — just the services the brand needs right now.
- **Mandatory + future** — the essentials plus ones selected for later.
- **All supported** — claim the name everywhere supported, to protect the brand.

Before anything runs, PickMyHandle shows a **plan** and asks the user to confirm the exact
list of services. Automation cannot start until the plan is confirmed.

## The three stages of an account

1. **Registration** — claim the handle: basic signup and securing the name.
2. **Brand setup** — make it look like a brand: avatar (uploaded or generated, shown for
   preview first), description, and links.
3. **Security setup** — harden it: per-account recommendations for two-factor
   authentication and account recovery.

## What PickMyHandle is *not*

- **Not a CAPTCHA/anti-bot bypass.** When a platform requires a human, it gets a human.
  The agent only performs platform-allowed, non-secret preparatory steps.
- **Not a password manager.** Secrets live in the user's own password manager; the app
  stores only a reference (an entry name or link).
- **Not a headless scraper.** Everything the agent does is visible and interruptible.
- **Not a guarantee of registration.** Some services require an app (e.g. Telegram),
  payment, or manual review. Those become clearly marked manual steps, never faked
  successes.

## Who it's for

Founders, indie makers, and small teams launching a brand who want to claim and set up
their name consistently across platforms without doing every signup by hand — and without
trusting a black box that might lie about what it did.
