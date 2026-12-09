"use client";

import Link from "next/link";
import { ArrowRight, BookOpen, FileText } from "lucide-react";
import { LibraryShell } from "@/components/shell/LibraryShell";

export default function Home() {
  return <LibraryShell>{({ papers, loading, newRun, creating }) => (
    <div className="mx-auto max-w-4xl px-6 py-12 md:px-12 md:py-20">
      <div className="border-t-2 border-foreground pt-6">
        <h1 className="font-serif text-5xl leading-tight tracking-tight md:text-7xl">PaperForge</h1>
        <p className="mt-4 max-w-md text-lg text-muted-foreground">Build a working app from a research paper.</p>
        <div className="mt-8 flex flex-wrap items-center gap-5">
          <button disabled={creating} onClick={newRun} className="inline-flex items-center gap-3 rounded bg-primary px-4 py-2.5 text-sm text-primary-foreground disabled:opacity-60">
            {creating ? "Creating session…" : "Start a session"} <ArrowRight size={16} aria-hidden />
          </button>
          <Link href="/library" className="inline-flex items-center gap-2 text-sm underline-offset-4 hover:underline"><BookOpen size={16} /> Paper library</Link>
        </div>
      </div>
      {papers.length > 0 && <section className="mt-14 border-t border-border">
        <h2 className="py-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Recent papers</h2>
        {papers.slice(0, 4).map((paper) => <Link key={paper.paper_id} href={`/library/${paper.paper_id}`}
          className="flex items-center gap-3 border-b border-border py-3 hover:bg-muted">
          <FileText size={18} className="shrink-0 text-muted-foreground" /><span className="truncate">{paper.title}</span>
          <ArrowRight size={14} className="ml-auto shrink-0" />
        </Link>)}
      </section>}
      {loading && <p role="status" className="mt-10 text-sm text-muted-foreground">Loading papers…</p>}
    </div>
  )}</LibraryShell>;
}
