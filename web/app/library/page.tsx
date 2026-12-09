"use client";

import Link from "next/link";
import { ArrowUpRight, FileText } from "lucide-react";
import { LibraryShell } from "@/components/shell/LibraryShell";

export default function LibraryPage() {
  return <LibraryShell>{({ papers, error, loading }) => (
    <section className="mx-auto max-w-4xl px-6 py-12 md:px-12">
      <div className="flex items-baseline justify-between gap-3 border-b-2 border-foreground pb-5">
        <h1 className="font-serif text-4xl tracking-tight">Paper Library</h1>
        {!loading && !error && <span className="text-sm text-muted-foreground">{papers.length} {papers.length === 1 ? "paper" : "papers"}</span>}
      </div>
      {loading ? <p role="status" className="py-6">Loading papers…</p> : papers.length > 0 ? (
        <ul className="divide-y divide-border">{papers.map((p) => <li key={p.paper_id}>
          <Link href={`/library/${p.paper_id}`} className="flex items-center gap-4 py-4 hover:bg-muted">
            <FileText className="shrink-0 text-muted-foreground" size={20} />
            <span className="min-w-0"><span className="block break-words font-medium">{p.title}</span>
              <span className="text-xs text-muted-foreground">{p.status}</span></span>
            <ArrowUpRight className="ml-auto shrink-0" size={16} />
          </Link>
        </li>)}</ul>
      ) : !error && <p className="py-8 text-muted-foreground">Your library is empty. Choose Add Paper in the navigation to upload a PDF.</p>}
    </section>
  )}</LibraryShell>;
}
