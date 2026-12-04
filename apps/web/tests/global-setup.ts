import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export default function globalSetup() {
  const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  execFileSync("node", [path.join(app, "scripts/make-fixtures.mjs"), ...(process.env.LH_BOOKS ? ["--books", process.env.LH_BOOKS] : [])], { stdio: "inherit", cwd: app });
  fs.mkdirSync(path.join(app, "out", "screens"), { recursive: true });
}
