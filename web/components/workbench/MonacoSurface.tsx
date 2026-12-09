"use client";

import Editor, { loader } from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";

// This module is loaded only when a file is opened in the browser.
const assets = "/vendor/monaco";
const workers: Record<string, string> = {
  typescript: "ts", javascript: "ts", json: "json", css: "css", scss: "css",
  less: "css", html: "html", handlebars: "html", razor: "html",
};
self.MonacoEnvironment = {
  getWorker: (_, label) => new Worker(`${assets}/${workers[label] ?? "editor"}.worker.js`, { type: "module" }),
};
const monaco: typeof Monaco = await import(/* webpackIgnore: true */ `${assets}/editor.js`);
loader.config({ monaco });

export default function MonacoSurface(props: React.ComponentProps<typeof Editor>) {
  return <><link rel="stylesheet" href={`${assets}/editor.css`} /><Editor {...props} /></>;
}
