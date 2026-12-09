"use client";

import dynamic from "next/dynamic";
import type { editor } from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { EmptyState } from "../Skeleton";
import { useTheme } from "@/lib/useTheme";
import { EditorTab, TreeNode } from "./types";
const MonacoEditor = dynamic(() => import("./MonacoSurface"), {
  ssr: false,
  loading: () => <div className="p-4 text-muted-foreground">Loading editor...</div>,
});

function revealPosition(instance: editor.IStandaloneCodeEditor, line: number) {
  instance.revealLineInCenter(line);
  instance.setPosition({ lineNumber: line, column: 1 });
}

export function CodeEditor({
  tree,
  tabs,
  activeTabPath,
  actions,
  treeError,
  reveal,
  onOpenFile,
  onCloseTab,
  onSaveFile,
  onContentChange,
  onRefreshTree,
}: {
  tree: TreeNode[];
  tabs: EditorTab[];
  activeTabPath: string | null;
  actions?: React.ReactNode;
  treeError?: boolean;
  reveal?: { path: string; line: number } | null;
  onOpenFile: (path: string) => void;
  onCloseTab: (path: string) => void;
  onSaveFile: (path: string) => void;
  onContentChange: (path: string, content: string) => void;
  onRefreshTree: () => Promise<void>;
}) {
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const { theme } = useTheme();

  const toggleDir = (path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    if (editorRef.current && reveal && reveal.path === activeTabPath) {
      revealPosition(editorRef.current, reveal.line);
    }
  }, [reveal, activeTabPath]);

  const saveActive = useRef<() => void>(() => {});
  useEffect(() => { saveActive.current = () => { if (activeTabPath) onSaveFile(activeTabPath); }; }, [activeTabPath, onSaveFile]);
  const activeTab = tabs.find((t) => t.path === activeTabPath);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        if (activeTabPath) onSaveFile(activeTabPath);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeTabPath, onSaveFile]);

  return (
    <div className="flex h-full">
      <div className="w-32 md:w-52 shrink-0 border-r border-border overflow-y-auto bg-muted/30 flex flex-col">
        <div className="flex items-center justify-between px-2 py-1 border-b border-border">
          <span className="text-xs font-semibold">FILES</span>
          <div className="flex items-center gap-1">
            {actions}
            <button
              onClick={onRefreshTree}
              className="text-xs hover:bg-muted rounded px-1"
              title="Refresh tree"
            >
              ↻
            </button>
          </div>
        </div>
        <FileTreeView
          tree={tree}
          expandedDirs={expandedDirs}
          onToggleDir={toggleDir}
          onSelectFile={onOpenFile}
        />
        {treeError && tree.length === 0 && (
          <div className="px-2 py-1 text-xs text-muted-foreground">
            Workspace unavailable
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1 flex flex-col">
        {tabs.length > 0 && (
          <div className="flex items-center border-b border-border bg-muted/30 overflow-x-auto" role="tablist">
            {tabs.map((tab) => (
              <div
                key={tab.path}
                className={`flex items-center gap-1 px-3 py-1.5 text-xs border-r border-border cursor-pointer ${
                  activeTabPath === tab.path ? "bg-background font-medium" : "hover:bg-muted/50"
                }`}
                onClick={() => onOpenFile(tab.path)}
                role="tab"
                aria-selected={activeTabPath === tab.path}
              >
                <span>{tab.path.split("/").pop()}</span>
                {tab.dirty && <span className="text-amber-500">●</span>}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!tab.dirty || window.confirm(`Discard unsaved changes to ${tab.path}?`)) onCloseTab(tab.path);
                  }}
                  className="ml-1 hover:text-destructive"
                  aria-label="Close tab"
                >
                  ×
                </button>
              </div>
            ))}
            {activeTab?.dirty && (
              <button type="button" onClick={() => onSaveFile(activeTab.path)}
                disabled={activeTab.saveState === "saving"}
                className="ml-2 shrink-0 rounded px-2 py-1 text-xs font-medium hover:bg-accent disabled:opacity-50">
                Save
              </button>
            )}
            {activeTab && (
              <span className="ml-auto shrink-0 px-3 text-xs text-muted-foreground" role="status">
                {activeTab.saveState === "saving"
                  ? "Saving..."
                  : activeTab.saveState === "error"
                    ? "Save failed"
                    : activeTab.dirty
                      ? "Unsaved changes"
                      : "Saved"}
              </span>
            )}
          </div>
        )}

        {activeTab ? (
          <MonacoEditor
            height="100%"
            path={activeTab.path}
            language={getLanguage(activeTab.path)}
            key={JSON.stringify([activeTab.path, activeTab.reloadVersion])}
            defaultValue={activeTab.content}
            onChange={(value) => onContentChange(activeTab.path, value || "")}
            onMount={(editor) => {
              editor.addCommand(2048 | 49, () => saveActive.current());
              editorRef.current = editor;
              editor.onDidDispose(() => { if (editorRef.current === editor) editorRef.current = null; });
              if (reveal?.path === activeTab.path) revealPosition(editor, reveal.line);
            }}
            theme={theme === "dark" ? "vs-dark" : "vs-light"}
            options={{
              editContext: false,
              minimap: { enabled: false },
              fontSize: 13,
              wordWrap: "on",
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
            }}
          />
        ) : (
          <EmptyState
            icon="📄"
            title="Select a file from the tree"
            description="Click any file in the file tree to open it in the editor."
          />
        )}
      </div>
    </div>
  );
}

function FileTreeView({
  tree,
  expandedDirs,
  onToggleDir,
  onSelectFile,
}: {
  tree: TreeNode[];
  expandedDirs: Set<string>;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
}) {
  const renderNode = (node: TreeNode, depth: number = 0) => {
    const name = node.path.split("/").pop();
    const isExpanded = expandedDirs.has(node.path);

    if (node.type === "directory") {
      return (
        <div key={node.path}>
          <button
            onClick={() => onToggleDir(node.path)}
            className="w-full text-left py-1 text-xs hover:bg-accent flex items-center gap-1"
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
          >
            <span className="text-muted-foreground">{isExpanded ? "▼" : "▶"}</span>
            <span>{name}/</span>
          </button>
          {isExpanded && node.children && (
            <div>
              {node.children.map((child) => renderNode(child, depth + 1))}
            </div>
          )}
        </div>
      );
    }

    return (
      <button
        key={node.path}
        onClick={() => onSelectFile(node.path)}
        className="w-full text-left py-1 text-xs hover:bg-accent"
        style={{ paddingLeft: `${depth * 12 + 20}px` }}
      >
        {name}
      </button>
    );
  };

  return (
    <div>
      {tree.map((node) => renderNode(node))}
    </div>
  );
}

export function getLanguage(path: string): string {
  if (path.endsWith(".tsx")) return "typescript";
  if (path.endsWith(".ts")) return "typescript";
  if (path.endsWith(".jsx")) return "javascript";
  if (path.endsWith(".js")) return "javascript";
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".css")) return "css";
  if (path.endsWith(".md")) return "markdown";
  return "plaintext";
}
