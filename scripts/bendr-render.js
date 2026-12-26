#!/usr/bin/env node
/* Backwards-compatible CLI shim forwarding to cli/bendr-render.js. */
import { runCli } from "../cli/bendr-render.js";

const wantJson = process.argv.includes("--json");
runCli().catch((e) => {
  const msg = e && e.message ? e.message : String(e);
  if (wantJson) {
    console.log(JSON.stringify({ ok: false, error: msg }));
  } else {
    console.error(msg);
  }
  process.exit(1);
});
