"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { api, triggerBrowserDownload } from "@/lib/api";
import type { ApiPaper } from "@/lib/api/types";
import { LibraryShell } from "@/components/shell/LibraryShell";
import { useToast } from "@/lib/toast";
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
  const { toast } = useToast();
  const [version, setVersion] = useState(0);
  const reloadPaper = () => setVersion((v) => v + 1);
  const [data, setData] = useState<PaperDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    api.getPaper(params.paperId).then((detail) => {
      if (active) { setData(detail); setError(null); }
    }).catch((err) => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [params.paperId, version]);

  const handleDownload = async () => {
    if (!params.paperId) return;
    setDownloading(true);
    try {
      const blob = await api.downloadPaperPdf(params.paperId);
      triggerBrowserDownload(blob, `${params.paperId}.pdf`);
    } catch (err: any) {
      toast({ title: "Download failed", description: String(err), variant: "error" });
    } finally {
      setDownloading(false);
    }
  };

  if (error || data?.paper.paper_id !== params.paperId || !data) {
    return <LibraryShell>{() => <div className="p-6" role={error ? "alert" : "status"}>
      {error ? <>{error} <button className="underline" onClick={reloadPaper}>Retry</button></> : "Loading paper…"}
    </div>}</LibraryShell>;
  }

  const { paper, capability_card } = data;
  const card = capability_card || {};

  return (
    <LibraryShell onLibraryChanged={reloadPaper}>{() => (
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
    )}</LibraryShell>
  );
}
