"use client";

import { createContext, memo, useContext, useState, cloneElement, Fragment } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

// Workspace-relative file path in prose: "src/app/page.tsx" or ".../page.tsx:42".
const FILE_PATH_RE = /^([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})(?::(\d+))?$/;

// Split a string into [(token, isPath)] so file-path tokens get clickified.
function splitFilePaths(text: string): string[] {
  return text.split(/(\s+)/).map((token) => token);
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          /* clipboard may be unavailable in some contexts */
        }
      }}
      className="px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground rounded hover:bg-accent"
      aria-label="Copy code"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

// Code-block renderer with a copy button (doc 7.4). Inline code is left as-is.
function CodeBlock({ className, children, ...props }: { className?: string; children?: React.ReactNode } & Record<string, unknown>) {
  const match = /language-(\w+)/.exec(className || "");
  const text = Array.isArray(children) ? String(children.join("")) : String(children ?? "");
  const isBlock = Boolean(match) || text.includes("\n");
  if (!isBlock) {
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  }
  const code = text.replace(/\n$/, "");
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border bg-muted/30">
      <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5">
        <span className="text-xs text-muted-foreground">{match?.[1] ?? "code"}</span>
        <CopyButton value={code} />
      </div>
      <pre className="overflow-x-auto p-3 text-xs">
        <code className={className}>{code}</code>
      </pre>
    </div>
  );
}

const MarkdownComponents: Components = {
  code: CodeBlock as any,
  p: ({ children, ...props }) => {
    // Detect workspace-relative file paths (optionally with :line) inside
    // plain paragraphs and render them as clickable Code targets.
    return <Paragraph {...props}>{children}</Paragraph>;
  },
};

function Paragraph({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) {
  const { onOpenWorkbench } = useWorkbenchLink();
  const items = renderFileLinks(children, onOpenWorkbench);
  return <p {...props}>{items}</p>;
}

// Split plain-text paragraph nodes on workspace-relative file paths like
// "src/app/page.tsx" or "src/app/page.tsx:42"; leave every other token intact.
function renderFileLinks(node: React.ReactNode, onOpen?: (t: { tab: "code"; filePath: string; line?: number }) => void): React.ReactNode {
  if (node == null || typeof node === "boolean") return node;
  if (typeof node === "string") {
    const tokens = splitFilePaths(node);
    return tokens.map((t, i) => {
      const m = FILE_PATH_RE.exec(t);
      if (m && onOpen) {
        const filePath = m[1];
        const line = m[2] ? parseInt(m[2], 10) : undefined;
        return (
          <button
            key={i}
            onClick={() => onOpen({ tab: "code", filePath, line })}
            className="font-mono text-xs underline decoration-dotted underline-offset-2 hover:text-primary"
            aria-label={`Open ${filePath}`}
          >
            {t}
          </button>
        );
      }
      return t;
    });
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => <Fragment key={i}>{renderFileLinks(child, onOpen)}</Fragment>);
  }
  if (typeof node === "object" && "props" in (node as any)) {
    const element = node as React.ReactElement;
    const children = (element.props as any)?.children;
    if (children != null) {
      return cloneElement(element as any, { ...(element.props as any), children: renderFileLinks(children, onOpen) });
    }
  }
  return node;
}

interface WorkbenchLinkContextValue {
  onOpenWorkbench?: (t: { tab: "code"; filePath: string; line?: number }) => void;
}

const WorkbenchLinkContext = createContext<WorkbenchLinkContextValue>({});

export function WorkbenchLinkProvider({
  children,
  onOpenWorkbench,
}: {
  children: React.ReactNode;
  onOpenWorkbench: (t: { tab: "code"; filePath: string; line?: number }) => void;
}) {
  return (
    <WorkbenchLinkContext.Provider value={{ onOpenWorkbench }}>
      {children}
    </WorkbenchLinkContext.Provider>
  );
}

function useWorkbenchLink() {
  return useContext(WorkbenchLinkContext);
}

interface MarkdownProps {
  content: string;
}

function MarkdownImpl({ content }: MarkdownProps) {
  return (
    <div className="text-sm prose prose-sm max-w-none">
      <ReactMarkdown components={MarkdownComponents}>{content || ""}</ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);
