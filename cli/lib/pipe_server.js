/* Same-origin ephemeral 127.0.0.1:0 HTTP server for serving index.html and token-authenticated binary frame piping. */
import fs from "node:fs";
import http from "node:http";
import crypto from "node:crypto";

const DEFAULT_MAX_FRAME_BYTES = 256 * 1024 * 1024; // 256 MB cap (4K RGBA16F is ~66 MB)

function safeTokenMatch(got, expected) {
  if (typeof got !== "string" || !got) return false;
  const a = Buffer.from(got, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class PipeServer {
  constructor(indexHtmlPath) {
    this.indexHtmlPath = indexHtmlPath;
    this.token = crypto.randomBytes(32).toString("hex");
    this.server = null;
    this.port = 0;
    this.baseUrl = "";
    this.jobs = new Map();
    this._htmlBuf = null;
    this._htmlMtime = 0;
  }

  _getHtml() {
    const st = fs.statSync(this.indexHtmlPath);
    if (!this._htmlBuf || st.mtimeMs !== this._htmlMtime) {
      this._htmlBuf = fs.readFileSync(this.indexHtmlPath);
      this._htmlMtime = st.mtimeMs;
    }
    return this._htmlBuf;
  }

  registerJob(jobId, handlers) {
    this.jobs.set(jobId, handlers);
  }

  unregisterJob(jobId) {
    this.jobs.delete(jobId);
  }

  async start() {
    if (this.server) return this.baseUrl;
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch((err) => {
        const status = (err && err.statusCode) ? err.statusCode : 500;
        if (!res.headersSent) {
          res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(String(err && err.message ? err.message : err));
        } else {
          try { res.end(); } catch (_) {}
        }
      });
    });
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60000;
    this.server.keepAliveTimeout = 60000;

    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const addr = this.server.address();
    this.port = addr.port;
    this.baseUrl = `http://127.0.0.1:${this.port}`;
    return this.baseUrl;
  }

  _checkToken(req, res) {
    const got = req.headers["x-bendr-token"];
    if (!safeTokenMatch(got, this.token)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return false;
    }
    return true;
  }

  async _readBody(req, maxBytes = DEFAULT_MAX_FRAME_BYTES) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        throw Object.assign(new Error(`Frame payload exceeds cap (${maxBytes} bytes)`), { statusCode: 413 });
      }
      chunks.push(chunk);
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  }

  async _handle(req, res) {
    const urlPath = (req.url || "/").split("?")[0];

    if (req.method === "GET" && (urlPath === "/" || urlPath === "/index.html")) {
      const html = this._getHtml();
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": html.length,
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (urlPath.startsWith("/pipe/")) {
      if (!this._checkToken(req, res)) return;
      const parts = urlPath.split("/").filter(Boolean); // ["pipe", "in"|"out"|"still", jobId, ...]
      const dir = parts[1];
      const jobId = parts[2];
      const job = this.jobs.get(jobId);
      if (!job) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Unknown or expired job");
        return;
      }

      if (dir === "in" && req.method === "GET" && parts.length === 5) {
        const ch = parts[3];
        if (!/^\d+$/.test(parts[4])) {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Invalid frame index");
          return;
        }
        const frameIdx = parseInt(parts[4], 10);
        const buf = await job.onInputFrame(ch, frameIdx);
        if (!buf) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": buf.length,
        });
        res.end(buf);
        return;
      }

      if (dir === "still" && req.method === "GET" && parts.length === 5) {
        const ch = parts[3];
        const key = parts[4];
        const buf = await job.onStillFrame(ch, key);
        if (!buf) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": buf.length,
        });
        res.end(buf);
        return;
      }

      if (dir === "out" && req.method === "POST" && parts.length === 4) {
        if (!/^\d+$/.test(parts[3])) {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Invalid frame index");
          return;
        }
        const frameIdx = parseInt(parts[3], 10);
        const maxBytes = job.expectedOutBytes ? job.expectedOutBytes + 65536 : DEFAULT_MAX_FRAME_BYTES;
        const buf = await this._readBody(req, maxBytes);
        await job.onOutputFrame(frameIdx, buf);
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": 2 });
        res.end("ok");
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }

  async close() {
    this.jobs.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}
