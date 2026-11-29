#!/usr/bin/env node
import { existsSync } from "node:fs";

// A dev checkout runs the source, so a stale dist/ never shadows it; an installed package has no src/.
const src = new URL("../src/cli/main.ts", import.meta.url);
const useSrc = !import.meta.url.includes("/node_modules/") && existsSync(src);
const { main } = await import(useSrc ? src.href : new URL("../dist/cli/main.js", import.meta.url).href);
process.exitCode = await main(["critic", ...process.argv.slice(2)]);
