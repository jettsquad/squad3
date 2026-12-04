# macOS Local Update Implementation Plan

**Goal:** Install a verified local Squad DMG and preserve the previous application on failure.

1. Test version, identity, architecture, and signature policy plus successful and failed application replacement in temporary directories.
2. Implement the main-process installer in `src/main/updates/mac-local.ts`; route the existing update IPC to a macOS picker and native confirmation. Keep Windows behavior.
3. Build from dev11 with the earlier Harness and SSH fixes. Verify the packaged application, exercise local staging with a real DMG, then replace the installed application and verify the installed version.
