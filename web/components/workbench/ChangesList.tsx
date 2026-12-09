"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { EmptyState } from "../Skeleton";
import { useToast } from "@/lib/toast";
import type { Revision, RevisionFile } from "@/lib/workbench/types";

export function ChangesList({
  appArtifactId,
  runId,
  selectedRevisionId,
  selectedFilePath,
  onRestore,
  restoring,
  refreshToken,
  onSelectRevision,
}: {
  appArtifactId?: string;
  runId?: string;
  selectedRevisionId?: string | null;
  selectedFilePath?: string | null;
  onRestore?: (revisionId: string, targetAppId: string) => Promise<void>;
  restoring?: boolean;
  refreshToken?: number;
  onSelectRevision?: (revisionId: string) => void;
}) {
  const [revisions, setRevisions] = useState<Revision[]>([]);

  const reload = () => {
    if (!appArtifactId) return;
    api.listAppRevisions(appArtifactId, runId)
      .then((response) => setRevisions((response.revisions || []) as Revision[]))
      .catch(() => setRevisions([]));
  };

  useEffect(() => {
    if (!appArtifactId) {
      setRevisions([]);
      return;
    }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appArtifactId, runId, refreshToken]);

  if (revisions.length === 0) {
    return (
      <EmptyState
        icon="📝"
        title="No changes yet"
        description="As the agent modifies files, the diff history will appear here."
      />
    );
  }

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3">
      {revisions.map((revision) => (
        <RevisionRow
          key={revision.id}
          revision={revision}
          appArtifactId={appArtifactId!}
          runId={runId}
          onRestored={reload}
          autoOpen={selectedRevisionId === revision.id}
          selectedFilePath={selectedFilePath ?? undefined}
          onRestore={onRestore}
          restoring={restoring}
          onSelectRevision={onSelectRevision}
        />
      ))}
    </div>
  );
}

function RevisionRow({
  revision,
  appArtifactId,
  runId,
  onRestored,
  autoOpen,
  selectedFilePath,
  onRestore,
  restoring,
  onSelectRevision,
}: {
  revision: Revision;
  appArtifactId: string;
  runId?: string;
  onRestored: () => void;
  autoOpen?: boolean;
  selectedFilePath?: string;
  onRestore?: (revisionId: string, targetAppId: string) => Promise<void>;
  restoring?: boolean;
  onSelectRevision?: (revisionId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [files, setFiles] = useState<RevisionFile[]>([]);
  const [pendingDirty, setPendingDirty] = useState(false);
  const { toast } = useToast();

  const loadDiff = async () => {
    if (files.length > 0) return;
    try {
      const detail = await api.getAppRevisionDiff(appArtifactId, revision.id, runId);
      setFiles((detail.files as unknown as RevisionFile[]) || []);
    } catch (err) {
      toast({ title: "Could not load changes", description: err instanceof Error ? err.message : String(err), variant: "error" });
    }
  };

  useEffect(() => {
    if (autoOpen) {
      setExpanded(true);
      onSelectRevision?.(revision.id);
      if (files.length === 0) {
        void loadDiff();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen, revision.id]);

  const toggle = () => {
    if (!expanded && files.length === 0) {
      void loadDiff();
    }
    setExpanded((v) => !v);
  };

  const totals = files.reduce(
    (acc, f) => ({ additions: acc.additions + (f.additions || 0), deletions: acc.deletions + (f.deletions || 0) }),
    { additions: 0, deletions: 0 },
  );

  const restore = async () => {
    // One click -> exactly one restore POST. Only reload the revision list
    // after the restore resolves; a failure leaves the list and the pending
    // confirm untouched (PreviewPanel owns the error toast).
    try {
      await onRestore?.(revision.id, appArtifactId);
      onRestored();
      setPendingDirty(false);
    } catch {
      // No reload, no close; the error is surfaced by PreviewPanel.
    }
  };

  const confirmRestore = () => {
    setPendingDirty(true);
  };

  return (
    <div
      className="border border-border rounded p-2 text-xs"
      data-revision-id={revision.id}
    >
      <button onClick={toggle} className="w-full text-left" aria-expanded={expanded}>
        <div className="flex items-center justify-between">
          <span className="font-medium">{revision.source} revision</span>
          <span className="text-muted-foreground">
            {(revision.changed_files?.length || 0)} files
            {totals.additions > 0 && <span className="text-green-600"> +{totals.additions}</span>}
            {totals.deletions > 0 && <span className="text-red-600"> −{totals.deletions}</span>}
          </span>
        </div>
        <div className="text-muted-foreground mt-1">{revision.created_at}</div>
      </button>
      {expanded && (
        <div className="mt-2 border-t border-border pt-2 space-y-2">
          <ul className="space-y-1">
            {files.map((file) => (
              <li
                key={file.path}
                data-file-path={file.path}
                className={selectedFilePath === file.path ? "bg-accent rounded" : ""}
              >
                <span className="font-mono">
                  <span className={file.status === "added" ? "text-green-600" : file.status === "deleted" ? "text-red-600" : "text-amber-600"}>
                    {file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M"}
                  </span>{" "}{file.path}
                  <span className="text-green-600"> +{file.additions ?? 0}</span>
                  <span className="text-red-600"> −{file.deletions ?? 0}</span>
                </span>
                {file.patch && (
                  <pre className="mt-1 text-xs overflow-x-auto bg-muted/30 p-2 rounded whitespace-pre-wrap">{file.patch}</pre>
                )}
              </li>
            ))}
          </ul>
          {pendingDirty ? (
            <div className="flex items-center gap-2">
              <span className="text-amber-600">Restore will discard unsaved editor changes. Continue?</span>
              <button
                onClick={restore}
                disabled={restoring}
                className="px-2 py-1 border border-border rounded hover:bg-accent"
                aria-label="Confirm restore"
              >
                Restore
              </button>
              <button
                onClick={() => setPendingDirty(false)}
                className="px-2 py-1 border border-border rounded hover:bg-accent"
                aria-label="Cancel restore"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button onClick={confirmRestore} disabled={restoring} className="px-2 py-1 border border-border rounded hover:bg-accent">
              Restore checkpoint
            </button>
          )}
        </div>
      )}
    </div>
  );
}
