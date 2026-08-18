export type WorkbenchTab = "preview" | "code" | "changes" | "tests" | "artifacts";

// Unified workbench-navigation target (doc §8.2). Carries the optional context
// needed to land the user in the right tab AND the right file/revision, so a
// file-path click opens the editor instead of merely switching the tab.
export type WorkbenchTarget =
  | { tab: "preview" }
  | { tab: "code"; filePath: string; line?: number }
  | { tab: "changes"; filePath?: string; revisionId?: string }
  | { tab: "tests" }
  | { tab: "artifacts" };
