# Reactor renderer: spec and task breakdown

Status: draft for owner review, 2026-11-13. Nothing here is implemented.
Companion: `WORKTREE_BRIEF.md` (the guidelines to hand to the development worktree).
Reference design: `docs/plans/mockups/reactor/index.html` (interactive mockup, the UX source of truth).

## 1. What we are building

Reactor is a standalone, web-based EPUB renderer that any host app can embed. One engine, every
platform. BookOrbit Android is the first host; BookOrbit web is the second.

"Drop-in replacement" for Android means: the Kotlin side keeps calling `ReaderController` and
receiving `ReaderEvent` exactly as today, and the reader WebView loads Reactor instead of the
current `assets/reader` bundle. No Kotlin change is needed to get a working reader.

## 2. What exists today (checked in the repos on 2026-11-13)

Android (`D:/Development/bookorbit-android`, `origin/main` at `72e77ef`):

- The EPUB reader is already a WebView. `ReaderWebView.kt` loads
  `https://appassets.androidplatform.net/assets/reader/index.html` through `WebViewAssetLoader`.
- The page is `assets/reader/index.html` + `bridge.js` (1000 lines, plain ES modules, no build
  step) + a vendored copy of foliate-js in `assets/reader/foliate/`.
- foliate is patched locally: `paginator.js` reads `globalThis.__bookorbitNoSwipe`. There may be
  other local patches; nobody has diffed the vendored copy against upstream yet.
- The WebView never touches the network. Books arrive either as base64 chunks
  (`__readerBegin` / `__readerChunk` / `__readerCommit`) or, for zip-openable EPUBs, lazily from
  `LocalEpubAssetHandler` at `/local-epub/` (`__readerOpenLocal`). The lazy path exists because
  a 441 MB audio EPUB cannot go through base64.
- All reader chrome is native Compose: `ReaderScreen`, `ReaderChrome`, `ReaderTocSheet`,
  `ReaderSearchSheet`, `ReaderSettingsSheet`, `ReaderHighlightUi`, `ReaderPlaybackBar`,
  `ReaderControls*`, `ReaderKeyBindings`.
- Data lives in Kotlin: `ReaderAnnotationRepository`, `ReaderBookmarkRepository`,
  `ReaderProgressRepository`, `ReaderSettingsStore` (global and per-book scope).

Web (`client/src/features/reader/epub/`): also foliate-based (`useFoliate.ts` and friends).
`bridge.js` describes itself as the Android analog of `useFoliate.ts` + `useReaderState.ts`.

### Protocol v1 (the contract Reactor must keep)

Host to WebView, via `evaluateJavascript`, JSON passed as a JS string literal:

| Global | Purpose |
|---|---|
| `__readerBegin(metaJson)`, `__readerChunk(base64)`, `__readerCommit()` | Streamed open |
| `__readerOpenLocal(metaJson, baseUrl)` | Lazy zip open |
| `__readerCommand(json)` | Everything else |

`meta` = `{ format, cfi, fraction, settings, previousCfi }`.

Commands (`type`): `goTo{target}`, `goToFraction{value}`, `prev`, `next`, `historyBack`,
`historyForward`, `setSwipe{enabled}`, `applyStyles{settings}`,
`setAnnotations{items:[{cfi,color,style}]}`, `clearSelection`, `search{query}`, `clearSearch`,
`narrationPrepare{generation}`, `narrationCancelPrepare`, `narrationHighlight{textHref}`,
`narrationUnhighlight`.

WebView to host, via `window.ReactNativeWebView.postMessage(json)` (shimmed onto the
`AndroidReaderBridge` JS interface). Events (`type`): `ready`, `loaded{toc,metadata,
hasMediaOverlay,isRtl}`, `relocate{cfi,fraction,chapterTitle,reason,restoring,
narrationFragment,narrationSectionIndex}`, `history{canGoBack,canGoForward}`, `error{message}`,
`tap{x,y}`, `selection{text,cfi,rect}`, `selectionCleared`, `searchResults{label,items}`,
`searchProgress{progress}`, `searchDone{total,capped}`, `annotationTap{cfi,rect}`,
`narrationTimeline{...}`, `narrationTimelineError{generation,message}`.

Settings fields (must match `ReaderSettings.kt` by name): `fontSize`, `lineHeight`,
`fontFamily`, `paragraphSpacing`, `maxColumnCount`, `gap`, `maxInlineSize`, `maxBlockSize`,
`justify`, `hyphenate`, `isDark`, `themeName`, `flow` (`paginated` | `scrolled`),
`useBookLayout`, `marginTop`, `marginBottom`, `marginLeft`, `marginRight`, `linkSideMargins`.

## 3. Decisions

Recommended defaults are stated. Items marked OPEN need the owner before the dependent task starts.

| # | Decision | Default | State |
|---|---|---|---|
| D1 | Content core | Keep foliate-js for parsing, CFI, pagination, search and media overlay, behind an internal `ContentCore` interface. Do not write a new layout engine. | DECIDED 2026-11-13 |
| D2 | Where the source lives | Its own repo, separate from bookorbit and bookorbit-android. `andrewgribben/reactor`, checked out at `D:/Development/reactor`. No dependency on any BookOrbit package. Hosts consume a versioned build. The `bookorbit-dev` skill gets a pointer to it once it exists. | DECIDED 2026-11-13 |
| D3 | Drop-in definition | Protocol v1 above is frozen and Reactor implements it exactly. New features go in protocol v2, which is additive. | Proposed |
| D4 | Who draws the chrome on Android | Two stages. Stage 1: Reactor is engine only, Compose chrome stays (`chrome: "host"`). Stage 2: Reactor draws the mockup's chrome (`chrome: "reactor"`) behind an Android flag; Compose chrome is deleted only after owner sign-off. Constraint from the owner: Reactor's shell is the reference for how a reader should behave, but a host must always be able to draw the chrome natively instead (for example a future iOS app). So `chrome: "host"` stays a supported mode for good, the engine never depends on the shell, and everything the shell does goes through protocol messages a native chrome could use too. | DECIDED 2026-11-13 (web chrome for the MVP) |
| D5 | Network and storage | Reactor never calls the network and owns no durable data. The host supplies annotations, bookmarks, starred items, related books, settings and progress, and Reactor emits intents. Same rule as today. | Proposed |
| D6 | Annotation anchors | Highlights, underlines and typed notes stay CFI text ranges (existing model). Ink is a new type: vector strokes anchored to a CFI, with points stored relative to the anchor block's box. | Proposed, see spike S3 |
| D7 | Glossary source | Derived from the book (`epub:type="glossary"`, `dfn`, glossary `dl`). Empty state when the book has none. No server glossary in v1. User-added terms per book are a later task (G1). | DECIDED 2026-11-13 |
| D8 | Context mini-reader | A second content view over the same open book, with its own history, for link targets and search results. | Proposed, see spike S2 |
| D9 | Position continuity | Every reflow (mode switch, font change, resize, rotation, sidebar resize) re-lands on the same CFI. The mockup does not do this. | Proposed |
| D10 | E-ink | An `eink` flag from the host turns off all animation and uses high-contrast states. | Proposed |
| D11 | Formats | EPUB first. `bridge.js` also opens whatever else foliate handles through the chunk path; which formats Android actually routes to the WebView has not been checked. Parity must cover those. | To verify in R3 |

## 4. Architecture

```
reactor/   (repo root)
  src/core/        ContentCore: open, layout, navigate, CFI, search, selection, media overlay (wraps foliate)
  src/vendor/      foliate-js, pinned, with every local patch listed in PATCHES.md
  src/protocol/    v1 + v2 message types, validators, golden JSON fixtures
  src/marks/       annotation drawing (highlight, underline, squiggly, strikethrough), later ink
  src/shell/       optional chrome: bars, tap zones, sidebars, settings, popovers (the mockup)
  src/hosts/       android-webview adapter (v1 globals + postMessage), web adapter (direct API)
  harness/         dev page that opens a sample EPUB and logs protocol traffic
```

Rules:

- `core` and `marks` never import `shell`. A host can ship the engine without the chrome.
- `shell` talks to `core` only through the same public API a host would use.
- One build produces a static bundle (no CDN, no runtime fetch outside the book) that Android
  copies into `app/src/main/assets/reader/`. The bundle carries a version stamp the host can read.
- Plain DOM + TypeScript in the shell. No Vue or other framework: the bundle must stay small and
  host-neutral. Shell styling uses CSS variables so a host can theme it.

### Protocol v2 (additive, only used when the host opts in)

Sketch only; R2 owns the real definition.

- Host to Reactor: `configure{chrome, eink, insets, capabilities, locale}`, `setBookmarks`,
  `setStarred`, `setRelated`, `setNotes` (full annotation rows, paged), `setPlaybackState`,
  `setSettingsScope`.
- Reactor to host: `intent` events such as `annotationCreate/Update/Delete`, `bookmarkToggle`,
  `starToggle`, `settingsChange{scope, settings}`, `openRelated{id}`, `playback{action}`,
  `close`, plus `chromeState{barsVisible, sidebar}` so the host can manage system bars and back.
- Large lists are paged or windowed. A book can carry thousands of annotations.

## 5. Tasks

Each task is one worktree and one worker unless noted. IDs match the OMH run `reactor-renderer`.
"Verify" is the check that must pass before the task counts as done.

### Phase 0: spikes (throwaway, answer a question, on the owner's real devices)

| ID | Task | Answers | Verify |
|---|---|---|---|
| S1 | Device input spike on the Boox Note Air 5C and one phone | Do pen pointer events arrive in the WebView with pressure and usable latency? Does a finger hold start text selection with the app's custom `ActionMode`? Do edge-to-edge insets reach the page? | Written findings with device, OS and WebView version |
| S2 | Two content views over one book | Can a second foliate view (Context mini-reader) share the open book without doubling memory, on the 441 MB audio EPUB? | Memory numbers before and after, on device |
| S3 | Ink anchoring across reflow | Does a stroke anchored to a CFI plus block-relative points stay attached after font size, margin and mode changes? | Demo page plus a list of failure cases |

### Phase 1: package foundation (reactor repo)

| ID | Task | Depends | Verify |
|---|---|---|---|
| R1 | Scaffold the reactor repo: TypeScript, library build, Vitest, ESLint, Prettier, dev harness. Import foliate into `src/vendor` and write `PATCHES.md` by diffing the Android copy against upstream. | none | Build, lint and an empty test run pass; harness opens a sample EPUB |
| R2 | Protocol package: v1 types and validators that match section 2 exactly, golden JSON fixtures for every command and event, v2 draft. | R1 | Fixture tests pass; fixtures parse with the existing Kotlin `ReaderBridge.parseEvent` (checked in A1) |
| R3 | `ContentCore`: port `bridge.js` behaviour into typed modules: both open paths, themes and style generation, relocate, TOC, history, search, selection, annotation drawing, narration timeline and highlight. | R1, R2 | Unit tests per module; a parity test replays recorded v1 traffic from the current reader and compares events |
| R4 | Android WebView host adapter: installs the v1 globals, posts events, builds the bundle that replaces `assets/reader`. | R3 | Harness runs the bundle with a fake `AndroidReaderBridge`; bundle size and file list recorded |

### Phase 2: Android engine swap (bookorbit-android repo)

| ID | Task | Depends | Verify |
|---|---|---|---|
| A1 | Asset sync script (pinned Reactor version), a debug flag to choose old or new bundle, golden fixtures added to `ReaderBridgeEventsTest`. No other Kotlin change. | R4 | Existing reader unit tests pass unchanged; debug APK builds |
| A2 | Parity pass on device with the flag on, against a written matrix: large audio EPUB, RTL book, media-overlay book, plain novel; restore position, page turn, scroll mode, search, highlights, narration follow, hardware page keys, process-death restore. Then make Reactor the default and delete the old bundle. | A1, S1 | Matrix filled in with pass or fail per row; owner sign-off before deleting the old bundle |

### Phase 3: Reactor shell (the mockup, made real)

All shell tasks follow `design-taste-frontend`. All depend on R3.

| ID | Task | Depends | Verify |
|---|---|---|---|
| U1 | Shell frame: design tokens, top and bottom bars, tap toggles bars, hold selects text, tap zones, phone/tablet/desktop classes, `eink` mode, reduced motion, D9 position continuity. | R3 | Component tests; touch tests at three sizes |
| U2 | Left sidebar: Contents (compact hierarchy), Starred, Related; tab swipe that loops; overlay swipe-to-close when the swipe starts on the book. | U1 | Tests for tab loop and close gesture |
| U3 | Right sidebar frame: no title, search box at the top, resizable on tablet and desktop, close button only in phone overlay. Context mini-reader with search, results, history, open-in-main. | U1, S2 | Tests for history and open-in-main; resize persists |
| U4 | Glossary: extraction per D7, Glossary tab with search, inline term popover with the icon button to open the entry. | U3 | Extraction tests on fixture books; popover placement tests |
| U5 | Notes: list with type filters, sort and search (windowed for thousands of rows); create and edit highlight, underline and typed note; bookmarks. | U3, U8 | Tests with a 5,000-row fixture; no full-list render |
| U6 | Settings: Typography, Layout (reading mode), Theme, Controls, Playback; Global and This book scope as already agreed for Android. | U1, U8 | Each setting round-trips through `settingsChange` |
| U7 | Narration and playback bar, driven by host playback state. Audio stays in the host. | U1, U8 | Tests against a fake host |
| U8 | Protocol v2: finalise and implement the host data and intent messages listed in section 4. | R2, U1 | Fixture tests; v1 hosts still work with no v2 message sent |
| U9 | Accessibility and keys: focus order, labels, hardware and keyboard page keys, contrast in every theme. | U2 to U7 | Automated a11y check plus a keyboard-only walkthrough |

### Phase 4: Android adopts the Reactor chrome

| ID | Task | Depends | Verify |
|---|---|---|---|
| A3 | Flag `reactorChrome`: hide Compose reader chrome, map v2 intents onto the existing repositories and stores, system back, insets and status bar. | U2 to U8, A2 | Unit tests for the intent mapping; device walkthrough on phone and Boox |
| A4 | Remove the Compose reader chrome and the flag. Separate PR, only after owner sign-off. | A3 | Build and tests pass; no dead reader UI code left |

### Phase 5: ink (handwriting and freeform marks)

| ID | Task | Depends | Verify |
|---|---|---|---|
| I1 | Server and shared types: ink annotation storage (Drizzle schema plus generated migration, DTOs, user-scoped and paged endpoints). Lands and deploys first. | S3, D6 | Server tests; migration applies to a disposable database |
| I2 | Reactor ink layer: pen-only capture, stroke anchoring, redraw after reflow, eraser, handwritten notes in the Notes tab. Fingers never draw. | S1, S3, U5 | Tests for anchor math; device test on the Boox |
| I3 | Android: Retrofit models, local storage and sync for ink. | I1, I2 | Unit tests; round trip against staging |

### Phase 6: later

| ID | Task | Depends |
|---|---|---|
| W1 | BookOrbit web client swaps `useFoliate` for Reactor. | A2, U8 |
| G1 | User-added glossary terms per book: add, edit and delete in the Glossary tab, stored by the host (needs server storage and a v2 message). | U4, U8 |
| Q1 | Independent review of each phase before it merges (`qa` for UI, `qa-local` for the rest). | each phase |

## 6. Suggested order

1. Done 2026-11-13: owner answered D1, D2, D4, D7 and the repo exists.
2. S1, S2, S3 in parallel (they can change the plan).
3. R1 to R4, then A1 and A2. This ships a working drop-in with no visible change, and it is the
   safety net for everything after it.
4. U1, then U2 to U8 in parallel, then U9.
5. A3, owner review on device, A4.
6. I1 to I3.

## 7. Not in scope

- PDF and comics. Android has separate native readers for both.
- A new layout engine (see D1).
- Server-side glossary or AI context features.
- iOS or desktop hosts. The design must not block them, but nobody builds them here.

## 8. Risks

- **Parity gaps in the port (R3).** `bridge.js` has many small behaviours (restore flags,
  narration follow pause, undo-to-previous-position). The replay test in R3 is the guard.
- **WebView memory with two views (S2).** If it fails, Context falls back to a lightweight
  section renderer without pagination.
- **Ink across reflow (S3).** If block-relative anchoring is not stable enough, ink is limited to
  margin notes and fixed-position stickers.
- **Chrome in a WebView on e-ink (S1, U1).** Web animations and overlays can ghost on e-ink.
  The `eink` flag and a device check on the Boox come before A3.
- **Bundle drift.** Android carries a built copy. The sync script pins a version and A1 adds a
  test that fails if the stamp and the pin disagree.
