/* Zero-dependency FCPXML (v1.9-v1.11) spine cut boundary extractor for declarative BENDR __flush events. */

/**
 * Parse an FCPXML rational or decimal time string (e.g. "3600/2400s", "1001/24000s", "0s", "12.5s").
 * Returns finite seconds as a number, or null if invalid.
 */
export function parseFcpTime(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  const body = s.endsWith("s") ? s.slice(0, -1).trim() : s;
  const slash = body.indexOf("/");
  if (slash >= 0) {
    const num = Number(body.slice(0, slash));
    const den = Number(body.slice(slash + 1));
    if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
    return num / den;
  }
  const val = Number(body);
  return Number.isFinite(val) ? val : null;
}

function decodeXmlEntities(str) {
  return String(str).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const cp = parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    const cp = parseInt(ent.slice(1), 10);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
  });
}

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([A-Za-z_][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

const ATTR_SRC = `(?:[^>"'/]|"[^"]*"|'[^']*'|\\/(?!>))*`;
const SPINE_ITEM_TAGS = new Set([
  "asset-clip", "clip", "mc-clip", "ref-clip", "sync-clip", "video", "title", "gap", "audition", "transition",
]);

function stripCommentsAndCdata(xmlText) {
  return xmlText
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/**
 * Extract the inner XML of the selected <spine>...</spine> block.
 * Prefers <project> timelines over <resources> compound-clip spines when no project filter is specified.
 */
function findSpineBody(xmlText, projectName) {
  const clean = stripCommentsAndCdata(xmlText);
  // Match only non-self-closing <project ...>...</project> blocks.
  const projRe = new RegExp(`<project\\b(${ATTR_SRC})(?<!\\/)>([\\s\\S]*?)<\\/project>`, "gi");
  let searchSpace = null;

  if (projectName) {
    let pm;
    while ((pm = projRe.exec(clean)) !== null) {
      const attrs = parseAttrs(pm[1]);
      if (attrs.name && attrs.name.toLowerCase().includes(String(projectName).toLowerCase())) {
        searchSpace = pm[2];
        break;
      }
    }
    if (!searchSpace) {
      throw new Error(`FCPXML project not found matching "${projectName}"`);
    }
  } else {
    // Prefer the first <project> timeline rather than compound-clip <spine>s inside <resources>.
    const pm = projRe.exec(clean);
    searchSpace = pm ? pm[2] : clean;
  }

  const openRe = new RegExp(`<spine\\b(${ATTR_SRC})(\\/?)>`, "i");
  const openMatch = openRe.exec(searchSpace);
  if (!openMatch) {
    throw new Error("FCPXML contains no <spine> element");
  }
  // Resolve enclosing <sequence tcStart="..."> immediately preceding the selected <spine>, if any.
  let tcStart = null;
  const beforeSpine = searchSpace.slice(0, openMatch.index);
  const seqRe = new RegExp(`<sequence\\b(${ATTR_SRC})(?<!\\/)>`, "gi");
  let sm;
  let lastSeq = null;
  while ((sm = seqRe.exec(beforeSpine)) !== null) lastSeq = sm;
  if (lastSeq) {
    const sa = parseAttrs(lastSeq[1]);
    if (sa.tcStart !== undefined) {
      const parsed = parseFcpTime(sa.tcStart);
      if (parsed !== null) tcStart = parsed;
    }
  }
  if (openMatch[2] === "/") {
    return { body: "", tcStart }; // Self-closing empty <spine/>
  }

  const startIdx = openMatch.index + openMatch[0].length;
  const tagRe = new RegExp(`<(\\/?)spine\\b(${ATTR_SRC})(\\/?)>`, "gi");
  tagRe.lastIndex = startIdx;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(searchSpace)) !== null) {
    const isClose = m[1] === "/";
    const isSelf = m[3] === "/";
    if (isClose) {
      depth--;
      if (depth === 0) return { body: searchSpace.slice(startIdx, m.index), tcStart };
    } else if (!isSelf) {
      depth++;
    }
  }
  throw new Error("Malformed FCPXML: unclosed <spine> element");
}

/**
 * Extract cut timestamps (in seconds relative to spine start) from FCPXML text.
 * Returns { cuts: number[], spineDuration: number, clipCount: number }.
 */
export function extractFcpxmlCuts(xmlText, opts = {}) {
  if (typeof xmlText !== "string" || !xmlText.trim()) {
    throw new Error("FCPXML input is empty");
  }
  const { body: spineBody, tcStart } = findSpineBody(xmlText, opts.project || null);
  if (!spineBody.trim()) {
    return { cuts: [], spineDuration: 0, clipCount: 0 };
  }

  const tagRe = new RegExp(`<(\\/?)([A-Za-z_][\\w:-]*)(${ATTR_SRC})(\\/?)>`, "g");

  let depth = 0;
  let spineOrigin = tcStart;
  let cursor = 0;
  const rawBoundaries = [];
  const transitions = [];
  let clipCount = 0;
  let m;

  while ((m = tagRe.exec(spineBody)) !== null) {
    const isClose = m[1] === "/";
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || "";
    const isSelfClose = m[4] === "/";

    if (isClose) {
      if (depth > 0) depth--;
      continue;
    }

    if (depth === 0 && SPINE_ITEM_TAGS.has(tag)) {
      const attrs = parseAttrs(attrStr);
      const off = parseFcpTime(attrs.offset);
      const dur = parseFcpTime(attrs.duration);

      if (tag === "transition") {
        if (off !== null && dur !== null && dur > 0) {
          if (spineOrigin === null) spineOrigin = off;
          const relStart = off - spineOrigin;
          const relEnd = relStart + dur;
          const relMid = relStart + dur * 0.5;
          transitions.push({ start: relStart, end: relEnd, mid: relMid });
          cursor = Math.max(cursor, relEnd);
        }
      } else {
        if (off !== null) {
          if (spineOrigin === null) spineOrigin = off;
          const relStart = off - spineOrigin;
          if (relStart > 1e-5) rawBoundaries.push(relStart);
          if (dur !== null && dur > 0) {
            cursor = Math.max(cursor, relStart + dur);
            rawBoundaries.push(relStart + dur);
          } else {
            cursor = Math.max(cursor, relStart);
          }
        } else if (dur !== null && dur > 0) {
          if (spineOrigin === null) spineOrigin = 0;
          if (cursor > 1e-5) rawBoundaries.push(cursor);
          cursor += dur;
          rawBoundaries.push(cursor);
        }
        clipCount++;
      }
    }

    if (!isSelfClose) depth++;
  }

  const spineDuration = +cursor.toFixed(6);

  // Suppress clip boundaries that sit at a transition's start/end in favor of a single transition midpoint flush.
  const filtered = rawBoundaries.filter((t) => {
    for (const tr of transitions) {
      if (Math.abs(t - tr.start) < 1e-3 || Math.abs(t - tr.end) < 1e-3) return false;
    }
    return true;
  });
  for (const tr of transitions) {
    if (tr.mid > 1e-5) filtered.push(tr.mid);
  }

  filtered.sort((a, b) => a - b);
  const cuts = [];
  for (const t of filtered) {
    if (t <= 1e-5) continue;
    if (spineDuration > 0 && t >= spineDuration - 1e-5) continue;
    if (cuts.length && Math.abs(t - cuts[cuts.length - 1]) < 1e-4) continue;
    cuts.push(+t.toFixed(6));
  }

  return { cuts, spineDuration, clipCount };
}
