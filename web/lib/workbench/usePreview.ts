"use client";

import { useCallback, useRef } from "react";
import { api } from "@/lib/api";

// Preview iframe refresh signal + save-triggered incremental check scheduling.
// The 500ms debounce is the one allowed setTimeout per §8.3 (coalesces rapid
// keystroke-saves into a single typecheck, never per keystroke).
export function usePreview(
  appArtifactId: string | undefined,
  runId: string | undefined,
  headRevisionId: string | null,
) {
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewNonce = useRef(0);

  const scheduleIncrementalCheck = useCallback(() => {
    if (!appArtifactId) return;
    if (checkTimer.current) clearTimeout(checkTimer.current);
    checkTimer.current = setTimeout(() => {
      void api.runAppChecks(appArtifactId, runId, headRevisionId).catch(() => {
        /* incremental check is best-effort */
      });
    }, 500);
  }, [appArtifactId, runId, headRevisionId]);

  // Bump the iframe src nonce so PreviewFrame re-loads without a restart.
  const refreshPreview = useCallback(() => {
    previewNonce.current += 1;
  }, []);

  return { scheduleIncrementalCheck, refreshPreview, previewNonce };
}
