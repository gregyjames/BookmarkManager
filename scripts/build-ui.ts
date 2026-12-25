import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const OUT_DIR = "ui/dist";

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

rmSync(OUT_DIR, { recursive: true, force: true });

const result = await Bun.build({
  entrypoints: ["ui/index.html"],
  outdir: OUT_DIR,
  minify: true,
  splitting: true,
  target: "browser",
  sourcemap: "none",
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

const indexHtml = join(OUT_DIR, "index.html");
if (!existsSync(indexHtml)) {
  console.error(`Missing expected build output: ${indexHtml}`);
  process.exit(1);
}

const files = listFiles(OUT_DIR).sort();
console.log(`Built ${OUT_DIR}/ (${files.length} files):`);
for (const file of files) {
  const size = statSync(file).size;
  console.log(`  ${relative(OUT_DIR, file)} (${(size / 1024).toFixed(1)} KiB)`);
}
