# Vendored Monaco Editor runtime

Self-hosted AMD build of the Monaco editor, served at `/monaco-editor/min/vs`
and pointed to by `loader.config({ paths: { vs: "/monaco-editor/min/vs" } })`
in `web/components/workbench/CodeEditor.tsx`.

Why it's vendored (not pulled from CDN): the `@monaco-editor/react` default
loader fetches the runtime from jsdelivr, which breaks offline and behind a
CDN-blocking proxy. Self-hosting keeps the editor working in both cases.

## Source

- Package: `monaco-editor` (Microsoft)
- Version: `0.42.0-dev-20230906(e7d7a5b072e74702a912a4c855a3bd...)` (see the
  `Version:` banner in `min/vs/loader.js`)
- License: MIT (https://github.com/microsoft/monaco-editor)

## Updating

If you need to bump the editor: `npm i -D monaco-editor`, copy
`node_modules/monaco-editor/min/vs` over this directory's `min/vs`, then
update the version banner in this file. Only the `min/vs` runtime is needed;
the package's dev/ and test/ directories are not.
