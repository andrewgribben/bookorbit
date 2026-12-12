# Reactor: brief for the development worktree

Hand this file to the worker or coordinator that will plan and build Reactor. It assumes no
knowledge of the conversation that produced it.

## Your job

Plan, then build, a web-based EPUB renderer called Reactor, and make it a drop-in replacement
for the EPUB renderer inside the BookOrbit Android app.

First deliverable is a plan, not code. Read the three inputs below, write your implementation
plan for the phase you were given, and get the owner's approval before changing anything.

## Read these first

1. `docs/plans/reactor/SPEC.md` in the bookorbit repo: scope, decisions (D1 to D11), protocol
   v1, architecture and the task list. Task IDs there (S1, R1, A1, U1, I1 ...) are the units of work.
2. `docs/plans/mockups/reactor/index.html` in the bookorbit repo: the interactive mockup. Open it
   in a browser; add `?app` for the edge-to-edge phone view. It is the UX source of truth. It is
   a single throwaway HTML file with fake data. Copy its behaviour and look, never its code.
3. The current Android reader, which you are replacing:
   - `app/src/main/assets/reader/index.html`, `bridge.js`, `foliate/`
   - `app/src/main/java/com/bookorbit/feature/reader/ReaderBridge.kt`, `ReaderWebView.kt`,
     `ReaderSettings.kt`, `LocalEpubAssetHandler.kt`, `ReaderViewModel.kt`, `ReaderScreen.kt`
   - tests in `app/src/test/java/com/bookorbit/feature/reader/`

## Repos

| Repo | Path on the owner's PC | Base branch | Holds |
|---|---|---|---|
| `andrewgribben/reactor` | `D:/Development/reactor` | `main` | the renderer |
| `andrewgribben/bookorbit` | `D:/Development/bookorbit` | check the repo's integration branch before branching | server and shared types (ink only), these plan docs |
| `andrewgribben/bookorbit-android` | `D:/Development/bookorbit-android` | `main` | the host app |

- Android worktrees go in `D:/Development/bookorbit-android-worktrees/<branch>`.
- A task that spans repos gets one worktree per repo with the same branch name.
- Branch names: `BO-<issue-number>-<short-description>`.
- bookorbit and bookorbit-android are the owner's forks. Never open a PR or an issue on an upstream repo.

## Hard rules

1. **Protocol v1 is frozen.** The globals, command names, event names and field names listed in
   SPEC section 2 must keep working exactly. `ReaderController` and `ReaderEvent` in Kotlin do not
   change for the engine swap. New capability goes in protocol v2 and must be optional.
2. **The renderer is host-neutral.** The reactor repo depends on no BookOrbit package and contains no BookOrbit, Android or Boox names outside `src/hosts/`.
3. **No network, no durable storage inside Reactor.** The host provides data and persists
   changes. Reactor emits intents.
4. **Engine and chrome are separable.** `core` and `marks` must build and run without `shell`.
   The shell is the reference for how a reader should behave, but a host may draw the chrome
   natively instead (a future iOS app, for example). `chrome: "host"` stays supported for good,
   and the shell gets no private access to the engine: it uses the same protocol a native chrome
   would.
5. **Large books are normal.** A 441 MB EPUB with embedded audio must open through the lazy zip
   path. Never load a whole book, a whole annotation list or a whole search result set into
   memory or into the DOM. Page, window or stream.
6. **Position survives reflow.** After any layout change the reader lands on the same CFI.
7. **Input rules from the owner:** a tap toggles the bars; a hold never opens the bars; a hold on
   text starts normal text selection; a pen draws or selects and a finger never draws. Swipes
   inside a sidebar cycle its tabs and loop; a sidebar that overlays the book closes with a
   swipe that starts on the book.
8. **E-ink is a first-class target.** With the `eink` flag there is no animation and no
   translucency.
9. **Do not delete the old reader bundle or the Compose reader chrome** until the owner signs
   off on device (tasks A2 and A4).
10. **Server before app.** Any API or shared-type change lands and deploys on the server first,
    then the Android change follows (task I1 before I3).

## Project rules that also apply

- Follow `AGENTS.md` in each repo. In bookorbit that includes: Drizzle-generated migrations
  only, user-scoped queries, DTO validation, the logging format, Prettier and ESLint before
  commit, no em dashes anywhere, and never a `Co-authored-by` trailer.
- UI work follows the `design-taste-frontend` skill. If you cannot load it as a skill, read
  `C:/Users/grib/AppData/Local/hermes/skills/creative/design-taste-frontend/SKILL.md` and
  `references/app-screens.md` there, and run its `scripts/lint.mjs` on what you build.
- One task, one worktree, one worker. Tasks that touch the same files run in sequence.
- Smallest change that fully works. No speculative abstractions, no new framework in the shell.

## How to verify

- **Reactor repo:** its own `build`, `test` and lint scripts, plus the harness
  page opened in a real browser. R3 must include the replay test that compares Reactor's events
  with recorded traffic from the current `bridge.js`.
- **Android:** `./gradlew` does not work from git-bash on the owner's PC. Use a `.bat` that sets
  `JAVA_HOME=C:\Program Files\Android\Android Studio\jbr`, changes to the worktree and calls
  `gradlew.bat`. Run the reader unit tests and `:app:assembleDebug`. Copy the untracked
  `local.properties` into each new worktree. Wait for the build to finish and read its real exit
  status.
- **Devices:** anything about pen input, text selection by touch, fullscreen, insets or e-ink
  must be checked on the owner's Boox Note Air 5C and a phone. Emulated Chrome results do not
  count for those. Mark them as unverified until the owner or a device run confirms.
- **Server (ink only):** focused Vitest runs, lint, and the migration applied to a disposable
  database.

## What "done" means for a task

- The task's Verify line in SPEC section 5 passes, with the real command output kept.
- Tests cover the new behaviour.
- No change outside the task's scope.
- A short report: what changed, what was verified and how, what is still unverified.
- For protocol or API changes: a note on whether the other repo needs a matching change.

## What your plan must contain

1. Which task IDs you are covering and in what order.
2. For each task: files you will add or change, the test you will write first, the verify
   command.
3. Anything in SPEC you found to be wrong after reading the code. The spec was written from a
   read of the bridge and the Kotlin entry points, not from a full audit. Section 2 is checked;
   the foliate patch list, the set of formats routed to the WebView and protocol v2 are not.
4. Questions for the owner, each with your recommended answer.

## Open decisions (ask the owner, do not guess)

Already decided on 2026-11-13: D1 (keep foliate-js), D2 (separate repo), D4 (Reactor draws the
chrome on Android for the MVP, in two stages behind a flag, with native chrome kept possible),
D7 (glossary from the book only, empty when the book has none; user-added terms are later
task G1).

None right now.

Raise new questions with a recommended answer; do not guess.

## Suggested first assignment

Phase 0 spikes (S1, S2, S3) in parallel, and Phase 1 plus Phase 2 (R1 to R4, A1, A2) as the
first real delivery. That delivery changes nothing the user can see, and it proves the drop-in.
