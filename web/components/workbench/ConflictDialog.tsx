"use client";

import { useEffect, useRef } from "react";
import type { ConflictState } from "@/lib/workbench/useEditorTabs";

// Accessible conflict dialog surfaced on a 409. Three explicit actions only:
// view diff (Changes at current revision+file), reload (drop local buffer),
// and "use my version" (force save — the only path that sets force=true).
export function ConflictDialog({
  conflict,
  onViewDiff,
  onReload,
  onForce,
  onDismiss,
  busy,
}: {
  conflict: ConflictState;
  onViewDiff: () => void;
  onReload: () => void;
  onForce: () => void;
  onDismiss: () => void;
  busy?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-title"
      aria-describedby="conflict-desc"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      <div className="w-full max-w-md rounded-lg border border-border bg-background p-5 shadow-lg">
        <h2 id="conflict-title" className="text-sm font-semibold">
          文件已被 Agent 更新
        </h2>
        <p id="conflict-desc" className="mt-2 text-xs text-muted-foreground">
          你的本地修改基于旧版本（{conflict.baseRevisionId ?? "无版本"}），当前最新版本为{" "}
          {conflict.currentRevisionId ?? "未知"}。选择如何处理：
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <button
            onClick={onViewDiff}
            className="w-full rounded border border-border px-3 py-2 text-xs hover:bg-accent"
            aria-label="查看差异"
          >
            查看差异
          </button>
          <button
            onClick={onForce}
            disabled={busy}
            className="w-full rounded border border-border px-3 py-2 text-xs hover:bg-accent disabled:opacity-50"
            aria-label="使用我的版本"
          >
            使用我的版本
          </button>
          <button
            onClick={onReload}
            disabled={busy}
            className="w-full rounded border border-border px-3 py-2 text-xs hover:bg-accent disabled:opacity-50"
            aria-label="重新载入"
          >
            重新载入
          </button>
          <button
            ref={closeRef}
            onClick={onDismiss}
            className="w-full rounded border border-border px-3 py-2 text-xs text-muted-foreground hover:bg-accent"
            aria-label="取消"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
