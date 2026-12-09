// Build offline ESM assets from the lockfile, including the local language workers.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = join(import.meta.dirname, "../node_modules/monaco-editor");
const outdir = join(import.meta.dirname, "../public/vendor/monaco");
mkdirSync(outdir, { recursive: true });
await build({
  entryPoints: Object.fromEntries(Object.entries({
    editor: "editor/editor.main.js",
    "editor.worker": "editor/editor.worker.js",
    "ts.worker": "language/typescript/ts.worker.js",
    "json.worker": "language/json/json.worker.js",
    "html.worker": "language/html/html.worker.js",
    "css.worker": "language/css/css.worker.js",
  }).map(([name, file]) => [name, join(source, "esm/vs", file)])),
  outdir, bundle: true, format: "esm", splitting: true, minify: true,
  target: "es2022", loader: { ".ttf": "file" }, legalComments: "linked",
  plugins: [{
    name: "use-installed-dompurify",
    setup(builder) {
      // Monaco embeds a separate sanitizer copy. Use the patched package in both builds.
      builder.onResolve({ filter: /dompurify\/dompurify\.js$/ }, () => ({
        path: fileURLToPath(import.meta.resolve("dompurify")),
      }));
    },
  }],
});
for (const file of ["LICENSE", "ThirdPartyNotices.txt"]) {
  copyFileSync(join(source, file), join(outdir, file));
}
