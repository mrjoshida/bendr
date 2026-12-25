#!/usr/bin/env node
/* Backwards-compatible CLI shim forwarding to cli/bendr-render.js. */
import { runCli } from "../cli/bendr-render.js";

runCli().catch((e) => {
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});
