"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

// Preview iframe refresh signal + save-triggered incremental check scheduling.
// The 500ms debounce is the one allowed setTimeout per §8.3 (coalesces rapid
// keystroke-saves into a single typecheck, never per keystroke).
export function usePreview(
  appArtifactId: string | undefined,
  runId: string | undefined,
) {
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (checkTimer.current) clearTimeout(checkTimer.current); }, []);
  const [previewNonce, setPreviewNonce] = useState(0);

  // The revision id the check targets is passed explicitly by the caller so a
  // check is always bound to the exact revision the successful save produced
  // (never read from a stale closure).
  const scheduleIncrementalCheck = useCallback(
    (revisionId: string) => {
      if (!appArtifactId) return;
      if (checkTimer.current) clearTimeout(checkTimer.current);
      checkTimer.current = setTimeout(() => {
        void api.runAppChecks(appArtifactId, runId, revisionId).catch(() => {
          /* incremental check is best-effort */
        });
      }, 500);
    },
    [appArtifactId, runId],
  );

  // Bump the iframe src nonce so PreviewFrame re-loads without a restart.
  const refreshPreview = useCallback(() => {
    setPreviewNonce((n) => n + 1);
  }, []);

  return { scheduleIncrementalCheck, refreshPreview, previewNonce };
}
