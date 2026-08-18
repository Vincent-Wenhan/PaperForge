"use client";

import { ArtifactCard } from "../ArtifactCard";
import { EmptyState } from "../Skeleton";

import { useEffect, useRef } from "react";

export function ArtifactsList({
  artifacts,
  selectedArtifactId,
}: {
  artifacts: any[];
  selectedArtifactId?: string | null;
}) {
  const refs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (selectedArtifactId && refs.current[selectedArtifactId]) {
      refs.current[selectedArtifactId]?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [selectedArtifactId]);

  if (!artifacts || artifacts.length === 0) {
    return (
      <EmptyState
        icon="📦"
        title="No artifacts yet"
        description="Run the pipeline to generate artifacts. Capability cards, PRDs, and verification reports will appear here."
      />
    );
  }
  return (
    <div className="h-full overflow-y-auto p-3 space-y-2">
      {artifacts.map((artifact) => (
        <div
          key={artifact.id}
          ref={(el) => {
            refs.current[artifact.id] = el;
          }}
        >
          <ArtifactCard
            type={artifact.type}
            path={artifact.path || ""}
            artifactId={artifact.id}
            data={artifact.data}
          />
        </div>
      ))}
    </div>
  );
}
