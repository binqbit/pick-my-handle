# Design Document: Halloween UI Redesign (Séance Edition)

## Overview

PickMyHandle's web app (`apps/web`, React 18 + react-router 6 + Vite, one 1,246-line `styles/theme.css`) already has a purple/orange Halloween palette, floating emoji, and a fade-up page entrance. It reads as a dark theme with emoji sprinkled on top. This redesign turns it into a cohesive, moody experience for the Kiroween hackathon: a haunted "séance" where the user summons a name, the spirits (services) answer, and the agent performs the ritual of registration.

The redesign is a presentation-layer change. It does not alter agent protocol (`AgentToUi` / `UiToAgent`), `LaunchContext` state shape, routes, or the product's safety invariants (a failed check is never shown as available, secrets are never typed by the agent, reload never loses progress). Every visual change must keep those invariants legible. For example, `unverified` must stay visually distinct from `available` in every theme, motion, and reduced-motion variant.

### Current state (findings from the codebase)

| Area | Today | Gap |
|------|-------|-----|
| Tokens | CSS variables in `theme.css` (`--pmh-*`, `--state-*`), system font (`Segoe UI`) | No type scale, spacing scale, elevation scale, motion tokens, or z-index map. Typography has no personality. |
| Atmosphere | `Atmosphere.tsx`: CSS gradient fog + 14 emoji floating up | Emoji look cheap and flat. One layer, no depth, no interaction, no per-stage mood. |
| Page transitions | `key={pathname}` remount plus `pageIn` (fade + 10px rise) | Enter only. No exit, no direction awareness, no shared-element continuity. |
| Stepper | Pill row with emoji icons, active pill is solid orange | No progress feel, no completed/locked states, duplicates the header nav (both list the same 7 routes). |
| Search | Input + button + cards in grid | No hero moment. Results pop in via `cardIn` with no staging. No celebration for available names. |
| Availability cards | Left border + corner emoji + bob/float | Good bones. Stagger, reveal choreography, and a "verdict" summary are missing. |
| Plan | Mode cards, toggle rows, confirm gate | Confirmation is a checkbox. No ceremonial "seal the plan" moment. |
| Prepare | Form cards, custom date picker | Functional, no stage identity. |
| Register | `.pmh-pipe-card` grid with status badges, drag reorder, live `SandboxView` | Most dynamic screen, least expressive. Status changes are text/emoji swaps. No sense of pipeline progress. |
| Brand / Security | `ComingSoon` placeholder | Unstyled relative to the rest of the app. Needs only a simple restyle using the shared `StageEmpty`. |
| Registry | Same pipe cards, reveal toggle | No "vault" feeling. Password reveal is a bare button. |
| Chat sidebar | Slide-in agent chat | Fine. Needs skin and agent "presence". |
| Motion safety | None. No `prefers-reduced-motion` handling | Required for accessibility. |

### Design concept: "The Séance"

One metaphor drives every stage so the polish feels intentional rather than decorated:

| Stage | Route | Ritual | Visual signature |
|-------|-------|--------|------------------|
| Search | `/` | Summon | Candle-lit hero, glowing input like a ouija planchette, spirits answer in waves |
| Plan | `/plan` | Draw the circle | Parchment scroll, ritual-circle coverage selector, wax-seal confirmation |
| Prepare | `/prepare` | Gather ingredients | Apothecary shelf, form fields as labelled jars, bubbling cauldron progress |
| Register | `/launch` | Cast the spells | Spell-queue constellation, live "séance table" of sessions, agent as a floating wisp |
| Brand | `/brand` | Dress the vessel | Minimal themed placeholder (`StageEmpty`) |
| Security | `/security` | Ward the house | Minimal themed placeholder (`StageEmpty`) |
| Registry | `/registry` | The grimoire | Leather-bound ledger, vault lock for secrets |

### Goals

- A distinctive visual identity (palette, type, texture, iconography) that is recognisable in a screenshot.
- A motion system with named tokens, a small primitive set, and clear rules about when to use each.
- Direction-aware page transitions with graceful fallback.
- A designed moment at every stage, plus designed empty, loading, error, and success states.
- WCAG 2.2 AA contrast, full keyboard use, and a real reduced-motion experience.
- Stay within a performance budget on a mid-range laptop (60 fps animations, no layout thrash, small bundle growth).

### Non-goals

- No change to routes, agent protocol, `LaunchContext` shape, or business logic.
- No light theme (the product is dark by identity). Contrast mode is handled via `prefers-contrast`.
- No heavy 3D/WebGL. A single 2D canvas atmosphere layer is the ceiling.
- No sound or audio of any kind.
- Brand and Security pages get only a simple, minimal themed placeholder (shared `StageEmpty`). No stage-specific artwork or previews. Their feature logic is out of scope.

---

## Architecture

The redesign adds three layers beneath the existing React tree. Pages keep their logic and swap markup for design-system components.

```mermaid
graph TD
    subgraph Tokens["1. Design tokens (CSS custom properties)"]
        T1[color / type / space / radius / elevation]
        T2[motion: duration / easing / stagger]
        T3[stage themes: --stage-hue, --stage-glow]
    end

    subgraph Motion["2. Motion layer"]
        M1[useReducedMotion / MotionProvider]
        M2[Page transition: View Transitions API + fallback]
        M3[Primitives: Reveal, Stagger, Presence, Magnetic, CountUp]
        M4[Atmosphere engine: canvas + CSS layers]
    end

    subgraph UI["3. Component library (src/ui)"]
        U1[Button / Input / Chip / Toggle / Card]
        U2[Stage chrome: StageShell, StageHeader, Journey]
        U3[Domain: SpiritCard, VerdictBar, SealGate, PipelineNode, Vault]
    end

    subgraph App["Existing app"]
        A1[App.tsx routes]
        A2[Pages]
        A3[LaunchContext / AgentProvider]
    end

    Tokens --> UI
    Tokens --> Motion
    Motion --> UI
    UI --> A2
    A1 --> Motion
    A3 --> A2
```

### Frontend layout (target)

```
apps/web/src/
  styles/
    tokens.css        # primitives + semantic + stage tokens
    base.css          # reset, typography, focus, scrollbars, selection
    motion.css        # keyframes + utility classes
    layers.css        # @layer order declaration
    components/*.css  # one file per component group
    theme.css         # shrinks to @import of the above (kept for main.tsx)
  motion/
    MotionProvider.tsx
    useReducedMotion.ts
    usePageTransition.ts
    primitives/ Reveal.tsx Stagger.tsx Presence.tsx Magnetic.tsx CountUp.tsx
  atmosphere/
    Atmosphere.tsx    # replaces components/Atmosphere.tsx
    engine.ts         # canvas particle/fog engine
    stageMood.ts      # stage -> mood params
  ui/                 # design system components
  stages/             # per-stage visual compositions (hero, sigils, seals)
```

### Key architectural decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Styling | Keep plain CSS, split into cascade layers (`@layer reset, tokens, base, components, stage, utilities`) | The codebase is already plain CSS with `--pmh-*` variables. Layers fix specificity fights without a rewrite or a new build tool. |
| Animation engine | CSS-first (transitions, keyframes, `animation-timeline` where supported) plus the Web Animations API for sequenced effects. No animation library by default | Smallest bundle and the best compositor performance. A library (e.g. `motion`) is allowed only for layout/FLIP animation of the drag-reorder pipeline list, behind a dynamic import (see Design Decisions). |
| Page transitions | View Transitions API (`document.startViewTransition`) with a CSS-only fallback | Gives direction-aware cross-fades and shared-element morphs. Chromium and Safari 18+ support it. Firefox falls back to the existing remount animation. |
| Atmosphere | One `<canvas>` (embers, dust, wisps) plus 3 CSS gradient layers, driven by a stage mood | Replaces 14 DOM emoji nodes with a single compositor-friendly surface. Pauses when the tab is hidden. |
| Fonts | Self-hosted via `@fontsource` (no runtime CDN), `font-display: swap`, subset to Latin plus Cyrillic | Works offline (the agent is local). The user writes in Ukrainian, and non-Latin brands are supported (`SearchPage` already handles non-Latin input), so Cyrillic coverage is required. |
| Icons | Replace decorative emoji in chrome with an inline SVG sigil set. Keep emoji only for the four availability states and playful microcopy | Emoji render differently per OS and cannot be tinted, animated per-path, or sized to a grid. State emoji stay because they are the established, recognisable vocabulary. |
| Stage identity | `data-stage` attribute on the app root sets `--stage-hue` / `--stage-glow` tokens | A single mechanism recolours header glow, atmosphere, and accents per stage. |

---

## Design System

### Palette

Existing colours are kept as the foundation (so nothing regresses) and extended with depth, a warm "candlelight" neutral, and semantic roles.

| Token | Value | Role |
|-------|-------|------|
| `--void-950` | `#07040d` | Page floor, deepest shadow |
| `--void-900` | `#0e0717` | `--pmh-bg` (existing) |
| `--void-850` | `#160c26` | `--pmh-bg-2` (existing) |
| `--void-800` | `#1d1033` | Elevated surface (existing `--pmh-bg-elev`) |
| `--void-700` | `#241642` | Card (existing) |
| `--void-600` | `#2d1a52` | Card-hi (existing) |
| `--pumpkin-500` | `#ff7a1a` | Primary action, energy |
| `--pumpkin-300` | `#ffb067` | Highlights, text on dark |
| `--ember-600` | `#c2410c` | Pressed state, deep glow |
| `--candy-500` | `#b45cff` | Secondary, agent/AI |
| `--candy-300` | `#d9a8ff` | Agent text on dark |
| `--ecto-400` | `#58e0c8` | Info, "live", AI badge |
| `--bone-100` | `#f3ead9` | Warm paper text, parchment |
| `--bone-300` | `#cdbf9f` | Parchment secondary |
| `--ink-100` | `#efe9fb` | Primary text (existing `--pmh-ghost`) |
| `--ink-300` | `#b9acd9` | Secondary text. Raised from `#a394c7` for contrast |
| `--ink-500` | `#8575ad` | Tertiary text. Raised from `#6f5f93`, which fails AA on cards |
| `--state-available` | `#68e36a` | Available (existing) |
| `--state-taken` | `#ff5d6c` | Taken (existing) |
| `--state-invalid` | `#ffb02e` | Invalid (existing) |
| `--state-unverified` | `#a595cc` | Unverified. Lightened from `#8f7fb3` for contrast |

Rules:

- Orange is for "do this" and progress. Purple is for the agent and AI. Teal is for "live" and system information. Reds and greens appear only as availability or error states. This keeps the four states unmistakable.
- Surfaces are built from `--void-*` plus a 1px inner highlight (`inset 0 1px 0 rgb(255 255 255 / .04)`) and a noise texture overlay (see Texture), not flat gradients.
- Stage accents, set per route through `--stage-hue`:

| Stage | `--stage-hue` | Mood |
|-------|---------------|------|
| Search | `28` (pumpkin) | Warm candlelight |
| Plan | `42` (amber/parchment) | Aged scroll |
| Prepare | `160` (ecto green) | Alchemy |
| Register | `275` (candy) | Arcane energy |
| Brand | `320` (magenta) | Magenta glow |
| Security | `205` (cold blue) | Ward / frost |
| Registry | `38` (gold) | Vault / grimoire |

Stage glow is `oklch(0.72 0.17 var(--stage-hue))`. Colours are authored in OKLCH with a hex fallback declared first, so unsupported browsers keep working.

### Typography

| Role | Family | Use | Notes |
|------|--------|-----|-------|
| Display | `Cinzel Decorative` 700 (fallback `Cinzel`, `Georgia`, serif) | Logotype, page titles, verdict headline | Gothic-classical, readable at large sizes. Never below 20px. |
| Heading | `Cinzel` 600 | Section titles, card titles | Latin only. Cyrillic falls through to the body serif fallback. |
| Body / UI | `Inter` Variable | Everything else | Full Latin plus Cyrillic coverage. |
| Mono | `JetBrains Mono` | Handles, logins, passwords, `code` | Handles are the product's nouns, so they are set in mono with a glow. |

Because Cinzel has no Cyrillic glyphs, Cyrillic headings automatically use `Inter` 800 with tighter tracking via `:lang(uk), :lang(ru)` selectors, and the document `lang` follows the user's locale. This keeps headings consistent instead of showing a random fallback font.

Scale (fluid, `clamp`):

| Token | Value |
|-------|-------|
| `--fs-display` | `clamp(2.25rem, 1.4rem + 3.6vw, 4rem)` |
| `--fs-h1` | `clamp(1.75rem, 1.3rem + 1.8vw, 2.5rem)` |
| `--fs-h2` | `1.375rem` |
| `--fs-h3` | `1.125rem` |
| `--fs-body` | `1rem` |
| `--fs-small` | `0.875rem` |
| `--fs-micro` | `0.75rem` (minimum for any text) |

Body line-height 1.55, headings 1.15, mono 1.4. Maximum measure 68ch for prose.

### Spacing, radius, elevation, z-index

| Group | Tokens |
|-------|--------|
| Space (4px base) | `--s-1: 4px`, `--s-2: 8px`, `--s-3: 12px`, `--s-4: 16px`, `--s-5: 24px`, `--s-6: 32px`, `--s-7: 48px`, `--s-8: 72px` |
| Radius | `--r-xs: 6px`, `--r-sm: 10px`, `--r-md: 14px`, `--r-lg: 22px`, `--r-pill: 999px` |
| Elevation | `--e-0` flat, `--e-1` card, `--e-2` raised/hover, `--e-3` popover, `--e-glow(color)` coloured halo. Each is a layered shadow (tight + ambient + coloured) |
| Z-index | `--z-bg: -2`, `--z-fx: -1`, `--z-base: 0`, `--z-sticky: 20`, `--z-popover: 40`, `--z-drawer: 60`, `--z-modal: 80`, `--z-toast: 100` |

### Texture and surface treatments

- **Grain**: a 160×160 tileable SVG noise (`feTurbulence`, inlined as a data URI, ≈1 KB) at 5% opacity with `mix-blend-mode: overlay` on page and cards. It removes banding on gradients.
- **Vignette**: a fixed radial gradient darkening the viewport edges so content feels lit from the centre.
- **Glass**: header, drawers, and popovers use `backdrop-filter: blur(14px) saturate(1.2)` over `rgb(14 7 23 / .72)`. Falls back to an opaque surface when `backdrop-filter` is unsupported or `prefers-reduced-transparency` is set.
- **Parchment** (Plan, Registry): `--bone-100` text on a warm dark paper gradient with torn-edge `mask-image`, used on a single hero surface per page.
- **Glow edge**: interactive cards get a 1px gradient border via `background-clip` plus an `::after` conic highlight that follows the pointer (`--mx`, `--my` custom properties set from `pointermove`, throttled by `requestAnimationFrame`).

### Iconography

A 24px, 1.5px-stroke SVG sigil set (`ui/icons`) with a consistent gothic-geometric style: `search` (eye), `plan` (scroll), `prepare` (flask), `register` (wand), `brand` (mirror), `security` (shield-rune), `registry` (book), `agent` (wisp), `lock`, `key`, `check`, `warn`. Icons use `currentColor`, so they inherit stage glow and can animate stroke (`stroke-dashoffset`) for draw-on effects. Each carries `aria-hidden` unless it is the sole content of a control, in which case the control gets an `aria-label`.

---

## Motion System

### Principles

1. **Purposeful.** Every animation communicates state change, hierarchy, or causality. Nothing loops without a reason (ambient atmosphere and "live" indicators are the only permitted infinite loops).
2. **Fast in, graceful out.** Interaction feedback ≤ 150 ms. Content entrance 250–450 ms. Ceremonial moments (seal, verdict) up to 1,200 ms and always skippable.
3. **Compositor only.** Animate `transform`, `opacity`, `filter` (sparingly), and `clip-path`/`mask` for reveals. Never animate `width`, `height`, `top`, `left`, or `box-shadow` on large sets. Glow changes animate the opacity of a pre-rendered pseudo-element.
4. **Choreographed.** Elements arrive in a deliberate order (header, then primary content, then secondary) using stagger tokens, not all at once.
5. **Interruptible.** Navigating away or changing a filter never waits for an animation to finish.
6. **Respectful.** Reduced-motion is a first-class design, not an afterthought (see Accessibility).

### Tokens

```css
:root {
  /* duration */
  --d-instant: 80ms;   /* press feedback */
  --d-fast:   150ms;   /* hover, toggle */
  --d-base:   280ms;   /* content in */
  --d-slow:   480ms;   /* page, panels */
  --d-ritual: 1100ms;  /* ceremonies: seal, verdict, launch */

  /* easing */
  --ease-out:    cubic-bezier(0.16, 1, 0.3, 1);     /* enter, decisive */
  --ease-in:     cubic-bezier(0.7, 0, 0.84, 0);     /* exit */
  --ease-inout:  cubic-bezier(0.65, 0, 0.35, 1);    /* morph */
  --ease-spring: linear(0, 0.62 12%, 1.08 28%, 0.97 44%, 1.01 62%, 1);  /* settle */
  --ease-flicker: steps(1, end);                    /* candle flicker keyframes */

  /* stagger */
  --stagger: 45ms;        /* per item */
  --stagger-max: 420ms;   /* cap so long lists don't crawl */
}
```

`--ease-spring` uses the CSS `linear()` easing. Browsers without support ignore the declaration, so a `@supports not (transition-timing-function: linear(0, 1))` rule restores `cubic-bezier(0.34, 1.56, 0.64, 1)`.

### Primitive set

| Primitive | API | Behaviour |
|-----------|-----|-----------|
| `Reveal` | `<Reveal as="div" from="up|fade|scale|blur" delay={n} inView>` | Enters on mount or when scrolled into view (`IntersectionObserver`, once). Uses `opacity` + `transform` (+ `filter: blur` for `blur`). |
| `Stagger` | `<Stagger step={45} max={420}>` | Sets `--i` on each child. Children use `animation-delay: min(calc(var(--i) * var(--stagger)), var(--stagger-max))`. |
| `Presence` | `<Presence show>` | Keeps a node mounted through its exit animation (listens for `animationend`), then unmounts. Used for toasts, popovers, suggestion panels. |
| `Magnetic` | `<Magnetic strength={0.25}>` | Primary buttons drift toward the pointer by up to 6px. Disabled on touch and reduced-motion. |
| `CountUp` | `<CountUp to={n} ms={600}>` | Animates numbers for summary stats (tabular figures to avoid width jitter). |
| `Flicker` | `<Flicker>` | Subtle candle-like opacity/brightness irregularity on glow elements. Keyframe-based, ≥ 3 s cycle, amplitude ≤ 8%. |
| `Typewriter` | `<Typewriter text speed>` | For agent chat replies and the verdict line. Announces the full text to assistive tech immediately (`aria-label`) and renders the typed text `aria-hidden`. |
| `useSpotlight` | hook | Writes pointer position into `--mx/--my` on a ref'd element. |

### Interaction micro-animations (global rules)

| Element | Rest | Hover | Press | Focus-visible |
|---------|------|-------|-------|---------------|
| Button (primary) | Ember gradient, soft glow | Lift 1px, glow +, magnetic drift | Scale .97, `--d-instant` | 2px `--ecto-400` ring offset 3px |
| Card | Elevation 1 | Lift 3px, spotlight edge follows pointer | n/a | Same ring |
| Chip / filter | Outline | Border brightens | Scale .96 | Ring |
| Toggle | Dim | Thumb grows 2px | Thumb squishes | Ring |
| Input | Inner shadow | Border lifts | n/a | Pumpkin glow ring plus caret colour, label floats |
| Link | Underline offset 3px | Underline draws left-to-right | n/a | Ring |

### Page transitions

**Goal:** moving between stages feels like moving through one continuous space. Forward navigation (Search → Plan) moves "deeper". Backward moves "out".

**Direction** is derived from the stage index in `STAGES` (`to.index − from.index`). Non-linear jumps (Search → Registry) use a fade and scale only.

```mermaid
sequenceDiagram
    participant U as User
    participant N as NavLink / Journey
    participant T as usePageTransition
    participant D as document
    participant R as Router

    U->>N: click stage
    N->>T: navigate(to)
    T->>T: dir = sign(index(to) - index(from))
    alt reduced motion OR no startViewTransition
        T->>R: navigate(to) (CSS fallback enter anim)
    else supported
        T->>D: html[data-dir=dir]
        T->>D: startViewTransition(() => flushSync(navigate(to)))
        D-->>D: old snapshot exits (mist + slide), new enters
        D-->>T: transition.finished
        T->>D: remove data-dir
    end
```

Layers of the transition:

| Layer | `view-transition-name` | Effect |
|-------|------------------------|--------|
| Page content | `page` | Old: `translateX(-24px * dir)`, blur 6px, opacity 0 over `--d-base` `--ease-in`. New: from `translateX(24px * dir)`, blur 6px to clear over `--d-slow` `--ease-out`. |
| Header | `chrome` | Persistent (no animation). Only the active-stage indicator morphs. |
| Journey indicator | `journey-thumb` | The glowing marker slides between stages (shared-element morph). |
| Atmosphere mood | n/a (not in the snapshot) | Crossfades hue and particle behaviour over `--d-ritual` independently of the page. |
| Page title | `page-title` | Old and new titles cross-morph so the title seems to "re-write" itself. |

Fallback (no View Transitions API): the existing `key={pathname}` remount keeps working, using an enhanced `pageIn` (opacity + translate + blur) with direction from a `data-dir` attribute. No exit animation, and that is acceptable.

Rules:

- Transitions are skipped while a `needsHuman` pipeline node is active and the live `SandboxView` is mounted, so a screencast is never torn down by a navigation effect. The transition is cosmetic, and the route change itself is never delayed.
- A second navigation during a transition calls `transition.skipTransition()` and navigates immediately.
- Total blocking time is zero. `navigate` is called synchronously, and the animation is only a visual overlay.

### Atmosphere engine

Replaces `Atmosphere.tsx` (14 emoji spans) with a layered system. All layers are `pointer-events: none` and `aria-hidden`.

| Layer | Tech | Content |
|-------|------|---------|
| L0 Sky | CSS gradients | Stage-tinted radial gradients plus a moon glow in the top-right |
| L1 Fog | 2 oversized blurred radial-gradient divs, `transform` drift (existing `fogDrift`, retuned, 40–60 s) | Slow, deep mist |
| L2 Canvas | One `<canvas>` at `devicePixelRatio` capped at 1.5 | Embers (rise, flicker), dust motes (drift), occasional wisps (sinusoidal trails). Max 70 particles (desktop), 30 (small screens). |
| L3 Silhouettes | Inline SVG, fixed to the bottom | Dead-tree and graveyard skyline, parallax shifted by pointer (±6px) and scroll (±12px). Static (no parallax) in reduced motion |
| L4 Vignette + grain | CSS | See Texture |
| Accents | Rare event sprites | A bat crossing every 40–90 s (random). Disabled in reduced motion and under the low-power rule |

**Mood** maps the current stage plus app status to engine parameters:

```
STRUCTURE Mood
  hue: Integer              // from stage
  emberRate: Float          // particles per second
  windSpeed: Float
  fogOpacity: Float
  flashChance: Float        // bat crossings per minute
END STRUCTURE
```

Agent status raises or lowers intensity: `offline` dims embers and desaturates (the house is quiet), `connecting` pulses fog slowly, `online` is normal, and an active pipeline node raises ember rate by 30% (the séance is underway).

**Performance rules**

- One `requestAnimationFrame` loop. It pauses on `document.hidden`, and when the canvas is offscreen.
- Adaptive quality: if the rolling average frame time over 60 frames exceeds 20 ms, drop to the next tier (70 → 40 → 15 particles → static gradient only). It never climbs back up within the session (avoids flapping).
- `navigator.hardwareConcurrency <= 4` or `prefers-reduced-data: reduce` starts at the 40 tier.
- No `shadowBlur` in the canvas. Glows are pre-rendered sprites (offscreen canvas, drawn with `drawImage`).

### Loading, empty, error, and success choreography

| State | Treatment |
|-------|-----------|
| Loading (availability) | Skeleton "spirit" cards with a candle-flame shimmer. Skeleton count equals the pending services, with a stagger. A thin progress filament at the top of the results region fills as results stream in (`done / total`). |
| Empty (no search yet) | Hero with candle, planchette input, and rotating example prompts. See Search. |
| Empty (stage not available) | `Gate` becomes a "locked door": a padlock sigil that shakes once, a short line of copy, and one CTA to the missing prerequisite. |
| Coming soon (Brand/Security) | Plain `StageEmpty` (`soon` variant) with the stage sigil, title, and the existing placeholder text. No teaser artwork. |
| Error | Shake (2 cycles, 4px, 280 ms) plus a red filament flash on the offending field, and an inline message. Messages are in a live region. |
| Success | Stage-specific: ember burst (Search "available"), wax seal stamp (Plan), cauldron boil-over (Prepare), pumpkin lantern lights (Register done), vault clicks shut (Registry export). |

---

## Components and Interfaces

All components live in `apps/web/src/ui` unless noted, are presentational, and accept `className`. Props are minimal because the pages already own logic.

### Shell and chrome

#### AppShell (`App.tsx` refactor)

**Purpose**: set `data-stage`, mount the atmosphere, header, journey, main region, and chat drawer. Provides the skip link.

```pascal
INTERFACE AppShell
  stage: StageId                    // derived from pathname
  agentStatus: 'online' | 'offline' | 'connecting'
  children: Page
END INTERFACE
```

**Responsibilities**
- `<a class="skip-link" href="#main">Skip to content</a>` as the first focusable element.
- Sets `document.documentElement.dataset.stage`.
- Wraps routes with `usePageTransition`.
- Moves focus to the page `<h1>` (`tabIndex=-1`) after each route change and announces "`{Stage} stage`" in a polite live region.

#### Header

**Purpose**: brand, one condensed nav, agent presence.

- **Logotype**: "PickMy**Handle**" in Display font with a lantern SVG (replaces the 🎃 emoji) whose flame flickers. On hover, the lantern swings (`rotate` ±6°, spring).
- **Navigation**: the duplicate nav is removed. The `Journey` component below becomes the single stage navigation (the header keeps only the brand, a "Restart" menu, and agent presence). This removes the double listing of the 7 routes.
- **Agent presence** (`AgentPresence`, replaces `.pmh-agent-dot`): a wisp orb. `online` is a steady teal-violet glow with a slow breathing scale. `connecting` is a rotating dashed ring. `offline` is a dim ember with a "wake" button revealing the `pnpm dev:agent` hint in a popover. Always paired with a text label, never colour alone.
- Header gains a 1px progress filament along its bottom edge showing launch progress (0–100%).

#### Journey (replaces `Stepper`)

**Purpose**: the persistent, navigable progress map of the 7 stages.

```pascal
INTERFACE JourneyProps
  stages: List<Stage>               // existing STAGES
  current: Integer
  completion: Map<StageId, StageStatus>
END INTERFACE

ENUMERATION StageStatus
  locked        // prerequisite missing (e.g. Register without a confirmed plan)
  available     // reachable, not started
  current
  complete
END ENUMERATION
```

**Visuals**
- Desktop: a horizontal "candle path": stage nodes joined by a line that fills (pumpkin → candy gradient) up to the current stage. Complete nodes show a lit candle plus check sigil. Current node has the flame and a pulsing halo. Locked nodes are dim with a small lock and are still focusable. Activating one explains what is missing (it does not silently do nothing).
- The glowing marker (`view-transition-name: journey-thumb`) slides between nodes on navigation using a spring.
- Mobile (< 720px): collapses to "Step 3 of 7: Prepare" with a progress bar plus a bottom-sheet menu of stages.
- Derivation of `completion` (no new state): Search = `Object.keys(launch.results).length > 0`. Plan = `plan?.confirmed`. Prepare = `preparation != null`. Register = all pipeline nodes `done` (from the last `pipeline` event cached in a lightweight context). Brand, Security, Registry = `available` once Register started, else `locked`. Locked stages never block direct URL access, and the page's own `Gate` still applies, so existing behaviour is unchanged.

#### StageHeader

**Purpose**: consistent page heading block, replaces ad-hoc `<h1 class="pmh-page-title">` + `<p class="pmh-page-sub">`.

```pascal
INTERFACE StageHeaderProps
  stage: StageId
  title: String
  subtitle: ReactNode
  aside: ReactNode | null           // e.g. live status chip
END INTERFACE
```

Renders: an eyebrow ("Stage 2 · Draw the circle"), the Display title with a drawn-on sigil, subtitle. The title gets `view-transition-name: page-title`. Entrance: eyebrow, title (clip-path wipe), subtitle, staggered 60 ms.

### Primitives

| Component | Notes |
|-----------|-------|
| `Button` | Variants `primary` (ember), `secondary` (candy), `ghost`, `danger`. Sizes `sm`/`md`/`lg`. States: `loading` (replaces label with an inline flame spinner, width locked to prevent layout shift), `disabled` (still focusable when `aria-disabled` is used for explained-disabled cases). Magnetic for `lg` only. Keeps the `.pmh-btn` class names as aliases during migration. |
| `Input` / `Textarea` | Floating label, mono option, inline status icon, character counter slot. Focus ring uses stage glow. |
| `Chip` | Filter chip with animated count (`CountUp`) and a sliding "active pill" background (shared across the chip group via `layout` CSS anchor or measured transform). |
| `Toggle` | Switch with a flame on the thumb when on. Has an associated visible label. |
| `Checkbox` | Used inside `SealGate` alternatives. Check draws on with stroke animation. |
| `Card` | Surfaces `flat`, `raised`, `glass`, `parchment`. Optional `spotlight`. |
| `Badge` | `test`, `ai`, `category`, `live`. All meet 4.5:1. |
| `Tooltip` / `Popover` | Uses `Presence`, `role="tooltip"` / dialog semantics, `Esc` closes, focus returns to the trigger. Replaces `title` attributes (not keyboard accessible) for important info such as the `StatePill` reason. |
| `Toast` | Bottom-centre, `role="status"` (errors use `role="alert"`), auto-dismiss 6 s, pause on hover/focus. |
| `Skeleton` | Shimmer replaced by a travelling warm highlight (opacity gradient, no layout change). |
| `DatePicker` (existing) | Reskinned only. Month change gets a slide transition. |

### Domain components

#### SpiritCard (evolves `AvailabilityCard`)

```pascal
INTERFACE SpiritCardProps
  result: AvailabilityResult
  displayName: String
  category: ServiceCategory | null
  index: Integer                    // for stagger
END INTERFACE
```

The four states each get a distinct, non-colour-only identity (shape, icon, motion, and text label):

| State | Emoji (kept) | Frame | Entrance | Idle | Extra |
|-------|--------------|-------|----------|------|-------|
| `available` | 🎃 | Warm green-gold edge, lantern glow | Pop with spring plus 6 ember sparks (one-shot, ≤ 600 ms) | Gentle bob | "Claim" affordance on hover (jumps to Plan) |
| `taken` | 👻 | Cold red-grey edge, frosted | Fade up with slight desaturate | Ghost drift | Card slightly translucent, texture of mist |
| `invalid` | 🕸️ | Amber edge with web corner SVG | Cobweb draws across the corner (stroke) | None | Reason text is always visible |
| `unverified` | 🔮 | Dashed violet edge ("incomplete") | Fade in with a ripple | Crystal pulse | Dashed border plus "?" watermark is the guard against reading it as available |

- Entrance is "answer arrival": results stream in over time from the agent, so each card's `animation-delay` is computed from its arrival order within a 600 ms window (`--i`), not from its list index, to avoid cards that arrive late waiting for a delay that has already passed.
- Reasons use `Tooltip` plus visible text (not title-only).
- Cards are `<article>` with `aria-label="{service}: {state}"`. The emoji are `aria-hidden`. State is conveyed by text.

#### VerdictBar (replaces the stat/chip/CTA trio on Search)

One sticky region shown after a search completes.

- A headline that summarises in words ("12 spirits answered. 7 free, 3 taken, 1 haunted by rules, 1 silent") with `CountUp` numbers.
- A segmented 4-colour proportion bar (animated width via `transform: scaleX` on segments with `transform-origin: left`, sequential reveal) with patterns (solid, hatched, dotted, dashed) so it is readable without colour.
- The four state filter chips live in the same bar and double as the legend.
- Primary CTA "Continue to plan →" with the `Magnetic` effect. It pulses once when the search completes.
- When ≥ 70% of results are available, a celebratory one-shot ember burst plays on the headline. When all are `unverified` (agent offline), the headline reads accordingly and no celebration is played.

#### SealGate (Plan confirmation)

Replaces the "tick a checkbox" gate. The user must still perform an explicit confirmation (safety requirement: nothing runs before the user confirms).

- A wax-seal button. Press-and-hold (600 ms, ring fills) or click-with-Enter/Space confirm. The hold is a convenience. A single keyboard activation also confirms via a labelled "Confirm plan" button, so it is accessible without press-and-hold.
- On confirm: seal stamps onto the parchment (scale 1.4 → 1 with a thud, ring ripple, ink splatter), the list rows underneath get a "sealed" tint. The page's `plan.confirmed` write happens at activation, not at animation end.
- Un-confirm ("Break the seal") is a ghost button with a crack animation.

#### CoverageDial (Plan mode selector)

The three coverage modes (`Mandatory only`, `Mandatory + future`, `All supported`) become concentric rings of a ritual circle. Selecting a mode lights its ring and all inner rings (nested coverage is communicated spatially). Under the circle, the three existing `.pmh-mode` cards remain as the accessible radio group (`role="radiogroup"`, arrow-key navigation). The circle is decorative and mirrors the selection.

#### PlanRow

Row for each service: toggle, state glyph, name, note. Skipped rows dim and strike with an animated line. Reordering (if introduced later) uses FLIP.

#### CauldronProgress (Prepare)

The form is grouped into ingredient cards ("Profile", "Primary email", "Registrar"). A cauldron icon fills as required fields validate (`completedRequired / totalRequired`), bubbling faster as it fills. On full completion the cauldron glows. Validation errors stay in the existing `pmh-errors` list, restyled and announced via `role="alert"`.

#### PipelineNode (Register; evolves `.pmh-pipe-card`)

```pascal
INTERFACE PipelineNodeProps
  node: PipelineNodeView
  viewing: Boolean
  movable: Boolean
  stopped: Boolean
  handlers: { onView, onStart, onStop, onContinue, onResume, onDragStart, onDrop }
END INTERFACE
```

Status presentation (all 9 `PipelineNodeView['status']` values keep a text label and an icon):

| Status | Visual | Motion |
|--------|--------|--------|
| `queued` | Dim card, dotted connector | None. Drag handle appears on hover and focus |
| `opening` | Portal ring opens | Ring expands once |
| `working` | Rotating sigil, progress filament sweeping the card top | Continuous, low amplitude |
| `waitingForAgent` | Wisp orbits | Slow orbit |
| `needsHuman` | Card lifts, amber-violet beacon, "needs you" badge | Gentle beacon pulse (opacity), plus a one-time attention nudge, and the card is scrolled into view if offscreen (`scrollIntoView({block:'center', behavior: auto-or-smooth})`) and announced via live region |
| `needsConfig` | Warning frame | None |
| `done` | Lantern lit, check draws on | One-shot glow |
| `unverified` | Dashed neutral frame | None |
| `failed` | Cracked frame, skull sigil | One-shot shake plus crack draw |

- A **Pipeline rail** connects the cards (SVG path between nodes in grid order, `stroke-dashoffset` flows along the portion between `done` nodes and the active node, so progress reads as a lit fuse). The rail is hidden below 720px.
- **Drag-to-reorder** keeps the native HTML5 DnD handlers (no behaviour change). It adds: a lifted ghost style, a drop-indicator line, FLIP animation of siblings on drop, and a **keyboard alternative** (focus the grip, press Space to pick up, ↑/↓ to move, Space to drop, Esc to cancel; each move announced in a live region). Today reordering is mouse-only, so this is an accessibility fix.
- **Agent wisp**: a small orb in the Register stage that travels along the rail to the currently active node (transform animation), conveying "the agent is here".
- **Summary strip** above the grid: "3 / 12 done" with a ring gauge and `CountUp`.

#### LiveViewFrame (wraps `SandboxView`)

The embedded screencast gets a "scrying glass" frame: ornate border, an `ecto` "LIVE" badge with a pulsing dot, and an obvious **Control mode** indicator (when the user is controlling vs. watching). Entry animation is an iris-open (`clip-path: circle()` growing from the View button position). Close reverses. `SandboxView` internals (screencast, input forwarding, stop/continue) are untouched.

#### VaultItem (Registry)

- Each credential row is a "lock" with `closed → opened` animation on reveal. The password is revealed for a limited time (auto-hide after 15 s, with a draining ring), then re-masks. This is a UX improvement consistent with the existing "in memory only" stance, and it never persists the value.
- The password reveal toggle has `aria-pressed` and an `aria-label` including the service name (currently an unlabelled "reveal" repeated N times).
- Copy button with a tick morph. Clipboard writes are user-initiated only.
- Export buttons: "Export registry (safe)" is primary. "Export credentials" is secondary with a shield warning popover explaining it contains secrets (copy retained from the existing page).
- A one-shot "vault clicks shut" animation plays after a successful export.

#### StageEmpty / LockedGate (replaces `ComingSoon` and `Gate`)

```pascal
INTERFACE StageEmptyProps
  variant: 'locked' | 'soon' | 'empty'
  sigil: SigilId
  title: String
  text: String
  cta: { label: String, onClick: Procedure } | null
END INTERFACE
```

#### ChatDrawer (restyles `ChatSidebar`)

- Launcher becomes a floating wisp button (bottom-right), with an unread ember count badge that bounces on increment.
- Agent messages: `candy` bubble with `Typewriter` effect (only for the newest reply, never for history). Status lines are small teal log lines with timestamps. User messages are pumpkin.
- Drawer slides with a spring, traps focus while open (`role="dialog"`, `aria-modal="false"` since the page remains usable, `Esc` closes, focus returns to the launcher), messages container is `role="log"` + `aria-live="polite"`.

---

## Per-stage Visual Design

### 1. Search: "Summon"

```mermaid
stateDiagram-v2
    [*] --> Idle: page load
    Idle --> Interpreting: typing (debounced 250ms)
    Interpreting --> Idle: clear
    Idle --> Summoning: submit
    Summoning --> Answering: first result arrives
    Answering --> Verdict: availabilityDone
    Verdict --> Summoning: new search / pick suggestion
    Summoning --> Suggesting: description input
    Suggesting --> Idle: candidates shown
```

- **Hero (Idle):** a centred candle (SVG flame with `Flicker`) casts a warm radial light on the page (`--candle-x/y` follows the input focus). Above the input, an animated eyebrow rotates sample prompts ("acme", "a cozy cat café in Lviv", "dark-mode cat"). The input is large (56px), mono, with a glowing underline that grows from the centre on focus. The page title uses the Display font at `--fs-display`.
- **Interpretation chip:** the existing text hint ("Looks like a username…") becomes a chip beneath the input that morphs between three variants (`username` / `brandName` / `description`) with a sliding label and an icon, so users see how their input is read before pressing Search.
- **Summoning:** on submit the hero compresses upward (hero height animates through `transform` and a `max-height` swap done at the layout boundary, or FLIP) and becomes a compact search bar. The candle dims to an ember in the corner. A ring of runes rotates around the input while `running`. Button text keeps the existing copy ("Summoning…").
- **Answering:** cards arrive in waves with `SpiritCard` choreography. The progress filament fills. Domains render as a "domain row" of `StatePill`s with a sequential pop.
- **Suggestions panel:** chips emerge as floating "planchette" tokens with a small stagger. The active one has a glowing underline. "More" rotates its icon while loading. Entering uses `Presence`.
- **Verdict:** `VerdictBar` described above.
- **Filtering:** changing a filter animates cards with a quick FLIP (opacity + translate only, ≤ 200 ms). It does not re-run the entrance animation, so filtering feels instant.

### 2. Plan: "Draw the circle"

- Brand brief (`.pmh-brief`) becomes a parchment scroll that unrolls (`clip-path: inset()` top-to-bottom) on entry. The `AI`/rank badge becomes a wax-stamp style.
- `CoverageDial` plus mode cards (see above). Changing the mode animates the service list: rows entering the plan slide in with a green tick, rows leaving collapse (opacity then `grid-template-rows: 1fr → 0fr` height transition, supported in current evergreen browsers).
- Count chips (`m-count`) use `CountUp`.
- `SealGate` at the bottom, as described.

### 3. Prepare: "Gather ingredients"

- Three ingredient cards styled as apothecary labels. A cauldron in the page aside (sticky on desktop) reflects form completeness.
- Fields use floating labels. Required marker keeps `*` plus `aria-required`.
- The DatePicker popover uses `Presence` (scale from the trigger origin).
- Submit CTA: "Continue" is disabled-with-explanation until valid, using `aria-disabled` and a `Tooltip` listing what is missing (replaces the silent disabled button).

### 4. Register: "Cast the spells"

- Page background mood switches to arcane violet with a faint rotating sigil ring behind the grid (very low contrast, one CSS animation, 120 s).
- Pre-launch state: a big "Start launch" ritual button (`lg`, magnetic) in the centre, with the target count in a chip. When pressed: a short "ignition" animation (ring flash), then the grid fades in with stagger. If the agent is offline the button explains why and shows the command in a copyable `code` pill.
- Running state: `PipelineNode` grid + rail + agent wisp + summary strip. Stop/Continue buttons keep their per-card placement. A global "Pause all" appears in the summary strip as a convenience that calls the same `stopAgent`.
- Human-needed moment: when any node enters `needsHuman`, a toast-like "attention banner" slides down from the top of the page region ("Github needs you"), with "Take me there" scrolling to the card. This addresses the highest-friction moment in the product.
- Completion: when all nodes are `done`, the rail lights fully, lanterns light in a wave across cards (stagger), the headline changes to "The circle is complete," and a CTA to Brand appears.

### 5. Brand and 6. Security (minimal)

Both stages keep their existing behaviour and remain in the Journey. Each page is restyled as a simple `StageEmpty` (`soon` variant) with its stage sigil, title, existing placeholder text, and its `StageHeader`. The stage hue (`320` for Brand, `205` for Security) applies through `data-stage`. There is no stage-specific artwork, teaser content, or extra atmosphere effect.

### 7. Registry: "The grimoire"

- Ledger styling (parchment-on-leather) for the account list. Rows have a ribbon bookmark for rows with credentials.
- Credential rows use `VaultItem`.
- Empty state: a closed book, copy retained.

---

## Data Models

The redesign adds only UI-local, non-persisted (or UI-preferences) models. Nothing in `LaunchState` or the agent protocol changes.

```pascal
ENUMERATION StageId
  search, plan, prepare, launch, brand, security, registry
END ENUMERATION

STRUCTURE StageDef
  id: StageId
  to: String                  // existing route
  label: String
  sigil: SigilId
  ritual: String              // "Summon", "Draw the circle", ...
  hue: Integer                // 0..360
  index: Integer
  end: Boolean | null
END STRUCTURE

STRUCTURE MotionPrefs
  reduced: Boolean            // OS preference OR user override
  userOverride: 'system' | 'reduce' | 'full'
  fxQuality: 'high' | 'medium' | 'low' | 'off'     // atmosphere tier
END STRUCTURE
```

**Persistence:** `MotionPrefs.userOverride`, `fxQuality` (the user choice, not the adaptive tier) are stored in `localStorage` under `pmh.ui.v1`. No secrets, no launch data.

**Validation rules**
- `hue` is in `[0, 360)`.
- `fxQuality = 'off'` implies no canvas is created (not merely hidden).
- `reduced = true` implies `fxQuality` is capped at `low` (static fog and still silhouettes) regardless of the stored value.
- Unknown or corrupt stored prefs fall back to defaults (`system`, `high`) without throwing.

---

## Algorithmic Pseudocode

### Page transition with direction

```pascal
ALGORITHM navigateWithTransition(from, to, navigate)
INPUT: from, to: StageDef | null ; navigate: Procedure
OUTPUT: none (side effect: route changes, animation may play)

BEGIN
  dir ← 0
  IF from ≠ null AND to ≠ null THEN
    dir ← SIGN(to.index - from.index)       // -1, 0, +1
  END IF

  IF prefs.reduced = true
     OR NOT documentSupports("startViewTransition")
     OR sandboxIsMounted() THEN
    navigate()                              // route change is never delayed
    RETURN
  END IF

  IF activeTransition ≠ null THEN
    activeTransition.skipTransition()
  END IF

  html.dataset.dir ← IF dir = 0 THEN "fade" ELSE (IF dir > 0 THEN "fwd" ELSE "back")
  activeTransition ← document.startViewTransition(
      PROCEDURE() DO flushSync(navigate) END PROCEDURE)

  activeTransition.finished.finally(
      PROCEDURE() DO
        delete html.dataset.dir
        activeTransition ← null
      END PROCEDURE)
END
```

**Preconditions**
- `navigate` performs a synchronous router navigation.
- `from`/`to` may be null for unknown routes (treated as `dir = 0`).

**Postconditions**
- The router is at `to` after the call (animation never blocks it).
- `html.dataset.dir` is removed once the transition finishes or is skipped.
- At most one transition is active at a time.
- If reduced motion, no API support, or a live sandbox is mounted, no view transition is started.

**Loop invariants:** N/A

### Staggered arrival delay for streamed results

```pascal
ALGORITHM arrivalDelay(arrivalTimes, now, windowMs, stepMs, maxMs)
INPUT: arrivalTimes: Map<ServiceId, Timestamp> ; now: Timestamp ; windowMs, stepMs, maxMs: Integer
OUTPUT: delays: Map<ServiceId, Integer>

BEGIN
  delays ← EMPTY MAP
  bucketStart ← NULL
  indexInBucket ← 0

  FOR each (id, t) IN arrivalTimes SORTED BY t ASCENDING DO
    IF bucketStart = NULL OR (t - bucketStart) > windowMs THEN
      bucketStart ← t
      indexInBucket ← 0
    END IF

    delays[id] ← MIN(indexInBucket * stepMs, maxMs)
    indexInBucket ← indexInBucket + 1
  END FOR

  RETURN delays
END
```

**Preconditions**
- `windowMs > 0`, `stepMs ≥ 0`, `maxMs ≥ 0`.

**Postconditions**
- Every id in the input has a delay in `[0, maxMs]`.
- Results that arrive more than `windowMs` apart restart at delay 0 (a late arrival is never held back by earlier ones).
- Within one bucket, delays are non-decreasing in arrival order.

**Loop invariants**
- `indexInBucket` equals the count of ids already placed in the current bucket.
- All previously assigned delays are within `[0, maxMs]`.

### Adaptive atmosphere quality

```pascal
ALGORITHM adaptQuality(frameTimes, tier)
INPUT: frameTimes: List<Float> (ms, last up to 60) ; tier: Integer in {0,1,2,3}
OUTPUT: newTier: Integer

CONSTANT TIER_PARTICLES = [70, 40, 15, 0]
CONSTANT BUDGET_MS = 20

BEGIN
  IF LENGTH(frameTimes) < 60 THEN RETURN tier END IF

  total ← 0
  FOR each f IN frameTimes DO
    total ← total + f
  END FOR
  avg ← total / LENGTH(frameTimes)

  IF avg > BUDGET_MS AND tier < 3 THEN
    RETURN tier + 1          // degrade only, never recover
  END IF
  RETURN tier
END
```

**Preconditions**
- `tier` is within `[0, 3]`. Frame times exclude frames recorded while the tab was hidden.

**Postconditions**
- `newTier ∈ [tier, min(tier + 1, 3)]` (monotonic, one step per window).
- The caller clears `frameTimes` after a tier change.

**Loop invariants**
- `total` equals the sum of the frame times processed so far.

### Journey completion derivation

```pascal
ALGORITHM deriveStageStatus(launch, pipelineNodes, currentIndex)
INPUT: launch: LaunchState ; pipelineNodes: List<PipelineNodeView> ; currentIndex: Integer
OUTPUT: status: Map<StageId, StageStatus>

BEGIN
  searchDone   ← COUNT(launch.results) > 0
  planDone     ← launch.plan ≠ null AND launch.plan.confirmed
  prepDone     ← launch.preparation ≠ null
  registerDone ← LENGTH(pipelineNodes) > 0 AND EVERY(n IN pipelineNodes: n.status = "done")
  registerRan  ← LENGTH(pipelineNodes) > 0

  done ← { search: searchDone, plan: planDone, prepare: prepDone, launch: registerDone,
           brand: false, security: false, registry: false }
  reachable ← { search: true,
                plan: searchDone,
                prepare: planDone,
                launch: planDone AND prepDone,
                brand: registerRan, security: registerRan, registry: registerRan }

  FOR each stage IN STAGES DO
    IF stage.index = currentIndex THEN
      status[stage.id] ← current
    ELSE IF done[stage.id] THEN
      status[stage.id] ← complete
    ELSE IF reachable[stage.id] THEN
      status[stage.id] ← available
    ELSE
      status[stage.id] ← locked
    END IF
  END FOR

  RETURN status
END
```

**Preconditions**
- `STAGES` has exactly the 7 defined stages. `currentIndex ∈ [0, 6]` or `-1` for an unknown route.

**Postconditions**
- Exactly one stage is `current` when `currentIndex` is valid, and none otherwise.
- Status is purely derived from existing state (no new persisted state).
- `locked` never blocks navigation. It only affects styling and the explanatory message.

**Loop invariants**
- Every stage processed so far has exactly one status.

### Hold-to-confirm seal

```pascal
ALGORITHM sealHold(events, holdMs)
INPUT: events: Stream<pointerdown | pointerup | pointercancel | keydown | keyup | click> ; holdMs: Integer
OUTPUT: confirmed: Boolean (emitted via onConfirm)

BEGIN
  progress ← 0
  timer ← NULL

  ON pointerdown DO
    startTime ← now()
    timer ← every frame: progress ← MIN(1, (now() - startTime) / holdMs)
    IF progress = 1 THEN
      cancel timer
      onConfirm()
    END IF
  END ON

  ON pointerup OR pointercancel OR pointerleave DO
    IF progress < 1 THEN
      cancel timer
      animate progress back to 0
    END IF
  END ON

  ON click (keyboard-initiated: event.detail = 0) DO
    onConfirm()                   // accessible path: no hold required
  END ON
END
```

**Preconditions**
- `holdMs` is in `[300, 1500]`.
- The seal button has a visible text label ("Confirm plan").

**Postconditions**
- `onConfirm` is called at most once per confirm gesture.
- Releasing early cancels with no side effect on `plan.confirmed`.
- Keyboard and assistive-tech activation confirm immediately (no hold required).

**Loop invariants**
- `progress ∈ [0, 1]` and is monotonically non-decreasing while the pointer is held.

### Pipeline keyboard reorder

```pascal
ALGORITHM keyboardReorder(nodes, grabbedId, key)
INPUT: nodes: List<PipelineNodeView> ; grabbedId: NodeId | null ; key: String
OUTPUT: nodes': List<PipelineNodeView> ; announcement: String

BEGIN
  IF grabbedId = NULL THEN RETURN (nodes, "") END IF
  i ← INDEX_OF(nodes, grabbedId)
  IF i < 0 OR NOT isMovable(nodes[i].status) THEN RETURN (nodes, "") END IF

  IF key = "ArrowUp" THEN target ← i - 1
  ELSE IF key = "ArrowDown" THEN target ← i + 1
  ELSE RETURN (nodes, "") END IF

  // skip over fixed (done / failed) nodes: only movable nodes participate
  WHILE target ≥ 0 AND target < LENGTH(nodes) AND NOT isMovable(nodes[target].status) DO
    target ← target + (target - i)/ABS(target - i)
  END WHILE

  IF target < 0 OR target ≥ LENGTH(nodes) THEN RETURN (nodes, "Cannot move further") END IF

  nodes' ← MOVE(nodes, from = i, to = target)
  send pipelineReorder(order of movable nodes in nodes')
  RETURN (nodes', nodes[i].displayName + " moved to position " + (target + 1))
END
```

**Preconditions**
- `isMovable(status)` is `status ∉ {done, failed}` (same rule as today).

**Postconditions**
- Only the grabbed node changes position. Relative order of all other nodes is preserved.
- Done and failed nodes are never displaced.
- The emitted `pipelineReorder` order contains exactly the movable node ids (identical to the existing mouse path).

**Loop invariants**
- `target` is always on the same side of `i` and moves one step at a time in a fixed direction.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These are properties the implementation must uphold. They are tested at the unit or property level where noted (see Testing Strategy).

### Property 1: State honesty

For every `AvailabilityResult r`, the SpiritCard, StatePill, and VerdictBar segment rendered for `r.state = s` expose `s` as visible text and use the `s`-specific shape/pattern. For all `s ≠ available`, the rendered node contains no class, icon, or text associated with `available`. In particular `unverified` is never rendered with the available glyph, glow, or celebration.

**Validates: Requirements 8.3, 8.4, 14.10, 16.2**

### Property 2: No celebration without proof

The celebration effects (ember burst, verdict flourish) fire only if at least one result has `state = available` and `source.kind ≠ 'test'`. In demo/offline mode, where results carry the Test badge, celebrations are suppressed.

**Validates: Requirements 8.6, 8.7**

### Property 3: Reduced motion is total

When `prefs.reduced = true`, for all components, no `animation-iteration-count: infinite` runs on any element except the agent-status indicator (which becomes non-animated), no `transform` translation > 0 on entrance, no view transition starts, the canvas atmosphere is not created, and `Typewriter` renders its full text immediately.

**Validates: Requirements 3.8, 14.1, 14.2, 14.3, 14.4**

### Property 4: Navigation never blocked

For all navigations, `location` equals the target route synchronously after `navigate`. Animation completion is never awaited.

**Validates: Requirements 4.3, 16.4**

### Property 5: Single active transition

At most one view transition is active. Starting another skips the previous, and `data-dir` is removed once the transition finishes or is skipped.

**Validates: Requirements 4.4, 4.6**

### Property 6: Transition safety

No view transition starts while `SandboxView` is mounted, while Reduced_Motion_Mode is active, or while the View Transitions API is unsupported; in every other case the transition starts with direction derived from the sign of the destination-minus-origin stage index.

**Validates: Requirements 4.1, 4.2, 4.5, 4.7**

### Property 7: Stagger bound

For all lists, every computed animation delay is ≤ `--stagger-max`. A list of any length finishes entering within `--stagger-max + --d-base`.

**Validates: Requirements 3.6**

### Property 8: Quality monotonicity

Atmosphere tier changes are monotonic non-decreasing in degradation within a session and are bounded to `[0, 3]`.

**Validates: Requirements 5.5, 5.6**

### Property 9: Stage status is derived

`deriveStageStatus` is a pure function of `(launch, pipelineNodes, currentIndex)`. Exactly one stage is `current` for a valid index. `locked` stages remain navigable and explain their missing prerequisite. Brand and Security reachability and stage-hue resolution follow the same derivation with no new source of truth.

**Validates: Requirements 6.2, 6.3, 6.4, 12.3, 16.3**

### Property 10: Confirmation integrity

`plan.confirmed` becomes true only through an explicit user activation of the seal (hold complete, or keyboard/AT activation). Pointer cancel or early release never confirms. Confirmation does not wait for animation to finish.

**Validates: Requirements 9.2, 9.3**

### Property 11: Reorder equivalence

Keyboard and mouse reorder produce the same `pipelineReorder` payload for the same final order, and neither moves `done` or `failed` nodes.

**Validates: Requirements 11.7, 11.8**

### Property 12: Secret hygiene

Revealed passwords auto re-mask within 15 s, are never written to `localStorage`, to the DOM `title`/`aria-label`/`data-*` attributes, or to console logs. The masked text exposed to assistive tech is a fixed string (e.g. "password hidden"), not a length-revealing bullet run.

**Validates: Requirements 13.2, 13.3, 13.4**

### Property 13: Contrast

For every text/background token pair used in the design, contrast ≥ 4.5:1 (≥ 3:1 for large text and UI component boundaries). `--ink-500` and `--state-unverified` are re-tuned to meet this on `--void-700`.

**Validates: Requirements 1.7, 1.8**

### Property 14: Focus

Every interactive element has a visible focus indicator with ≥ 3:1 contrast against adjacent colours.

**Validates: Requirements 14.11**

### Property 15: No layout shift from loading

Replacing a `Button` label with a spinner, or a skeleton with a result card, changes layout (CLS contribution) by < 0.02 per interaction.

**Validates: Requirements 15.7**

### Property 16: Stage theming resolves correctly

For every `StageDef`, its hue is in `[0, 360)`, parses as a valid OKLCH value, and activating its route sets `data-stage` such that `--stage-hue`/`--stage-glow` resolve to that stage's defined values. This holds identically for Brand and Security, which get no bespoke composition beyond the shared theming mechanism.

**Validates: Requirements 1.3, 1.6, 12.4**

### Property 17: Loading state preserves layout

For any `Button` label of any length, switching the button into the `loading` state replaces the label with a spinner without changing the button's measured width.

**Validates: Requirements 7.3**

### Property 18: Typewriter announces immediately

For any agent reply text of any length or content, the `Typewriter` primitive's assistive-technology announcement equals the full text immediately on render, while the animated visible span is `aria-hidden`.

**Validates: Requirements 3.5**

### Property 19: Prepare completeness is accurate

For any combination of filled, empty, and invalid required Prepare fields, the `Cauldron_Progress` ratio equals `completedRequired / totalRequired`, the errors list contains exactly the invalid or missing required fields, and the Continue action is explained-disabled if and only if that set is non-empty.

**Validates: Requirements 10.2, 10.3, 10.4, 10.5**

### Property 20: Pipeline status honesty

For any `PipelineNodeView` with any of its 9 status values, the rendered `Pipeline_Node` exposes that status as both visible text and a status-specific icon, with no other status's text or icon present.

**Validates: Requirements 11.1**

### Property 21: Attention routing

For any set of `Pipeline_Node`s and any node that transitions to `needsHuman`, the attention banner, the scroll-into-view target, and the live-region announcement all reference that same node, regardless of its position in the set.

**Validates: Requirements 11.3**

### Property 22: Motion preferences round-trip and degrade safely

For any sequence of `userOverride`/`fxQuality` selections, persisting then reading `UI_Prefs` returns the last-selected values. For any malformed or missing stored JSON, parsing never throws and falls back to defaults (`system`, `high`). For any stored `fxQuality` value, when Reduced_Motion_Mode is active the effective value is capped at `low`.

**Validates: Requirements 14.5, 14.7, 14.8**

### Property 23: Focus and announcement follow navigation

For any navigation to any of the 7 Stages, focus moves to that page's `<h1>` and the polite live region announces exactly `"{Stage} stage"` for the destination stage.

**Validates: Requirements 14.12**

### Property 24: Streaming results announce once per window

For any number and arrival timing of availability results, the polite live region receives exactly one debounced summary announcement per arrival window, never one announcement per card.

**Validates: Requirements 14.14**

---

## Error Handling

| Scenario | Condition | Response | Recovery |
|----------|-----------|----------|----------|
| View Transitions unsupported or throws | `startViewTransition` missing or rejects | Fall back to the CSS remount animation. Never surface an error | Nothing needed. Feature-detected on every call |
| Canvas init fails | `getContext('2d')` null, or context lost | Disable the canvas layer, keep CSS fog and gradients | Retry once on `webglcontextrestored`-style `contextrestored`. Else stay static |
| Font load failure | `@fontsource` files 404 or blocked | `font-display: swap` shows fallback stack (`Georgia` / `system-ui`). Layout reserved with `size-adjust` fallbacks | None. Cosmetic |
| Corrupt UI prefs | JSON parse error in `pmh.ui.v1` | Use defaults, overwrite on next save | Automatic |
| Low performance | Average frame > 20 ms | Degrade atmosphere tier (see algorithm) | User can restore via the FX setting |
| Agent offline during Register | `status !== 'online'` | Start button shows explained disabled state with copyable command. Atmosphere dims | Auto-enables when `online` |
| Animation interrupted | Route change, filter change, unmount | `Presence` and animations are cancelled via `AbortController`/`animation.cancel()`. No stuck half-visible states | State is always derived from data, so a re-render restores the correct view |
| Clipboard denied | `navigator.clipboard.writeText` rejects | Toast "Copy blocked by the browser. Select and copy manually", and the field becomes selectable | Manual copy |
| Pointer events unavailable | Old browser | Hold-to-confirm hidden, plain "Confirm plan" button remains | n/a |

---

## Accessibility

- **Reduced motion.** Honours `prefers-reduced-motion: reduce` plus an in-app override (Header menu: System / Reduce / Full). In reduced mode:
  - View Transitions off. Pages use a 120 ms cross-fade only.
  - Entrances are opacity-only (no translate/blur/scale). Stagger collapses to 0.
  - Infinite loops stop: bob, float, flicker, fog drift, shimmer (replaced by a static muted block), rotating rings, agent wisp orbit.
  - The canvas atmosphere is replaced by a static gradient + silhouette image. No bat events.
  - State is still conveyed: `needsHuman` shows a static beacon ring and a text badge, and the attention banner appears without sliding.
  - Typewriter is replaced by showing the full text.
  - Essential feedback (focus ring, pressed state, progress fill) remains, using instant or opacity transitions.
- **Vestibular safety.** No parallax larger than 12px, no full-viewport motion, no flashing > 3 times/second.
- **Contrast and colour.** AA contrast for all text and non-text UI (see property 13). State is never colour-only (text label, emoji, shape, border style, and bar pattern). `prefers-contrast: more` removes grain and glass, thickens borders to 2px, and raises `--ink-*`. `forced-colors: active` maps borders and focus to system colours (`CanvasText`, `Highlight`) and hides decorative backgrounds.
- **Keyboard.** Everything operable: Journey nodes, filter chips (arrow keys within the group, roving tabindex), mode radiogroup, toggles (Space), date picker (arrow keys), drag-reorder alternative, drawer (Esc), popovers (Esc, focus return). Skip link to `#main`. No keyboard traps (the drawer is non-modal).
- **Screen readers.** Landmarks: `header`, `nav aria-label="Launch stages"` with `aria-current="step"` on the active stage, `main#main`, `footer`, `complementary` for chat. Streaming results announce a summarised, debounced message ("7 of 12 results in") via a polite live region and not once per card. The final verdict is announced once. Decorative emoji and SVGs are `aria-hidden`. Icon-only buttons have labels.
- **Targets and text.** Interactive targets ≥ 44×44 CSS px on touch (`pointer: coarse`), ≥ 32px otherwise. Text can scale to 200% without loss. No text below 12px. Layout reflows at 320px width.
- **Time.** Toasts pause on hover/focus and are not the only channel for critical info. The 15 s password auto-hide can be extended with a "Keep visible" button.
- **Language.** `<html lang>` is set from the user locale. Cyrillic typography rules apply under `:lang(uk)` (see Typography).

---

## Performance Considerations

| Budget | Target |
|--------|--------|
| Initial-load JS added (entry chunk plus statically imported chunks; lazy chunks excluded) | ≤ 25 KB gzip (no animation library on the critical path, canvas engine ≈ 4 KB, primitives ≈ 6 KB, icon set tree-shaken) |
| CSS | ≤ 45 KB gzip after splitting into layers (currently one file, about 1,250 lines) |
| Fonts | ≤ 140 KB total (Latin + Cyrillic subsets, variable Inter, one Cinzel weight pair), preloaded only for Display and Body |
| LCP | ≤ 2.0 s on a mid-range laptop. The hero text and input are not blocked on atmosphere or fonts |
| INP | ≤ 150 ms. Pointer-tracking handlers are rAF-throttled and use CSS variables, not React state |
| CLS | < 0.05. Reserve space for skeletons, locked button widths, `size-adjust` for font fallbacks |
| Frame time | ≤ 16.7 ms typical. The atmosphere engine ≤ 3 ms/frame at the highest tier |

Techniques:

- Animate only `transform`/`opacity`. `will-change` is set just before an animation (via a class) and removed after it ends. It is never set statically on lists.
- `content-visibility: auto` plus `contain-intrinsic-size` on result groups and registry rows. `contain: layout paint` on cards.
- `backdrop-filter` is limited to the header, drawer, and popovers (never on lists of cards). Blur radius ≤ 14px.
- Per-card spotlight updates `--mx/--my` on the hovered card only, via one delegated `pointermove` listener per grid.
- One IntersectionObserver instance shared by all `Reveal` elements.
- Canvas: capped DPR, sprite-cached glows, single rAF loop, paused when hidden or offscreen, and `visibilitychange` aware. Fully skipped in reduced motion, when `fxQuality = off`, or when `Save-Data` is on.
- Route-level code splitting (`React.lazy`) for Brand, Security, and Registry. The atmosphere engine loads after first paint via `requestIdleCallback`.
- Fonts via `@fontsource-variable/inter` and subset `@fontsource/cinzel`, `font-display: swap`, `unicode-range` splits.
- Remount-based fallback animation uses CSS only, with no JS animation timers.
- `LaunchPage` renders up to dozens of nodes. The rail SVG recomputes only when node count or order changes (memoised by `nodes.map(id).join()`), and node status changes only touch classes.

---

## Security Considerations

- The redesign introduces no new network access, no CDN fonts or scripts (privacy: nothing leaks the handle being searched), and no `dangerouslySetInnerHTML`. Inline SVGs are static components.
- A Content Security Policy compatible with the design is `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*` (the loopback agent channel), with data-URI textures needing `img-src data:`.
- Secret handling in the Vault UI follows property 12: in-memory only, time-boxed reveal, no length leak to AT, no clipboard writes without user gesture, and clipboard is not read.
- `SandboxView` (screencast with input forwarding) keeps its current isolation. The new frame is purely visual and adds no event handlers that intercept input destined for the page.
- Typewriter and any text animation render React text nodes (escaped). Agent-provided strings are never interpreted as HTML.

---

## Testing Strategy

### Unit testing

Vitest (already used in `apps/agent`) is added to `apps/web` with `@testing-library/react` and `jsdom`.

- `deriveStageStatus`: representative states plus invalid index.
- `arrivalDelay`, `adaptQuality`, `keyboardReorder`, `sealHold` reducers (pure logic extracted from components).
- `useReducedMotion`: mocks `matchMedia`, verifies override precedence (`reduce` beats system `no-preference`, `full` does not override a hard system `reduce` unless the user chose `full` explicitly).
- Components: `SpiritCard` renders correct text label and class per state. `StatePill` shows a keyboard-reachable reason. `SealGate` confirms by keyboard in one activation. `VaultItem` masks after timeout (fake timers) and never writes to storage.
- Reduced-motion snapshot test: renders the app shell with `reduced = true` and asserts no canvas element and no `data-dir`.

### Property-based testing

**Library**: `fast-check` (already used project-wide per the README).

| Property | Generator | Assertion |
|----------|-----------|-----------|
| Stagger bound (Property 7) | arbitrary `arrivalTimes` (0–500 entries, arbitrary gaps), arbitrary positive `windowMs`, `stepMs`, `maxMs` | Every delay ∈ `[0, maxMs]`. A gap > `windowMs` resets to 0 |
| Quality monotonic (Property 8) | arbitrary frame-time sequences, applied repeatedly | Tier never decreases, never exceeds 3, changes by ≤ 1 per window |
| Stage status (Property 9) | arbitrary `LaunchState` + pipeline nodes + index | Exactly one `current` when index valid. `done ⇒ complete or current`. Pure (same input, same output). Locked stages remain navigable |
| Reorder safety (Property 11) | arbitrary node lists with mixed statuses, arbitrary key sequences | Done/failed nodes never move. Multiset of ids preserved. Emitted order only has movable ids |
| Keyboard ≡ mouse (Property 11) | arbitrary moves | Final payload equals the mouse-drop payload for the same resulting order |
| State honesty (Property 1) | arbitrary `AvailabilityResult` | Rendered markup contains the state label and none of the other three labels' glyph classes |
| Hue range / stage theming (Property 16) | arbitrary stage defs | Resulting CSS value parses as valid OKLCH and is in `[0, 360)` |
| Prefs parsing and capping (Property 22) | arbitrary JSON strings, arbitrary `fxQuality` values, arbitrary reduced-motion flag | Parser never throws and returns a valid `MotionPrefs`. Reduced motion caps `fxQuality` at `low` |
| Button loading width (Property 17) | arbitrary label strings | Measured button width is unchanged when switching to `loading` |
| Typewriter announcement (Property 18) | arbitrary agent reply strings | `aria-label` equals the full text immediately; animated span is `aria-hidden` |
| Prepare completeness (Property 19) | arbitrary subsets of required fields marked filled/invalid | Progress ratio, errors list, and Continue disabled state match the field subset exactly |
| Pipeline status honesty (Property 20) | arbitrary assignment of the 9 status values to nodes | Rendered node shows only its own status's text and icon |
| Attention routing (Property 21) | arbitrary node sets, arbitrary node transitioning to `needsHuman` | Banner, scroll target, and announcement all reference the same node |
| Navigation focus/announcement (Property 23) | arbitrary stage-to-stage navigations | Focus lands on destination `<h1>`; live region announces that stage's name |
| Debounced streaming announcement (Property 24) | arbitrary result arrival counts and timings | Exactly one announcement per debounce window |

### Visual and interaction testing

- Playwright (already a dependency in the agent app) runs against the Vite dev server in `apps/web`: screenshot baselines per stage at 1440×900 and 390×844, once with motion and once with `reducedMotion: 'reduce'`. Animations are paused through `page.emulateMedia` and a test-only `?motion=off` flag, so snapshots are deterministic.
- axe-core (`@axe-core/playwright`) on every stage and the open chat drawer, zero serious or critical violations.
- Keyboard walkthrough test: Tab order across Search → verdict → Plan seal → Register reorder.
- Contrast check script iterating token pairs (property 13) as a unit test over parsed `tokens.css`.

### Performance testing

- Lighthouse CI budget assertions (LCP, CLS, TBT, bundle size) on `vite preview`.
- A scripted Playwright trace of the Search → results → Plan transition measuring long frames (> 50 ms) with a 4× CPU throttle. The atmosphere must degrade rather than drop frames.

---

## Example Usage

```pascal
// App shell: stage theming and transitions
PROCEDURE AppShell()
  stage ← stageFromPath(location.pathname)
  EFFECT ON stage CHANGE
    document.documentElement.dataset.stage ← stage.id
    atmosphere.setMood(moodFor(stage, agentStatus, pipelineActive))
    focus(h1)  AND  announce(stage.label + " stage")
  END EFFECT

  RENDER
    SkipLink("#main")
    Atmosphere()
    Header(AgentPresence(agentStatus))
    Journey(STAGES, current = stage.index, completion = deriveStageStatus(launch, nodes, stage.index))
    main#main
      PageTransition(Routes)
    ChatDrawer()
END PROCEDURE
```

```pascal
// Search results: streamed arrival with stable choreography
PROCEDURE SearchResults(results, arrivalTimes)
  delays ← arrivalDelay(arrivalTimes, now(), 600, 45, 420)
  FOR each group IN groupedByCategory(results) DO
    RENDER Section(group.title)
      Grid
        FOR each r IN group.items DO
          SpiritCard(result = r, delayMs = delays[r.service])
        END FOR
  END FOR
  RENDER VerdictBar(counts, filter, onFilter, onContinue = navigate("/plan"))
END PROCEDURE
```

```pascal
// Register: attention when a human is needed
PROCEDURE onPipelineNode(node)
  upsert(nodes, node)
  IF node.status = "needsHuman" AND previousStatus(node) ≠ "needsHuman" THEN
    showAttentionBanner(node.displayName, onGo = scrollIntoView(cardOf(node)))
    liveRegion.announce(node.displayName + " needs you")
  END IF
END PROCEDURE
```

```css
/* A stage-aware accent, reduced-motion safe */
[data-stage='launch'] { --stage-hue: 275; }

.spirit.available { animation: spiritIn var(--d-base) var(--ease-spring) both;
                    animation-delay: var(--delay, 0ms); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important;
                           animation-iteration-count: 1 !important;
                           transition-duration: 0.01ms !important;
                           scroll-behavior: auto !important; }
  .spirit { animation: fadeOnly 120ms linear both; }
}
```

---

## Migration Plan

The redesign lands incrementally so the app stays shippable after each step. Existing class names (`pmh-*`) remain valid until the page that uses them is migrated.

| Phase | Scope | Exit criteria |
|-------|-------|---------------|
| 0 | Split `theme.css` into layered files, add `tokens.css` (values equal to today's, plus new scales), add reduced-motion and focus baseline, fix contrast tokens | Visual diff is near-zero. axe passes the contrast rules |
| 1 | Fonts, icon set, `AppShell`, `Header`, `AgentPresence`, `Journey`, `StageHeader`, skip link, focus management | Navigation works with keyboard and screen reader. One nav list instead of two |
| 2 | Atmosphere engine plus stage moods plus view-transition page transitions plus fallback | Property 3–8 tests pass. Perf budget met |
| 3 | Search hero, `SpiritCard`, `VerdictBar`, suggestions, domain pills | Demo path on Search is complete and polished |
| 4 | Plan (`CoverageDial`, parchment, `SealGate`), Prepare (ingredient cards, `CauldronProgress`) | Confirm flow tests pass |
| 5 | Register (`PipelineNode`, rail, wisp, attention banner, `LiveViewFrame`, keyboard reorder) | Reorder equivalence property passes. Sandbox is never affected by transitions |
| 6 | Registry vault, minimal Brand/Security placeholders via `StageEmpty`, `ChatDrawer` skin | Secret-hygiene tests pass |
| 7 | Polish: copy pass, final perf and a11y sweep | All Lighthouse and axe budgets green |

Rollback: each phase is independent and gated by a `data-ui="v2"` attribute on `<html>` during phases 1–6 (removed in phase 7), so the old styles can be restored by toggling one attribute in development.

---

## Design Decisions and Open Questions

| Topic | Decision | Alternative considered |
|-------|----------|------------------------|
| Motion library | None on the critical path. CSS + WAAPI + small primitives | `framer-motion`/`motion` (~30 KB+). Allowed only if keyboard/FLIP reordering proves too costly by hand, loaded via dynamic import |
| Emoji vs. SVG | SVG sigils for chrome and stage identity. Emoji kept for the four states and microcopy | All-emoji (current): inconsistent across OSes. All-SVG: loses the recognisable state vocabulary |
| Duplicate nav | Remove header nav, keep `Journey` as the one navigation | Keep both: redundant, crowds the header on small screens |
| Sound | None. The site has no audio of any kind | Optional ambience was considered and cut |
| Brand / Security | Minimal `StageEmpty` placeholders, kept in the Journey as today | Teaser pages with artwork: rejected as unneeded emphasis |
| View Transitions | Primary path. The CSS remount fallback keeps working with no extra polish | Polishing the fallback equally: not needed |
| Light theme | Not provided | Contrast-mode handled instead |
| Fonts | Cinzel + Inter + JetBrains Mono | Creepster/Nosifer: more "Halloween" but poor legibility and no Cyrillic. Rejected for body and headings, and allowed nowhere |
| Canvas vs. DOM particles | One canvas | DOM emoji (current): up to 14 animated nodes with large repaint areas |

All earlier open questions are resolved and reflected in the table above.

## Dependencies

| Dependency | Purpose | Notes |
|------------|---------|-------|
| `@fontsource/cinzel`, `@fontsource/cinzel-decorative`, `@fontsource-variable/inter`, `@fontsource/jetbrains-mono` | Self-hosted fonts | Subset to Latin + Cyrillic |
| `vitest`, `@testing-library/react`, `jsdom` | Web unit tests | Match `apps/agent` Vitest setup |
| `fast-check` | Property tests | Already used in the project |
| `@playwright/test`, `@axe-core/playwright` | Visual, keyboard, a11y tests | Playwright already in the agent app |
| `lighthouse` (CI only) | Budgets | Dev dependency |
| `motion` (optional) | FLIP for reorder only | Dynamic import, only if needed |
| Platform APIs | View Transitions, `linear()` easing, `oklch()`, CSS cascade layers, `backdrop-filter`, `IntersectionObserver`, Web Animations | All feature-detected, with the fallbacks described above |
