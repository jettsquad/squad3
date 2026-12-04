import { useEffect, useState, type JSX } from "react";
import type { MethodOutput } from "../../shared/wire.ts";
import { call, useAction } from "./api.ts";
import { BACKEND_LABELS, libraryChanged } from "./library.ts";
import { t } from "./locale.ts";

type Probe = MethodOutput<"tools.probe">;
type Tool = Probe["tool"];
type Paths = Pick<MethodOutput<"settings.get">, "codexCommand" | "claudeCommand" | "dshCommand">;

const SETTINGS_KEYS = {
  codex: "codexCommand",
  "claude-code": "claudeCommand",
  dsh: "dshCommand",
} as const;

export function HarnessCheck({ tool }: { readonly tool: Tool }): JSX.Element {
  const [revision, setRevision] = useState(0);
  const [done, setDone] = useState<{ key: string; probe?: Probe; error?: string }>();
  const key = `${tool}:${revision}`;
  const current = done?.key === key ? done : undefined;
  useEffect(() => {
    let live = true;
    void call("tools.probe", { tool }).then(
      (probe) => {
        if (live) setDone({ key, probe });
      },
      (error: unknown) => {
        if (live) setDone({ key, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [key, tool]);
  const probe = current?.probe;
  const problem = current?.error ?? probe?.problem;
  return (
    <div className="row-gap" style={{ margin: 0, overflowWrap: "anywhere" }} aria-live="polite">
      <span className="muted">
        {current === undefined
          ? t("正在检查本机工具…")
          : probe?.version === undefined
            ? t("本机工具未就绪")
            : t("本机工具可用 · {version}", { version: probe.version })}
      </span>
      <button type="button" disabled={current === undefined} onClick={() => setRevision((value) => value + 1)}>
        {t("重新检测")}
      </button>
      {probe?.path !== undefined && <code>{probe.path}</code>}
      {probe?.runtime !== undefined && <span className="muted">{t("运行时：{path}", { path: probe.runtime })}</span>}
      {problem !== undefined && (
        <span className="error">
          {problem} {t("可在设置中的「本机 Harness」指定路径。")}
        </span>
      )}
    </div>
  );
}

function HarnessPath({ tool, saved }: { readonly tool: Tool; readonly saved: string }): JSX.Element {
  const action = useAction();
  const change = async (method: "tools.choosePath" | "tools.resetPath"): Promise<void> => {
    const result = await action.run(() => call(method, { tool }));
    if (result !== undefined) libraryChanged();
  };
  return (
    <div className="card">
      <div className="row-gap">
        <strong>{BACKEND_LABELS[tool]}</strong>
        <button type="button" disabled={action.busy} onClick={() => void change("tools.choosePath")}>
          {t("选择路径")}
        </button>
        <button type="button" disabled={action.busy || saved === ""} onClick={() => void change("tools.resetPath")}>
          {t("恢复自动查找")}
        </button>
        {saved !== "" && <code>{saved}</code>}
      </div>
      {action.error !== undefined && <div className="error">{action.error}</div>}
      <HarnessCheck tool={tool} />
    </div>
  );
}

export function HarnessSettings({ paths }: { readonly paths: Paths }): JSX.Element {
  return (
    <>
      <div className="section-title">{t("本机 Harness")}</div>
      {(["codex", "claude-code", "dsh"] as const).map((tool) => {
        const path = paths[SETTINGS_KEYS[tool]] ?? "";
        return <HarnessPath key={`${tool}:${path}`} tool={tool} saved={path} />;
      })}
    </>
  );
}
