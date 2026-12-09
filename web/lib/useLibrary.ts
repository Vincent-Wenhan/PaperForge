"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { ApiPaper } from "./api/types";

export function useLibrary() {
  const [papers, setPapers] = useState<ApiPaper[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const data = await api.listLibrary();
      if (id === sequence.current) {
        setPapers(data.papers);
        setError("");
      }
    } catch (err) {
      if (id === sequence.current) setError(err instanceof Error ? err.message : "Library unavailable");
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
    return () => { sequence.current++; };
  }, [reload]);
  return { papers, loading, error, reload };
}
