#!/usr/bin/env node
// Launch open-capture's MCP server from the pinned checkout, fetching it on
// first use. stdout belongs to the MCP protocol, so all logging goes to stderr.
import { spawn } from "node:child_process";
import path from "node:path";
import { ensureOpenCapture } from "../lib/opencapture.mjs";

let dir;
try {
  dir = ensureOpenCapture({ log: (m) => process.stderr.write(`evidence-kit: ${m}\n`) });
} catch (err) {
  process.stderr.write(`evidence-kit: could not prepare open-capture: ${err.message}\n`);
  process.exit(1);
}

const child = spawn(process.execPath, [path.join(dir, "src", "cli", "index.mjs"), "mcp"], { stdio: "inherit" });
for (const sig of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
