# Requirements Document

## Introduction

This feature redesigns the presentation layer of the PickMyHandle web app (`apps/web`) into a cohesive Halloween "séance" experience for the Kiroween hackathon. It covers a design-token system, typography, a motion system, direction-aware page transitions, a canvas atmosphere, a visual design for each stage (Search, Plan, Prepare, Register, Registry, with minimal Brand and Security placeholders), a shared component library, accessibility with a full reduced-motion mode, and performance budgets.

The redesign is presentation-only. It does not change the agent protocol (`AgentToUi` / `UiToAgent`), the `LaunchContext` state shape, the routes, input validation rules, or the product's safety invariants. The site contains no audio.

## Glossary

- **Web_App**: The React 18 + react-router 6 + Vite application in `apps/web`.
- **Design_System**: The set of CSS tokens, base styles, and components in `apps/web/src/styles` and `apps/web/src/ui`.
- **Token**: A CSS custom property defined in `tokens.css` (for example `--void-900`, `--d-base`, `--stage-hue`).
- **Stage**: One of the seven launch steps: Search, Plan, Prepare, Register (`/launch`), Brand, Security, Registry.
- **App_Shell**: The root layout that sets `data-stage`, mounts the Atmosphere, Header, Journey, main region, and Chat_Drawer.
- **Header**: The top bar with logotype, restart menu, motion menu, and Agent_Presence.
- **Agent_Presence**: The component showing agent status (`online`, `connecting`, `offline`) with a text label.
- **Journey**: The single navigable progress map of the seven Stages. It replaces the Stepper and the duplicate header navigation.
- **Stage_Status**: One of `locked`, `available`, `current`, `complete`, derived for each Stage.
- **Stage_Header**: The shared heading block (eyebrow, title, subtitle) on each Stage page.
- **Stage_Empty**: The shared component for locked, coming-soon, and empty states.
- **Spirit_Card**: The availability result card for one service.
- **Availability_State**: One of `available`, `taken`, `invalid`, `unverified`.
- **Verdict_Bar**: The summary region on Search showing counts, a proportion bar, state filters, and the continue action.
- **Coverage_Dial**: The concentric-ring visual that mirrors the selected coverage mode on Plan.
- **Seal_Gate**: The Plan confirmation control.
- **Cauldron_Progress**: The Prepare indicator of required-field completion.
- **Pipeline_Node**: The card for one registration job on Register.
- **Live_View_Frame**: The frame around the embedded `SandboxView`.
- **Vault_Item**: The credential row on Registry.
- **Chat_Drawer**: The restyled agent chat sidebar.
- **Motion_Layer**: The motion tokens, primitives, and transition logic.
- **Page_Transition**: The View Transitions API animation between routes, with a CSS fallback.
- **Atmosphere**: The background system of CSS layers and one canvas.
- **Atmosphere_Tier**: The atmosphere quality level 0 to 3 with particle caps 70, 40, 15, 0.
- **Reduced_Motion_Mode**: The state in which the user's OS preference or in-app override requests reduced motion.
- **UI_Prefs**: The persisted UI preferences (`userOverride`, `fxQuality`) stored in `localStorage` key `pmh.ui.v1`.
- **Sandbox_View**: The existing live browser screencast component (`SandboxView`).

## Requirements

### Requirement 1: Design Tokens

**User Story:** As a developer, I want a single token system for color, spacing, and elevation, so that every component looks consistent and stages can be themed with one attribute.

#### Acceptance Criteria

1. THE Design_System SHALL define the color palette (`--void-*`, `--pumpkin-*`, `--ember-600`, `--candy-*`, `--ecto-400`, `--bone-*`, `--ink-*`, `--state-*`) as Tokens in `tokens.css`.
2. THE Design_System SHALL define Tokens for the type scale, the 4px-based spacing scale (every spacing Token value being an integer multiple of 4px), radius, elevation, and z-index.
3. WHEN a route becomes active, THE App_Shell SHALL set `data-stage` on the root element to the identifier of the Stage for that route, so that `--stage-hue` and `--stage-glow` resolve to the values defined for that Stage.
4. IF a route has no defined Stage, THEN THE App_Shell SHALL set `data-stage` to the default Stage identifier (`search`), and `--stage-hue` and `--stage-glow` SHALL resolve to the default Stage values.
5. THE Design_System SHALL declare a hex fallback before each OKLCH color value, so that browsers without OKLCH support render the hex value.
6. THE Design_System SHALL assign each Stage a hue in the range 0 (inclusive) to 360 (exclusive), expressed in degrees.
7. THE Design_System SHALL provide a WCAG 2.1 contrast ratio of at least 4.5:1 for every text and background Token pair, and at least 3:1 for large text (at least 24px, or at least 18.66px and bold) and UI component boundaries.
8. THE Design_System SHALL set `--ink-500` and `--state-unverified` to values that meet the contrast ratios of criterion 7 on `--void-700`.
9. THE Design_System SHALL split styles into cascade layers declared in the order `reset, tokens, base, components, stage, utilities`.
10. THE Design_System SHALL keep existing `pmh-*` class names valid until the page using them is migrated.
11. THE Design_System SHALL apply a grain texture and a vignette to the page background.
12. IF the browser lacks `backdrop-filter` support or the user sets `prefers-reduced-transparency: reduce`, THEN THE Design_System SHALL render glass surfaces with an opaque background and no `backdrop-filter`.
13. WHERE the user sets `prefers-contrast: more`, THE Design_System SHALL remove grain and glass, thicken borders to 2px, and raise the `--ink-*` Tokens so that each meets a contrast ratio of at least 7:1 on `--void-700`.
14. WHERE the user agent sets `forced-colors: active`, THE Design_System SHALL map borders and focus indicators to system colors and hide decorative backgrounds (grain, vignette, and glow).

### Requirement 2: Typography

**User Story:** As a user, I want distinctive, legible type that supports both Latin and Cyrillic input, so that the product feels designed and remains readable in my language.

#### Acceptance Criteria

1. THE Design_System SHALL render Display and Heading text in the Cinzel family and Body/UI and Mono text in Inter and JetBrains Mono respectively, self-hosted with no runtime CDN dependency.
2. WHERE the document `lang` is `uk` or `ru`, THE Design_System SHALL render headings in Inter 800 with tighter tracking instead of Cinzel.
3. THE Design_System SHALL set the document `lang` attribute from the user's locale.
4. THE Design_System SHALL define the fluid type scale Tokens `--fs-display`, `--fs-h1`, `--fs-h2`, `--fs-h3`, `--fs-body`, `--fs-small`, and `--fs-micro`, with `--fs-micro` (12px) as the minimum size for any text.
5. THE Design_System SHALL render Display text no smaller than 20px.
6. THE Design_System SHALL set body line-height to 1.55, heading line-height to 1.15, and mono line-height to 1.4.
7. THE Design_System SHALL limit prose measure to 68 characters per line.
8. IF a self-hosted font file fails to load, THEN THE Design_System SHALL display the fallback font stack with `font-display: swap` and reserve layout space to avoid shift.

### Requirement 3: Motion System

**User Story:** As a developer, I want a shared set of motion tokens and primitives, so that animations across the app are consistent, purposeful, and cheap to render.

#### Acceptance Criteria

1. THE Motion_Layer SHALL define duration Tokens `--d-instant`, `--d-fast`, `--d-base`, `--d-slow`, and `--d-ritual`, with each Token value in milliseconds and strictly greater than the previous Token in that order, and easing Tokens `--ease-out`, `--ease-in`, `--ease-inout`, `--ease-spring`, and `--ease-flicker`, each defined as a valid CSS easing function.
2. THE Motion_Layer SHALL define stagger Tokens `--stagger` (per-item delay in milliseconds, greater than 0) and `--stagger-max` (maximum delay in milliseconds, greater than or equal to `--stagger`).
3. THE Motion_Layer SHALL animate only `transform`, `opacity`, `filter`, `clip-path`, and `mask` properties for entrance and reveal effects.
4. THE Motion_Layer SHALL provide the primitives `Reveal`, `Stagger`, `Presence`, `Magnetic`, `CountUp`, `Flicker`, and `Typewriter`.
5. WHEN a `Typewriter` primitive renders agent text, THE Motion_Layer SHALL expose the full text to assistive technology at the moment rendering begins, before any character is animated, and SHALL mark the animated visual text `aria-hidden`.
6. WHEN a list using `Stagger` enters, THE Motion_Layer SHALL set the delay of item N (zero-based) to the lesser of N × `--stagger` and `--stagger-max`, and the last item SHALL finish entering no later than `--stagger-max` plus `--d-base` after the list begins entering.
7. WHEN a route changes, a filter changes, or a component unmounts while an animation is in flight, THE Motion_Layer SHALL cancel that animation within 100 ms, and every affected element still mounted SHALL end at its final non-animated state with opacity 1 and no residual transform, filter, clip-path, or mask applied by the animation.
8. THE Motion_Layer SHALL run infinite-loop animations only for ambient atmosphere effects, the `online` and `connecting` Agent_Presence indicator states, and "live" status indicators, and no other element SHALL have an animation iteration count of infinite.

### Requirement 4: Page Transitions

**User Story:** As a user, I want moving between stages to feel like one continuous space, so that I understand my progress through the journey.

#### Acceptance Criteria

1. WHEN the user navigates between Stages, AND the browser supports the View Transitions API, AND Reduced_Motion_Mode is not active, AND Sandbox_View is not mounted, THE Page_Transition SHALL start a view transition with a forward direction if the destination Stage index is greater than the origin Stage index, and a backward direction if it is less.
2. IF the browser does not support the View Transitions API, OR Reduced_Motion_Mode is active, OR Sandbox_View is mounted, THEN THE Page_Transition SHALL perform the route change using the existing CSS remount fallback animation without starting a view transition.
3. WHEN the user navigates between Stages, THE Web_App SHALL update the current route within the same task as the navigation call, without awaiting animation completion.
4. WHEN a navigation starts while a view transition is still active, THE Page_Transition SHALL skip the active transition and start the new navigation immediately, so that at most one view transition is active at a time.
5. WHILE Sandbox_View is mounted, THE Page_Transition SHALL NOT start a view transition.
6. WHEN a view transition finishes or is skipped, THE Page_Transition SHALL remove the `data-dir` attribute from the document element.
7. IF the origin Stage index equals the destination Stage index, THEN THE Page_Transition SHALL NOT start a view transition AND SHALL leave the `data-dir` attribute unset.
8. WHEN the CSS remount fallback animation is used, THE Page_Transition SHALL complete the route change and render the destination Stage with all of its interactive content, without requiring additional fallback-specific visual effects.

### Requirement 5: Atmosphere

**User Story:** As a user, I want an atmospheric, mood-appropriate background, so that each stage feels distinct without hurting performance.

#### Acceptance Criteria

1. THE Atmosphere SHALL render one or more CSS gradient layers plus at most one canvas layer for embers, dust, and wisps, with every layer marked `pointer-events: none` and `aria-hidden="true"`.
2. WHEN the current Stage or the agent status changes, THE Atmosphere SHALL recompute its mood parameters (hue in degrees 0 to 360, ember rate, wind speed, fog opacity 0.0 to 1.0, flash chance) within 500ms.
3. WHEN the document becomes hidden, THE Atmosphere SHALL pause its animation loop, and SHALL resume it when the document becomes visible again.
4. WHEN the canvas is fully outside the viewport, THE Atmosphere SHALL pause its animation loop, and SHALL resume it when any part of the canvas re-enters the viewport.
5. WHILE the rolling average frame time over the last 60 frames exceeds 20ms and the Atmosphere_Tier is below 3, THE Atmosphere SHALL degrade to the next higher Atmosphere_Tier and SHALL reset the frame-time window before evaluating again.
6. FOR ALL sessions, THE Atmosphere_Tier SHALL never decrease once raised and SHALL remain an integer within the range 0 to 3 inclusive.
7. IF `navigator.hardwareConcurrency` is 4 or less, OR `prefers-reduced-data: reduce` is set, THEN THE Atmosphere SHALL start at Atmosphere_Tier 1 (40 particles), and otherwise SHALL start at Atmosphere_Tier 0.
8. IF `fxQuality` is `off`, THEN THE Atmosphere SHALL NOT create a canvas element and SHALL still render the CSS gradient layers.
9. IF canvas initialization fails or the canvas context is lost, THEN THE Atmosphere SHALL hide the canvas layer and SHALL keep the CSS fog and gradient layers visible.

### Requirement 6: Journey and Navigation

**User Story:** As a user, I want one clear way to see and move between stages, so that I am not confused by duplicate navigation.

#### Acceptance Criteria

1. THE Header SHALL NOT render a separate list of the seven Stage routes, and THE Journey SHALL be the only navigable list of Stages.
2. THE Web_App SHALL derive each Stage's Stage_Status from existing state only, without introducing new persisted state, using this rule in priority order: `current` for the Stage at the active Stage index, `complete` when the Stage's completion condition is met, `available` when its prerequisite is met, otherwise `locked`.
3. FOR ALL valid active Stage indices (0 to 6), THE Web_App SHALL assign Stage_Status `current` to exactly one of the seven Stages.
4. WHEN the user activates a Stage whose Stage_Status is `locked`, THE Journey SHALL navigate to that Stage as today (where the page's own gate applies) and SHALL display a message naming the unmet prerequisite within 200 ms.
5. WHEN the user navigates to a new Stage, THE Journey SHALL move the glowing marker to the node of that Stage, with the movement completing within 600 ms.
6. WHILE the viewport width is below 720px, THE Journey SHALL display a "Step X of 7: {Stage}" progress indicator, where X is the 1-based position of the active Stage, in place of the full node list.
7. WHEN the user activates the progress indicator while the viewport width is below 720px, THE Journey SHALL open a bottom-sheet menu listing all seven Stages with their Stage_Status, and WHEN the user selects a Stage or dismisses the menu, THE Journey SHALL close the menu.

### Requirement 7: Shared Component Library

**User Story:** As a developer, I want a shared set of presentational components, so that pages are visually consistent without changing their logic.

#### Acceptance Criteria

1. THE Design_System SHALL provide `Button`, `Input`, `Textarea`, `Chip`, `Toggle`, `Checkbox`, `Card`, `Badge`, `Tooltip`, `Popover`, `Toast`, and `Skeleton` components in `apps/web/src/ui`.
2. THE Design_System SHALL provide `AppShell`, `Header`, `Journey`, and `Stage_Header` chrome components.
3. WHEN a `Button` enters the `loading` state, THE Button SHALL replace its label with an inline spinner while keeping its width unchanged.
4. THE Tooltip and Popover components SHALL be reachable and dismissible by keyboard (`Esc` closes, focus returns to the trigger).
5. THE Toast component SHALL use `role="status"` for informational toasts and `role="alert"` for error toasts, auto-dismiss after 6 seconds, and pause its dismiss timer on hover or focus.
6. THE icon set used in chrome components SHALL be inline SVG using `currentColor`, marked `aria-hidden` unless the icon is the sole content of a control, in which case the control SHALL have an `aria-label`.

### Requirement 8: Search Stage

**User Story:** As a user, I want a focused, atmospheric search experience, so that I can summon a handle and clearly see which services answered.

#### Acceptance Criteria

1. WHEN the Search page loads with no prior search, THE Web_App SHALL display a hero containing a text input, between 3 and 6 rotating example prompts, and the page title rendered in the Display font.
2. WHEN the user submits a search that the existing validation accepts, THE Web_App SHALL compress the hero into a compact search bar within 400ms and show a running indicator until availability results are complete.
3. WHEN an availability result arrives, THE Web_App SHALL render it as a Spirit_Card whose Availability_State is exposed as visible text and as a state-specific shape or pattern, not through color alone.
4. FOR ALL Spirit_Cards whose Availability_State is not `available`, THE Spirit_Card SHALL contain no class, icon, or text associated with the `available` state.
5. WHEN availability results are complete, THE Web_App SHALL display a Verdict_Bar within 500ms, showing the count of results for each Availability_State, a proportion bar whose segment widths equal each state's count divided by the total result count, and one filter chip per Availability_State.
6. IF at least one result has Availability_State `available` and its source is not a test source, THEN THE Web_App SHALL play a one-shot celebration effect on the Verdict_Bar headline that lasts no more than 3 seconds and does not repeat until the next search.
7. IF all results are `unverified` or every `available` result's source is a test source, THEN THE Web_App SHALL NOT play the celebration effect.
8. WHEN the user changes a Verdict_Bar filter, THE Web_App SHALL re-order or hide Spirit_Cards using a transition of 200ms or less without re-running their entrance animation.

### Requirement 9: Plan Stage

**User Story:** As a user, I want to clearly see and confirm my registration plan, so that nothing registers before I explicitly approve it.

#### Acceptance Criteria

1. THE Web_App SHALL render the Plan page's coverage mode selector as an element with the ARIA role `radiogroup` containing one radio mode card per coverage mode, with exactly one card selected at a time, and SHALL update the Coverage_Dial within 100 ms of any selection change so that it shows the same selected mode.
2. WHEN the user activates the Seal_Gate by completing a 600 ms press-and-hold, or by a single keyboard or assistive-technology activation, THE Web_App SHALL set `plan.confirmed` to true at the moment of activation, before any confirmation animation ends.
3. IF the user releases a press-and-hold confirmation gesture before the 600 ms hold completes, THEN THE Web_App SHALL leave `plan.confirmed` unchanged, reset the hold progress indicator within 200 ms, and keep the Seal_Gate available for a new attempt.
4. THE Seal_Gate SHALL provide a control with the accessible name "Confirm plan", reachable with the Tab key, that confirms the plan with a single Enter or Space key press or a single assistive-technology activation, without requiring a press-and-hold gesture.
5. WHEN the user un-confirms a sealed plan, THE Web_App SHALL set `plan.confirmed` to false, restore the Seal_Gate to its unconfirmed state, and keep all other plan data unchanged.
6. IF `plan.confirmed` is false, THEN THE Web_App SHALL NOT start any registration for the plan.

### Requirement 10: Prepare Stage

**User Story:** As a user, I want clear guidance on what information is still needed, so that I can complete the required fields before continuing.

#### Acceptance Criteria

1. THE Web_App SHALL group the Prepare form fields into labelled ingredient cards, where each card has a visible text label and contains at least 1 field.
2. WHEN a required field's completion state changes, THE Web_App SHALL update the Cauldron_Progress indicator within 200 ms to show the ratio of completed required fields to total required fields, where a required field is completed only if it is non-empty and passes the existing validation.
3. IF a required field is invalid or missing, THEN THE Web_App SHALL list that field by name in the existing errors list and announce it through a `role="alert"` region, without discarding any values the user has already entered.
4. WHILE the Prepare form has at least 1 incomplete or invalid required field, THE Web_App SHALL keep the "Continue" action in an explained-disabled state (`aria-disabled`) and SHALL show a Tooltip on hover and on keyboard focus that lists every missing or invalid required field.
5. WHEN all required fields are completed and valid, THE Web_App SHALL enable the "Continue" action and remove the Tooltip within 200 ms.

### Requirement 11: Register Stage

**User Story:** As a user, I want a clear, live view of each registration job's progress, so that I know what is happening and when I need to act.

#### Acceptance Criteria

1. THE Web_App SHALL render each registration job as a Pipeline_Node showing a text label and an icon that both correspond to the job's current status value.
2. WHEN a Pipeline_Node's status changes, THE Web_App SHALL update that node's text label and icon on the next render after receiving the status update.
3. WHEN a Pipeline_Node's status becomes `needsHuman`, THE Web_App SHALL scroll the corresponding card into view, display an attention banner at the top of the Register page naming that node with a "Take me there" action, and announce the change through a live region.
4. WHEN no Pipeline_Node has status `needsHuman`, THE Web_App SHALL hide the attention banner.
5. THE Web_App SHALL support reordering queued Pipeline_Nodes by mouse drag and by a keyboard sequence (focus the grip, Space to pick up, Arrow Up or Arrow Down to move one position per keypress, Space to drop, Esc to cancel).
6. WHEN the user presses Esc during a keyboard reorder, THE Web_App SHALL return the picked-up Pipeline_Node to its original position and SHALL NOT send a `pipelineReorder` payload.
7. FOR ALL reorder operations, THE Web_App SHALL keep every `done` and `failed` Pipeline_Node at its original position.
8. FOR ALL reorder operations, keyboard and mouse reordering to the same final order SHALL produce an identical `pipelineReorder` payload.
9. THE Live_View_Frame SHALL wrap the existing `SandboxView` without registering event handlers that call `preventDefault` or `stopPropagation` on, or otherwise intercept, input events destined for the sandbox.
10. WHEN all Pipeline_Nodes reach status `done`, THE Web_App SHALL display a completion state containing a call-to-action control that navigates to the Brand stage when activated.

### Requirement 12: Brand and Security Stages (Minimal)

**User Story:** As a user, I want the Brand and Security stages to look consistent with the rest of the app, so that the journey feels complete even before those features ship.

#### Acceptance Criteria

1. THE Web_App SHALL render the Brand and Security pages using the shared Stage_Empty component with the `soon` variant, the Stage's sigil, title, and existing placeholder text.
2. THE Web_App SHALL NOT render stage-specific artwork, preview mockups, or teaser content on the Brand or Security pages.
3. THE Web_App SHALL keep the Brand and Security Stages in the Journey with their existing reachability behavior unchanged.
4. THE Web_App SHALL apply each Stage's `--stage-hue` to its Stage_Empty page through the `data-stage` attribute.

### Requirement 13: Registry Stage

**User Story:** As a user, I want to review and export my registered accounts and credentials safely, so that I can retrieve them without leaking secrets.

#### Acceptance Criteria

1. THE Web_App SHALL render each credential row as a Vault_Item that shows a closed-to-opened reveal animation when the password is revealed.
2. WHEN a user reveals a password in a Vault_Item, THE Web_App SHALL re-mask that password 15 seconds after the reveal (±500 ms) without any user action, unless the user has chosen "Keep visible".
3. THE Web_App SHALL NOT write revealed password values to `localStorage`, to any DOM `title`, `aria-label`, or `data-*` attribute, or to console logs.
4. THE Web_App SHALL expose the fixed string "password hidden", regardless of the actual password length, to assistive technology for every masked password.
5. WHEN a user performs a click, tap, or keyboard activation on a copy control of a Vault_Item, THE Web_App SHALL write only that credential value to the clipboard.
6. THE Web_App SHALL NOT read from the clipboard and SHALL NOT write to the clipboard without a user-initiated gesture.
7. IF writing to the clipboard fails, THEN THE Web_App SHALL display an error toast that the copy failed and SHALL leave the Vault_Item's masked or revealed state unchanged.
8. WHEN a registry export completes successfully, THE Web_App SHALL play a one-shot completion animation lasting no more than 2000 milliseconds.
9. IF a registry export fails, THEN THE Web_App SHALL NOT play the completion animation and SHALL display an error indication that the export failed.

### Requirement 14: Accessibility and Reduced Motion

**User Story:** As a user who is sensitive to motion or relies on assistive technology, I want a fully accessible experience, so that I can use every feature without discomfort or being excluded.

#### Acceptance Criteria

1. WHILE Reduced_Motion_Mode is active, THE Motion_Layer SHALL disable view transitions and limit page changes to a 120ms opacity cross-fade.
2. WHILE Reduced_Motion_Mode is active, THE Motion_Layer SHALL render entrance effects using opacity only, with no translate, blur, or scale, and SHALL set all stagger delays to 0ms.
3. WHILE Reduced_Motion_Mode is active, THE Web_App SHALL stop all infinite-loop animations (rendering the agent-status indicator without animation), and THE Atmosphere SHALL replace the canvas layer with a static gradient and silhouette image.
4. WHILE Reduced_Motion_Mode is active, THE Motion_Layer SHALL render `Typewriter` text in full immediately.
5. THE Web_App SHALL provide an in-app motion override with exactly three options (System, Reduce, Full) in the Header menu, and SHALL persist the selected option in UI_Prefs.
6. WHERE the motion override is System, THE Web_App SHALL activate Reduced_Motion_Mode if and only if the OS `prefers-reduced-motion` setting is `reduce`; WHERE it is Reduce, THE Web_App SHALL activate Reduced_Motion_Mode; WHERE it is Full, THE Web_App SHALL NOT activate Reduced_Motion_Mode.
7. IF UI_Prefs stored in `localStorage` are missing or fail to parse, THEN THE Web_App SHALL fall back to default preferences (override System, `fxQuality` high) without throwing an error.
8. WHERE Reduced_Motion_Mode is active, THE Web_App SHALL cap the effective `fxQuality` at `low` regardless of the stored UI_Prefs value, and SHALL NOT modify the stored value.
9. THE Web_App SHALL limit any parallax effect to a maximum displacement of 12px, SHALL NOT use motion that covers the full viewport, and SHALL NOT flash more than 3 times in any 1-second period.
10. FOR ALL Availability_States, THE Web_App SHALL convey each state through a text label, emoji, shape, border style, and bar pattern, each distinct per state, and never through color alone.
11. THE Web_App SHALL provide a visible focus indicator of at least 2px thickness with at least 3:1 contrast against adjacent colors on every interactive element.
12. WHEN a route changes, THE Web_App SHALL move focus to the page's `<h1>` and announce the Stage name in a polite live region within 500ms.
13. THE Web_App SHALL expose landmarks (`header`, `nav aria-label="Launch stages"`, `main#main`, `footer`, chat `complementary`) and SHALL set `aria-current="step"` on exactly one Journey Stage, the active one.
14. WHEN availability results stream in, THE Web_App SHALL announce one summary message through a polite live region after 1000ms with no new result arriving, and SHALL NOT announce individual cards.
15. THE Web_App SHALL size interactive targets at least 44 by 44 CSS pixels under `pointer: coarse` and at least 32 by 32 CSS pixels otherwise.
16. THE Web_App SHALL provide a skip link to `#main` as the first focusable element, and WHEN the skip link is activated, THE Web_App SHALL move focus to `main#main`.
17. THE Chat_Drawer SHALL be non-modal, SHALL NOT trap keyboard focus, SHALL close on `Esc`, and SHALL return focus to its launcher on close.

### Requirement 15: Performance

**User Story:** As a user on a mid-range laptop, I want the redesigned app to stay fast and smooth, so that the visual upgrade does not cost usability.

#### Acceptance Criteria

1. THE Web_App SHALL animate only `transform`, `opacity`, `filter`, and `clip-path`/`mask` properties, and SHALL NOT animate `width`, `height`, `top`, `left`, or `box-shadow` on any set of more than 10 elements simultaneously.
2. THE Web_App SHALL limit added initial-load JavaScript (entry chunk plus statically imported chunks) to 25 KB gzip, added CSS to 45 KB gzip, and added font files to 140 KB total, each measured against the pre-redesign production build.
3. WHEN the home route is loaded on a mid-range laptop profile (4x CPU slowdown), THE Web_App SHALL render the Largest Contentful Paint element within 2.0 seconds.
4. WHILE Atmosphere assets or fonts are still loading, THE Web_App SHALL display the hero text and keep the input focusable and accepting keystrokes.
5. WHEN a user interacts with a click, tap, or key press, THE Web_App SHALL present the next paint within 150 ms.
6. WHILE the pointer moves over the Web_App, THE Web_App SHALL run pointer-tracking handlers at most once per animation frame and SHALL write their output to CSS custom properties, without triggering React state updates.
7. WHEN a loading state (spinner or skeleton) is replaced by its final content, THE Web_App SHALL cause a Cumulative Layout Shift contribution below 0.02 for that replacement.
8. THE Atmosphere engine SHALL run a single `requestAnimationFrame` loop shared by all of its layers, and SHALL use no more than 3 ms of main-thread time per frame at its highest tier.
9. THE Web_App SHALL load the Brand, Security, and Registry routes as separate code-split chunks that are not requested until the user navigates to the route.
10. WHEN the first paint has occurred, THE Web_App SHALL begin loading the Atmosphere canvas engine, and SHALL NOT request it before first paint.

### Requirement 16: Safety Invariants

**User Story:** As a product owner, I want the visual redesign to never change what the app actually does, so that users can trust what they see.

#### Acceptance Criteria

1. THE Web_App SHALL NOT add, remove, rename, or change the type of any message, field, or enum value in the `AgentToUi` or `UiToAgent` protocol or in the `LaunchContext` state shape, and SHALL NOT add, remove, or change the path of any existing route.
2. FOR ALL Availability_States, THE Web_App SHALL render a result in the `unverified` state without the `available` state's glyph, glow, or celebration effect, and SHALL render it with the `unverified` state's own distinct glyph and label.
3. THE Web_App SHALL derive each Stage's Stage_Status solely from existing launch state, pipeline nodes, and the current Stage index, such that identical inputs always produce an identical Stage_Status.
4. WHEN a route change or a state update is triggered, THE Web_App SHALL apply it without waiting for any view transition, skeleton, or cosmetic animation to start, run, or finish.
5. THE Web_App SHALL contain no audio playback, no sound toggle, and no audio asset of any kind.
6. THE Web_App SHALL make no new network request beyond the existing loopback agent channel, and SHALL NOT use `dangerouslySetInnerHTML`.
7. IF an animation or view transition fails to start or throws an error, THEN THE Web_App SHALL complete the pending route change or state update, render the final state without animation, and keep all user input and launch state unchanged.
