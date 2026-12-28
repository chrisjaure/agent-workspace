// Provisional POC loop tool: rebuilds the map to a temp HTML and smoke-checks
// rendering in one headless browser session. Not a CI gate (yet).
// Usage: node docs/research/concept-map/verify.mjs [--shots]
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_HTML = "/tmp/workspace-map-verify.html";
const SHOTS = process.argv.includes("--shots") ? "/tmp/workspace-map-shots" : null;
const SESSION = "mapverify";

execFileSync("node", [path.join(HERE, "build.mjs"), "--out", OUT_HTML], { stdio: "inherit" });
if (SHOTS) { rmSync(SHOTS, { recursive: true, force: true }); mkdirSync(SHOTS, { recursive: true }); }

const run = (...args) => execFileSync("agent-browser", ["--session", SESSION, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const evalJson = (js) => {
  let v = JSON.parse(run("eval", js).trim());
  if (typeof v === "string") { try { v = JSON.parse(v); } catch {} }
  return v;
};
const click = (js) => evalJson(js + '; "done"');
const shot = (name) => { if (SHOTS) run("screenshot", "--full", path.join(SHOTS, name)); };

const visibleCards = `Array.from(document.querySelectorAll('#instance-nodes .inst-node')).filter(g => g.style.display !== 'none')`;
const edgePaths = `Array.from(document.querySelectorAll('#instance-edges path'))`;

try {
  try { run("close"); } catch {}
  run("set", "viewport", "1800", "2400");
  run("open", "file://" + OUT_HTML);

  const rest = evalJson(`JSON.stringify({
    concepts: document.querySelectorAll('#concept-nodes .concept-box').length,
    visibleConcepts: Array.from(document.querySelectorAll('#concept-nodes .concept-box')).filter(g => g.style.display !== 'none').length,
    modeSelect: !!document.getElementById('mode-select'),
    visibleCards: (${visibleCards}).length,
    instEdges: document.querySelectorAll('#instance-edges path').length,
    childChips: document.querySelectorAll('.child-chip').length,
  })`);
  assert.equal(rest.concepts, 6, "rest: 6 concept boxes");
  assert.equal(rest.visibleCards, 7, "rest: 7 cards visible (collab + 6 definitions)");
  assert.equal(rest.instEdges, 0, "rest: no arrows at rest");
  assert.equal(rest.childChips, 0, "rest: no child chips");
  assert.equal(rest.visibleConcepts, 4, "rest: Harness + Surface hidden (agent-designer framing)");
  assert.equal(rest.modeSelect, false, "rest: no mode dropdown");
  console.log("PASS rest");
  shot("shot-rest.png");

  click(`document.querySelector('.inst-node[data-id="definition:architect"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
  const focus = evalJson(`JSON.stringify({
    edges: ${edgePaths}.length,
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    relatedCount: document.querySelectorAll('.inst-node.related').length,
    relatedDimmedOverlap: document.querySelectorAll('.inst-node.related.dimmed-inst').length,
  })`);
  assert.equal(focus.edges, 14, "focus architect: 14 links (1 model, 8 skills, 5 tools)");
  assert.equal(focus.relatedCount, 14, "focus architect: exactly the 14 linked cards are related");
  assert.equal(focus.relatedDimmedOverlap, 0, "focus architect: no card is both related and dimmed");
  assert.equal(focus.badTargets, 0, "focus architect: every link lands on a visible card");
  console.log("PASS focus architect");
  shot("shot-focus-architect.png");

  click(`document.getElementById('simulate-btn').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
  const sim = evalJson(`JSON.stringify({
    simPaths: ${edgePaths}.filter(p => p.getAttribute('data-sim') === 'true').length,
    banner: document.body.textContent.includes('Simulation preview'),
  })`);
  assert.equal(sim.simPaths, 2, "simulate: 2 simulated-skill links");
  assert.ok(sim.banner, "simulate: banner shown");
  console.log("PASS simulate");
  shot("shot-simulate.png");

  click(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))`);
  const cleared = evalJson(`(${edgePaths}).length`);
  assert.equal(cleared, 0, "Escape clears all links");
  console.log("PASS escape clears");

  // Regression: a pan drag ends with a click on the capture target (the SVG),
  // which the background branch would treat as "clear selection".
  click(`document.querySelector('.inst-node[data-id="definition:architect"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
  const afterDrag = evalJson(`(() => {
    const svg = document.getElementById('concept-svg');
    const el = document.querySelector('.inst-node[data-id="definition:architect"]');
    el.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: 120, bubbles: true }));
    svg.dispatchEvent(new PointerEvent('pointerup', { clientX: 300, clientY: 120, bubbles: true }));
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return JSON.stringify({ selected: Array.from(document.querySelectorAll('.inst-node.selected')).map(g => g.getAttribute('data-id')) });
  })()`);
  assert.deepEqual(afterDrag.selected, ["definition:architect"], "drag pan keeps the active node selected");
  console.log("PASS drag keeps selection");

  click(`document.querySelector('.inst-node[data-id="root:collaborator"]').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
  const rootFocus = evalJson(`JSON.stringify({
    byKind: ${edgePaths}.reduce((a,p) => { const k = p.getAttribute('data-kind'); a[k] = (a[k]||0)+1; return a; }, {}),
    badTargets: ${edgePaths}.filter(p => { const el = document.querySelector('.inst-node[data-id="' + p.getAttribute('data-target') + '"]'); return !el || el.style.display === 'none'; }).length,
    harnessVisible: document.querySelector('#concept-nodes .concept-box[data-id="harness"]').style.display !== 'none',
  })`);
  assert.equal(rootFocus.byKind["loads-extension"], 4, "root focus: 4 extension links");
  assert.equal(rootFocus.byKind["root-package"], 4, "root focus: 4 package links");
  assert.equal(rootFocus.badTargets, 0, "root focus: every link lands on a visible card");
  assert.ok(rootFocus.harnessVisible, "root focus: Harness auto-revealed");
  console.log("PASS root focus reveals harness");
  shot("shot-focus-root.png");

  const errors = run("errors").trim();
  assert.ok(!errors || /no errors/i.test(errors), "no browser errors, got: " + errors.slice(0, 400));
  console.log("PASS no browser errors");
  console.log("VERIFY OK" + (SHOTS ? ` (screenshots: ${SHOTS})` : ""));
} finally {
  try { run("close"); } catch {}
}
