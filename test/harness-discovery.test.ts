import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { compose } from "../src/main/compose.ts";
import { createDispatcher } from "../src/main/ipc/index.ts";

it("checks the same harness configured in settings, and rereads the path on the next check", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "squad-harness-"));
  try {
    const script = join(dataDir, "mock codex.js");
    let picked = script;
    await writeFile(script, "console.log('codex-cli 1.2.3');\n");
    const app = compose({
      name: "Squad",
      version: "test",
      dataDir,
      cipher: { available: () => true, encrypt: (plain) => Buffer.from(plain), decrypt: (sealed) => sealed.toString() },
      pickFolder: async () => null,
      pickFiles: async () => [],
      pickHarnessFile: async () => picked,
      push: () => undefined,
    });
    const dispatch = createDispatcher(app.handlers);
    expect(await dispatch("settings.save", { codexCommand: script })).toMatchObject({ ok: false });
    expect(await dispatch("tools.choosePath", { tool: "codex", path: script })).toMatchObject({ ok: false });
    expect(await dispatch("tools.choosePath", { tool: "codex" })).toMatchObject({ ok: true });
    expect(await dispatch("tools.probe", { tool: "codex" })).toMatchObject({
      ok: true,
      value: { tool: "codex", version: "1.2.3", path: await realpath(script) },
    });

    const missing = join(dataDir, "missing codex.js");
    picked = missing;
    expect(await dispatch("tools.choosePath", { tool: "codex" })).toMatchObject({ ok: true });
    expect(await dispatch("tools.probe", { tool: "codex" })).toMatchObject({
      ok: true,
      value: { tool: "codex", problem: expect.stringContaining(missing) },
    });
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
