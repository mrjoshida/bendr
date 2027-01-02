/* Persistent localhost HTTP JSON render daemon (--serve) wrapping a warm BendrWorker. */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { BENDR_VERSION } from "../../src/core/version.js";
import { describeEngine, validateJobSpec } from "./describe.js";
import { BendrWorker, normalizeJobSpec } from "./worker.js";
import { runFcpExport } from "./fcp_export.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const MAX_JSON_BODY = 16 * 1024 * 1024;
const MAX_JOB_HISTORY = 100;

export function validateServeSecurity({ host = "127.0.0.1", allowRemote = false, authToken = "" }) {
  const isLoopback = LOOPBACK_HOSTS.has(String(host).toLowerCase());
  if (!isLoopback && (!allowRemote || !authToken)) {
    throw new Error(
      `Refusing to bind --serve to non-loopback host "${host}" without both --allow-remote and --auth-token <secret>.`
    );
  }
}

function resolveRealAncestor(targetPath) {
  let cur = path.resolve(targetPath);
  const tail = [];
  let hops = 0;
  while (true) {
    let st = null;
    try { st = fs.lstatSync(cur); } catch (_) {}
    if (!st) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      continue;
    }
    if (st.isSymbolicLink()) {
      if (++hops > 32) {
        throw Object.assign(new Error("Symlink resolution depth exceeded"), { statusCode: 403 });
      }
      const link = fs.readlinkSync(cur);
      cur = path.resolve(path.dirname(cur), link);
      continue;
    }
    break;
  }
  let existsNonLink = false;
  try { existsNonLink = !fs.lstatSync(cur).isSymbolicLink(); } catch (_) {}
  const base = existsNonLink ? fs.realpathSync(cur) : cur;
  return tail.length ? path.join(base, ...tail) : base;
}

function isLoopbackHostHeader(rawHost) {
  if (typeof rawHost !== "string" || !rawHost.trim()) return false;
  const h = rawHost.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return false;
    return LOOPBACK_HOSTS.has(h.slice(1, end));
  }
  const hostname = h.split(":")[0];
  return LOOPBACK_HOSTS.has(hostname);
}

export async function startServeDaemon(opts = {}) {
  const host = opts.host || "127.0.0.1";
  const port = opts.port !== undefined ? opts.port : 8765;
  const allowRemote = Boolean(opts.allowRemote);
  const rawToken = opts.authToken || "";
  const authGenerated = !rawToken;
  const authToken = rawToken || crypto.randomBytes(24).toString("hex");
  const idleTimeoutSec = opts.idleTimeout || 0;
  const maxQueue = opts.maxQueue || 32;
  const workDir = opts.workDir ? fs.realpathSync(path.resolve(opts.workDir)) : null;

  validateServeSecurity({ host, allowRemote, authToken: rawToken || (LOOPBACK_HOSTS.has(String(host).toLowerCase()) ? "" : rawToken) });

  const assertInsideWorkDir = (rawPath, label) => {
    if (!workDir || !rawPath || typeof rawPath !== "string") return;
    const candidate = path.isAbsolute(rawPath) ? rawPath : path.resolve(workDir, rawPath);
    const resolved = resolveRealAncestor(candidate);
    if (resolved !== workDir && !resolved.startsWith(workDir + path.sep)) {
      throw Object.assign(
        new Error(`Path for "${label}" escapes configured --work-dir sandbox`),
        { statusCode: 403 }
      );
    }
  };

  const checkPayloadPaths = (body, { rejectWritesIfRemoteNoSandbox = true } = {}) => {
    const writeKeys = ["out", "outProres", "png", "outFrames", "outExr", "contactSheet", "provenance", "exportFcpMoef", "outMoef", "exportFcpxmlRig", "outFcpxml"];
    for (const k of writeKeys) {
      if (body[k] === undefined || body[k] === null) continue;
      if (k === "provenance" && body[k] === false) continue;
      if (typeof body[k] !== "string") {
        throw Object.assign(new Error(`Invalid type for "${k}" (expected file path string)`), { statusCode: 400 });
      }
    }
    for (const k of ["fcpxmlCuts", "audio", "video"]) {
      if (body[k] !== undefined && body[k] !== null && typeof body[k] !== "string") {
        throw Object.assign(new Error(`Invalid type for "${k}" (expected file path string)`), { statusCode: 400 });
      }
    }
    if (body.outFramesPattern !== undefined && body.outFramesPattern !== null) {
      if (typeof body.outFramesPattern !== "string" || !/^[A-Za-z0-9._-]+%0?\d*d[A-Za-z0-9._-]*$/.test(body.outFramesPattern) || body.outFramesPattern.includes("..")) {
        throw Object.assign(new Error("Invalid outFramesPattern: must be a bare printf filename pattern"), { statusCode: 400 });
      }
    }
    if (rejectWritesIfRemoteNoSandbox && allowRemote && !workDir) {
      for (const k of writeKeys) {
        if (typeof body[k] === "string" && body[k]) {
          throw Object.assign(
            new Error(`Server-side file write "${k}" is disabled when --allow-remote is set without --work-dir`),
            { statusCode: 403 }
          );
        }
      }
    }
    if (!workDir) return;
    for (const k of writeKeys) {
      if (typeof body[k] === "string") assertInsideWorkDir(body[k], k);
    }
    for (const k of ["patch", "automate", "fcpxmlCuts", "audio", "video"]) {
      if (typeof body[k] === "string") assertInsideWorkDir(body[k], k);
    }
    if (body.automate && typeof body.automate === "object" && !Array.isArray(body.automate)) {
      for (const ak of ["beat_grid", "sections", "modulators", "vocal_timings"]) {
        if (typeof body.automate[ak] === "string") assertInsideWorkDir(body.automate[ak], `automate.${ak}`);
      }
    }
    if (body.channels && typeof body.channels === "object" && !Array.isArray(body.channels)) {
      for (const [ch, val] of Object.entries(body.channels)) {
        if (val !== undefined && val !== null && typeof val !== "string") {
          throw Object.assign(new Error(`Invalid type for "channels.${ch}" (expected file path string)`), { statusCode: 400 });
        }
        if (typeof val === "string") assertInsideWorkDir(val, `channels.${ch}`);
      }
    }
    if (body.flowPrime && typeof body.flowPrime === "object" && !Array.isArray(body.flowPrime)) {
      for (const [ch, val] of Object.entries(body.flowPrime)) {
        if (typeof val === "string") assertInsideWorkDir(val, `flowPrime.${ch}`);
        else if (val && typeof val === "object") {
          if (typeof val.prev === "string") assertInsideWorkDir(val.prev, `flowPrime.${ch}.prev`);
          if (typeof val.ref === "string") assertInsideWorkDir(val.ref, `flowPrime.${ch}.ref`);
        }
      }
    }
  };

  const worker = new BendrWorker();
  const caps = await worker.start();
  const startedAt = Date.now();
  const jobStore = new Map();
  let idleTimer = null;
  let shuttingDown = false;

  const pruneJobs = () => {
    while (jobStore.size > MAX_JOB_HISTORY) {
      const oldestKey = jobStore.keys().next().value;
      jobStore.delete(oldestKey);
    }
  };

  const resetIdleTimer = () => {
    if (!idleTimeoutSec || shuttingDown) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (!worker.busy && worker.queueLength === 0) {
        shutdown("idle-timeout").catch(() => {});
      } else {
        resetIdleTimer();
      }
    }, idleTimeoutSec * 1000);
    idleTimer.unref();
  };

  const sendJson = (res, status, obj) => {
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
    });
    res.end(body);
  };

  const checkAuth = (req, res) => {
    if (!authToken) return true;
    const hdr = req.headers.authorization || "";
    const tok = hdr.startsWith("Bearer ") ? hdr.slice(7) : (req.headers["x-bendr-token"] || "");
    if (typeof tok !== "string" || !tok) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return false;
    }
    const a = Buffer.from(tok, "utf8");
    const b = Buffer.from(authToken, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return false;
    }
    return true;
  };

  const readJsonBody = async (req) => {
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (!ct.startsWith("application/json")) {
      throw Object.assign(new Error("Content-Type must be application/json"), { statusCode: 415 });
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_JSON_BODY) {
        throw Object.assign(new Error("Request body too large (max 16 MB)"), { statusCode: 413 });
      }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks, total).toString("utf8").trim();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch (e) {
      throw Object.assign(new Error("Invalid JSON body: " + e.message), { statusCode: 400 });
    }
  };

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      const code = err && err.statusCode ? err.statusCode : 500;
      if (!res.headersSent) {
        sendJson(res, code, { ok: false, error: err && err.message ? err.message : String(err) });
      } else {
        try { res.end(); } catch (_) {}
      }
    });
  });
  server.requestTimeout = 0;

  let resolveExit;
  const closedPromise = new Promise((r) => { resolveExit = r; });

  const shutdown = async (reason = "request") => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (idleTimer) clearTimeout(idleTimer);
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
    await worker.close();
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    resolveExit(reason);
  };

  const onSigInt = () => { shutdown("SIGINT").catch(() => process.exit(0)); };
  const onSigTerm = () => { shutdown("SIGTERM").catch(() => process.exit(0)); };
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  async function handleRequest(req, res) {
    if (shuttingDown) {
      sendJson(res, 503, { ok: false, error: "Server is shutting down" });
      return;
    }
    resetIdleTimer();
    const u = new URL(req.url || "/", "http://localhost");
    const pathname = u.pathname;

    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        version: BENDR_VERSION,
        float16: Boolean(caps && caps.float16),
        maxTex: caps ? caps.maxTex : 0,
        uptimeSec: +((Date.now() - startedAt) / 1000).toFixed(2),
        busy: worker.busy,
        queueLength: worker.queueLength,
        jobsCompleted: worker.jobsCompleted,
      });
      return;
    }

    if (!checkAuth(req, res)) return;

    if (!allowRemote && !isLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: "Forbidden Host header" });
      return;
    }
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin.trim()) {
      let okOrigin = false;
      try {
        const ou = new URL(origin);
        const reqHost = String(req.headers.host || "").toLowerCase();
        okOrigin = (ou.protocol === "http:" || ou.protocol === "https:") && ou.host.toLowerCase() === reqHost;
      } catch (_) {}
      if (!okOrigin) {
        sendJson(res, 403, { ok: false, error: "Cross-origin requests are forbidden" });
        return;
      }
    }

    if (req.method === "GET" && pathname === "/describe") {
      const filter = u.searchParams.get("filter") || "";
      try {
        sendJson(res, 200, describeEngine(filter));
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/dry-run") {
      const body = await readJsonBody(req);
      checkPayloadPaths(body, { rejectWritesIfRemoteNoSandbox: false });
      try {
        const job = normalizeJobSpec(body);
        const val = validateJobSpec(job, {
          baseDir: workDir || undefined,
          probe: true,
          probeCache: worker.probeCache,
          assertAllowedPath: assertInsideWorkDir,
        });
        sendJson(res, 200, { ok: true, mode: "dry-run", warnings: val.warnings, resolved: val.resolved });
      } catch (e) {
        sendJson(res, (e && e.statusCode) || 400, { ok: false, error: e.message });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/export-fcp") {
      const body = await readJsonBody(req);
      checkPayloadPaths(body, { rejectWritesIfRemoteNoSandbox: true });
      try {
        const outMoef = body.exportFcpMoef || body.outMoef || null;
        const outFcpxml = body.exportFcpxmlRig || body.outFcpxml || null;
        if (allowRemote && (outMoef || outFcpxml)) {
          sendJson(res, 403, { ok: false, error: "Server-side file writes via /export-fcp are disabled when --allow-remote is enabled; omit outMoef/outFcpxml to receive XML in the JSON response." });
          return;
        }
        if (outMoef && !/\.moef$/i.test(String(outMoef))) {
          sendJson(res, 400, { ok: false, error: "outMoef / exportFcpMoef must end with .moef" });
          return;
        }
        if (outFcpxml && !/\.fcpxml$/i.test(String(outFcpxml))) {
          sendJson(res, 400, { ok: false, error: "outFcpxml / exportFcpxmlRig must end with .fcpxml" });
          return;
        }
        if (body.transitionDuration !== undefined && body.transitionDuration !== null) {
          const td = Number(body.transitionDuration);
          if (!Number.isFinite(td) || td <= 0) {
            sendJson(res, 400, { ok: false, error: "transitionDuration must be a positive finite number" });
            return;
          }
        }
        const job = normalizeJobSpec(body);
        job._explicitWidth = body.width !== undefined;
        job._explicitHeight = body.height !== undefined;
        job._explicitDuration = body.duration !== undefined;
        if (outMoef) job.exportFcpMoef = outMoef;
        if (outFcpxml) job.exportFcpxmlRig = outFcpxml;
        if (body.fcpName) job.fcpName = body.fcpName;
        if (body.transitionDuration !== undefined && body.transitionDuration !== null) {
          job.transitionDuration = Number(body.transitionDuration);
        }
        const fcpRes = runFcpExport(job, {
          baseDir: workDir || undefined,
          assertAllowedPath: assertInsideWorkDir,
          returnXml: Boolean(body.returnXml ?? (!outMoef && !outFcpxml)),
        });
        sendJson(res, 200, fcpRes);
      } catch (e) {
        sendJson(res, (e && e.statusCode) || 400, { ok: false, error: e.message });
      }
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/jobs/")) {
      let id;
      try { id = decodeURIComponent(pathname.slice("/jobs/".length)); }
      catch (_) { sendJson(res, 400, { ok: false, error: "Invalid job id encoding" }); return; }
      const rec = jobStore.get(id);
      if (!rec) {
        sendJson(res, 404, { ok: false, error: `Job not found: ${id}` });
        return;
      }
      sendJson(res, 200, rec);
      return;
    }

    if (req.method === "POST" && (pathname === "/render" || pathname === "/contact-sheet")) {
      const body = await readJsonBody(req);
      checkPayloadPaths(body, { rejectWritesIfRemoteNoSandbox: true });
      if (shuttingDown) {
        sendJson(res, 503, { ok: false, error: "Server is shutting down" });
        return;
      }
      if (worker.queueLength >= maxQueue) {
        sendJson(res, 503, { ok: false, error: `Render queue full (max ${maxQueue})` });
        return;
      }
      const isSheetEndpoint = pathname === "/contact-sheet";
      const wantPngResp = isSheetEndpoint && (
        (req.headers.accept || "").includes("image/png") || !body.contactSheet
      );
      const jobPayload = isSheetEndpoint
        ? { ...body, returnContactSheetPng: wantPngResp }
        : body;

      if (body.async && !wantPngResp) {
        const jobId = body.id ? String(body.id) : crypto.randomBytes(8).toString("hex");
        if (jobStore.has(jobId)) {
          sendJson(res, 409, { ok: false, error: `Job ID already exists: ${jobId}` });
          return;
        }
        const rec = { ok: true, jobId, status: "queued", frame: 0, total: 0, result: null, error: null };
        jobStore.set(jobId, rec);
        pruneJobs();

        worker.runJob({ ...jobPayload, id: jobId }, {
          baseDir: workDir || undefined,
          assertAllowedPath: assertInsideWorkDir,
          onProgress: ({ frame, total }) => {
            rec.status = "running";
            rec.frame = frame;
            rec.total = total;
          },
        }).then((result) => {
          delete result._contactSheetPngBuf;
          rec.status = "done";
          rec.result = result;
          resetIdleTimer();
        }).catch((err) => {
          rec.ok = false;
          rec.status = "error";
          rec.error = err && err.message ? err.message : String(err);
          resetIdleTimer();
        });

        sendJson(res, 202, { ok: true, jobId, status: "queued" });
        return;
      }

      try {
        const result = await worker.runJob(jobPayload, { baseDir: workDir || undefined, assertAllowedPath: assertInsideWorkDir });
        resetIdleTimer();
        if (wantPngResp && result._contactSheetPngBuf) {
          const buf = result._contactSheetPngBuf;
          res.writeHead(200, {
            "Content-Type": "image/png",
            "Content-Length": buf.length,
            "Cache-Control": "no-store",
          });
          res.end(buf);
          return;
        }
        delete result._contactSheetPngBuf;
        sendJson(res, 200, result);
      } catch (err) {
        resetIdleTimer();
        const code = (err && err.statusCode)
          ? err.statusCode
          : (/timed out/i.test(String(err && err.message)) ? 504 : (/Unknown|Invalid|not found|required|Specify/i.test(String(err && err.message)) ? 400 : 500));
        sendJson(res, code, { ok: false, error: err && err.message ? err.message : String(err) });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/shutdown") {
      let triggered = false;
      const trigger = () => {
        if (triggered) return;
        triggered = true;
        shutdown("http").catch(() => {});
      };
      res.once("finish", () => setImmediate(trigger));
      const fallback = setTimeout(trigger, 500);
      fallback.unref();
      sendJson(res, 200, { ok: true, shuttingDown: true });
      return;
    }

    sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${req.method} ${pathname}` });
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host === "::1" ? "[::1]" : host}:${actualPort}`;
  resetIdleTimer();

  const readyInfo = {
    ready: true,
    url,
    host,
    port: actualPort,
    pid: process.pid,
    version: BENDR_VERSION,
    float16: Boolean(caps && caps.float16),
    maxTex: caps ? caps.maxTex : 0,
    ...(authGenerated ? { authToken, authGenerated: true } : {}),
    ...(workDir ? { workDir } : {}),
  };
  return { readyInfo, closedPromise, shutdown };
}
