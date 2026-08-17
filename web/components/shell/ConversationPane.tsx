"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "@/lib/store";
import { MessageView } from "../MessageView";
import { ApprovalCard } from "../ApprovalCard";
import { Composer } from "../Composer";
import { EmptyState } from "../Skeleton";
import { ActivityTimeline } from "../ActivityTimeline";
import { projectConversationTurns, type WorkbenchTarget } from "@/lib/project-turns";
import { taskStatusLabel } from "@/lib/presentation";

const BOTTOM_EDGE = 120;

export function ConversationPane({ onOpenWorkbench }: { onOpenWorkbench?: (target: WorkbenchTarget) => void }) {
  const currentRun = useAppStore((s) => s.currentRun);
  const messages = useAppStore((s) => s.messages);
  const events = useAppStore((s) => s.events);
  const steps = useAppStore((s) => s.steps);
  const tasks = useAppStore((s) => s.tasks);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const artifacts = useAppStore((s) => s.artifacts);
  const resolvePendingApproval = useAppStore((s) => s.resolvePendingApproval);
  const openWorkbench = useAppStore((s) => s.openWorkbench);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);

  // Reset "at bottom" detection whenever a new run is loaded.
  const runKey = currentRun?.id;
  useEffect(() => setIsAtBottom(true), [runKey]);

  // Follow the stream only while pinned to bottom, and only on commit to avoid
  // fighting the user mid-scroll. rAF batches deltas within a frame.
  const lastScroll = useRef<number>(0);
  useLayoutEffect(() => {
    if (!isAtBottom) return;
    cancelAnimationFrame(lastScroll.current);
    lastScroll.current = requestAnimationFrame(() => {
      bottomSentinelRef.current?.scrollIntoView({ block: "end" });
    });
  }, [messages, steps, events, isAtBottom]);

  useEffect(() => () => cancelAnimationFrame(lastScroll.current), []);

  const scrollToLatest = () => {
    const behavior: ScrollBehavior =
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior });
    bottomSentinelRef.current?.scrollIntoView({ block: "end" });
    setIsAtBottom(true);
  };

  if (!currentRun) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        Select a run or create a new one to get started.
      </div>
    );
  }

  const turns = projectConversationTurns({
    tasks,
    messages,
    steps,
    approvals: pendingApprovals,
    artifacts,
    events,
  });
  const orphanApprovals = turns.length === 0 ? pendingApprovals : [];
  const showEmpty = messages.length === 0 && events.length === 0;

  const updateAtBottom = () => {
    const root = scrollRef.current;
    if (!root) return;
    const nearBottom =
      root.scrollHeight - root.scrollTop - root.clientHeight < BOTTOM_EDGE;
    setIsAtBottom(nearBottom);
  };

  return (
    <section className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <div
        ref={scrollRef}
        onWheel={updateAtBottom}
        onScroll={updateAtBottom}
        onTouchEnd={updateAtBottom}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
        data-testid="conversation-viewport"
      >
        <div className="mx-auto w-full max-w-[var(--conversation-max-width,900px)] px-4 pb-8 pt-6">
          {showEmpty && (
            <EmptyState
              icon="💬"
              title="Start a conversation"
              description="Send a message below to start working with PaperForge. Ask a question or request to productize a paper."
            />
          )}

          {turns.map((turn) => (
            <section
              key={turn.id}
              data-task-id={turn.id}
              className="space-y-3 py-2 border-b border-border/60 last:border-0"
            >
              {turn.task && (
                <div className="text-xs text-muted-foreground flex items-center gap-2">
                  <span data-testid="task-status">{taskStatusLabel(turn.status)}</span>
                  {turn.task.title && <span className="font-medium">{turn.task.title}</span>}
                </div>
              )}
              {turn.userMessage && (
                <MessageView
                  key={turn.userMessage.public_id ?? turn.userMessage.id ?? "user"}
                  id={turn.userMessage.id || turn.userMessage.public_id}
                  role="user"
                  content={turn.userMessage.content}
                  streaming={false}
                  failed={turn.userMessage.status === "failed"}
                  error={turn.userMessage.error ?? turn.userMessage.content}
                  toolCalls={
                    Array.isArray(turn.userMessage.tool_calls)
                      ? turn.userMessage.tool_calls
                      : undefined
                  }
                  toolCallId={turn.userMessage.tool_call_id}
                />
              )}

              {(turn.activityItems.length > 0 || turn.assistantMessages.length > 0) && (
                <div className="pl-2">
                  <ActivityTimeline
                    items={turn.activityItems}
                    onOpen={
                      onOpenWorkbench ??
                      ((target) =>
                        openWorkbench(
                          target.tab === "artifacts" ? "artifacts"
                          : target.tab === "preview" ? "preview"
                          : target.tab === "tests" ? "tests"
                          : target.tab === "changes" ? "changes"
                          : "code",
                        ))
                    }
                  />
                  {turn.approvals.map((approval) => (
                    <ApprovalCard
                      key={approval.approval_id ?? approval.id}
                      approval={approval}
                      onResolved={(id: string, approved: boolean) => resolvePendingApproval(id, approved)}
                    />
                  ))}
                  {turn.assistantMessages.map((msg) => (
                    <MessageView
                      key={msg.public_id ?? msg.id ?? `${msg.role}-${msg.content}`}
                      id={msg.id || msg.public_id}
                      role={msg.role}
                      content={msg.content}
                      streaming={msg.streaming}
                      toolCalls={
                        Array.isArray(msg.tool_calls) ? msg.tool_calls : undefined
                      }
                      toolCallId={msg.tool_call_id}
                    />
                  ))}
                </div>
              )}
            </section>
          ))}

          {orphanApprovals.length > 0 && (
            <div className="space-y-2">
              {orphanApprovals.map((approval) => (
                <ApprovalCard
                  key={approval.approval_id}
                  approval={approval}
                  onResolved={(id: string, approved: boolean) => resolvePendingApproval(id, approved)}
                />
              ))}
            </div>
          )}

          <div ref={bottomSentinelRef} aria-hidden className="h-px" />
        </div>
      </div>

      {!isAtBottom && (
        <button
          onClick={scrollToLatest}
          className="absolute bottom-24 left-1/2 z-10 -translate-x-1/2 px-3 py-1 text-xs bg-foreground text-background rounded-full shadow"
        >
          ↓ Jump to latest
        </button>
      )}

      <Composer />
    </section>
  );
}
