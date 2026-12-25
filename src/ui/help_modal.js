/* Built-in manual modal, live search filter, TOC navigation, and per-section reference view. */
import { SECTIONS, PLIST } from "../core/params.js";
import { SECHELP, PHELP } from "../core/help.js";
import { hooks } from "../core/hooks.js";

export function openSectionHelp(id) {
  const box = document.getElementById("helpSection");
  const body = document.getElementById("helpBody");
  const toc = document.getElementById("helpToc");
  if (!box) return;
  const sec = SECTIONS.find((x) => x.id === id);
  box.innerHTML = "";
  const h = document.createElement("h3");
  h.textContent = sec ? sec.name : id.toUpperCase();
  box.appendChild(h);
  if (SECHELP[id]) {
    const p0 = document.createElement("p");
    p0.textContent = SECHELP[id];
    box.appendChild(p0);
  }
  for (const p of PLIST) {
    if (p.sec !== id) continue;
    const row = document.createElement("div");
    row.className = "hsparam";
    const nm = document.createElement("div");
    nm.className = "hsname";
    nm.textContent = p.name;
    const bd = document.createElement("div");
    bd.className = "hsbody";
    bd.textContent = PHELP[p.id] || "";
    row.appendChild(nm);
    row.appendChild(bd);
    box.appendChild(row);
  }
  const back = document.createElement("button");
  back.textContent = "\u2039 THE WHOLE MANUAL";
  back.style.marginTop = "12px";
  back.onclick = () => {
    box.classList.remove("on");
    body.style.display = "";
    if (toc) toc.style.display = "";
  };
  box.appendChild(back);
  box.classList.add("on");
  body.style.display = "none";
  if (toc) toc.style.display = "none";
  document.getElementById("help").classList.add("show");
  document.getElementById("helpBox").scrollTop = 0;
}

export function initHelpUI() {
  const help = document.getElementById("help");
  const box = document.getElementById("helpBox");
  const body = document.getElementById("helpBody");
  const toc = document.getElementById("helpToc");
  const sec = document.getElementById("helpSection");
  const search = document.getElementById("helpSearch");
  if (!help || !body) return;
  const close = () => { help.classList.remove("show"); };
  const closeBtn = document.getElementById("helpClose");
  if (closeBtn) closeBtn.onclick = close;
  help.addEventListener("click", (e) => { if (e.target === help) close(); });
  const heads = Array.prototype.slice.call(body.querySelectorAll("h3"));
  for (const h of heads) {
    const b = document.createElement("button");
    b.textContent = h.textContent;
    b.onclick = () => { h.scrollIntoView({ block: "start" }); };
    toc.appendChild(b);
  }
  search.addEventListener("keydown", (e) => e.stopPropagation());
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    let group = null;
    const groups = [];
    for (const node of Array.prototype.slice.call(body.children)) {
      if (node.tagName === "H3") { group = [node]; groups.push(group); }
      else if (group) group.push(node);
      else groups.push([node]);
    }
    for (const g of groups) {
      const text = g.map((n) => n.textContent).join(" ").toLowerCase();
      const hit = !q || text.indexOf(q) >= 0;
      for (const n of g) n.classList.toggle("nomatch", !hit);
    }
    toc.style.display = q ? "none" : "";
  });

  const openHelp = () => {
    sec.classList.remove("on");
    body.style.display = "";
    toc.style.display = "";
    search.value = "";
    search.dispatchEvent(new Event("input"));
    help.classList.add("show");
    box.scrollTop = 0;
  };
  hooks.openHelp = openHelp;
  window.__openHelp = openHelp;

  const hbTop = document.getElementById("btnHelpTop");
  if (hbTop) hbTop.onclick = openHelp;
  const hb = document.getElementById("btnHelp");
  if (hb) hb.onclick = openHelp;
}
