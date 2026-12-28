// Prompt templates for the workspace concept map's copy-prompt handoff (read-only preview; never writes files).
// Prompt-handoff templates for POC 4. Pure functions over graph.json nodes; no compileDefinition here.
function defNode(graph, defName) {
  const n = graph.nodes.find((x) => x.type === "definition" && x.name === defName)
    || graph.nodes.find((x) => x.type === "definition" && x.id === `definition:${defName}`);
  if (!n) throw new Error(`Unknown definition "${defName}" in graph`);
  return n;
}
function workspaceSkills(graph) {
  return graph.nodes.filter((x) => x.type === "skill" && x.detail?.origin === "workspace");
}
function resolveSkillName(graph, name) {
  const hit = workspaceSkills(graph).find((x) => x.detail.skillName === name || x.name === name);
  if (!hit) throw new Error(`Unknown workspace skill "${name}": not a workspace skill node in graph (by skillName or directory name). Known: ${workspaceSkills(graph).map((x) => x.detail.skillName).join(", ")}`);
  return hit.detail.skillName || hit.name;
}
function fmtList(v, label) {
  if (!v || v.length === 0) return `${label}: []`;
  return `${label}:\n${v.map((s) => `  - ${s}`).join("\n")}`;
}
function currentSkillsState(graph, d) {
  if (!d.skillsPresent) {
    const n = workspaceSkills(graph).length;
    return `skills is currently omitted, so this definition inherits workspace skill discovery (all ${n} workspace skills in pi/skills/)`;
  }
  if (!d.skills || d.skills.length === 0) return `skills is currently explicitly set to [] (no workspace skills; discovery is off)`;
  return `skills is currently explicitly set to: ${d.skills.join(", ")}`;
}
function privateNote(d) {
  const priv = d.privateSkills || [];
  if (priv.length) return `Private skills for this definition (${priv.map((s) => `\`${s}\``).join(", ")}) are passed via --skill and always load regardless of the skills: setting; they are not part of the workspace skills list you write.`;
  return `This definition has no private skills; private skills, when present, always load via --skill regardless of the skills: setting.`;
}
function thinkingNote(d) {
  return d.thinking ? `\`${d.thinking}\`` : `unset (no thinking: line; do not add one)`;
}

export function scopeSkillsPrompt(graph, defName, targetSkills, opts = {}) {
  const node = defNode(graph, defName); const d = node.detail;
  const filePath = opts.agentMdPath || d.absPath;
  const targets = (targetSkills || []).map((s) => resolveSkillName(graph, s));
  const yaml = targets.length ? `skills:\n${targets.map((s) => `  - ${s}`).join("\n")}` : `skills: []`;
  return [
    `I'd like to narrow down which workspace skills ${defName} loads. Please edit the frontmatter of ${filePath} for me.`,
    `Right now ${currentSkillsState(graph, d)}. Its current model is \`${d.model}\` and thinking is ${thinkingNote(d)}${d.privateSkills?.length ? `; ${privateNote(d)}` : ""}`,
    `Here is the thing to get right: writing any \`skills:\` list (even \`skills: []\`) turns on --no-skills and disables workspace skill discovery, so only the listed workspace skills plus private skills load. Leaving \`skills\` omitted instead keeps discovery on and loads every workspace skill. Private skills always load via --skill regardless of this setting, so ${d.privateSkills?.length ? `${d.privateSkills.map((s) => `\`${s}\``).join(", ")} will still load` : "any private skills will still load"}.`,
    targets.length
      ? `Please write exactly this skills list in the frontmatter (under the top-level keys, before subagent:):\n\n${yaml}\n\nThat should leave ${defName} loading only ${targets.map((s) => `\`${s}\``).join(", ")} from workspace skills, plus its private skills.`
      : `Please write exactly \`skills: []\` in the frontmatter. That should leave ${defName} loading no workspace skills at all, plus any private skills.`,
    `Scope to keep in mind when you edit: model, thinking, and skills affect both talk_to_agent launches and peer \`bench agent ${defName}\` launches; subagent.* (max_turns, tools, mcp) affects only talk_to_agent launches, so leave those alone here.`,
    `Please preserve everything else exactly as it is: model (\`${d.model}\`), thinking (${thinkingNote(d)}), ${d.maxTurns ? `subagent.max_turns: ${d.maxTurns}, ` : ""}subagent.tools (${(d.declaredTools || []).join(", ") || "unset"}), and subagent.mcp (${(d.mcp || []).join(", ") || "[]"}). Edit ONLY the frontmatter in that one file (${filePath}): do not touch the body below the closing ---, and do not touch any other file.`,
    `When you are done, briefly report what you changed (the new skills list) and confirm the preserved fields above were left unchanged.`,
  ].join("\n\n");
}

export function changeModelPrompt(graph, defName, targetModel, opts = {}) {
  const node = defNode(graph, defName); const d = node.detail;
  const filePath = opts.agentMdPath || d.absPath;
  const root = graph.nodes.find((x) => x.type === "root");
  const enabled = new Set([...(root?.detail?.enabledModels || []), ...graph.nodes.filter((x) => x.type === "model").map((x) => x.detail.modelId)]);
  if (!enabled.has(targetModel)) throw new Error(`Unknown / not-enabled model "${targetModel}" for ${defName}. Enabled models: ${[...enabled].join(", ")}`);
  return [
    `Could you switch ${defName} to a different model? Please edit the frontmatter of ${filePath}.`,
    `It currently uses \`${d.model}\`; I'd like it to use \`${targetModel}\` (full provider-qualified id). The top-level \`model:\` field applies to both launch modes (talk_to_agent and peer \`bench agent ${defName}\`), so this one change covers both.`,
    `Please change only the model line to:\n\nmodel: ${targetModel}\n\nPreserve everything else exactly: thinking (${thinkingNote(d)}), skills (${d.skillsPresent ? (d.skills.length ? d.skills.join(", ") : "[]") : "omitted, inheriting workspace discovery"}), subagent.max_turns (${d.maxTurns || "unset"}), subagent.tools (${(d.declaredTools || []).join(", ") || "unset"}), subagent.mcp (${(d.mcp || []).join(", ") || "[]"}), and the body below the closing ---. Edit ONLY the frontmatter in that one file and do not touch any other file.`,
    `Briefly report the old and new model when you are done.`,
  ].join("\n\n");
}

export function restrictMcpPrompt(graph, defName, targetServers, opts = {}) {
  const node = defNode(graph, defName); const d = node.detail;
  const filePath = opts.agentMdPath || d.absPath;
  const known = graph.nodes.filter((x) => x.type === "mcp").map((x) => x.detail.serverName);
  for (const s of targetServers || []) if (!known.includes(s)) throw new Error(`Unknown MCP server "${s}" for ${defName}. Known servers in graph: ${known.join(", ") || "(none)"}`);
  const targets = targetServers || [];
  const yaml = targets.length ? `subagent:\n  mcp:\n${targets.map((s) => `    - ${s}`).join("\n")}` : `subagent:\n  mcp: []`;
  const normWild = targets.map((s) => `mcp__${s.replace(/-/g, "_")}__*`);
  const privTools = d.privateTools || [];
  return [
    `I'd like to adjust which MCP servers ${defName} can use in subagent launches. Please edit the frontmatter of ${filePath}.`,
    `It currently declares subagent.mcp as ${(d.mcpPresent ? (d.mcp.length ? d.mcp.join(", ") : "[]") : "unset")} and subagent.tools as ${(d.declaredTools || []).join(", ") || "unset"}${privTools.length ? `; it also has private tool${privTools.length > 1 ? "s" : ""} (${privTools.join(", ")}) which still load via -e (private tool files) regardless of this change` : ""}. Its model is \`${d.model}\` and thinking is ${thinkingNote(d)}.`,
    `Please write exactly this under subagent: in the frontmatter:\n\n${yaml}\n\n${targets.length ? `With a non-empty list, MCP is scoped to ${targets.join(", ")} for talk_to_agent launches, and when subagent.tools is non-empty the launcher auto-adds ${normWild.map((s) => `\`${s}\``).join(", ")} wildcard(s) to the compiled tool allowlist unless an exact mcp__${targets.map((s) => s.replace(/-/g, "_")) .join(", mcp__")}__... entry is already present in subagent.tools.` : `Writing mcp: [] disables MCP for talk_to_agent launches (--no-mcp in subagent mode); there will be no mcp__ tools in the compiled allowlist.`}`,
    `Two rules worth noting: subagent.mcp (and subagent.tools) apply ONLY to talk_to_agent launches; peer root launches (\`bench agent ${defName}\`) ignore them entirely (root argv omits --tools and --no-mcp). And a non-empty mcp together with subagent.tools: [] fails launch compile ("no tools can load them"), so do NOT set subagent.tools: [] as part of this change.`,
    `Preserve everything else exactly: model (\`${d.model}\`), thinking (${thinkingNote(d)}), skills (${d.skillsPresent ? (d.skills.length ? d.skills.join(", ") : "[]") : "omitted, inheriting workspace discovery"}), subagent.max_turns (${d.maxTurns || "unset"}), subagent.tools (${(d.declaredTools || []).join(", ") || "unset"}) unchanged (note the wildcard behaviour above in your reply instead of editing tools), and the body below the closing ---. Edit ONLY the frontmatter in that one file (${filePath}) and do not touch any other file.`,
    `Briefly report the new subagent.mcp list, whether a wildcard was/is expected to be auto-added, and confirm the preserved fields were left unchanged.`,
  ].join("\n\n");
}

export function baselinePrompts(graph, defName, scenario, target, opts = {}) {
  const node = defNode(graph, defName); const d = node.detail;
  const filePath = opts.agentMdPath || d.absPath;
  if (scenario === "skills") {
    const names = (target || []).join(" and ") || "no workspace skills";
    const list = (target || []).join(", ");
    return [
      `Restrict ${defName} in ${filePath} so it only loads the ${list} skills, keeping the rest of its setup intact.`,
      `In ${filePath}, change ${defName} so it only uses the ${names} skills and nothing extra.`,
      `Please update ${filePath} so ${defName} loads just ${list} and no other workspace skills.`,
    ];
  }
  if (scenario === "model") {
    return [
      `Change ${defName} in ${filePath} to use ${target} instead of its current model.`,
      `Please switch the model for ${defName} (${filePath}) to ${target}.`,
      `Update ${filePath} so ${defName} runs on ${target} from now on.`,
    ];
  }
  if (scenario === "mcp") {
    const names = (target || []).join(", ");
    if (!target || target.length === 0) {
      return [
        `Disable MCP for ${defName} in ${filePath} so it does not load any MCP servers.`,
        `In ${filePath}, turn off MCP access for ${defName} entirely.`,
        `Please stop ${defName} (${filePath}) from using MCP servers when it is launched as a subagent.`,
      ];
    }
    return [
      `Restrict ${defName} in ${filePath} so its subagent MCP access is only ${names}, keeping the rest intact.`,
      `In ${filePath}, change ${defName} so it only gets MCP access to ${names}.`,
      `Please update ${filePath} so ${defName} can only use the ${names} MCP server${(target||[]).length>1?"s":""}.`,
    ];
  }
  throw new Error(`Unknown scenario "${scenario}" (expected skills|model|mcp)`);
}
