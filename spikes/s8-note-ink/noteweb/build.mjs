// Builds dist/noteweb/ (bundled into the iPad app as the `noteweb` folder and served by the PC viewer):
// note.js (TipTap + the note API), host.html, view.html, note.css and the fonts (OFL, from npm).
// dist/ is generated and never committed. Run `npm ci && node build.mjs` before XcodeGen.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist", "noteweb");
rmSync(join(here, "dist"), { recursive: true, force: true });
mkdirSync(join(out, "fonts"), { recursive: true });
await build({
  entryPoints: [join(here, "src/note.js")],
  bundle: true,
  format: "iife",
  target: ["safari17", "chrome120"],
  minify: true,
  outfile: join(out, "note.js"),
  logLevel: "info",
});
for (const f of ["host.html", "view.html", "note.css"]) cpSync(join(here, f), join(out, f));
const fonts = [
  ["@fontsource/noto-serif", ["latin-400-normal", "latin-400-italic", "latin-700-normal", "latin-700-italic"], "noto-serif"],
  ["@fontsource/noto-sans-mono", ["latin-400-normal"], "noto-sans-mono"],
];
for (const [pkg, variants, stem] of fonts) {
  for (const v of variants) {
    const name = `${stem}-${v}.woff2`;
    cpSync(join(here, "node_modules", pkg, "files", name), join(out, "fonts", name));
  }
}
console.log("noteweb ->", out);
