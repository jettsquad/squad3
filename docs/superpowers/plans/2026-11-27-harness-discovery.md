# Harness Discovery Implementation Plan

> **For agentic workers:** Use test-driven development and verify each step before proceeding.

**Goal:** Discover and verify local harnesses even when the desktop process inherits only the default system PATH.

**Architecture:** Extend the existing command resolver only for local harnesses and their runtime. Reuse the seat adapter's locator for startup and configuration probes, and surface those results in the existing settings and editing pages.

**Tech Stack:** Electron, TypeScript, React, Vitest.

- [x] Write resolver regressions in `test/command.test.ts`; implement bounded fallback lookup and script resolution in `src/main/seat-runtime/command.ts`, and wire `src/main/seats/index.ts`.
- [x] Write local-probe and once-per-data-directory tests in `test/extras-backend-tools.test.ts`; implement them in `src/main/extras/backend-tools.ts` and wire `src/main/compose.ts`, `src/main/index.ts` and `src/shared/wire.ts`.
- [x] Add path overrides in the library settings and a shared probe display for local harness configuration; verify resolve, status, version and settings integration.
- [x] Run focused tests, type checking, then the broader suite and build. Exercise the installed CLIs with the Finder-like PATH without sending model requests.

Verification: 58 focused tests passed. The full suite reproduced a session archive ordering failure also observed on the unchanged baseline; that is outside the harness scope.
