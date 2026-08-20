"use client";

import { useEffect, useState } from "react";
import { Dialog } from "./Dialog";

export function RenameDialog({
  open,
  initialTitle,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  initialTitle: string;
  onCancel: () => void;
  onConfirm: (title: string) => void;
}) {
  const [value, setValue] = useState(initialTitle);

  useEffect(() => {
    if (open) setValue(initialTitle);
  }, [open, initialTitle]);

  const commit = () => {
    const title = value.trim();
    if (title) onConfirm(title);
  };

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title="Rename session"
      footer={
        <>
          <button onClick={onCancel} className="px-3 py-1.5 text-xs border border-border rounded hover:bg-accent">
            Cancel
          </button>
          <button
            onClick={commit}
            disabled={!value.trim()}
            className="px-3 py-1.5 text-xs bg-primary text-primary-foreground rounded hover:opacity-90 disabled:opacity-50"
          >
            Save
          </button>
        </>
      }
    >
      <input
        autoFocus
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") onCancel();
        }}
        aria-label="Session name"
        className="w-full px-2 py-1.5 text-sm border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary"
      />
    </Dialog>
  );
}
