import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { macReplacementScript, machArchitectures, validateMacUpdate } from "../src/main/updates/mac-local.ts";

const installed = { version: "3.0.0-dev.10", identifier: "com.squad.desktop", arch: "arm64", team: null };
const candidate = { version: "3.0.0-dev.11.local.1", identifier: installed.identifier, arches: ["arm64"], team: null };

describe("macOS local updates", () => {
  it("accepts a newer test build on the local test line", () => {
    expect(() => validateMacUpdate(installed, candidate)).not.toThrow();
  });

  it.each([
    { identifier: "com.other.app" },
    { arches: ["x86_64"] },
    { version: installed.version },
    { version: "3.0.0-dev.9" },
    { version: "unknown" },
  ])("rejects an incompatible candidate: %j", (overrides) => {
    expect(() => validateMacUpdate(installed, { ...candidate, ...overrides })).toThrow();
  });

  it("does not allow an ad-hoc or differently signed package to replace a Developer ID release", () => {
    const release = { ...installed, team: "AAAAAAAAAA" };
    expect(() => validateMacUpdate(release, candidate)).toThrow();
    expect(() => validateMacUpdate(release, { ...candidate, team: "BBBBBBBBBB" })).toThrow();
  });

  it("reads universal Mach-O slice headers, not filenames", () => {
    const binary = Buffer.alloc(48);
    binary.writeUInt32BE(0xcafebabe, 0);
    binary.writeUInt32BE(2, 4);
    binary.writeUInt32BE(0x01000007, 8);
    binary.writeUInt32BE(0x0100000c, 28);
    expect(machArchitectures(binary)).toEqual(["x86_64", "arm64"]);
    expect(machArchitectures(binary.subarray(0, 30))).toEqual([]);
  });

  it.skipIf(process.platform !== "darwin").each([true, false])(
    "keeps a backup or restores it if open fails (%s)",
    async (launchSucceeds) => {
      const directory = await mkdtemp(join(tmpdir(), "squad-replace-"));
      try {
        const installedApp = join(directory, "Squad old.app");
        const stagedApp = join(directory, "Squad new.app");
        const backup = join(directory, "Squad backup.app");
        await mkdir(installedApp);
        await mkdir(stagedApp);
        await writeFile(join(installedApp, "version"), "old");
        await writeFile(join(stagedApp, "version"), "new");
        const swap = join(directory, "swap");
        const run = promisify(execFile);
        await run("/usr/bin/xcrun", ["clang", "build/mac-swap.c", "-o", swap]);
        const previous = await lstat(installedApp, { bigint: true });
        const replacement = await lstat(stagedApp, { bigint: true });
        const opener = join(directory, "open");
        await writeFile(
          opener,
          launchSucceeds
            ? '#!/bin/sh\nprintf "%s" "$7:3.0.0-dev.11.local.1" > "$6/startup-ack"\n'
            : "#!/bin/sh\nexit 1\n",
          { mode: 0o700 },
        );
        const args = [
          "-c",
          macReplacementScript,
          "squad-test",
          "0",
          installedApp,
          stagedApp,
          backup,
          opener,
          swap,
          String(previous.dev),
          String(previous.ino),
          String(replacement.dev),
          String(replacement.ino),
          "nonce",
          "3.0.0-dev.11.local.1",
        ];
        if (launchSucceeds) {
          await run("/bin/sh", args);
          expect(await readFile(join(backup, "version"), "utf8")).toBe("old");
        } else {
          await expect(run("/bin/sh", args)).rejects.toThrow();
        }
        expect(await readFile(join(installedApp, "version"), "utf8")).toBe(launchSucceeds ? "new" : "old");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
