"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { api, triggerBrowserDownload } from "@/lib/api";
import type { ApiPaper } from "@/lib/api/types";
import { Sidebar } from "@/components/Sidebar";
import { CapabilityCardView } from "@/components/CapabilityCardView";

interface PaperDetail {
  paper: ApiPaper;
  capability_card: any;
}

function formatDate(s?: string | null): string {
  if (!s) return "—";
  try {
    return new Date(s).toLocaleString();
  } catch {
    return s;
  }
}

export default function PaperDetailPage() {
  const params = useParams<{ paperId: string }>();
  const router = useRouter();
  const [papers, setPapers] = useState<ApiPaper[]>([]);
  const [data, setData] = useState<PaperDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const loadAll = useCallback(() => {
    api.listLibrary()
      .then((libResp) => setPapers(libResp.papers || []))
      .catch(console.error);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const reloadPaper = useCallback(() => {
    if (!params.paperId) return;
    api
      .getPaper(params.paperId)
      .then((detail: PaperDetail) => {
        setData(detail);
        setError(null);
      })
      .catch((err) => setError(err.message || "Failed to load paper"));
  }, [params.paperId]);

  useEffect(() => {
    reloadPaper();
  }, [reloadPaper]);

  const handleNewRun = async () => {
    const run = await api.createRun("New Run");
    router.push(`/runs/${run.id}`);
  };

  const handleDownload = async () => {
    if (!params.paperId) return;
    setDownloading(true);
    try {
      const blob = await api.downloadPaperPdf(params.paperId);
      triggerBrowserDownload(blob, `${params.paperId}.pdf`);
    } catch (err: any) {
      setError(err.message || "Failed to download PDF");
    } finally {
      setDownloading(false);
    }
  };

  if (error) {
    return (
      <div className="flex h-screen w-screen overflow-hidden">
        <Sidebar
          library={papers}
          onNewRun={handleNewRun}
          onSelectRun={(id) => router.push(`/runs/${id}`)}
          onRunsChanged={loadAll}
          onLibraryChanged={loadAll}
          onOpenPaper={(paperId) => router.push(`/library/${paperId}`)}
        />
        <div className="flex-1 flex items-center justify-center text-destructive">
          {error}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-screen w-screen overflow-hidden">
        <Sidebar
          library={papers}
          onNewRun={handleNewRun}
          onSelectRun={(id) => router.push(`/runs/${id}`)}
          onRunsChanged={loadAll}
          onLibraryChanged={loadAll}
          onOpenPaper={(paperId) => router.push(`/library/${paperId}`)}
        />
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          Loading paper...
        </div>
      </div>
    );
  }

  const { paper, capability_card } = data;
  const card = capability_card || {};

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <Sidebar
        library={papers}
        onNewRun={handleNewRun}
        onSelectRun={(id) => router.push(`/runs/${id}`)}
        onRunsChanged={loadAll}
        onLibraryChanged={loadAll}
        onOpenPaper={(paperId) => router.push(`/library/${paperId}`)}
      />
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto p-6 space-y-6">
          <button
            onClick={() => router.push("/library")}
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            ← Back to library
          </button>

          <header className="space-y-1">
            <h1 className="text-2xl font-semibold">{paper.title}</h1>
            <div className="text-sm text-muted-foreground space-x-2">
              <span>{paper.paper_id}</span>
            </div>
          </header>

          <section className="border border-border rounded-md p-4 space-y-2 text-sm">
            <div className="grid grid-cols-3 gap-y-1">
              <span className="text-muted-foreground">Status</span>
              <span className="col-span-2">
                <span className="px-1.5 py-0.5 bg-muted rounded">
                  {paper.status}
                </span>
              </span>

              <span className="text-muted-foreground">Uploaded</span>
              <span className="col-span-2">{formatDate(paper.created_at)}</span>

              <span className="text-muted-foreground">Parsed</span>
              <span className="col-span-2">{formatDate(paper.parsed_at)}</span>
            </div>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase">
              Capability Card
            </h2>
            {capability_card ? (
              <CapabilityCardView card={capability_card} />
            ) : (
              <div className="border border-dashed border-border rounded-md p-4 text-sm text-muted-foreground">
                No capability card generated yet.
              </div>
            )}
          </section>

          <section className="flex gap-2">
            <button
              onClick={handleDownload}
              disabled={downloading}
              className="px-3 py-1.5 text-sm border border-border rounded hover:bg-accent"
            >
              {downloading ? "Downloading..." : "Download PDF"}
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
