# 🎃 Availability Checking

How PickMyHandle checks whether a handle is free across the service catalog, and
the honest rules that keep a blocked or ambiguous check from ever being reported
as "available".

---

## The four states (recap)

Every check resolves to exactly one of:

| State | Meaning |
|-------|---------|
| `available` | Confirmed free to claim |
| `taken` | Confirmed already in use |
| `invalid` | Breaks the service's naming rules (with reason) |
| `unverified` | The check couldn't be confirmed (with reason) |

**The invariant:** a timeout, network error, bot wall, rate limit (`429`), auth
wall (`401`/`403`), server error (`5xx`), or any ambiguous response becomes
`unverified` — never `available`.

---

## How each service is checked: `checkMethod`

Every service in the catalog declares how its availability can be checked:

| `checkMethod` | How | This release |
|---------------|-----|--------------|
| `public-http` | Fetch a unique profile URL; read status / body / redirect | ✅ checked automatically |
| `public-api` | Hit a public JSON/REST endpoint that answers existence | ✅ checked automatically |
| `auth-required` | Only answerable while logged in (the site blocks anonymous probes) | ⏳ **next release** — surfaced as `unverified` for now |
| `manual` | No reliable public signal (e.g. app-only services) | 🙋 user confirms by hand |

In this release, only `public-http` and `public-api` services are probed over
the network. `auth-required` and `manual` services resolve to `unverified` with
a clear reason, so the report is complete and honest rather than silently
dropping them.

---

## Detection rules: the `CheckProbe`

Each checkable service carries a declarative probe — one HTTP request plus how
to interpret the response. This follows the well-known
[Sherlock](https://github.com/sherlock-project/sherlock) / socialscan model
(unique URL per username), hardened for honesty.

```typescript
interface CheckProbe {
  urlTemplate: string;                 // "https://api.github.com/users/{handle}"
  httpMethod?: "GET" | "HEAD";
  detect?: "status" | "errorMessage" | "redirect";
  takenStatusCodes?: number[];
  availableStatusCodes?: number[];
  availableWhenBodyIncludes?: string;
  takenWhenBodyIncludes?: string;
  headers?: Record<string, string>;
}
```

Three detection modes:

- **`status`** (default) — `2xx` ⇒ taken, `404`/`410` ⇒ available. Anything else
  (`429`, `401`/`403`, `5xx`, unexpected codes) ⇒ `unverified`.
- **`errorMessage`** — the body contains a known "available" marker ⇒ available;
  a known "taken" marker ⇒ taken; neither ⇒ `unverified`.
- **`redirect`** — a redirect away from the profile URL (to signup/home) ⇒
  available; a `2xx` profile page ⇒ taken.

> **Why the caution?** As the Sherlock project itself warns, a "found" match can
> be a false positive: a block page, a soft-404, or a bot wall can match a
> naive rule as easily as a real profile. That's exactly why unclear responses
> become `unverified` here. (Content rephrased for compliance.)

---

## Running a check

The agent runs the catalog for one username with bounded concurrency and
rate-limit politeness, streaming a result per service and persisting a report.

```
UI ──checkAvailability{name}──▶ Agent
Agent ──availabilityResult{result}──▶ UI   (streamed, one per service)
Agent ──availabilityDone{reportPath}──▶ UI (once complete)
```

- **Concurrency**: a bounded worker pool (default 6) so no single slow host
  stalls the report.
- **Timeout**: per request (default 8s); a timeout ⇒ `unverified`.
- **Pacing**: a small minimum delay between probe starts to be polite to hosts.
- **Persistence**: each run is saved under `<PMH_DATA_DIR>/reports/` as JSON with
  a summary (`available` / `taken` / `invalid` / `unverified`, plus
  `skippedAuthRequired` / `skippedManual`).

When the agent is offline, the web UI falls back to a deterministic
`MockServiceProvider` so the four-state behavior is still demonstrable.

---

## The catalog

~35 popular services across categories: **developer** (GitHub, GitLab, npm,
PyPI, Docker Hub, crates.io, Hacker News, Replit), **social** (X, Instagram,
TikTok, Reddit, Bluesky, Mastodon, Threads, Facebook, Pinterest), **content**
(YouTube, Twitch, Medium, DEV, Substack, SoundCloud, Vimeo, Spotify),
**professional/commerce** (About.me, Linktree, Gumroad, Patreon, Ko-fi, Product
Hunt, LinkedIn), **gaming** (Steam, itch.io), and **messaging** (Telegram,
Discord).

The catalog lives in `@pmh/core` (`src/catalog/services.ts`) as the single
source of truth shared by the agent and the web UI.

---

## Domains and email

Beyond social/dev handles, a search also checks:

- **Domains** via **RDAP** (`rdap.org/domain/{name}.{tld}`): `404` → available,
  `200` → taken, and `429` / no-RDAP-TLD / anything unclear → `unverified`
  (never a fabricated available). Always checks 3 mandatory TLDs
  (`.com`, `.io`, `.co`) plus up to ~7 brand-fit extras the agent picks from a
  curated pool (e.g. `.ai`/`.dev`/`.tech` for tech, `.shop`/`.store` for
  commerce), capped at 10 total.
- **Email** (e.g. Gmail): there is **no reliable public availability check** —
  providers block programmatic probing and SMTP is unreliable. So email targets
  resolve honestly to `unverified` with a "confirm on the signup form" reason,
  and are verified later via a browser handoff — never guessed.

## Next release: authenticated checking

Some services expose a reliable public signal and are now checked without auth:
**X** (`x.com/{handle}`: 200 taken / 404 free), **Spotify**
(`open.spotify.com/user/{handle}`: 200 / 404), and **Telegram**
(`t.me/{handle}`: the `tgme_page_extra` block appears only for a real handle).

Services still marked `auth-required` — **Instagram**, **Facebook**, and
**LinkedIn** — serve the same login wall (or an anti-bot `999`) for both taken
and free handles, so an anonymous probe cannot distinguish them without
producing false positives. For these, planned for the next release:

- Let the user connect an authorized session for a service (via the visible,
  isolated browser agent).
- The agent then checks availability **using that authenticated session** —
  still never typing or storing secrets; the login is performed by the user.
- Until then these services are reported honestly as `unverified` with the
  reason "requires authentication (planned for next release)".
