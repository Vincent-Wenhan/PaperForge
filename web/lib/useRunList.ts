"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Run } from "@/lib/store";

interface RunListParams {
  q?: string;
  status?: string;
  paperId?: string;
  archived?: boolean;
}

interface RunListState {
  items: Run[];
  hasMore: boolean;
  nextCursor: string | null;
  loading: boolean;
}

/**
 * Server-side session list with keyset pagination. Search/status/paper filters
 * reset the cursor (a new filter space = a fresh first page); "load more"
 * appends the next page. Stale responses are dropped via a request sequence
 * token so a slow earlier request can't clobber a newer one.
 */
export function useRunList(params: RunListStateParams = {}) {
  const { q, status, paperId, archived } = params;
  const [state, setState] = useState<RunListState>({
    items: [],
    hasMore: false,
    nextCursor: null,
    loading: false,
  });
  const [error, setError] = useState<Error | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const resp = await api.listRuns({
        q: q || undefined,
        status: status || undefined,
        paper_id: paperId || undefined,
        archived: archived || undefined,
      });
      if (seqRef.current !== seq) return; // stale
      setState({
        items: resp.items as Run[],
        hasMore: resp.has_more,
        nextCursor: resp.next_cursor ?? null,
        loading: false,
      });
      setError(null);
    } catch (err) {
      if (seqRef.current !== seq) return;
      setError(err instanceof Error ? err : new Error(String(err)));
      setState((s) => ({ ...s, loading: false }));
    }
  }, [q, status, paperId, archived]);

  const loadMore = useCallback(async () => {
    if (!state.nextCursor || state.loading) return;
    const seq = ++seqRef.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const resp = await api.listRuns({
        q: q || undefined,
        status: status || undefined,
        paper_id: paperId || undefined,
        archived: archived || undefined,
        cursor: state.nextCursor,
      });
      if (seqRef.current !== seq) return;
      setState((s) => ({
        items: [...s.items, ...(resp.items as Run[])],
        hasMore: resp.has_more,
        nextCursor: resp.next_cursor ?? null,
        loading: false,
      }));
      setError(null);
    } catch (err) {
      if (seqRef.current !== seq) return;
      setError(err instanceof Error ? err : new Error(String(err)));
      setState((s) => ({ ...s, loading: false }));
    }
  }, [state.nextCursor, state.loading, q, status, paperId, archived]);

  // Rollback a local removal so the sidebar does not drift from the server.
  const rollback = useCallback(async () => {
    await load();
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...state, error, reload: load, loadMore, rollback };
}

interface RunListStateParams {
  q?: string;
  status?: string;
  paperId?: string;
  archived?: boolean;
}
