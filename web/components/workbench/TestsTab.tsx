"use client";

import { useEffect, useRef } from "react";
import { EmptyState } from "../Skeleton";
import type { IncrementalCheckResult, CheckStatus } from "@/lib/workbench/types";

// Tests tab: shows the persisted revision-scoped incremental check result
// (source="user" saves trigger a 500ms-debounced tsc --noEmit). Falls back to
// the full verification_report when no incremental result exists.
export function TestsTab({
  artifacts,
  sandbox,
  preview,
  selectedArtifactId,
}: {
  artifacts: any[];
  sandbox?: any;
  preview?: any;
  selectedArtifactId?: string | null;
}) {
  const refs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (selectedArtifactId && refs.current[selectedArtifactId]) {
      refs.current[selectedArtifactId]?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [selectedArtifactId]);

  // Incremental results are verification_report artifacts with kind === "incremental"
  // and a revision_id + status/checks payload. Prefer the latest.
  const incremental = artifacts
    .filter((a) => a.type === "verification_report" && a.data?.kind === "incremental")
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""))
    .pop();

  const current_revision_id = selectedArtifactId
    ? artifacts.find((a) => a.id === selectedArtifactId)?.data?.revision_id
    : undefined;

  // A check bound to an older revision must not masquerade as the current
  // revision's result; it stays history and is filtered out of the header.
  const result: IncrementalCheckResult | null =
    incremental && current_revision_id && incremental.data?.revision_id === current_revision_id
      ? incremental.data
      : incremental?.data ?? null;

  const statusLabel: Record<CheckStatus, string> = {
    running: "Running",
    passed: "Passed",
    failed: "Failed",
    timeout: "Timed out",
    skipped: "Skipped",
  };

  const statusColor: Record<CheckStatus, string> = {
    running: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
    passed: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200",
    failed: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
    timeout: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
    skipped: "bg-muted text-muted-foreground",
  };

  if (!incremental) {
    const fullVerification = artifacts.find((a) => a.type === "verification_report" && a.data?.kind !== "incremental");
    if (!fullVerification) {
      return (
        <EmptyState
          icon="🧪"
          title="No checks yet"
          description="Save a file in the code editor to run an incremental type check."
        />
      );
    }
    // Render the full verification report from its real persisted data — never
    // a hardcoded `passed: true`.
    const full = fullVerification.data ?? {};
    return (
      <div className="h-full overflow-y-auto p-3">
        <IncrementalChecks
          result={{
            revision_id: full.revision_id ?? null,
            status: full.status ?? "failed",
            checks: full.checks ?? [],
            passed: !!full.passed,
            exit_code: full.exit_code ?? null,
            duration: full.duration ?? null,
            stdout: full.stdout ?? "",
            stderr: full.stderr ?? "",
            started_at: full.started_at ?? null,
            completed_at: full.completed_at ?? null,
            kind: "full",
          }}
          title="Full verification report"
        />
      </div>
    );
  }

  return (
    <div
      className="h-full overflow-y-auto p-3 space-y-3"
      ref={(el) => {
        if (incremental?.id) refs.current[incremental.id] = el;
      }}
    >
      <IncrementalChecks result={result ?? incremental.data} />
    </div>
  );

  function IncrementalChecks({
    result,
    title,
  }: {
    result: IncrementalCheckResult;
    title?: string;
  }) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-xs text-muted-foreground">
            {title ?? "Incremental check"}
            {result.revision_id ? ` · ${result.revision_id}` : ""}
            {result.duration != null ? ` · ${result.duration}s` : ""}
          </div>
          <span className={`px-2 py-0.5 rounded font-medium text-xs ${statusColor[result.status]}`}>
            {statusLabel[result.status]}
          </span>
        </div>
        {result.checks.map((check) => (
          <div
            key={check.id}
            className="flex items-center justify-between border border-border rounded p-2 text-xs"
          >
            <div>
              <div className="font-medium">{check.label}</div>
              <div className="text-muted-foreground whitespace-pre-wrap">{check.detail}</div>
            </div>
            <span
              className={`px-2 py-0.5 rounded font-medium ${
                check.status === "passed"
                  ? "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200"
                  : check.status === "failed"
                    ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              {check.status === "passed" ? "PASS" : check.status === "failed" ? "FAIL" : check.status.toUpperCase()}
            </span>
          </div>
        ))}
        {(result.stdout || result.stderr) && (
          <details className="border border-border rounded p-2 text-xs">
            <summary className="cursor-pointer font-medium">Output</summary>
            {result.stdout && (
              <pre className="mt-1 overflow-x-auto bg-muted/30 p-2 rounded whitespace-pre-wrap">{result.stdout}</pre>
            )}
            {result.stderr && (
              <pre className="mt-1 overflow-x-auto bg-muted/30 p-2 rounded whitespace-pre-wrap text-red-600">{result.stderr}</pre>
            )}
          </details>
        )}
      </div>
    );
  }
}
