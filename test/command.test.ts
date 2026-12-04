/**
 * Resolving `claude` / `codex` on Windows means reading npm's `.cmd` wrappers.
 * The two shapes here are copied from the real files on the dev machine
 * (2026-10-20), not invented.
 */
import { describe, expect, it } from "vitest";
import {
  CommandNotFoundError,
  plainWrapperTarget,
  resolveCommand,
  resolveHarnessCommand,
  shimTarget,
  type CommandHost,
} from "../src/main/seat-runtime/command.ts";

describe("local harness discovery", () => {
  const dshScript = "/Users/test user/harness/apps/cli/lib/bin.js";
  const dshLink = "/Users/test user/.local/bin/dsh";
  const codexScript = "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js";
  const files = new Set([dshLink, "/opt/homebrew/bin/codex", "/opt/homebrew/bin/node", "/Users/test user/.local/bin/claude"]);
  const desktop: CommandHost = {
    platform: "darwin",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    exists: (path) => files.has(path),
    readText: () => "",
    execPath: "/Applications/Squad.app/Contents/MacOS/Squad",
    realpath: (path) => (path === dshLink ? dshScript : path === "/opt/homebrew/bin/codex" ? codexScript : path),
  };

  it("finds all three desktop harnesses and the Node behind script-based launchers", () => {
    expect(resolveHarnessCommand("dsh", desktop, "/Users/test user")).toMatchObject({
      file: "/opt/homebrew/bin/node",
      prefixArgs: [dshScript],
    });
    expect(resolveHarnessCommand("codex", desktop, "/Users/test user")).toMatchObject({
      file: "/opt/homebrew/bin/node",
      prefixArgs: [codexScript],
    });
    expect(resolveHarnessCommand("claude", desktop, "/Users/test user").file).toBe("/Users/test user/.local/bin/claude");
  });

  it("honors explicit paths, then PATH, and rediscovers when an automatic candidate disappears", () => {
    const managed = new Set([...files, "/custom/bin/claude", "/manual path/claude"]);
    const custom = {
      ...desktop,
      env: { PATH: "/custom/bin:/usr/bin" },
      exists: (path: string) => managed.has(path),
    };
    expect(resolveHarnessCommand("claude", custom, "/Users/test user", "/manual path/claude").file).toBe(
      "/manual path/claude",
    );
    expect(() => resolveHarnessCommand("claude", custom, "/Users/test user", "/missing/claude")).toThrow(
      "/missing/claude",
    );
    expect(resolveHarnessCommand("claude", custom, "/Users/test user").file).toBe("/custom/bin/claude");
    managed.delete("/custom/bin/claude");
    expect(resolveHarnessCommand("claude", custom, "/Users/test user").file).toBe("/Users/test user/.local/bin/claude");
    expect(() => resolveCommand("node", desktop)).toThrow(CommandNotFoundError);
  });

  it("skips non-executable automatic candidates and gives extensionless launchers a usable Node PATH", () => {
    const extensionless = "/custom/bin/dsh";
    const nonExecutable = "/broken/bin/dsh";
    const candidate = {
      ...desktop,
      env: { PATH: "/broken/bin:/custom/bin:/usr/bin" },
      exists: (path: string) => files.has(path) || path === extensionless || path === nonExecutable,
      canExecute: (path: string) => path !== nonExecutable,
    };
    const resolved = resolveHarnessCommand("dsh", candidate, "/Users/test user");
    expect(resolved.file).toBe(extensionless);
    expect(resolved.env?.["PATH"]).toContain("/opt/homebrew/bin");
    expect(() => resolveHarnessCommand("dsh", candidate, "/Users/test user", nonExecutable)).toThrow(nonExecutable);
  });

  it("still accepts a named SQUAD_DSH_BIN launcher from PATH", () => {
    const launcher = "/custom/bin/alternate-dsh";
    const customized = {
      ...desktop,
      env: { PATH: "/custom/bin", SQUAD_DSH_BIN: "alternate-dsh" },
      exists: (path: string) => path === launcher,
    };
    expect(resolveHarnessCommand("dsh", customized, "/Users/test user").file).toBe(launcher);
  });
});

const CLAUDE_CMD = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*
`;

const CODEX_CMD = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;

function host(files: Record<string, string>, extra: Partial<CommandHost> = {}): CommandHost {
  const lower = new Map(Object.entries(files).map(([path, text]) => [path.toLowerCase(), text]));
  return {
    platform: "win32",
    env: { PATH: "C:\\nodejs;H:\\cli", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    exists: (path) => lower.has(path.toLowerCase()),
    readText: (path) => lower.get(path.toLowerCase()) ?? "",
    execPath: "C:\\Squad\\Squad.exe",
    ...extra,
  };
}

describe("shimTarget", () => {
  it("finds the exe behind claude's wrapper", () => {
    expect(shimTarget("H:\\cli\\claude.cmd", CLAUDE_CMD)).toBe(
      "H:\\cli\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
    );
  });

  it("finds the script behind codex's wrapper, not its optional node.exe", () => {
    expect(shimTarget("H:\\cli\\codex.cmd", CODEX_CMD)).toBe("H:\\cli\\node_modules\\@openai\\codex\\bin\\codex.js");
  });

  it("says nothing for a file that is not an npm wrapper", () => {
    expect(shimTarget("H:\\cli\\x.cmd", "@echo hello")).toBeUndefined();
  });
});

describe("resolveCommand on Windows", () => {
  it("lets automatic harness discovery skip a stale wrapper without overriding a manual choice", () => {
    const windows = host({
      "C:\\nodejs\\claude.cmd": CLAUDE_CMD,
      "H:\\cli\\claude.exe": "",
    });
    expect(resolveHarnessCommand("claude", windows, "C:\\Users\\User").file).toBe("H:\\cli\\claude.exe");
    expect(() => resolveHarnessCommand("claude", windows, "C:\\Users\\User", "C:\\nodejs\\claude.cmd")).toThrow(
      "找不到它真正要运行的程序",
    );
  });

  it("runs claude's exe directly, with no shell in between", () => {
    const resolved = resolveCommand(
      "claude",
      host({
        "H:\\cli\\claude.cmd": CLAUDE_CMD,
        "H:\\cli\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe": "",
      }),
    );
    expect(resolved).toEqual({
      file: "H:\\cli\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
      prefixArgs: [],
    });
  });

  it("runs codex's script under the node on PATH", () => {
    const resolved = resolveCommand(
      "codex",
      host({
        "C:\\nodejs\\node.exe": "",
        "H:\\cli\\codex.cmd": CODEX_CMD,
        "H:\\cli\\node_modules\\@openai\\codex\\bin\\codex.js": "",
      }),
    );
    expect(resolved).toEqual({
      file: "C:\\nodejs\\node.exe",
      prefixArgs: ["H:\\cli\\node_modules\\@openai\\codex\\bin\\codex.js"],
    });
  });

  it("falls back to running Electron as Node when there is no node on PATH", () => {
    const resolved = resolveCommand(
      "codex",
      host({ "H:\\cli\\codex.cmd": CODEX_CMD, "H:\\cli\\node_modules\\@openai\\codex\\bin\\codex.js": "" }),
    );
    expect(resolved.file).toBe("C:\\Squad\\Squad.exe");
    expect(resolved.env).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
  });

  it("prefers an .exe over a .cmd in the same folder, following PATHEXT order", () => {
    const resolved = resolveCommand("tool", host({ "H:\\cli\\tool.exe": "", "H:\\cli\\tool.cmd": CLAUDE_CMD }));
    expect(resolved.file).toBe("H:\\cli\\tool.exe");
  });

  it("names the command when it is not on PATH", () => {
    expect(() => resolveCommand("claude", host({}))).toThrow(CommandNotFoundError);
    expect(() => resolveCommand("claude", host({}))).toThrow(/claude/);
  });

  // The shape of the dsh wrapper on the dev machine (2026-10-23): dsh run from a checkout.
  const DSH_CMD = '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "D:\\Tools\\DSH\\apps\\cli\\lib\\bin.js" %*\r\n';

  it("runs a hand-written one-line wrapper's program and script directly", () => {
    const resolved = resolveCommand(
      "dsh",
      host({
        "H:\\cli\\dsh.cmd": DSH_CMD,
        "C:\\Program Files\\nodejs\\node.exe": "",
        "D:\\Tools\\DSH\\apps\\cli\\lib\\bin.js": "",
      }),
    );
    expect(resolved).toEqual({
      file: "C:\\Program Files\\nodejs\\node.exe",
      prefixArgs: ["D:\\Tools\\DSH\\apps\\cli\\lib\\bin.js"],
    });
  });

  it("reads a one-line wrapper only when it passes everything on and names absolute paths", () => {
    expect(plainWrapperTarget('"C:\\a\\tool.exe" %*')).toEqual({ program: "C:\\a\\tool.exe" });
    expect(plainWrapperTarget('@echo off\nrem x\n"C:\\n\\node.exe" "C:\\s\\b.js" %*')).toEqual({
      program: "C:\\n\\node.exe",
      script: "C:\\s\\b.js",
    });
    // Arguments of its own, no %*, variables, two commands: not read.
    expect(plainWrapperTarget('"C:\\a\\tool.exe" --fast %*')).toBeUndefined();
    expect(plainWrapperTarget('"C:\\a\\tool.exe"')).toBeUndefined();
    expect(plainWrapperTarget('"%~dp0\\tool.exe" %*')).toBeUndefined();
    expect(plainWrapperTarget('"C:\\a\\tool.exe" %*\n"C:\\b\\other.exe" %*')).toBeUndefined();
    expect(plainWrapperTarget('node "C:\\s\\b.js" %*')).toBeUndefined();
  });

  it("refuses a one-line wrapper whose program is missing", () => {
    expect(() => resolveCommand("dsh", host({ "H:\\cli\\dsh.cmd": DSH_CMD }))).toThrow(/找不到它真正要运行的程序/);
  });

  it("refuses a wrapper whose target is missing instead of running something else", () => {
    expect(() => resolveCommand("claude", host({ "H:\\cli\\claude.cmd": CLAUDE_CMD }))).toThrow(
      /找不到它真正要运行的程序/,
    );
  });
});
