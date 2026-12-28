// Generates docs/research/workspace-concept-map.html from live workspace launcher config via extract.mjs.
// Run from anywhere: node docs/research/concept-map/build.mjs [--out PATH]
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scopeSkillsPrompt } from "./prompts.mjs";
import { buildGraph, WORKSPACE_ROOT } from "./extract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const graphPath = argVal("--graph", "");
const outPath = argVal("--out", path.join(HERE, "..", "workspace-concept-map.html"));

const css = fs.readFileSync(path.join(HERE, "style.css"), "utf8");
const clientJs = fs.readFileSync(path.join(HERE, "client.js"), "utf8");
const orig = JSON.parse(fs.readFileSync(path.join(HERE, "concept-data.json"), "utf8"));
const graph = graphPath ? JSON.parse(fs.readFileSync(graphPath, "utf8")) : buildGraph(WORKSPACE_ROOT);

const byType = (t) => graph.nodes.filter((n) => n.type === t);
const usedModels = byType("model").filter((n) => (n.detail.referencedCount || 0) > 0).length;

// Only the 6 structural concepts live on the canvas now.
const STRUCT_IDS = ["agent-definition", "skill", "model", "tool", "harness", "surface"];
const structSet = new Set(STRUCT_IDS);
const concepts = STRUCT_IDS.map((id) => {
  const c = orig.CONCEPTS.find((x) => x.id === id);
  return { ...c, title: c.title.join(" "), box: { x: 0, y: 0, w: 336, h: 86 }, today: "" };
});

const TODAY = {
  "agent-definition": "Today: 6 AGENT.md + 1 collab agent",
  skill: `Today: ${byType("skill").filter((n) => n.detail.origin === "workspace").length} workspace + ${byType("skill").filter((n) => n.detail.origin === "private").length} private`,
  model: `Today: ${byType("model").length} enabled · ${usedModels} in use`,
  tool: "Today: 12 tools (3 via MCP) + 1 MCP server",
  harness: `Today: Pi · ${byType("extension").length} local extensions · ${byType("package").length} packages`,
  surface: `Today: Zellij · ${byType("surface").length} config artifacts · off by default`,
};
concepts.forEach((c) => { c.today = TODAY[c.id] || `Today: ${c.inst}`; });

const conceptLinks = orig.LINKS.filter((l) => structSet.has(l[0]) && structSet.has(l[1]));

// Static concept edges among the 6 structural concepts only (drawn on concept focus).
const STATIC_SPECS = [
  { from: "agent-definition", to: "skill", label: "bundles" },
  { from: "agent-definition", to: "model", label: "runs on" },
  { from: "skill", to: "harness", label: "loads into context" },
  { from: "harness", to: "model", label: "calls" },
  { from: "harness", to: "tool", label: "invokes", both: true },
  { from: "harness", to: "agent-definition", label: "drives loop" },
  { from: "surface", to: "harness", label: "steers & inspects", both: true },
];

// Which concept owns which instance type (canonical single home).
const OWNER_CONCEPT = {
  definition: "agent-definition",
  skill: "skill",
  model: "model",
  tool: "tool",
  root: "agent-definition",
  package: "harness",
  extension: "harness",
  surface: "surface",
  mcp: "tool",
};

// MCP server exposed tools, derived from the URL tools= param in pi/mcp.json.
const mcpConfig = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, "pi/mcp.json"), "utf8"));
const MCP_SERVER_NAME = "parallel-mcp-custom";
const MCP_EXPOSED = (() => {
  const url = new URL(mcpConfig.mcpServers[MCP_SERVER_NAME].url);
  const prefix = "mcp__" + MCP_SERVER_NAME.replaceAll("-", "_") + "__";
  return (url.searchParams.get("tools") || "").split(",").map((s) => s.trim()).filter(Boolean)
    .map((name) => ({ name, piTool: prefix + name, id: "__mcptool:" + name }));
})();

// MCP-exposed tools become real canonical tool cards in the tool stack.
for (const t of MCP_EXPOSED) {
  graph.nodes.push({
    id: "tool:" + t.piTool, type: "tool", name: t.piTool, label: t.name,
    subtitle: "via parallel-mcp-custom (MCP)", origin: "mcp", filePath: "pi/mcp.json",
    badges: ["MCP"], summary: {},
    detail: { mcpServer: "parallel-mcp-custom", piToolName: t.piTool, declaredByDefinitions: [] }
  });
  graph.edges.push({
    source: "mcp:parallel-mcp-custom", target: "tool:" + t.piTool,
    kind: "mcp-exposes-tool", explicit: true, modes: ["subagent", "root"], label: "exposes"
  });
}

const samplePrompts = {};
for (const def of byType("definition")) {
  const d = def.detail;
  const targets = d.skillsPresent ? d.skills : ["mode-clarify", "skill-writing"];
  try { samplePrompts[def.id] = scopeSkillsPrompt(graph, def.name, targets); }
  catch { samplePrompts[def.id] = ""; }
}

const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");
const trunc = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const shortModel = (m) => String(m || "").replace(/^opencode-go\//, "");

function conceptSVG(c) {
  return `<g class="node s concept-box" data-id="${esc(c.id)}" data-cat="structural" tabindex="0" role="button" aria-label="${esc(c.title)}">`
    + `<rect class="box" x="0" y="0" width="336" height="86" rx="10"/>`
    + `<rect class="accent-bar" x="12" y="12" width="4" height="62" rx="2"/>`
    + `<text class="title" font-size="15.5" x="26" y="29">${esc(c.title)}</text>`
    + `<text class="gloss" font-size="11.5" x="26" y="50">${esc(c.gloss)}</text>`
    + `<text class="inst" font-size="12" x="26" y="70">${esc(c.today)}</text></g>`;
}

function instCardContent(n) {
  const d = n.detail || {}, s = n.summary || {};
  if (n.type === "definition") {
    const privTag = (d.privateSkills && d.privateSkills.length) ? "+priv skill"
      : (d.privateTools && d.privateTools.length) ? "+priv tool" : "";
    const skillsShort = d.skillsPresent ? `skills: ${(d.skills || []).length}` : "7 skills";
    const subText = `${(d.declaredTools || []).length} tools · mcp ${(d.mcp || []).length ? d.mcp.join(",") : "off"}`;
    return `<text class="inst-title" font-size="13.5" x="20" y="24">${esc(n.name)}</text>`
      + (privTag ? `<text class="inst-tag" font-size="10" x="324" y="23" text-anchor="end">${esc(privTag)}</text>` : "")
      + `<g class="both-row"><rect x="20" y="34" width="40" height="17" rx="4" fill="#059669"/>`
      + `<text x="40" y="46" text-anchor="middle" font-size="10" font-weight="700" fill="#ffffff">both</text>`
      + `<text class="sub-line-text" font-size="11.5" x="68" y="46.5" fill="var(--ink)">${esc(trunc(shortModel(d.model) + " · " + skillsShort, 36))}</text></g>`
      + `<g class="sub-row"><rect x="20" y="57" width="34" height="17" rx="4" fill="#7c3aed"/>`
      + `<text x="37" y="69" text-anchor="middle" font-size="10" font-weight="700" fill="#ffffff">sub</text>`
      + `<text font-size="11.5" x="62" y="69.5" fill="var(--muted)">${esc(trunc(subText, 38))}</text></g>`;
  }
  if (n.type === "model") {
    const used = (d.referencedCount || 0) > 0;
    const label = (d.isRootDefault ? "★ " : "") + (d.shortName || shortModel(n.label));
    return `<text class="inst-title" font-size="10.5" x="12" y="16">${esc(trunc(label, 23))}</text>`
      + `<text class="${used ? "inst-sub used-line" : "inst-micro"}" font-size="10" x="12" y="32">${used ? "used ×" + d.referencedCount : "unused"}${d.isRootDefault ? " · root default" : ""}</text>`;
  }
  if (n.type === "skill") {
    if (d.origin === "private") {
      return `<text class="inst-title" font-size="12" x="16" y="20.5">refactoring</text>`
        + `<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">private · architect</text>`;
    }
    return `<text class="inst-title" font-size="12" x="16" y="20.5">${esc(n.label)}</text>`
      + `<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">×${(d.inheritedByDefinitions || []).length} inherit</text>`;
  }
  if (n.type === "root") {
    return `<text class="inst-title" font-size="13.5" x="20" y="24">collab agent</text>`
      + `<text class="inst-tag" font-size="10" x="324" y="23" text-anchor="end">pi/settings.json</text>`
      + `<g class="both-row"><rect x="20" y="34" width="40" height="17" rx="4" fill="#059669"/>`
      + `<text x="40" y="46" text-anchor="middle" font-size="10" font-weight="700" fill="#ffffff">both</text>`
      + `<text class="sub-line-text" font-size="11.5" x="68" y="46.5" fill="var(--ink)">muse-ember-1.1 · root default</text></g>`
      + `<g class="sub-row"><rect x="20" y="57" width="34" height="17" rx="4" fill="#7c3aed"/>`
      + `<text x="37" y="69" text-anchor="middle" font-size="10" font-weight="700" fill="#ffffff">sub</text>`
      + `<text font-size="11.5" x="62" y="69.5" fill="var(--muted)">4 pkgs · +codemode</text></g>`;
  }
  if (n.type === "tool") {
    if (n.origin === "mcp") {
      return `<text class="inst-title" font-size="12" x="14" y="21.5">${esc(trunc(n.label, 19))}</text>`
        + `<text class="inst-tag" font-size="10" x="153" y="21" text-anchor="end">MCP</text>`;
    }
    const count = s.declaredByCount ?? (d.declaredByDefinitions || []).length;
    return `<text class="inst-title" font-size="12" x="14" y="21.5">${esc(trunc(n.name, 19))}</text>`
      + `<text class="inst-tag" font-size="10" x="153" y="21" text-anchor="end">${count === 0 ? "priv" : "×" + count}</text>`;
  }
  if (n.type === "package") {
    let pl = n.label.replace(/^npm:/, "");
    const vat = pl.lastIndexOf("@");
    if (vat > 0) pl = pl.slice(0, vat);
    if (pl.charAt(0) === "@" && pl.indexOf("/") >= 0) pl = pl.slice(pl.indexOf("/") + 1);
    if (!pl) pl = n.label;
    return `<text class="inst-title" font-size="11.5" x="16" y="20.5">${esc(trunc(pl, 36))}</text>`
      + `<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">pkg</text>`;
  }
  if (n.type === "extension") {
    return `<text class="inst-title" font-size="12" x="16" y="17">${esc(trunc(n.label, 30))}</text>`
      + `<text class="inst-tag" font-size="10" x="326" y="17" text-anchor="end">ext</text>`
      + `<text class="inst-sub" font-size="10.5" x="16" y="33">${esc(trunc(n.subtitle, 42))}</text>`;
  }
  if (n.type === "surface") {
    return `<text class="inst-title" font-size="12" x="16" y="21.5">${esc(trunc(n.label, 36))}</text>`
      + `<text class="inst-tag" font-size="10" x="326" y="21" text-anchor="end">zellij</text>`;
  }
  if (n.type === "mcp") {
    return `<text class="inst-title" font-size="11.5" x="16" y="20.5">${esc(trunc(n.label, 36))}</text>`
      + `<text class="inst-tag" font-size="10" x="326" y="20.5" text-anchor="end">MCP · 1 user</text>`;
  }
  return `<text class="inst-title" font-size="12" x="14" y="21">${esc(n.label)}</text>`;
}

const CARD_DIM = {
  definition: { w: 336, h: 86 },
  model: { w: 163, h: 40 },
  skill: { w: 336, h: 32 },
  root: { w: 336, h: 86 },
  tool: { w: 163, h: 34 },
  package: { w: 336, h: 32 },
  extension: { w: 336, h: 40 },
  surface: { w: 336, h: 34 },
  mcp: { w: 336, h: 32 },
};

function instSVG(n) {
  const dim = CARD_DIM[n.type];
  const isModel = n.type === "model";
  const used = isModel && (n.detail.referencedCount || 0) > 0;
  const unused = isModel && !used;
  const boxCls = "box inst-box" + (used ? " used" : "") + (unused ? " unused" : "")
    + (n.type === "skill" && n.detail.origin === "private" ? " private" : "");
  const accentH = dim.h - 14;
  return `<g class="inst-node ${esc(n.type)}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(n.label)}" style="display:none">`
    + `<rect class="${boxCls}" x="0" y="0" width="${dim.w}" height="${dim.h}" rx="8"/>`
    + `<rect class="inst-accent" x="5" y="7" width="3.5" height="${accentH}" rx="2"/>`
    + instCardContent(n) + `</g>`;
}

const stackBarHTML = STRUCT_IDS
  .map((id) => `<g class="stack-bar" data-concept-bar="${id}" tabindex="0" role="button" aria-label="Toggle instances for ${esc(id)}">`
    + `<rect class="deck-rect deck-2" x="8" y="7" width="320" height="26" rx="7"/>`
    + `<rect class="deck-rect deck-1" x="4" y="3.5" width="328" height="27" rx="7"/>`
    + `<rect class="bar-box" x="0" y="0" width="336" height="28" rx="7"/>`
    + `<text class="bar-label" x="14" y="19" font-size="11.5">▸ Show instances</text></g>`)
  .join("\n");

const jsonScript = (id, obj) =>
  `<script type="application/json" id="${id}">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Workspace concept map - progressive stacks</title>
<style>
${css}
:root { --sim: #15803d; --mcp: #9333ea; }
html[data-theme="dark"] { --sim: #4ade80; --mcp: #c084fc; }
.wrap { max-width: 1840px; }
.banner { margin-top: 10px; display: inline-block; font-size: 12.5px; font-weight: 600; color: var(--s-accent); background: var(--s-soft); border: 1px solid var(--s-border); border-radius: 999px; padding: 4px 12px; }
.controls-line { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; margin: 0 0 14px; font-size: 13px; color: var(--muted); }
.controls-line label { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.controls-line select { font: inherit; font-size: 13px; color: var(--ink); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; }
.controls-line button.sim { border-color: var(--sim); color: var(--sim); font-weight: 600; }
.controls-line button.sim[aria-pressed="true"] { background: var(--sim); color: #fff; }
.layout { display: flex; gap: 16px; align-items: flex-start; }
.map-area { flex: 1; min-width: 0; }
.map-canvas { min-width: 0; }
.inspector { width: 384px; flex: 0 0 384px; position: sticky; top: 16px; max-height: calc(100vh - 32px); overflow-y: auto;
  background: var(--surface); border: 1px solid var(--border); border-radius: 14px; box-shadow: var(--shadow); padding: 18px 20px; }
.inspector h2 { font-size: 19px; margin: 0 0 6px; letter-spacing: -0.01em; }
.inspector h3 { font-size: 13.5px; margin: 16px 0 8px; }
.inspector p { font-size: 13.5px; }
.inspector .today-line { color: var(--s-accent); font-weight: 600; font-size: 13px; }
.kv { display: grid; grid-template-columns: 126px 1fr; gap: 5px 12px; font-size: 12.5px; margin: 10px 0; }
.kv dt { color: var(--faint); } .kv dd { margin: 0; color: var(--ink); word-break: break-word; }
.field-row { padding: 7px 0; border-bottom: 1px solid var(--border); }
.field-name { font-size: 12.5px; font-weight: 600; color: var(--ink); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.field-val { font-size: 12.5px; color: var(--muted); margin-top: 3px; word-break: break-word; }
.mtag { display: inline-block; font-size: 10.5px; font-weight: 700; color: #ffffff; border-radius: 4px; padding: 1.5px 7px; margin-left: 8px; font-family: inherit; white-space: nowrap; vertical-align: 1px; }
.mtag.both { background: #059669; } .mtag.sub { background: #7c3aed; } .mtag.priv { background: #b91c1c; }
.mode-badge-row { display: flex; flex-wrap: wrap; gap: 10px; margin: 8px 0 4px; font-size: 12px; color: var(--muted); align-items: center; }
.mode-badge-row .mtag { margin-left: 0; }
.root-note { border: 1.5px solid #7c3aed; background: rgba(124, 58, 237, 0.08); color: var(--ink); border-radius: 10px; padding: 10px 12px; font-size: 12.5px; line-height: 1.45; margin: 10px 0; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; word-break: break-word; background: var(--surface-soft); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
.sim-banner { border: 1.5px solid var(--sim); color: var(--sim); font-weight: 700; border-radius: 10px; padding: 9px 12px; font-size: 13px; margin-bottom: 12px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
textarea.prompt { width: 100%; height: 190px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; line-height: 1.45;
  color: var(--ink); background: var(--surface-soft); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
details.prompt-box { margin-top: 12px; } details.prompt-box summary { cursor: pointer; font-weight: 600; font-size: 13.5px; margin-bottom: 8px; }
.copy-status { font-size: 12px; color: var(--c-accent); margin-left: 8px; }
.note { font-size: 12.5px; color: var(--muted); background: var(--surface-soft); border: 1px solid var(--border); border-radius: 10px; padding: 9px 12px; line-height: 1.45; }
.rel-chip { display: inline-flex; gap: 5px; align-items: center; margin: 3px 4px 3px 0; padding: 4px 9px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-soft); color: var(--ink); font-size: 12px; cursor: pointer; }
.rel-chip:hover { border-color: var(--s-accent); }
.rel-list { display: flex; flex-wrap: wrap; }
@media (max-width: 1200px) { .layout { flex-direction: column; } .inspector { width: auto; flex: none; position: static; max-height: none; } }

/* Concept boxes & stack bars */
.stack-bar { cursor: pointer; outline: none; }
.stack-bar .bar-box { fill: var(--s-soft); stroke: var(--s-border); stroke-width: 1.1; }
.stack-bar .deck-rect { fill: var(--surface); stroke: var(--s-border); stroke-width: 1; }
.stack-bar[data-open="true"] .deck-rect { display: none; }
.stack-bar .bar-label { fill: var(--s-accent); font-weight: 650; }
.stack-bar .bar-chevron { fill: var(--s-accent); font-weight: 700; }
.stack-bar:hover .bar-box { stroke-width: 2; }

/* Instance cards */
.inst-node { cursor: pointer; outline: none; }
.inst-node .inst-box { fill: var(--surface); stroke: var(--border); stroke-width: 1.2; }
.inst-node .inst-box.used { fill: var(--s-soft); stroke: var(--s-accent); stroke-width: 1.6; }
.inst-node .inst-box.unused { fill: var(--surface-soft); }
.inst-node .inst-box.private { stroke-dasharray: 5 3; stroke: var(--c-accent); }
.inst-node.definition .inst-accent { fill: var(--s-accent); }
.inst-node.skill .inst-accent { fill: var(--c-accent); }
.inst-node.model .inst-accent { fill: var(--s-accent); }
.inst-node.root .inst-accent { fill: var(--p-accent); }
.inst-node.tool .inst-accent { fill: var(--p-accent); }
.inst-node.package .inst-accent, .inst-node.mcp .inst-accent { fill: var(--mcp); }
.inst-title { fill: var(--ink); font-weight: 650; }
.inst-sub { fill: var(--muted); } .inst-sub.used-line { fill: var(--s-accent); font-weight: 700; }
.inst-micro { fill: var(--faint); } .inst-tag { fill: var(--faint); font-weight: 600; }
.inst-node:hover .inst-box { stroke: var(--s-accent); }
.inst-node.selected .inst-box { stroke-width: 3; stroke: var(--edge-hi); }
.inst-node.related .inst-box { stroke-width: 2; stroke: var(--s-accent); }
.inst-node.dimmed-inst { opacity: 0.6; }
.mode-root .sub-row { opacity: 0.26; }


/* Edges */
.inst-edge { fill: none; stroke: var(--edge); stroke-width: 1.8; }
.inst-edge.layer { opacity: 0.38; }
.inst-edge.focused { stroke-width: 2.6; opacity: 1; }
.inst-edge.incoming { stroke-dasharray: 3 4; }
.inst-edge.kind-uses-model, .inst-edge.kind-root-default-model { stroke: var(--s-accent); }
.inst-edge.kind-declares-tool, .inst-edge.kind-private-tool-file, .inst-edge.kind-root-default-tool { stroke: #7c3aed; }
.inst-edge.kind-loads-skill-private { stroke: var(--c-accent); }
.inst-edge.kind-declares-mcp, .inst-edge.kind-root-package, .inst-edge.kind-mcp-exposes-tool { stroke: var(--mcp); }
.inst-edge.kind-inherits-skill-discovery { stroke: var(--c-accent); stroke-dasharray: 5 4; opacity: 0.55; }
.inst-edge.kind-inherits-skill-discovery.focused { opacity: 0.7; }
.inst-node.sim-target .inst-box { stroke: var(--sim); stroke-width: 2.5; }
.inst-edge.sim-edge { stroke: var(--sim); stroke-width: 3; stroke-dasharray: 8 4; opacity: 1; }
.inst-edge-label { font-size: 11px; font-weight: 600; fill: var(--ink); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; stroke-linejoin: round; }
.arr-head { fill: var(--edge); } .arr-head-hi { fill: var(--edge-hi); } .arr-head-sim { fill: var(--sim); }
.edge-label { font-weight: 600; fill: var(--muted); paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; }
.edge.dimmed, .node.dimmed { opacity: 0.2; }
.edge-label.dimmed { opacity: 0.2; }
.legend-title { fill: var(--ink); font-weight: 700; font-size: 13px; }
.legend-line { fill: var(--muted); font-size: 11.5px; }
#concept-svg { touch-action: none; cursor: grab; }
#concept-svg.dragging { cursor: grabbing; }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <div class="eyebrow">Concept model · Agent workspace</div>
      <h1>Workspace structure and live launcher config</h1>
      <p class="lede">The 6 structural concepts of the workspace, with real declared instances tucked into stacks beneath each concept. No arrows at rest: click a concept or a card to see only its links; click a card to draw links to its dependency cards.</p>
      <div><span class="banner">Declared launcher config · not live session state</span></div>
      <div class="mode-badge-row" aria-label="Mode badge key">
        <span><span class="mtag both">both modes</span> model · thinking · skills (both talk_to_agent and peer root)</span>
        <span><span class="mtag sub">subagent only</span> subagent.tools · subagent.mcp · max_turns enforcement</span>
        <span><span class="mtag priv">-e both</span> private tools loaded by file path</span>
      </div>
    </div>
    <div class="controls">
      <button type="button" class="btn" id="collapse-all">Collapse all</button>
      <button type="button" class="btn" id="expand-all">Expand all</button>
      <button type="button" class="btn" id="theme-toggle" aria-pressed="false">Dark mode</button>
    </div>
  </header>

  <div class="controls-line" aria-label="Map controls">
    <label>Mode
      <select id="mode-select">
        <option value="all" selected>All modes</option>
        <option value="subagent">talk_to_agent (subagent)</option>
        <option value="root">Peer root (bench agent)</option>
      </select>
    </label>
    <label><input type="checkbox" id="context-toggle"> Harness + Surface</label>
    <button type="button" class="btn sim" id="simulate-btn" aria-pressed="false">Simulate: scope architect to 2 skills</button>
  </div>

  <div class="layout">
    <div class="map-area">
      <div class="map-card">
        <div class="map-toolbar">
          <div class="legend">
            <span class="legend-item"><span class="line-sample"></span>Concept relationship</span>
            <span class="legend-item"><span class="line-sample" style="border-color:var(--s-accent)"></span>Declared model / skill link</span>
            <span class="legend-item"><span class="line-sample cross" style="border-color:var(--sim)"></span>Simulation preview</span>
          </div>
          <span class="map-hint">Click ▸ bar to expand a stack · click card to draw links to its dependencies · drag / wheel to pan &amp; zoom</span>
          <span style="display:inline-flex;gap:6px">
            <button type="button" class="btn" id="zoom-out" aria-label="Zoom out">−</button>
            <button type="button" class="btn" id="zoom-fit">Fit</button>
            <button type="button" class="btn" id="zoom-in" aria-label="Zoom in">+</button>
          </span>
        </div>
        <div class="map-scroll">
          <div class="map-canvas">
            <svg id="concept-svg" viewBox="0 0 1488 980" role="group" aria-label="Workspace concept and instance map">
              <defs>
                <marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arr-head" d="M0 0L10 5L0 10z"/></marker>
                <marker id="arr-hi" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arr-head-hi" d="M0 0L10 5L0 10z"/></marker>
                <marker id="arr-sim" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arr-head-sim" d="M0 0L10 5L0 10z"/></marker>
              </defs>
              <g id="viewport">
                <rect id="svg-bg" x="-4000" y="-4000" width="12000" height="12000" fill="transparent"/>
                <g id="edges-static"></g>
                <g id="edges-dynamic"></g>
                <g id="instance-edges"></g>
                <g id="instance-nodes">
${graph.nodes.map(instSVG).join("\n")}
                </g>
                <g id="concept-nodes">
${concepts.map(conceptSVG).join("\n")}
                </g>
                <g id="stack-bars">
${stackBarHTML}
                </g>
                <g id="legend-card">
                  <rect x="24" y="192" width="336" height="268" rx="12" fill="var(--surface)" stroke="var(--border)"/>
                  <text class="legend-title" x="42" y="222">Progressive disclosure</text>
                  <text class="legend-line" x="42" y="248">▸ Bars stack child cards under a concept.</text>
                  <text class="legend-line" x="42" y="268">Click a card to draw links to its model,</text>
                  <text class="legend-line" x="42" y="286">skills, tools, and other dependencies.</text>
                  <text class="legend-line" x="42" y="312" font-weight="700" fill="var(--ink)">Launch-mode badges on cards &amp; fields</text>
                  <rect x="42" y="325" width="38" height="17" rx="4" fill="#059669"/>
                  <text x="1165" y="337" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">both</text>
                  <text class="legend-line" x="1192" y="338">Both talk_to_agent and peer root</text>
                  <rect x="42" y="351" width="34" height="17" rx="4" fill="#7c3aed"/>
                  <text x="1163" y="363" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">sub</text>
                  <text class="legend-line" x="1192" y="364">subagent.*: peer root ignores these</text>
                  <text class="legend-line" x="42" y="390">Switch Mode to Peer root to dim purple</text>
                  <text class="legend-line" x="42" y="408">rows and filter links to root argv.</text>
                  <text class="legend-line" x="42" y="434" font-weight="700" fill="var(--ink)">★ = root default model · Declared config</text>
                </g>
                <g id="edges-static-labels"></g>
              </g>
            </svg>
          </div>
        </div>
      </div>
    </div>
    <aside class="inspector" id="inspector" aria-live="polite"></aside>
  </div>

  <footer>Structural concepts and declared launcher config · Single-file offline HTML · Source: agents/, pi/</footer>
</div>

${jsonScript("graph-data", graph)}
${jsonScript("concept-data", { concepts, links: conceptLinks, staticSpecs: STATIC_SPECS, ownerConcept: OWNER_CONCEPT })}
${jsonScript("instance-data", { samplePrompts, cardDim: CARD_DIM, mcpExposed: MCP_EXPOSED })}

<script>
${clientJs}</script>
</body>
</html>
`;

new vm.Script(clientJs, { filename: "client.js" });
fs.writeFileSync(outPath, html);
console.log("wrote " + outPath + " (" + html.length + " bytes, nodes=" + graph.nodes.length + ")");
