#!/usr/bin/env node
/** Read-only, resumable Instagram intake using the existing local browser session. */
import process from "node:process";
import { importInstagramProfile } from "./lib/instagram.mjs";
const args = process.argv.slice(2);
function option(name, fallback) { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; }
try {
  const result = await importInstagramProfile({ root: process.cwd(), profileUrl: option("--profile"), limit: Number(option("--limit", "100")), batchId: option("--batch"), runtimeRoot: option("--runtime-root"), downloadReels: !args.includes("--no-video"), onProgress: (progress) => process.stderr.write(`${progress.message}\n`) });
  console.log(JSON.stringify(result, null, 2));
} catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
