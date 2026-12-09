import type { TreeNode } from "./types";

export function buildNestedTree(entries: TreeNode[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const nodes = new Map(entries.map((e) => [e.path, { ...e }]));
  for (const node of nodes.values()) {
    const slash = node.path.lastIndexOf("/");
    const parent = slash < 0 ? undefined : nodes.get(node.path.slice(0, slash));
    if (parent?.type === "directory") (parent.children ??= []).push(node);
    else roots.push(node);
  }
  function sort(siblings: TreeNode[]) {
    siblings.sort((a, b) => a.type === b.type ? a.path.localeCompare(b.path) : a.type === "directory" ? -1 : 1);
    for (const node of siblings) if (node.children) sort(node.children);
  }
  sort(roots);
  return roots;
}
