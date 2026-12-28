// Copies the agent docs (llms-full.txt, atlas.json, openapi.json) from the
// website's sources into data/, so the server answers offline and in the
// version it was released with. The hosted server (mcp.billstrato.com) gets the
// two files its docs tools read. Run inside the Billstrato monorepo:
//
//   node scripts/bundle-docs.mjs
//
// It bundles website/src/agent/build.ts with esbuild (a devDependency of this
// package; npm install here first) and runs it.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const website = resolve(here, "../../../website");
const esbuild = createRequire(import.meta.url)("esbuild");
const out = resolve(here, "../data");
const hosted = resolve(here, "../../../server/mcp/tools/docs");
const tmp = resolve(here, "../.bundle-docs.mjs");

await esbuild.build({
  stdin: {
    contents: `export { agentFiles } from "./src/agent/build.ts";`,
    resolveDir: website,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: tmp,
  logLevel: "warning",
});
try {
  const { agentFiles } = await import(pathToFileURL(tmp).href);
  const markdown = (slug) => {
    try {
      return readFileSync(resolve(website, "src/docs", `${slug}.md`), "utf8");
    } catch {
      return undefined;
    }
  };
  const files = agentFiles(markdown);
  mkdirSync(out, { recursive: true });
  for (const name of ["llms-full.txt", "atlas.json", "openapi.json", "llms.txt"]) writeFileSync(resolve(out, name), files[name]);
  for (const name of ["llms-full.txt", "atlas.json"]) writeFileSync(resolve(hosted, name), files[name]);
  console.log(`data/: ${Object.keys(files).length} agent files read, 4 bundled, 2 of them for server/mcp/tools/docs too`);
} finally {
  rmSync(tmp, { force: true });
}
