# Implementation Plan: Halloween UI Redesign (Séance Edition)

## Overview

Implementation is in TypeScript + React 18 in `apps/web`, matching the existing codebase. The design's pseudocode algorithms (`arrivalDelay`, `adaptQuality`, `deriveStageStatus`, `sealHold`, `keyboardReorder`, `navigateWithTransition`) become pure TypeScript modules so they can be property-tested with `fast-check`.

Tasks are ordered so visible design impact lands early: tokens, layered CSS, fonts, and icons first; then the app shell (Header, AgentPresence, Journey, StageHeader); then motion primitives and View Transitions page transitions; then the atmosphere engine; then each stage in journey order; and finally an accessibility and performance polish pass.

Conventions used throughout:
- Each new component imports its own CSS file (`import './Button.css'`), and that file wraps its rules in `@layer components { ... }` (or `@layer stage` for page compositions). This avoids a shared index file that every task would edit.
- Existing `pmh-*` classes stay valid. Legacy rules from `theme.css` move into `@layer components` unchanged and are only removed in the final cleanup task once nothing references them.
- No sound or audio of any kind is added. Brand and Security get only the shared `StageEmpty` placeholder.

## Tasks

- [x] 1. Set up test infrastructure, budget baseline, and stage model
  - [x] 1.1 Add Vitest, fast-check, and Testing Library to `apps/web`
    - Add dev dependencies `vitest`, `fast-check`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`
    - Add a `test` block to `apps/web/vite.config.ts` (environment `jsdom`, `setupFiles: ['src/test/setup.ts']`), matching the `apps/agent` Vitest setup
    - Create `src/test/setup.ts` with jest-dom matchers and `matchMedia`, `IntersectionObserver`, and `requestAnimationFrame` stubs
    - Add scripts `"test": "vitest --run"` and `"test:watch": "vitest"` to `apps/web/package.json`
    - Add one smoke test so `pnpm --filter @pmh/web test` passes
    - _Requirements: 3.4, 15.2_

  - [x] 1.2 Create the stage model in `src/stages/stages.ts`
    - Define `StageId` (`search`, `plan`, `prepare`, `launch`, `brand`, `security`, `registry`) and `StageDef` (`id`, `to`, `label`, `sigil`, `ritual`, `hue`, `index`, `end`)
    - Populate `STAGES` with the existing routes and the hues from the design (28, 42, 160, 275, 320, 205, 38)
    - Implement `stageFromPath(pathname)` returning the matching `StageDef`, or the `search` stage for unknown routes
    - Re-export `STAGES` from `components/Stepper.tsx` so current imports keep working
    - _Requirements: 1.3, 1.4, 1.6, 16.1_

  - [x] 1.3 Record the pre-redesign bundle baseline
    - Run `vite build` on the current code and write gzip sizes of JS, CSS, and font assets to `apps/web/budget-baseline.json`
    - Add `apps/web/scripts/measure-bundle.mjs` (reads `dist/assets`, computes gzip sizes with `node:zlib`) used for both baseline and later checks
    - _Requirements: 15.2_

  - [x]* 1.4 Write property test for stage theming
    - **Property 16: Stage theming resolves correctly**
    - For every `StageDef`, hue is an integer in `[0, 360)`, `oklch(0.72 0.17 {hue})` is a valid value, and the `[data-stage='{id}']` rule parsed from `tokens.css` sets `--stage-hue` to that hue; `stageFromPath` returns `search` for arbitrary unknown paths
    - **Validates: Requirements 1.3, 1.4, 1.6, 12.4**

- [x] 2. Build design tokens, layered CSS, fonts, and icons
  - [x] 2.1 Split `theme.css` into cascade layers and add the token system
    - Create `styles/layers.css` declaring `@layer reset, tokens, base, components, stage, utilities;`
    - Create `styles/tokens.css` with the palette (`--void-*`, `--pumpkin-*`, `--ember-600`, `--candy-*`, `--ecto-400`, `--bone-*`, `--ink-*`, `--state-*`), each OKLCH value preceded by its hex fallback; type scale `--fs-*`; 4px spacing `--s-1..--s-8`; radius; elevation `--e-0..--e-3`; z-index map; motion tokens `--d-*`, `--ease-*` (with the `@supports not` fallback for `linear()`), `--stagger`, `--stagger-max`; and `[data-stage]` rules for `--stage-hue` / `--stage-glow`
    - Alias the existing `--pmh-*` variables to the new tokens, and apply the raised `--ink-300`, `--ink-500`, `--state-unverified` values
    - Create `styles/base.css` (reset, body/heading/mono line-heights, 68ch prose measure, 2px focus-visible ring, skip-link, selection, target sizes 44px under `pointer: coarse` and 32px otherwise)
    - Create `styles/motion.css` (shared keyframes, reduced-motion baseline) and `styles/surfaces.css` (grain data-URI, vignette, glass with opaque fallback under `@supports not (backdrop-filter)` and `prefers-reduced-transparency`, `prefers-contrast: more` and `forced-colors: active` rules)
    - Reduce `theme.css` to `@import` of the above, with the existing rules moved unchanged into `@layer components` so every `pmh-*` class keeps working
    - _Requirements: 1.1, 1.2, 1.5, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.13, 1.14, 2.4, 2.6, 2.7, 3.1, 3.2, 14.11, 14.15_

  - [x] 2.2 Create the inline SVG sigil set in `src/ui/icons/`
    - 24px, 1.5px-stroke icons: `search`, `plan`, `prepare`, `register`, `brand`, `security`, `registry`, `agent`, `lock`, `key`, `check`, `warn`, `lantern`, `skull`, `cauldron`, `seal`
    - An `Icon` wrapper using `currentColor`, `aria-hidden="true"` by default, and a `label` prop that removes `aria-hidden` and sets `role="img"` + `aria-label` for sole-content use
    - Export a `SigilId` type and a `sigilFor(stageId)` map
    - _Requirements: 7.6_

  - [x] 2.3 Self-host fonts and set the document language
    - Add `@fontsource/cinzel`, `@fontsource/cinzel-decorative`, `@fontsource-variable/inter`, `@fontsource/jetbrains-mono` (Latin + Cyrillic subsets only)
    - Create `styles/fonts.css` with the font-family tokens, `font-display: swap`, `size-adjust` fallback faces to reserve layout, and `:lang(uk), :lang(ru)` headings using Inter 800 with tighter tracking; import it from `theme.css`
    - In `main.tsx`, set `document.documentElement.lang` from `navigator.language` (primary subtag)
    - Ensure display text never renders below 20px
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.8_

  - [x]* 2.4 Write contrast test over parsed `tokens.css`
    - **Property 13: Contrast**
    - Parse token hex values, compute WCAG 2.1 contrast for every declared text/background pair (≥ 4.5:1, ≥ 3:1 for large text and UI boundaries), and verify `--ink-500` and `--state-unverified` on `--void-700`; also assert spacing tokens are multiples of 4px and duration tokens strictly increase
    - **Validates: Requirements 1.2, 1.7, 1.8, 3.1, 3.2**

  - [x]* 2.5 Write focus-indicator contrast test
    - **Property 14: Focus**
    - Assert the focus ring token is ≥ 2px and has ≥ 3:1 contrast against every surface token (`--void-950..--void-600`) it can sit on
    - **Validates: Requirements 14.11**

  - [x]* 2.6 Write unit tests for the icon wrapper
    - Decorative icons render `aria-hidden="true"`; labelled icons expose `aria-label` and no `aria-hidden`; every icon uses `currentColor`
    - _Requirements: 7.6_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Add UI preferences, stage status derivation, and core UI components
  - [x] 4.1 Implement UI preferences and the motion provider
    - `src/motion/prefs.ts`: `parsePrefs(raw: string | null): UiPrefs` (never throws, defaults `system` / `high`), `serializePrefs`, `loadPrefs` / `savePrefs` for `localStorage` key `pmh.ui.v1`, and `effectiveFxQuality(stored, reduced)` capping at `low` without touching storage
    - `src/motion/useReducedMotion.ts` and `MotionProvider.tsx`: combine `matchMedia('(prefers-reduced-motion: reduce)')` with `userOverride`, expose `{ reduced, userOverride, fxQuality, effectiveFx, setOverride, setFxQuality }`, and set `html[data-motion="reduce|full"]`
    - Wrap `<App />` with `MotionProvider` in `main.tsx`
    - _Requirements: 14.5, 14.6, 14.7, 14.8_

  - [ ]* 4.2 Write property test for preferences parsing and capping
    - **Property 22: Motion preferences round-trip and degrade safely**
    - Arbitrary override/fx selections round-trip through serialize + parse; arbitrary strings (including invalid JSON and wrong shapes) never throw and yield defaults; effective fx is ≤ `low` whenever reduced is true and the stored value is unchanged
    - **Validates: Requirements 14.5, 14.7, 14.8**

  - [ ]* 4.3 Write unit tests for `useReducedMotion`
    - Mock `matchMedia`; verify System follows the OS, Reduce always reduces, Full never reduces, and changes to the media query update the value
    - _Requirements: 14.6_

  - [x] 4.4 Implement stage status derivation and pipeline status context
    - `src/stages/deriveStageStatus.ts`: pure `deriveStageStatus(launch, pipelineNodes, currentIndex)` per the design algorithm, plus `unmetPrerequisite(stageId, launch, nodes)` returning the message text for locked stages
    - `src/state/PipelineStatusContext.tsx`: in-memory context caching the last `pipeline` / `pipelineNode` agent events (no new persisted state, no protocol change); mounting happens in task 5.4
    - _Requirements: 6.2, 6.3, 6.4, 16.1, 16.3_

  - [ ]* 4.5 Write property test for stage status derivation
    - **Property 9: Stage status is derived**
    - Arbitrary `LaunchState`, pipeline node lists, and index in `[-1, 6]`: exactly one `current` for valid index and none for `-1`; `done ⇒ complete or current`; identical inputs give identical output; Brand/Security/Registry are `available` iff a pipeline exists (unless current)
    - **Validates: Requirements 6.2, 6.3, 12.3, 16.3**

  - [x] 4.6 Implement form and surface primitives in `src/ui/`
    - `Button` (variants `primary`, `secondary`, `ghost`, `danger`; sizes; `loading` replaces the label with an inline flame spinner and locks the measured width; `aria-disabled` explained-disabled mode; also renders the `pmh-btn` alias classes)
    - `Input`, `Textarea` (floating label, mono option, status icon slot), `Chip`, `Toggle`, `Checkbox` (stroke draw-on), `Card` (`flat`, `raised`, `glass`, `parchment`), `Badge` (`test`, `ai`, `category`, `live`), `Skeleton` (warm opacity highlight, fixed dimensions)
    - Interaction micro-animations per the design table using only `transform` / `opacity`
    - _Requirements: 3.3, 7.1, 7.3, 15.1, 15.7_

  - [ ]* 4.7 Write property test for button loading width
    - **Property 17: Loading state preserves layout**
    - For arbitrary label strings (with mocked `getBoundingClientRect`), switching to `loading` keeps the button's inline width equal to the measured idle width and hides the label from layout but keeps it as the accessible name
    - **Validates: Requirements 7.3, 15.7**

  - [x] 4.8 Implement `Presence`, `Tooltip`, `Popover`, and `Toast`
    - `src/motion/primitives/Presence.tsx`: keeps a node mounted through its exit animation (`animationend` or timeout fallback), cancels cleanly on unmount
    - `Tooltip` (`role="tooltip"`, opens on hover and focus, `Esc` closes) and `Popover` (dialog semantics, `Esc` closes, focus returns to trigger)
    - `ToastProvider` + `useToast`: bottom-centre, `role="status"` for info and `role="alert"` for errors, 6 s auto-dismiss, timer paused on hover/focus
    - _Requirements: 3.4, 3.7, 7.1, 7.4, 7.5_

  - [ ]* 4.9 Write unit tests for overlays and toasts
    - Tooltip/Popover open by keyboard, close on `Esc`, return focus to the trigger; Toast roles, 6 s dismiss with fake timers, pause on hover and focus; Presence unmounts after exit
    - _Requirements: 7.4, 7.5, 3.7_

- [x] 5. Build the app shell and chrome
  - [x] 5.1 Implement `StageHeader` and `StageEmpty`
    - `src/ui/StageHeader.tsx`: eyebrow ("Stage N · {ritual}"), Display title `<h1 tabIndex={-1}>` with drawn-on sigil and `view-transition-name: page-title`, subtitle, optional aside; staggered entrance (eyebrow, title clip-path wipe, subtitle)
    - `src/ui/StageEmpty.tsx`: variants `locked`, `soon`, `empty` with sigil, title, text, optional CTA; locked padlock shakes once
    - _Requirements: 7.2, 12.1, 12.2_

  - [x] 5.2 Implement `Header` and `AgentPresence`
    - `src/ui/Header.tsx`: lantern SVG logotype with flicker and hover swing, Restart menu, Motion menu (Popover with exactly three options System / Reduce / Full, plus FX quality), launch progress filament on the bottom edge; no stage route list
    - `src/ui/AgentPresence.tsx`: wisp orb for `online` (breathing), `connecting` (rotating dashed ring), `offline` (dim ember with a popover showing the `pnpm dev:agent` hint); always paired with a text label; animations stop under reduced motion
    - _Requirements: 3.8, 6.1, 7.2, 14.3, 14.5_

  - [x] 5.3 Implement `Journey` (replaces `Stepper`)
    - `src/ui/Journey.tsx`: `nav aria-label="Launch stages"`, candle-path nodes with `locked` / `available` / `current` / `complete` styling from `deriveStageStatus`, `aria-current="step"` on the active node only, fill line up to the current stage
    - Glowing marker with `view-transition-name: journey-thumb`, moving within 600 ms
    - Activating a locked node still navigates and shows a polite message naming the unmet prerequisite within 200 ms
    - Below 720px: "Step X of 7: {Stage}" indicator with progress bar that opens a bottom-sheet menu listing all stages and statuses; closes on select or dismiss
    - _Requirements: 6.1, 6.4, 6.5, 6.6, 6.7, 14.13_

  - [x] 5.4 Refactor `App.tsx` into the AppShell
    - Skip link to `#main` as the first focusable element (moves focus to `main#main`)
    - Effect setting `document.documentElement.dataset.stage` from `stageFromPath` on every route change
    - Render `Header`, `Journey`, `main#main`, `footer`, and the existing `ChatSidebar`; remove the header `NAV` list and the `Stepper`
    - Mount `PipelineStatusProvider` and `ToastProvider`
    - On route change, focus the page `<h1>` (fallback `main#main`) and announce "{Stage} stage" in a polite live region within 500 ms
    - Convert Brand, Security, and Registry routes to `React.lazy` chunks with a `Suspense` skeleton
    - Routes and paths stay unchanged
    - _Requirements: 1.3, 1.4, 6.1, 7.2, 14.12, 14.13, 14.16, 15.9, 16.1_

  - [ ]* 5.5 Write unit tests for the shell
    - Header renders no stage links; Journey is the only stage list and has exactly one `aria-current="step"`; locked node shows the prerequisite message; skip link is first focusable and focuses `main#main`; mobile indicator opens and closes the bottom sheet; `data-stage` falls back to `search`
    - _Requirements: 1.4, 6.1, 6.4, 6.6, 6.7, 14.13, 14.16_

  - [ ]* 5.6 Write property test for navigation focus and announcement
    - **Property 23: Focus and announcement follow navigation**
    - For arbitrary sequences of stage-to-stage navigations in a `MemoryRouter`, focus lands on the destination `<h1>` and the live region text equals `"{Stage} stage"`
    - **Validates: Requirements 14.12**

- [x] 6. Implement motion primitives and page transitions
  - [x] 6.1 Implement `Reveal`, `Stagger`, `Magnetic`, `CountUp`, `Flicker`, and `useSpotlight`
    - `Reveal` (`up`, `fade`, `scale`, `blur`; one shared IntersectionObserver), `Stagger` (sets `--i` per child), `Magnetic` (≤ 6px drift, disabled on touch and reduced motion), `CountUp` (tabular figures, final value immediately under reduced motion), `Flicker` (≥ 3 s cycle, ≤ 8% amplitude), `useSpotlight` (rAF-throttled, writes `--mx` / `--my`, no React state)
    - Animate only `transform`, `opacity`, `filter`, `clip-path`, `mask`; cancel running WAAPI animations on unmount so elements end at opacity 1 with no residual transform
    - Reduced motion: opacity-only entrances, zero stagger
    - _Requirements: 3.3, 3.4, 3.7, 14.2, 14.9, 15.1, 15.6_

  - [x] 6.2 Implement delay helpers in `src/motion/delays.ts`
    - `staggerDelay(i, stepMs, maxMs)` returning `min(i * stepMs, maxMs)`
    - `arrivalDelay(arrivalTimes, windowMs, stepMs, maxMs)` per the design algorithm (buckets reset after a gap larger than `windowMs`)
    - Use `staggerDelay` from `Stagger`
    - _Requirements: 3.6, 14.2_

  - [ ]* 6.3 Write property test for stagger bound
    - **Property 7: Stagger bound**
    - Arbitrary arrival maps (0–500 entries, arbitrary gaps) and positive window/step/max: every delay ∈ `[0, maxMs]`, a gap > `windowMs` resets to 0, delays are non-decreasing within a bucket, and `staggerDelay(i) + d-base ≤ stagger-max + d-base` for any list length
    - **Validates: Requirements 3.6**

  - [x] 6.4 Implement `Typewriter`
    - Renders a visually hidden span with the full text (or `aria-label` on the container) at first render, and an `aria-hidden` animated span; full text immediately under reduced motion; React text nodes only (no `dangerouslySetInnerHTML`)
    - _Requirements: 3.4, 3.5, 14.4, 16.6_

  - [ ]* 6.5 Write property test for Typewriter announcement
    - **Property 18: Typewriter announces immediately**
    - For arbitrary Unicode strings, the accessible text equals the full string on the first render and the animated span has `aria-hidden="true"`; under reduced motion the visible text is also complete immediately
    - **Validates: Requirements 3.5, 14.4**

  - [x] 6.6 Implement View Transitions page transitions
    - `src/motion/pageTransition.ts`: pure `decideTransition({ fromIndex, toIndex, reduced, supported, sandboxMounted })` returning `none` or `fwd` / `back` / `fade`, and a controller that skips any active transition, sets `html[data-dir]`, calls `document.startViewTransition(() => flushSync(navigate))`, removes `data-dir` on finish or skip, and falls back to plain `navigate()` if the API throws
    - `src/motion/sandboxPresence.ts`: mount counter; register it from `SandboxView` with a single mount/unmount effect (no input handlers)
    - `usePageTransition()` hook returning a `navigate(to)` used by `Journey` and in-app stage links; navigation is called synchronously
    - Add `::view-transition-*` rules to `motion.css` for `page`, `chrome` (static), `journey-thumb`, `page-title`; keep the existing `key={pathname}` remount fallback; reduced motion uses a 120 ms opacity cross-fade
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 14.1, 16.4, 16.7_

  - [ ]* 6.7 Write property test for non-blocking navigation
    - **Property 4: Navigation never blocked**
    - With a fake `startViewTransition` whose `finished` never resolves (and one that throws), for arbitrary stage pairs the router location equals the target synchronously after `navigate`
    - **Validates: Requirements 4.3, 16.4, 16.7**

  - [ ]* 6.8 Write property test for single active transition
    - **Property 5: Single active transition**
    - For arbitrary rapid navigation sequences, at most one fake transition is unskipped at any time, each new start skips the previous, and `data-dir` is absent after every transition finishes or is skipped
    - **Validates: Requirements 4.4, 4.6**

  - [ ]* 6.9 Write property test for transition safety
    - **Property 6: Transition safety**
    - For arbitrary `(fromIndex, toIndex, reduced, supported, sandboxMounted)`, `decideTransition` returns `none` when reduced, unsupported, sandbox mounted, or indices equal, and otherwise `fwd` iff `to > from` and `back` iff `to < from`
    - **Validates: Requirements 4.1, 4.2, 4.5, 4.7**

- [x] 7. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Build the atmosphere engine
  - [x] 8.1 Implement stage moods in `src/atmosphere/stageMood.ts`
    - Pure `moodFor(stage, agentStatus, pipelineActive): Mood` with hue from the stage, `offline` dimming and desaturating, `connecting` slow fog pulse, active pipeline raising ember rate by 30%; clamp hue to `[0, 360)` and fog opacity to `[0, 1]`
    - _Requirements: 5.2_

  - [x] 8.2 Implement quality logic in `src/atmosphere/quality.ts`
    - `TIER_PARTICLES = [70, 40, 15, 0]`, pure `adaptQuality(frameTimes, tier)` per the design algorithm, `initialTier({ hardwareConcurrency, reducedData, saveData })`, and `tierForFx(fxQuality)`
    - _Requirements: 5.5, 5.6, 5.7_

  - [ ]* 8.3 Write property test for quality monotonicity
    - **Property 8: Quality monotonicity**
    - Arbitrary frame-time sequences fed through windowed `adaptQuality` (window cleared after each change): tier never decreases, stays an integer in `[0, 3]`, and rises by at most 1 per window; `initialTier` is 1 when cores ≤ 4 or reduced data, else 0
    - **Validates: Requirements 5.5, 5.6, 5.7**

  - [ ]* 8.4 Write unit tests for `moodFor`
    - Every stage × status × pipelineActive combination returns hue in `[0, 360)` and fog in `[0, 1]`; offline is dimmer than online; active pipeline raises ember rate by 30%
    - _Requirements: 5.2_

  - [x] 8.5 Implement the canvas engine in `src/atmosphere/engine.ts`
    - Single `requestAnimationFrame` loop for all particle types (embers, dust, wisps), DPR capped at 1.5, pre-rendered glow sprites (no `shadowBlur`), particle cap from tier (30 on small screens)
    - Rolling 60-frame window driving `adaptQuality`; pause on `document.hidden` and when the canvas is offscreen (IntersectionObserver), resume when visible
    - `setMood(mood)` cross-fades parameters; `onFailure` callback for null context or `contextlost`
    - _Requirements: 5.1, 5.3, 5.4, 5.5, 5.9, 15.8_

  - [x] 8.6 Rebuild `Atmosphere` in `src/atmosphere/Atmosphere.tsx`
    - CSS layers: stage-tinted sky with moon glow, two fog divs (40–60 s drift), bottom SVG silhouettes with pointer/scroll parallax capped at 6px / 12px, vignette and grain; all `pointer-events: none` and `aria-hidden`
    - Dynamically import `engine.ts` after first paint (`requestIdleCallback` with timeout fallback); create no canvas when effective fx is `off` or reduced motion is active (static gradient + silhouette instead); hide the canvas on engine failure while keeping CSS layers
    - Rare bat sprite every 40–90 s (off under reduced motion and low tiers), never flashing more than 3 times per second
    - Feed `moodFor` from the current stage, agent status, and `PipelineStatusContext`
    - Replace the `components/Atmosphere` import in `App.tsx`
    - _Requirements: 5.1, 5.2, 5.8, 5.9, 14.3, 14.9, 15.4, 15.10_

  - [ ]* 8.7 Write unit tests for `Atmosphere`
    - `fxQuality: off` and reduced motion render no `<canvas>` but keep gradient layers; a null `getContext` hides the canvas; `visibilitychange` to hidden stops scheduling frames; the engine module is not imported before first paint
    - _Requirements: 5.3, 5.8, 5.9, 14.3, 15.10_

- [x] 9. Redesign the Search stage
  - [x] 9.1 Implement `SpiritCard` and restyle `StatePill`
    - `src/ui/SpiritCard.tsx` (evolves `AvailabilityCard`): `<article aria-label="{service}: {state}">`, a per-state config map (text label, emoji `aria-hidden`, frame shape, border style, entrance, idle) so only the card's own state classes and glyphs render; `unverified` uses a dashed border and "?" watermark; reason shown as visible text plus `Tooltip`
    - Entrance delay from a `delayMs` prop; ember sparks for `available` only (one-shot ≤ 600 ms)
    - `StatePill`: keyboard-reachable reason via `Tooltip` instead of `title`
    - _Requirements: 8.3, 8.4, 14.10, 16.2_

  - [ ]* 9.2 Write property test for state honesty
    - **Property 1: State honesty**
    - For arbitrary `AvailabilityResult` values, the rendered `SpiritCard` and `StatePill` contain the state's own label, glyph, and pattern class, and for any state other than `available` contain no `available` class, glyph, glow, or text
    - **Validates: Requirements 8.3, 8.4, 14.10, 16.2**

  - [x] 9.3 Implement `VerdictBar`
    - `src/ui/VerdictBar.tsx`: worded headline with `CountUp` numbers, segmented proportion bar (`scaleX` segments, width = count / total, distinct pattern per state), one filter `Chip` per state with roving tabindex, `Magnetic` "Continue to plan →" CTA
    - Pure `shouldCelebrate(results)`: true only if some result is `available` with a non-test source; one-shot ember burst ≤ 3 s, keyed to the search id so it does not repeat
    - _Requirements: 8.5, 8.6, 8.7, 14.10_

  - [ ]* 9.4 Write property test for celebration gating
    - **Property 2: No celebration without proof**
    - For arbitrary result lists, `shouldCelebrate` is true iff at least one result is `available` with `source.kind !== 'test'`; all-`unverified` and all-test-available lists never celebrate
    - **Validates: Requirements 8.6, 8.7**

  - [x] 9.5 Implement the debounced results announcer
    - `src/a11y/summaryAnnouncer.ts`: `createSummaryAnnouncer({ quietMs: 1000, announce })` that announces one summary ("N of M results in") after 1000 ms with no new arrival; plus a `useLiveRegion` polite region hook
    - _Requirements: 14.14_

  - [ ]* 9.6 Write property test for streaming announcements
    - **Property 24: Streaming results announce once per window**
    - For arbitrary arrival counts and inter-arrival gaps (fake timers), the announcer fires exactly once per quiet window and never once per result
    - **Validates: Requirements 14.14**

  - [x] 9.7 Recompose `SearchPage`
    - Idle hero: `StageHeader` with Display title, flickering candle, 3–6 rotating example prompts, 56px mono input with centre-growing underline; interpretation chip morphing between `username` / `brandName` / `description`
    - On a submit that passes existing validation: compress the hero to a compact bar within 400 ms (transform/FLIP), rune ring while running, skeleton cards with fixed size and a progress filament
    - Record arrival times and pass `arrivalDelay(…, 600, 45, 420)` to each `SpiritCard`; show `VerdictBar` within 500 ms of completion; wire the announcer
    - Filter changes use a ≤ 200 ms FLIP without replaying entrances; suggestions panel uses `Presence` + `Stagger`
    - Hero text and input render and accept keystrokes before fonts and atmosphere load
    - Search logic and validation are unchanged
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.8, 15.4, 15.7_

  - [ ]* 9.8 Write unit tests for `SearchPage`
    - Hero shows 3–6 prompts and a focusable input; submit compresses the hero and shows the running indicator; filter change hides cards without re-adding entrance classes
    - _Requirements: 8.1, 8.2, 8.8_

- [x] 10. Redesign the Plan stage
  - [x] 10.1 Implement `CoverageDial` and the mode radiogroup
    - `src/ui/CoverageDial.tsx`: decorative concentric rings (`aria-hidden`) lighting the selected ring and all inner rings
    - Mode cards as `role="radiogroup"` with `role="radio"` cards, exactly one `aria-checked`, arrow-key navigation; dial updates in the same render as the selection
    - _Requirements: 9.1_

  - [x] 10.2 Implement the seal hold reducer and `SealGate`
    - `src/stages/plan/sealHold.ts`: pure reducer over `pointerdown` / `tick(now)` / `pointerup` / `pointercancel` / `pointerleave` / `keyboardActivate` events with `holdMs = 600`, emitting `confirm` exactly once per gesture and resetting on early release
    - `src/ui/SealGate.tsx`: wax-seal button with ring progress, a separate tabbable "Confirm plan" button confirming on one Enter/Space or AT activation, stamp animation after the confirm callback runs, "Break the seal" un-confirm with crack animation; reset progress within 200 ms on release
    - _Requirements: 9.2, 9.3, 9.4, 9.5_

  - [ ]* 10.3 Write property test for confirmation integrity
    - **Property 10: Confirmation integrity**
    - For arbitrary event sequences with arbitrary timestamps, `confirm` is emitted only after a continuous hold ≥ 600 ms or a keyboard activation, never after early release or cancel, at most once per gesture, and progress stays within `[0, 1]`
    - **Validates: Requirements 9.2, 9.3**

  - [x] 10.4 Recompose `PlanPage`
    - `StageHeader`, parchment brief unrolling with `clip-path`, wax-stamp AI/rank badge, `CoverageDial` + radiogroup, `PlanRow` (toggle, glyph, name, note, animated strike when skipped), `CountUp` counts, `SealGate` writing `plan.confirmed` at activation; un-confirm sets it false and leaves other plan data unchanged
    - Keep existing guards so no registration starts while `plan.confirmed` is false
    - _Requirements: 9.1, 9.2, 9.5, 9.6_

  - [ ]* 10.5 Write unit tests for `SealGate` and `PlanPage`
    - "Confirm plan" is reachable by Tab and confirms on a single Enter or Space; un-confirm keeps other plan fields; the Register CTA stays unavailable while unconfirmed
    - _Requirements: 9.4, 9.5, 9.6_

- [x] 11. Redesign the Prepare stage
  - [x] 11.1 Implement Prepare completeness logic
    - `src/stages/prepare/completeness.ts`: pure `computeCompleteness(values, requiredFields, validate)` reusing the existing Prepare validation, returning `{ completed, total, ratio, missingOrInvalid: FieldName[] }`
    - _Requirements: 10.2, 10.3, 10.4, 10.5_

  - [ ]* 11.2 Write property test for Prepare completeness
    - **Property 19: Prepare completeness is accurate**
    - For arbitrary assignments of filled / empty / invalid to required fields, `ratio = completed / total`, `missingOrInvalid` lists exactly the empty or invalid required fields, and the Continue action is explained-disabled iff that list is non-empty
    - **Validates: Requirements 10.2, 10.3, 10.4, 10.5**

  - [x] 11.3 Recompose `PreparationPage`
    - `StageHeader`; ingredient cards ("Profile", "Primary email", "Registrar") each with a visible label; sticky `CauldronProgress` aside updating on every field change
    - Existing errors list restyled and announced via `role="alert"` without clearing values; "Continue" uses `aria-disabled` with a `Tooltip` (hover and focus) listing missing fields, enabled once complete
    - Reskin `DatePicker` with `Presence` and month slide
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

- [x] 12. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. Redesign the Register stage
  - [x] 13.1 Implement reorder logic in `src/stages/launch/reorder.ts`
    - `isMovable(status)` (not `done` / `failed`), pure `keyboardReorder(nodes, grabbedId, key)` per the design algorithm returning `{ nodes, announcement }`, `reorderPayload(nodes)` returning movable ids in order, and a `mouseDrop(nodes, fromId, toIndex)` helper used by the existing drag handlers so both paths share `reorderPayload`
    - Keyboard session state: pick up on Space, move on ArrowUp/ArrowDown, drop on Space (sends payload), Esc restores the original order and sends nothing
    - _Requirements: 11.5, 11.6, 11.7, 11.8_

  - [ ]* 13.2 Write property test for reorder safety and equivalence
    - **Property 11: Reorder equivalence**
    - For arbitrary node lists with mixed statuses and arbitrary key sequences: `done` / `failed` nodes keep their index, the id multiset is preserved, only the grabbed node changes relative position, the payload contains only movable ids, Esc yields the original order with no payload, and the keyboard payload equals `mouseDrop`'s payload for the same final order
    - **Validates: Requirements 11.5, 11.6, 11.7, 11.8**

  - [x] 13.3 Implement `PipelineNode`
    - `src/ui/PipelineNode.tsx` (evolves `.pmh-pipe-card`): per-status config map for all 9 statuses (text label + icon + frame + motion from the design table), status changes update on the next render
    - Grip button for keyboard reorder with live-region announcements, existing native DnD handlers kept, lifted ghost and drop indicator
    - Per-card View / Start / Stop / Continue / Resume actions unchanged
    - _Requirements: 11.1, 11.2, 11.5, 11.6_

  - [ ]* 13.4 Write property test for pipeline status honesty
    - **Property 20: Pipeline status honesty**
    - For arbitrary assignments of the 9 status values, each rendered node shows its own status label and icon and none of the other 8
    - **Validates: Requirements 11.1, 11.2**

  - [x] 13.5 Implement attention detection and `AttentionBanner`
    - Pure `detectNewNeedsHuman(prevNodes, nextNodes)` returning the node that just entered `needsHuman` (or null)
    - `src/ui/AttentionBanner.tsx`: names the node with a "Take me there" action that scrolls the card into view; hidden when no node is `needsHuman`; slides in, or appears statically under reduced motion
    - _Requirements: 11.3, 11.4_

  - [ ]* 13.6 Write property test for attention routing
    - **Property 21: Attention routing**
    - For arbitrary node sets and any node transitioning to `needsHuman`, the banner name, the scroll target id, and the announcement all reference that same node; with no `needsHuman` node the banner is hidden
    - **Validates: Requirements 11.3, 11.4**

  - [x] 13.7 Implement `LiveViewFrame`
    - `src/ui/LiveViewFrame.tsx`: scrying-glass border, `ecto` LIVE badge with pulsing dot, Control/Watch mode indicator, iris-open `clip-path` entrance from the View button origin; wraps `SandboxView` with no event handlers on the wrapper
    - _Requirements: 3.8, 11.9_

  - [x] 13.8 Recompose `LaunchPage`
    - `StageHeader`, pre-launch ritual "Start launch" button (explained-disabled with copyable command when the agent is offline), `PipelineNode` grid, SVG rail memoised on node order (hidden below 720px), agent wisp moving to the active node, summary strip ("N / M done" ring gauge + `CountUp`, "Pause all" calling the existing `stopAgent`)
    - Wire `detectNewNeedsHuman` to `scrollIntoView`, `AttentionBanner`, and the live region; wire `keyboardReorder` / `mouseDrop` to the existing `pipelineReorder` send; wrap `SandboxView` in `LiveViewFrame`
    - When all nodes are `done`: lanterns light in a wave, headline "The circle is complete", CTA navigating to `/brand`
    - Agent protocol and pipeline logic unchanged
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.8, 11.9, 11.10, 16.1_

  - [ ]* 13.9 Write unit tests for Register
    - `LiveViewFrame` adds no listeners that call `preventDefault` / `stopPropagation` (dispatch events and assert they reach the sandbox); completion CTA navigates to `/brand`; Esc during keyboard reorder sends no `pipelineReorder`
    - _Requirements: 11.6, 11.9, 11.10_

- [x] 14. Redesign Registry and add Brand/Security placeholders
  - [x] 14.1 Implement `VaultItem`
    - `src/ui/VaultItem.tsx`: lock closed → opened reveal animation; reveal toggle with `aria-pressed` and `aria-label` including the service name; auto re-mask 15 s after reveal with a draining ring unless "Keep visible" is chosen; masked value exposed to AT as the fixed string "password hidden"
    - Copy buttons write only that credential on a user gesture; failure shows an error toast and leaves the masked/revealed state unchanged; no clipboard reads, and no secret in `localStorage`, `title`, `aria-label`, `data-*`, or console
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7_

  - [ ]* 14.2 Write property test for secret hygiene
    - **Property 12: Secret hygiene**
    - For arbitrary password strings and reveal/keep/copy sequences (fake timers, spied `localStorage` and `console`), the value re-masks at 15 s ± 500 ms unless kept, never appears in storage, console, `title`, `aria-label`, or `data-*`, and the masked AT text is always "password hidden" regardless of length
    - **Validates: Requirements 13.2, 13.3, 13.4**

  - [x] 14.3 Recompose `RegistryPage`
    - `StageHeader`, ledger styling with ribbon bookmarks for rows with credentials, `VaultItem` rows, "Export registry (safe)" primary and "Export credentials" secondary with shield warning `Popover` (existing copy)
    - One-shot "vault clicks shut" animation (≤ 2000 ms) only on export success; error indication on failure
    - Closed-book `StageEmpty` empty state with existing copy
    - _Requirements: 13.1, 13.8, 13.9_

  - [x] 14.4 Replace Brand and Security pages with `StageEmpty`
    - `BrandPage` and `SecurityPage` render `StageHeader` + `StageEmpty variant="soon"` with the stage sigil, title, and existing placeholder text; no artwork, mockups, or teaser content; hue comes from `data-stage`
    - Reachability and Journey entries unchanged
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

  - [ ]* 14.5 Write unit tests for Registry, Brand, and Security
    - Export success plays the completion class once and failure shows an error without it; clipboard rejection shows an error toast and keeps reveal state; Brand/Security render only `StageEmpty` with the `soon` variant
    - _Requirements: 12.1, 12.2, 13.7, 13.8, 13.9_

- [x] 15. Restyle the chat drawer
  - [x] 15.1 Implement `ChatDrawer` (restyles `ChatSidebar`)
    - `src/ui/ChatDrawer.tsx`: floating wisp launcher with unread ember badge; `complementary` landmark, non-modal (no focus trap), `Esc` closes and returns focus to the launcher; messages container `role="log"` + `aria-live="polite"`
    - Agent bubbles in `candy`, `Typewriter` only for the newest reply, teal status log lines with timestamps, pumpkin user bubbles; spring slide-in
    - Replace the `ChatSidebar` import in `App.tsx`; chat messaging logic unchanged
    - _Requirements: 3.5, 14.13, 14.17_

  - [ ]* 15.2 Write unit tests for `ChatDrawer`
    - Tab moves out of the open drawer (no trap); `Esc` closes and focuses the launcher; only the newest agent reply uses `Typewriter`
    - _Requirements: 14.17, 3.5_

- [x] 16. Accessibility and performance polish
  - [x] 16.1 Audit reduced motion and infinite animations
    - Ensure the global reduced-motion rules in `motion.css` and component CSS stop all infinite loops, make entrances opacity-only, zero stagger, and keep focus/pressed/progress feedback
    - Restrict `animation-iteration-count: infinite` to atmosphere, `online` / `connecting` presence, and live indicators; enforce ≤ 12px parallax and ≤ 3 flashes per second
    - Fix any `width` / `height` / `top` / `left` / `box-shadow` animations found on lists
    - _Requirements: 3.3, 3.8, 14.1, 14.2, 14.3, 14.9, 15.1_

  - [ ]* 16.2 Write property test for reduced-motion totality
    - **Property 3: Reduced motion is total**
    - For every stage route rendered with `reduced = true`, no `<canvas>` exists, `data-dir` is never set, `startViewTransition` is never called, `Typewriter` text is complete, and no element carries an infinite-animation class other than the (non-animated) agent-status indicator
    - **Validates: Requirements 3.8, 14.1, 14.2, 14.3, 14.4**

  - [x] 16.3 Remove unused legacy code and styles
    - Delete `components/Stepper.tsx`, `components/ComingSoon.tsx`, `components/Atmosphere.tsx`, and `components/AvailabilityCard.tsx` once no imports remain
    - Remove `pmh-*` rules from the legacy layer only where a search shows no remaining references; keep any still-used class
    - _Requirements: 1.10_

  - [x] 16.4 Add the bundle budget check
    - `apps/web/scripts/check-budgets.mjs` reusing `measure-bundle.mjs`: fail if added JS > 25 KB gzip, added CSS > 45 KB gzip, or added fonts > 140 KB versus `budget-baseline.json`; verify Brand, Security, Registry, and the atmosphere engine are separate chunks; add a `budget` script
    - _Requirements: 15.2, 15.9, 15.10_

  - [ ]* 16.5 Add Playwright and axe accessibility tests
    - Add `@playwright/test` and `@axe-core/playwright`; tests per stage at 1440×900 and 390×844 with and without `reducedMotion: 'reduce'`, zero serious/critical axe violations including the open chat drawer, keyboard walkthrough Search → verdict → Plan seal → Register reorder
    - _Requirements: 1.7, 14.11, 14.13, 14.15, 14.16, 14.17_

  - [ ]* 16.6 Write Playwright test for loading layout stability
    - **Property 15: No layout shift from loading**
    - Measure layout-shift entries when a `Button` enters `loading` and when skeletons are replaced by `SpiritCard`s; each replacement contributes < 0.02 CLS
    - **Validates: Requirements 15.7**

- [x] 17. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirements for traceability. Every correctness property (1–24) has its own test sub-task.
- Property tests use `fast-check` with Vitest in `apps/web`; run with `pnpm --filter @pmh/web test` (single run, no watch).
- Pure logic (`arrivalDelay`, `adaptQuality`, `deriveStageStatus`, `keyboardReorder`, `sealHold`, `parsePrefs`, `decideTransition`, `computeCompleteness`, `shouldCelebrate`, `detectNewNeedsHuman`) lives in standalone modules so it can be tested without rendering.
- View Transitions (Chromium) is the primary transition path. The existing remount animation is kept as the fallback without extra polish.
- No audio, no new network requests, and no `dangerouslySetInnerHTML` anywhere (Requirements 16.5, 16.6).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["2.1", "2.2"] },
    { "id": 2, "tasks": ["2.3", "1.4", "2.4", "2.5", "2.6"] },
    { "id": 3, "tasks": ["4.1", "4.4", "4.6"] },
    { "id": 4, "tasks": ["4.2", "4.3", "4.5", "4.7", "4.8"] },
    { "id": 5, "tasks": ["4.9", "5.1", "5.2", "5.3"] },
    { "id": 6, "tasks": ["5.4"] },
    { "id": 7, "tasks": ["5.5", "5.6", "6.1", "6.4"] },
    { "id": 8, "tasks": ["6.2", "6.5", "6.6"] },
    { "id": 9, "tasks": ["6.3", "6.7", "6.8", "6.9", "8.1", "8.2"] },
    { "id": 10, "tasks": ["8.3", "8.4", "8.5"] },
    { "id": 11, "tasks": ["8.6"] },
    { "id": 12, "tasks": ["8.7", "9.1", "9.3", "9.5"] },
    { "id": 13, "tasks": ["9.2", "9.4", "9.6", "9.7", "10.1", "10.2", "11.1"] },
    { "id": 14, "tasks": ["9.8", "10.3", "10.4", "11.2", "11.3", "13.1", "13.5", "13.7"] },
    { "id": 15, "tasks": ["10.5", "13.2", "13.3", "13.6", "14.1", "14.4"] },
    { "id": 16, "tasks": ["13.4", "13.8", "14.2", "14.3", "15.1"] },
    { "id": 17, "tasks": ["13.9", "14.5", "15.2", "16.1"] },
    { "id": 18, "tasks": ["16.2", "16.3"] },
    { "id": 19, "tasks": ["16.4"] },
    { "id": 20, "tasks": ["16.5"] },
    { "id": 21, "tasks": ["16.6"] }
  ]
}
```
