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
  harness: "Today: Pi · 4 packages",
  surface: "Today: Zellij (TUI)",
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

const stackBarHTML = STRUCT_IDS.filter((id) => id !== "surface")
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
                  <rect x="1128" y="192" width="336" height="268" rx="12" fill="var(--surface)" stroke="var(--border)"/>
                  <text class="legend-title" x="1146" y="222">Progressive disclosure</text>
                  <text class="legend-line" x="1146" y="248">▸ Bars stack child cards under a concept.</text>
                  <text class="legend-line" x="1146" y="268">Click a card to draw links to its model,</text>
                  <text class="legend-line" x="1146" y="286">skills, tools, and other dependencies.</text>
                  <text class="legend-line" x="1146" y="312" font-weight="700" fill="var(--ink)">Launch-mode badges on cards &amp; fields</text>
                  <rect x="1146" y="325" width="38" height="17" rx="4" fill="#059669"/>
                  <text x="1165" y="337" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">both</text>
                  <text class="legend-line" x="1192" y="338">Both talk_to_agent and peer root</text>
                  <rect x="1146" y="351" width="34" height="17" rx="4" fill="#7c3aed"/>
                  <text x="1163" y="363" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">sub</text>
                  <text class="legend-line" x="1192" y="364">subagent.*: peer root ignores these</text>
                  <text class="legend-line" x="1146" y="390">Switch Mode to Peer root to dim purple</text>
                  <text class="legend-line" x="1146" y="408">rows and filter links to root argv.</text>
                  <text class="legend-line" x="1146" y="434" font-weight="700" fill="var(--ink)">★ = root default model · Declared config</text>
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
(function () {
  "use strict";
  var SVGNS = "http://www.w3.org/2000/svg";
  var graph = JSON.parse(document.getElementById("graph-data").textContent);
  var conceptData = JSON.parse(document.getElementById("concept-data").textContent);
  var instanceData = JSON.parse(document.getElementById("instance-data").textContent);
  var concepts = conceptData.concepts, LINKS = conceptData.links, STATIC_SPECS = conceptData.staticSpecs;
  var OWNER_CONCEPT = conceptData.ownerConcept, PROMPTS = instanceData.samplePrompts, CARD_DIM = instanceData.cardDim;
  var MCP_EXPOSED = instanceData.mcpExposed || [];
  var MCP_TOOL_IDS = MCP_EXPOSED.map(function (t) { return "tool:" + t.piTool; });
  var nodeById = {}, conceptById = {}, ownerConceptOf = {};
  graph.nodes.forEach(function (n) { nodeById[n.id] = n; ownerConceptOf[n.id] = OWNER_CONCEPT[n.type]; });
  concepts.forEach(function (c) { conceptById[c.id] = c; });

  var COL_X = { 1: 24, 2: 392, 3: 760, 4: 1128 };
  var COL_ORDER = {
    1: ["agent-definition"],
    2: ["skill", "model"],
    3: ["tool", "harness"],
    4: ["surface"]
  };
  var CHILDREN_OF = {
    "agent-definition": ["root:collaborator"].concat(graph.nodes.filter(function (n) { return n.type === "definition"; }).sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (n) { return n.id; })),
    "skill": graph.nodes.filter(function (n) { return n.type === "skill" && n.detail.origin === "workspace"; }).sort(function (a, b) { return a.label.localeCompare(b.label); }).map(function (n) { return n.id; })
      .concat(graph.nodes.filter(function (n) { return n.type === "skill" && n.detail.origin !== "workspace"; }).map(function (n) { return n.id; })),
    "model": graph.nodes.filter(function (n) { return n.type === "model"; }).sort(function (a, b) {
      return ((b.detail.referencedCount || 0) - (a.detail.referencedCount || 0)) || a.label.localeCompare(b.label);
    }).map(function (n) { return n.id; }),
    "tool": graph.nodes.filter(function (n) { return n.type === "tool" && MCP_TOOL_IDS.indexOf(n.id) < 0; }).sort(function (a, b) {
      return ((b.summary.declaredByCount || 0) - (a.summary.declaredByCount || 0)) || a.name.localeCompare(b.name);
    }).map(function (n) { return n.id; }).concat(["mcp:parallel-mcp-custom"]).concat(MCP_TOOL_IDS),
    "harness": graph.nodes.filter(function (n) { return n.type === "package"; }).map(function (n) { return n.id; })
  };
  var BAR_LABELS = {
    "agent-definition": ["6 definitions + collab agent", "6 definitions + collab agent"],
    "skill": ["7 workspace + 1 private skills", "8 skill cards"],
    "model": ["12 models (3 in use)", "12 model cards"],
    "tool": ["12 tools (3 via MCP) + 1 MCP server", "12 tools (3 via MCP) + 1 MCP server"],
    "harness": ["4 packages", "4 package cards"]
  };

  var ARCH = "definition:architect";
  var SIM_TARGETS = ["skill:mode-clarify", "skill:skill-writing"];
  var WS_SKILL_IDS = CHILDREN_OF.skill.filter(function (id) { return nodeById[id].detail.origin === "workspace"; });

  // Default: only the Agent definition stack is open (collab agent + 6 definitions); no focus, no arrows.
  var state = {
    selType: null, selId: null, mode: "all",
    expandedConcepts: { "agent-definition": true },
    simulate: false,
    tx: 0, ty: 0, k: 1
  };

  var POS = {}, CONCEPT_POS = {}, BAR_POS = {};
  var svg = document.getElementById("concept-svg");
  var viewport = document.getElementById("viewport");
  var staticG = document.getElementById("edges-static");
  var staticLabelsG = document.getElementById("edges-static-labels");
  var edgesDynamic = document.getElementById("edges-dynamic");
  var instEdges = document.getElementById("instance-edges");
  var inspector = document.getElementById("inspector");

  var esc = function (s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };
  var el = function (tag, attrs, text) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  };
  function placeGroup(id, x, y, visible) {
    var g = document.querySelector('#instance-nodes .inst-node[data-id="' + id + '"]');
    if (!g) return;
    g.setAttribute("transform", "translate(" + x + "," + y + ")");
    g.style.display = visible ? "" : "none";
  }

  function modePass(e) {
    if (state.mode === "all") return true;
    return (e.modes || []).indexOf(state.mode) >= 0;
  }
  function incidentEdges(id) {
    return graph.edges.filter(function (e) { return e.source === id || e.target === id; });
  }
  function shortPkg(id) { var s = id.replace(/^package:/, "").replace(/^npm:/, ""); var vat = s.lastIndexOf("@"); if (vat > 0) s = s.slice(0, vat); if (s.charAt(0) === "@" && s.indexOf("/") >= 0) s = s.slice(s.indexOf("/") + 1); return s || id; }


  function computeLayout() {
    Object.keys(POS).forEach(function (k) { delete POS[k]; });
    Object.keys(BAR_POS).forEach(function (k) { delete BAR_POS[k]; });
    graph.nodes.forEach(function (n) { placeGroup(n.id, 0, 0, false); });

    var maxBottom = 800;
    for (var col = 1; col <= 4; col++) {
      var cursor = 80;
      COL_ORDER[col].forEach(function (cid) {
        var box = { x: COL_X[col], y: cursor, w: 336, h: 86 };
        CONCEPT_POS[cid] = box;
        conceptById[cid].box = box;
        var cg = document.querySelector('#concept-nodes .concept-box[data-id="' + cid + '"]');
        if (cg) cg.setAttribute("transform", "translate(" + box.x + "," + box.y + ")");
        cursor += 86;

        if (CHILDREN_OF[cid]) {
          var open = !!state.expandedConcepts[cid];
          var barRect = { x: box.x, y: cursor + 5, w: 336, h: 28 };
          BAR_POS[cid] = barRect;
          var bg = document.querySelector('.stack-bar[data-concept-bar="' + cid + '"]');
          bg.setAttribute("transform", "translate(" + barRect.x + "," + barRect.y + ")");
          bg.setAttribute("data-open", open ? "true" : "false");
          bg.style.display = "";
          var lbl = bg.querySelector(".bar-label");
          if (cid === "tool" && state.mode === "root") {
            lbl.textContent = (open ? "▾ " : "▸ ") + "12 subagent tools + MCP (ignored in peer root)";
          } else if (open) {
            lbl.textContent = "▾ " + BAR_LABELS[cid][0];
          } else {
            lbl.textContent = "▸ Show " + BAR_LABELS[cid][0];
          }
          cursor = barRect.y + 28;

          if (open) {
            cursor += 10;
            var startY = cursor;
            if (cid === "model" || cid === "tool") {
              var dimW = 163, strideX = 173;
              var h = cid === "model" ? 40 : 34, strideY = cid === "model" ? 46 : 40;
              if (cid === "model") {
                var gridIds = CHILDREN_OF[cid].filter(function (nid) { return nodeById[nid].type !== "mcp"; });
                var mcpIds = CHILDREN_OF[cid].filter(function (nid) { return nodeById[nid].type === "mcp"; });
                gridIds.forEach(function (nid, i) {
                  var colIdx = i % 2, rowIdx = Math.floor(i / 2);
                  var px = box.x + colIdx * strideX, py = startY + rowIdx * strideY;
                  POS[nid] = { x: px, y: py, w: dimW, h: h };
                  placeGroup(nid, px, py, true);
                });
                var rows = Math.ceil(gridIds.length / 2);
                cursor = gridIds.length ? startY + (rows - 1) * strideY + h : startY;
                mcpIds.forEach(function (nid) {
                  var nn2 = nodeById[nid], md = CARD_DIM[nn2.type];
                  cursor += 9;
                  POS[nid] = { x: box.x, y: cursor, w: md.w, h: md.h };
                  placeGroup(nid, box.x, cursor, true);
                  cursor += md.h;
                });
              } else {
                // Tool: pack consecutive non-mcp runs in the 2-col grid; each mcp node closes the run, sits full-width, and starts a fresh run.
                var runStart = startY, runIdx = 0, curY = startY, bottomY = startY;
                CHILDREN_OF[cid].forEach(function (nid) {
                  var nn3 = nodeById[nid];
                  if (nn3.type === "mcp") {
                    if (runIdx > 0) curY = runStart + (Math.ceil(runIdx / 2) - 1) * strideY + h + 9;
                    var md3 = CARD_DIM[nn3.type];
                    POS[nid] = { x: box.x, y: curY, w: md3.w, h: md3.h };
                    placeGroup(nid, box.x, curY, true);
                    bottomY = curY + md3.h;
                    curY = bottomY + 9;
                    runStart = curY; runIdx = 0;
                  } else {
                    var tpx = box.x + (runIdx % 2) * strideX, tpy = runStart + Math.floor(runIdx / 2) * strideY;
                    POS[nid] = { x: tpx, y: tpy, w: dimW, h: h };
                    placeGroup(nid, tpx, tpy, true);
                    bottomY = tpy + h;
                    runIdx++;
                  }
                });
                cursor = bottomY;
              }
            } else {
              CHILDREN_OF[cid].forEach(function (nid, i) {
                var nn = nodeById[nid], d = CARD_DIM[nn.type];
                var py = cursor;
                POS[nid] = { x: box.x, y: py, w: d.w, h: d.h };
                placeGroup(nid, box.x, py, true);
                cursor = py + d.h + 9;
              });
              cursor -= 9;
            }
            maxBottom = Math.max(maxBottom, cursor);
          }
          maxBottom = Math.max(maxBottom, BAR_POS[cid].y + 28);
          cursor += 26;
        } else {
          cursor += 22;
        }
        maxBottom = Math.max(maxBottom, box.y + box.h);
      });
    }

    // Legend card sits directly below the surface concept box in col 4.
    var legY = CONCEPT_POS.surface.y + 112;
    document.getElementById("legend-card").setAttribute("transform", "translate(0," + (legY - 192) + ")");
    maxBottom = Math.max(maxBottom, legY + 268);

    var totalH = Math.max(860, Math.ceil((maxBottom + 24) / 20) * 20);
    svg.setAttribute("viewBox", "0 0 1488 " + totalH);
  }


  function rectOf(id) {
    if (POS[id]) return POS[id];
    if (CONCEPT_POS[id]) return CONCEPT_POS[id];
    return null;
  }
  function endpointRect(id) {
    if (POS[id]) return POS[id];
    var oc = ownerConceptOf[id];
    if (oc && BAR_POS[oc]) return BAR_POS[oc];
    if (oc && CONCEPT_POS[oc]) return CONCEPT_POS[oc];
    return null;
  }
  function ports(a, b) {
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2, bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
    if (a.x + a.w <= b.x + 4) return { x1: a.x + a.w, y1: acy, x2: b.x, y2: bcy, horiz: true };
    if (b.x + b.w <= a.x + 4) return { x1: a.x, y1: acy, x2: b.x + b.w, y2: bcy, horiz: true };
    if (bcy >= acy) return { x1: acx, y1: a.y + a.h, x2: bcx, y2: b.y, horiz: false };
    return { x1: acx, y1: a.y, x2: bcx, y2: b.y + b.h, horiz: false };
  }
  function curveD(p) {
    var dist = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
    var off = Math.max(30, Math.min(120, dist * 0.35));
    if (p.horiz) return "M" + p.x1 + " " + p.y1 + " C " + (p.x1 + (p.x2 >= p.x1 ? off : -off)) + " " + p.y1 + ", " + (p.x2 + (p.x2 >= p.x1 ? -off : off)) + " " + p.y2 + ", " + p.x2 + " " + p.y2;
    return "M" + p.x1 + " " + p.y1 + " C " + p.x1 + " " + (p.y1 + (p.y2 >= p.y1 ? off : -off)) + ", " + p.x2 + " " + (p.y2 + (p.y2 >= p.y1 ? -off : off)) + ", " + p.x2 + " " + p.y2;
  }
  function bezierAt(p, c1, c2, t) {
    var u = 1 - t;
    return { x: u*u*u*p.x1 + 3*u*u*t*c1.x + 3*u*t*t*c2.x + t*t*t*p.x2, y: u*u*u*p.y1 + 3*u*u*t*c1.y + 3*u*t*t*c2.y + t*t*t*p.y2 };
  }
  function pathPoints(p) {
    var dist = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
    var off = Math.max(30, Math.min(120, dist * 0.35));
    var c1 = p.horiz ? { x: p.x1 + (p.x2 >= p.x1 ? off : -off), y: p.y1 } : { x: p.x1, y: p.y1 + (p.y2 >= p.y1 ? off : -off) };
    var c2 = p.horiz ? { x: p.x2 + (p.x2 >= p.x1 ? -off : off), y: p.y2 } : { x: p.x2, y: p.y2 + (p.y2 >= p.y1 ? -off : off) };
    return { c1: c1, c2: c2 };
  }
  function drawEdge(parent, aRect, bRect, opts) {
    var d = curveD(ports(aRect, bRect));
    var attrs = { d: d, "class": opts.cls, "data-kind": opts.kind || "", "marker-end": "url(#" + (opts.marker || "arr") + ")" };
    if (opts.source) attrs["data-source"] = opts.source;
    if (opts.target) attrs["data-target"] = opts.target;
    if (opts.sim) attrs["data-sim"] = "true";
    var path = el("path", attrs);
    parent.appendChild(path);
    if (opts.label) path.appendChild(el("title", {}, opts.label));
    return path;
  }

  var PLACED_LABELS = [];
  function labelBoxHits(x, y, label) {
    var w = label.length * 6.4 + 10, h = 16;
    var lr = { x: x - w / 2, y: y - 12, w: w, h: h };
    var hit = function (r) { return lr.x < r.x + r.w + 4 && lr.x + lr.w > r.x - 4 && lr.y < r.y + r.h + 3 && lr.y + lr.h > r.y - 3; };
    for (var p = 0; p < PLACED_LABELS.length; p++) if (hit(PLACED_LABELS[p])) return true;
    for (var k in CONCEPT_POS) if (hit(CONCEPT_POS[k])) return true;
    for (var j in POS) if (hit(POS[j])) return true;
    for (var b in BAR_POS) if (hit(BAR_POS[b])) return true;
    var legY = CONCEPT_POS.surface.y + 112;
    if (hit({ x: 1128, y: legY, w: 336, h: 268 })) return true;
    return false;
  }
  function bestLabelSpot(candidates, label) {
    for (var i = 0; i < candidates.length; i++) {
      if (!labelBoxHits(candidates[i].x, candidates[i].y, label)) return candidates[i];
    }
    return candidates[0];
  }

  function renderStaticEdges() {
    while (staticG.firstChild) staticG.removeChild(staticG.firstChild);
    while (staticLabelsG.firstChild) staticLabelsG.removeChild(staticLabelsG.firstChild);
    PLACED_LABELS = [];
    if (state.selType !== "concept" || !state.selId) return;
    STATIC_SPECS.filter(function (spec) { return spec.from === state.selId || spec.to === state.selId; }).forEach(function (spec) {
      var a = CONCEPT_POS[spec.from], b = CONCEPT_POS[spec.to];
      if (!a || !b) return;
      var d, labelPt;
      if (spec.topArc) {
        var x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
        var peakY = Math.min(a.y, b.y) - 40;
        d = "M" + x1 + " " + y1 + " C " + (x1 + 130) + " " + peakY + ", " + (x2 - 130) + " " + peakY + ", " + x2 + " " + y2;
        labelPt = bestLabelSpot([{ x: (x1 + x2) / 2, y: peakY + 6 }], spec.label);
      } else {
        var p = ports(a, b), cc = pathPoints(p);
        d = curveD(p);
        var cands = [];
        if (Math.abs(a.y - b.y) < 10) {
          var gx = a.x < b.x ? (a.x + a.w + b.x) / 2 : (b.x + b.w + a.x) / 2;
          cands.push({ x: gx, y: Math.min(a.y, b.y) - 10 });
        }
        var ts = [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8, 0.14, 0.86];
        ts.forEach(function (t) {
          var q = bezierAt(p, cc.c1, cc.c2, t);
          [-10, -22, -38, 12, 26, -56, 42, -76, 62].forEach(function (dy) {
            [-48, 0, 48].forEach(function (dx) { cands.push({ x: q.x + dx, y: q.y + dy }); });
          });
        });
        labelPt = bestLabelSpot(cands, spec.label);
      }
      var pathEl = el("path", { "class": "edge", "data-from": spec.from, "data-to": spec.to, d: d, "marker-end": "url(#arr)" });
      if (spec.both) pathEl.setAttribute("marker-start", "url(#arr)");
      pathEl.appendChild(el("title", {}, spec.label));
      staticG.appendChild(pathEl);
      var lw = spec.label.length * 6.4 + 10;
      PLACED_LABELS.push({ x: labelPt.x - lw / 2, y: labelPt.y - 12, w: lw, h: 16 });
      var lb = el("text", { "class": "edge-label", "data-from": spec.from, "data-to": spec.to, "font-size": 11.5, x: Math.round(labelPt.x), y: Math.round(labelPt.y), "text-anchor": "middle" }, spec.label);
      staticLabelsG.appendChild(lb);
    });
  }

  function focusEdgePasses(e, sel) {
    if (!modePass(e)) return false;
    if (e.explicit) {
      var other = e.source === sel ? e.target : e.source;
      if (other && nodeById[other] && nodeById[other].type === "package" && e.kind !== "root-package") return false;
      return true;
    }
    if (e.kind === "inherits-skill-discovery" && e.source === sel) {
      if (state.simulate && sel === ARCH) return false;
      return true;
    }
    return false;
  }

  function renderInstanceEdges() {
    while (instEdges.firstChild) instEdges.removeChild(instEdges.firstChild);
    var drawn = {};
    var draw = function (e) {
      var key = e.source + "|" + e.target + "|" + e.kind;
      if (drawn[key]) return;
      var cls = "inst-edge kind-" + e.kind + " focused";
      if (e.target === state.selId) cls += " incoming";
      var a = endpointRect(e.source), b = endpointRect(e.target);
      if (!a || !b) return;
      drawn[key] = drawEdge(instEdges, a, b, { cls: cls, kind: e.kind, source: e.source, target: e.target,
        marker: e.kind === "inherits-skill-discovery" ? "arr" : "arr-hi",
        label: e.kind + " \u00b7 " + (e.label || "") + " \u00b7 modes: " + (e.modes || []).join(",") });
    };
    if (state.selType === "instance" && state.selId) {
      var sel = state.selId;
      var inc = incidentEdges(sel).filter(function (e) { return focusEdgePasses(e, sel); });
      // Dashed discovery bundle first so solid links sit on top.
      inc.filter(function (e) { return e.kind === "inherits-skill-discovery"; }).forEach(draw);
      inc.filter(function (e) { return e.kind !== "inherits-skill-discovery"; }).forEach(draw);
    }
    if (state.simulate && state.selType === "instance" && state.selId === ARCH) {
      SIM_TARGETS.forEach(function (tid) {
        var a = POS[ARCH], b = POS[tid];
        if (a && b) drawEdge(instEdges, a, b, { cls: "inst-edge sim-edge", kind: "simulated-skill", sim: true, source: ARCH, target: tid, marker: "arr-sim", label: "Simulated: skills -> " + nodeById[tid].label });
      });
    }
  }

  function relatedConceptIds(id) {
    var out = [];
    LINKS.forEach(function (l) { if (l[0] === id) out.push(l[1]); if (l[1] === id) out.push(l[0]); });
    return out;
  }
  function renderDynamicEdges() {
    // Concept focus draws only STATIC_SPECS via renderStaticEdges; no dynamic layer.
    while (edgesDynamic.firstChild) edgesDynamic.removeChild(edgesDynamic.firstChild);
  }

  function updateClasses() {
    document.body.classList.toggle("mode-root", state.mode === "root");
    var selConceptLinks = state.selType === "concept" ? relatedConceptIds(state.selId) : null;
    document.querySelectorAll("#concept-nodes .node").forEach(function (g) {
      var id = g.getAttribute("data-id");
      g.classList.toggle("dimmed", !!selConceptLinks && id !== state.selId && selConceptLinks.indexOf(id) < 0);
      g.classList.toggle("selected", state.selType === "concept" && id === state.selId);
    });
    document.querySelectorAll("#edges-static .edge").forEach(function (p) {
      var inc = selConceptLinks && (p.getAttribute("data-from") === state.selId || p.getAttribute("data-to") === state.selId);
      p.classList.toggle("dimmed", !!selConceptLinks && !inc);
      p.classList.toggle("hl", !!inc);
    });
    document.querySelectorAll("#edges-static-labels .edge-label").forEach(function (lb) {
      var inc = selConceptLinks && (lb.getAttribute("data-from") === state.selId || lb.getAttribute("data-to") === state.selId);
      lb.classList.toggle("dimmed", !!selConceptLinks && !inc);
    });

    var related = null;
    if (state.selType === "instance" && state.selId) {
      related = {};
      incidentEdges(state.selId).forEach(function (e) {
        related[e.source] = true; related[e.target] = true;
      });
      related[state.selId] = true;
      if (state.simulate && state.selId === ARCH) {
        WS_SKILL_IDS.forEach(function (id) { if (SIM_TARGETS.indexOf(id) < 0) delete related[id]; });
        SIM_TARGETS.forEach(function (id) { related[id] = true; });
      }
    }
    document.querySelectorAll("#instance-nodes .inst-node").forEach(function (g) {
      var id = g.getAttribute("data-id");
      g.classList.toggle("selected", state.selType === "instance" && id === state.selId);
      g.classList.toggle("related", !!related && related[id] && id !== state.selId);
      g.classList.toggle("dimmed-inst", !!related && !related[id]);
      g.classList.toggle("sim-target", state.simulate && (id === SIM_TARGETS[0] || id === SIM_TARGETS[1]));
    });

  }

  function refresh() {
    computeLayout();
    renderStaticEdges();
    renderInstanceEdges();
    renderDynamicEdges();
    updateClasses();
  }

  // ---------- inspector ----------
  function chipsFor(ids) {
    return ids.map(function (id) {
      var n = nodeById[id];
      var label = n ? (n.type === "definition" ? n.name : n.label) : id;
      return '<button type="button" class="rel-chip" data-inst="' + esc(id) + '">' + esc(label) + "</button>";
    }).join("");
  }
  function kv(rows) {
    return '<dl class="kv">' + rows.map(function (r) {
      return "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1] == null ? "" : r[1]) + "</dd>";
    }).join("") + "</dl>";
  }
  function simBanner() {
    if (!state.simulate) return "";
    return '<div class="sim-banner" id="sim-banner"><span>Simulation preview · no files changed</span>'
      + '<button type="button" class="btn" id="reset-sim">Reset simulation</button></div>';
  }
  function launchFieldsByMode(d, defId) {
    var mcpVal = (d.mcp && d.mcp.length) ? d.mcp.join(", ") : "[] (--no-mcp in subagent; ignored in peer root)";
    var skillVal = (state.simulate && defId === ARCH)
      ? "SIMULATION PREVIEW: skills: [mode-clarify, skill-writing] (--no-skills on, discovery off)"
      : d.skillsPresent
      ? "Explicit skills: " + ((d.skills || []).join(", ") || "[] (none)") + " — workspace discovery off (--no-skills)."
      : "Inherits all 7 workspace skills via pi/skills discovery (skills field omitted; --no-skills absent).";
    var rows = [
      ["model", '<span class="mtag both">both modes</span>', d.model || ""],
      ["thinking", '<span class="mtag both">both modes</span>', d.thinking || "(default)"],
      ["skills", '<span class="mtag both">both modes</span>', skillVal],
      ["subagent.tools", '<span class="mtag sub">subagent only</span>', (d.declaredTools || []).join(", ") || "unset"],
      ["subagent.mcp", '<span class="mtag sub">subagent only</span>', mcpVal],
      ["subagent.max_turns", '<span class="mtag sub">subagent only</span>', (d.maxTurns || "") + " (enforced only in talk_to_agent; validated in both modes)"],
      ["private tools", '<span class="mtag priv">loaded via -e (both)</span>', (d.privateTools || []).join(", ") || "none"],
      ["private skills", '<span class="mtag both">both modes</span>', (d.privateSkills || []).join(", ") || "none"]
    ];
    return rows.map(function (r) {
      return '<div class="field-row"><div class="field-name">' + esc(r[0]) + r[1] + '</div><div class="field-val">' + esc(r[2]) + "</div></div>";
    }).join("");
  }
  function definitionInspector(n) {
    var d = n.detail;
    var rootNote = state.mode === "root"
      ? '<div class="root-note" id="root-mode-note"><b>Peer root mode:</b> subagent.tools and subagent.mcp are ignored by root argv; subagent.max_turns is validated but not enforced. Root argv carries no --tools / --no-mcp flags. Private tools still load via -e, and model / thinking / skills still apply.</div>'
      : "";
    var html = simBanner()
      + '<div class="detail-head"><span class="tag s">definition</span><h2>' + esc(n.name) + "</h2></div>"
      + '<p class="detail-inst">' + esc(n.filePath || "") + "</p>"
      + '<p class="detail-desc">' + esc(d.description || "") + "</p>"
      + rootNote
      + "<h3>Launch fields by mode</h3>" + launchFieldsByMode(d, n.id)
      + "<h3>Compiled subagent tool allowlist</h3><div class='mono'>" + esc(d.compiledToolsCsv || "") + "</div>"

    html += '<details class="prompt-box" open><summary>Generated prompt preview (skills scoping sample)</summary>'
      + '<textarea class="prompt" id="prompt-preview" readonly>' + esc(PROMPTS[n.id] || "") + "</textarea>"
      + '<div style="margin-top:8px"><button type="button" class="btn" id="copy-prompt">Copy prompt</button><span class="copy-status" id="copy-status"></span></div></details>';
    return html;
  }
  function genericInspector(n) {
    var d = n.detail || {}, s = n.summary || {};
    var rows = Object.keys(s).map(function (k) { return [k, Array.isArray(s[k]) ? s[k].join(", ") : s[k]]; });
    var html = simBanner()
      + '<div class="detail-head"><span class="tag s">' + esc(n.type) + "</span><h2>" + esc(n.label) + "</h2></div>"
      + (n.filePath ? '<p class="detail-inst">' + esc(n.filePath) + "</p>" : "")
      + (n.subtitle ? '<p class="detail-desc">' + esc(n.subtitle) + "</p>" : "")
      + (n.type === "mcp" ? "" : kv(rows));
    var chips = [], lines = [];
    if (n.type === "model") {
      var usedBy = (d.referencedByDefinitions || []).map(function (x) { return x.indexOf(":") >= 0 ? x : "definition:" + x; });
      lines.push("<p>Used by " + usedBy.length + " definition" + (usedBy.length === 1 ? "" : "s") + (d.isRootDefault ? " · ★ root default" : "") + "</p>");
      chips = chips.concat(usedBy);
    } else if (n.type === "skill") {
      if (d.description) lines.push('<p class="detail-desc">' + esc(d.description) + "</p>");
      var inh = (d.inheritedByDefinitions || []).map(function (x) { return x.indexOf(":") >= 0 ? x : "definition:" + x; });
      if (inh.length) lines.push("<p>Inherited by:</p>");
      chips = chips.concat(inh);
      if (d.ownerDefinition) chips.push("definition:" + d.ownerDefinition);
    } else if (n.type === "tool") {
      if (n.origin === "mcp") lines.push("<p>Exposed by MCP server <code>parallel-mcp-custom</code> as <code>" + esc(d.piToolName || n.name) + "</code> (via <code>pi/mcp.json</code>).</p>");
      var decl = (d.declaredByDefinitions || []).map(function (x) { return x.indexOf(":") >= 0 ? x : "definition:" + x; });
      lines.push(decl.length ? "<p>Declared in <code>subagent.tools</code> (subagent launches only) by:</p>" : "<p>Private tool loaded via <code>-e</code> file path.</p>");
      chips = chips.concat(decl);
    } else if (n.type === "mcp") {
      chips = (d.declaredByDefinitions || []).map(function (x) { return "definition:" + x; });
      var toolLines = MCP_EXPOSED.map(function (t) { return "<code>" + esc(t.piTool) + "</code>"; }).join("<br>");
      lines.push("<h3>Exposed tools (3)</h3>" + toolLines);
      lines.push("<p>Wildcard allowlist pattern: <code>" + esc(d.toolPattern || "mcp__parallel_mcp_custom__*") + "</code>. Exposed via <code>pi/mcp.json</code> URL <code>tools=</code> param (web_search, web_fetch, web_decisions).</p>");
      lines.push("<p>Declared by <code>researcher</code> via <code>subagent.mcp</code> " + '<span class="mtag sub">subagent only</span>' + " (ignored by peer root). The other 5 definitions pass <code>--no-mcp</code> in subagent mode.</p>");
    } else if (n.type === "root") {
      chips = [];
      lines.push("<p>Provenance: <code>pi/settings.json</code></p>");
      lines.push(kv([
        ["default model", (d.defaultModelRaw || "muse-ember-1.1") + " (resolved " + (d.defaultModelResolved || "opencode-go/muse-ember-1.1") + ")"],
        ["thinking", d.defaultThinkingLevel || "medium"],
        ["defaultTools", JSON.stringify(d.defaultToolsRaw || ["+codemode"])],
        ["packages", (d.packageSpecs || []).map(shortPkg).join(", ")],
        ["skill discovery", "7 workspace skills (default, via pi/skills)"]
      ]));
      lines.push('<p class="note">Prompt-scoping prompts apply to AGENT.md definitions, not to the root collaborator, so there is no generated skills prompt here.</p>');
    }
    var incident = incidentEdges(n.id).filter(function (e) { return e.explicit; });
    incident.forEach(function (e) { var o = e.source === n.id ? e.target : e.source; if (chips.indexOf(o) < 0) chips.push(o); });
    html += lines.join("") + (chips.length ? '<h3>Related</h3><div class="rel-list">' + chipsFor(chips) + "</div>" : "");
    return html;
  }
  function conceptInspector(c) {
    var rel = [];
    LINKS.forEach(function (l) {
      if (l[0] === c.id) rel.push({ id: l[1], verb: l[2] });
      if (l[1] === c.id) rel.push({ id: l[0], verb: l[2] });
    });
    var childIds = CHILDREN_OF[c.id] || [];
    var open = !!state.expandedConcepts[c.id];
    return simBanner()
      + '<div class="detail-head"><span class="tag s">structural concept</span><h2>' + esc(c.title) + "</h2></div>"
      + '<p class="today-line">' + esc(c.today) + "</p>"
      + '<p class="detail-desc">' + esc(c.desc) + "</p>"
      + (childIds.length
          ? '<h3>Stacked instances</h3><p>' + (open ? "Expanded on canvas below this concept." : "Collapsed under this concept (" + childIds.length + " cards).") + '</p>'
            + '<p><button type="button" class="btn" id="toggle-concept-stack" data-cid="' + esc(c.id) + '">' + (open ? "Collapse stack" : "Expand stack (" + childIds.length + ")") + "</button></p>"
            + (open ? '<div class="rel-list">' + chipsFor(childIds) + "</div>" : "")
          : "")
      + '<h3>Related concepts</h3><div class="rel-list">'
      + rel.map(function (r) {
          var t = conceptById[r.id];
          return '<button type="button" class="rel-chip" data-concept="' + esc(r.id) + '"><span class="verb">' + esc(r.verb) + '</span><span class="dir">→</span>' + esc(t ? t.title : r.id) + "</button>";
        }).join("")
      + '</div><p style="margin-top:14px"><button type="button" class="btn" id="trace-reset">Clear trace</button></p>';
  }
  function renderInspector() {
    if (state.selType === "concept" && conceptById[state.selId]) {
      inspector.innerHTML = conceptInspector(conceptById[state.selId]); return;
    }
    if (state.selType === "instance" && nodeById[state.selId]) {
      var n = nodeById[state.selId];
      inspector.innerHTML = n.type === "definition" ? definitionInspector(n) : genericInspector(n); return;
    }
    inspector.innerHTML = simBanner()
      + "<h2>Inspector</h2>"
      + "<p>Click any card to draw links to its dependency cards (models, skills, tools, MCP servers, packages). Stack bars open a concept's full card stack.</p>"
      + kv([["definitions", "6 AGENT.md + 1 collab agent"], ["skills", "7 workspace + 1 private"], ["models", "12 enabled · 3 in use"],
          ["tools", "12 tools (3 via MCP) + 1 MCP server"], ["packages", 4], ["mcp servers", 1]])
      + '<p class="note">Stacks stay closed unless needed. Use <b>Collapse all</b> for the pure 6-concept map.</p>';
  }

  function ensureDepStacksOpen(id) {
    var oc = ownerConceptOf[id];
    if (oc) state.expandedConcepts[oc] = true;
    incidentEdges(id).forEach(function (e) {
      if (!focusEdgePasses(e, id)) return;
      if (ownerConceptOf[e.source]) state.expandedConcepts[ownerConceptOf[e.source]] = true;
      if (ownerConceptOf[e.target]) state.expandedConcepts[ownerConceptOf[e.target]] = true;
    });
  }
  function selectConcept(id) {
    state.selType = "concept"; state.selId = id;
    refresh(); renderInspector();
  }
  function selectInstance(id) {
    var n = nodeById[id]; if (!n) return;
    state.selType = "instance"; state.selId = id;
    ensureDepStacksOpen(id);
    refresh(); renderInspector();
  }
  function clearAll() {
    state.selType = null; state.selId = null;
    if (state.simulate) setSimulate(false);
    refresh(); renderInspector();
  }
  function setSimulate(on) {
    state.simulate = on;
    var btn = document.getElementById("simulate-btn");
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "Reset simulation" : "Simulate: scope architect to 2 skills";
    if (on) {
      state.selType = "instance"; state.selId = ARCH;
      ["agent-definition", "skill", "model", "tool"].forEach(function (cid) { state.expandedConcepts[cid] = true; });
      ensureDepStacksOpen(ARCH);
    }
    refresh(); renderInspector();
  }

  // ---------- wiring (event delegation handles re-rendered nodes) ----------
  svg.addEventListener("click", function (ev) {
    var bar = ev.target.closest ? ev.target.closest(".stack-bar") : null;
    if (bar) {
      ev.stopPropagation();
      var cid = bar.getAttribute("data-concept-bar");
      state.expandedConcepts[cid] = !state.expandedConcepts[cid];
      refresh(); renderInspector(); return;
    }
    var inst = ev.target.closest ? ev.target.closest(".inst-node") : null;
    if (inst) {
      ev.stopPropagation();
      var iid = inst.getAttribute("data-id");
      if (state.selType === "instance" && state.selId === iid) { clearAll(); return; }
      selectInstance(iid);
      return;
    }
    var conc = ev.target.closest ? ev.target.closest(".concept-box") : null;
    if (conc) {
      ev.stopPropagation();
      var cid2 = conc.getAttribute("data-id");
      if (state.selType === "concept" && state.selId === cid2) clearAll();
      else selectConcept(cid2);
      return;
    }
    // Empty canvas background clears focus back to zero arrows.
    state.selType = null; state.selId = null;
    refresh(); renderInspector();
  });

  document.querySelectorAll("#collapse-all").forEach(function (b) {
    b.addEventListener("click", function () {
      state.expandedConcepts = {}; state.selType = null; state.selId = null;
      refresh(); renderInspector();
    });
  });
  document.getElementById("expand-all").addEventListener("click", function () {
    Object.keys(CHILDREN_OF).forEach(function (cid) { state.expandedConcepts[cid] = true; });
    refresh(); renderInspector();
  });
  document.getElementById("theme-toggle").addEventListener("click", function () {
    var root = document.documentElement;
    var dark = root.getAttribute("data-theme") !== "dark";
    root.setAttribute("data-theme", dark ? "dark" : "light");
    this.setAttribute("aria-pressed", dark ? "true" : "false");
  });
  document.getElementById("mode-select").addEventListener("change", function (ev) {
    state.mode = ev.target.value; refresh(); renderInspector();
  });
  document.getElementById("simulate-btn").addEventListener("click", function () { setSimulate(!state.simulate); });
  inspector.addEventListener("click", function (ev) {
    var t = ev.target;
    var inst = t.closest ? t.closest("[data-inst]") : null;
    var conc = t.closest ? t.closest("[data-concept]") : null;
    if (t.closest && t.closest("#reset-sim")) { setSimulate(false); return; }
    if (t.closest && t.closest("#trace-reset")) { clearAll(); return; }
    if (t.closest && t.closest("#toggle-concept-stack")) {
      var bc = t.closest("#toggle-concept-stack");
      var cid = bc.getAttribute("data-cid");
      state.expandedConcepts[cid] = !state.expandedConcepts[cid];
      refresh(); renderInspector(); return;
    }
    if (inst) { selectInstance(inst.getAttribute("data-inst")); return; }
    if (conc) { selectConcept(conc.getAttribute("data-concept")); return; }
    if (t.closest && t.closest("#copy-prompt")) {
      var ta = document.getElementById("prompt-preview");
      var status = document.getElementById("copy-status");
      var done = function (msg) { if (status) status.textContent = msg; };
      function fallback() {
        try { ta.focus(); ta.select(); document.execCommand("copy"); done("Selected - press Ctrl+C"); }
        catch (e2) { done("Select the text and press Ctrl+C"); }
      }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(ta.value).then(function () { done("Copied"); }, function () { fallback(); });
        } else fallback();
      } catch (e) { fallback(); }
    }
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") clearAll();
  });

  // ---------- pan / zoom ----------
  function applyTransform() { viewport.setAttribute("transform", "translate(" + state.tx + "," + state.ty + ") scale(" + state.k + ")"); }
  function fit() { state.k = 1; state.tx = 0; state.ty = 0; applyTransform(); }
  function zoomAt(cx, cy, factor) {
    var nk = Math.max(0.3, Math.min(3.2, state.k * factor));
    var f = nk / state.k;
    state.tx = cx - (cx - state.tx) * f; state.ty = cy - (cy - state.ty) * f; state.k = nk;
    applyTransform();
  }
  document.getElementById("zoom-fit").addEventListener("click", fit);
  document.getElementById("zoom-in").addEventListener("click", function () { zoomAt(744, 420, 1.25); });
  document.getElementById("zoom-out").addEventListener("click", function () { zoomAt(744, 420, 0.8); });
  function svgPoint(clientX, clientY) {
    var pt = svg.createSVGPoint(); pt.x = clientX; pt.y = clientY;
    var ctm = svg.getScreenCTM(); if (!ctm) return { x: 0, y: 0 };
    return pt.matrixTransform(ctm.inverse());
  }
  svg.addEventListener("wheel", function (ev) {
    ev.preventDefault();
    var p = svgPoint(ev.clientX, ev.clientY);
    zoomAt(p.x, p.y, Math.exp(-ev.deltaY * 0.0012));
  }, { passive: false });
  var drag = null;
  svg.addEventListener("pointerdown", function (ev) {
    drag = { x: ev.clientX, y: ev.clientY, tx: state.tx, ty: state.ty, moved: false,
      onNode: !!(ev.target.closest && ev.target.closest(".node, .inst-node, .stack-bar")) };
  });
  svg.addEventListener("pointermove", function (ev) {
    if (!drag) return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; svg.classList.add("dragging"); }
    if (drag.moved) {
      if (!drag.captured) { drag.captured = true; try { svg.setPointerCapture(ev.pointerId); } catch (e) {} }
      var scale = (svg.clientWidth || 1488) / 1488;
      state.tx = drag.tx + dx / scale; state.ty = drag.ty + dy / scale; applyTransform();
    }
  });
  svg.addEventListener("pointerup", function () { drag = null; svg.classList.remove("dragging"); });

  refresh();
  fit();
  renderInspector();
})();
</script>
</body>
</html>
`;

const clientMatch = html.match(/<script>\n([\s\S]*?)<\/script>/);
new vm.Script(clientMatch[1], { filename: "inline-client.js" });
fs.writeFileSync(outPath, html);
console.log("wrote " + outPath + " (" + html.length + " bytes, nodes=" + graph.nodes.length + ")");
