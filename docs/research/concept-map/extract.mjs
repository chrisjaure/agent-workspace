// Extracts workspace launcher config graph via pi/extensions/subagents/definition.ts (compileDefinition is launcher truth).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = path.resolve(HERE, "../../..");
const DEF_MODULE = path.join(WORKSPACE_ROOT, "pi/extensions/subagents/definition.ts");
const { listAgentDefinitions, parseDefinition, compileDefinition } = await import(DEF_MODULE);

const MCP_PREFIX_RE = /^mcp__([a-z0-9_]+)__(.+)$/;

function normalizeServer(s) {
  return s.replaceAll("-", "_");
}

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

function rel(root, abs) {
  return path.relative(root, abs).split(path.sep).join("/");
}

function shortModelName(modelId) {
  const idx = modelId.lastIndexOf("/");
  return idx === -1 ? modelId : modelId.slice(idx + 1);
}

export function buildGraph(workspaceRoot = WORKSPACE_ROOT) {
  const settings = readJson(path.join(workspaceRoot, "pi/settings.json"));
  const mcpConfig = readJson(path.join(workspaceRoot, "pi/mcp.json"));
  const mcpServers = Object.keys(mcpConfig.mcpServers ?? {}).sort();
  const enabledModels = Array.isArray(settings.enabledModels) ? settings.enabledModels : [];
  const packages = Array.isArray(settings.packages) ? settings.packages : [];

  // Workspace skills from pi/skills/<dir>/SKILL.md
  const skillsDir = path.join(workspaceRoot, "pi", "skills");
  const workspaceSkills = [];
  for (const entry of readdirSync(skillsDir).sort()) {
    const skillFile = path.join(skillsDir, entry, "SKILL.md");
    if (!existsSync(skillFile) || !statSync(path.join(skillsDir, entry)).isDirectory()) continue;
    const parsed = parseDefinition(readFileSync(skillFile, "utf8"));
    workspaceSkills.push({
      dirName: entry,
      name: parsed.name || entry,
      description: parsed.description || "",
      absDir: path.join(skillsDir, entry),
      relDir: `pi/skills/${entry}`,
    });
  }

  // Agent definitions
  const summaries = listAgentDefinitions(workspaceRoot);
  const defRecords = [];
  for (const s of summaries) {
    const absPath = path.isAbsolute(s.definitionPath) ? s.definitionPath : path.join(workspaceRoot, s.definitionPath);
    const text = readFileSync(absPath, "utf8");
    const def = parseDefinition(text);
    const sub = compileDefinition({
      agentName: def.name,
      text,
      workspaceRoot,
      mode: "subagent",
      sessionId: "ctx-graph-poc-extract",
    });
    const rootC = compileDefinition({
      agentName: def.name,
      text,
      workspaceRoot,
      mode: "root",
    });
    const privateSkills = sub.skillPaths
      .filter((p) => rel(workspaceRoot, p).startsWith(`agents/${def.name}/skills/`))
      .map((p) => path.basename(p));
    const explicitSkillPaths = def.skillsPresent
      ? def.skills.map((sk) =>
          path.join(workspaceRoot, sk.includes("/") ? sk : path.join("pi/skills", sk)),
        )
      : [];
    const privateTools = sub.argv
      .map((a, i) => (a === "-e" ? sub.argv[i + 1] : null))
      .filter(Boolean)
      .map((p) => path.basename(p, ".ts"))
      .sort();

    defRecords.push({
      def,
      summary: s,
      absPath,
      relPath: rel(workspaceRoot, absPath),
      sub,
      rootC,
      privateSkills,
      explicitSkillPaths,
      privateTools,
      noSkills: sub.argv.includes("--no-skills"),
      noMcp: sub.argv.includes("--no-mcp"),
    });
  }

  const modelIds = new Set(enabledModels);
  for (const r of defRecords) modelIds.add(r.def.model);

  // pi-blackhole worker models: Observer/Reflector/Dropper (plus fallbacks and
  // the generic model key) run on their own models, not the session model.
  const blackholeRoles = new Map();
  const addBhRole = (modelId, role) => {
    if (!blackholeRoles.has(modelId)) blackholeRoles.set(modelId, new Set());
    blackholeRoles.get(modelId).add(role);
    modelIds.add(modelId);
  };
  try {
    const bh = JSON.parse(readFileSync(path.join(workspaceRoot, "pi", "pi-blackhole", "pi-blackhole-config.json"), "utf8"));
    for (const [key, role] of [["model", "worker"], ["observerModel", "observer"], ["reflectorModel", "reflector"], ["dropperModel", "dropper"]]) {
      const m = bh[key];
      if (m && m.provider && m.id) addBhRole(`${m.provider}/${m.id}`, role);
    }
    for (const [key, role] of [["observerFallbackModels", "observer fallback"], ["reflectorFallbackModels", "reflector fallback"], ["dropperFallbackModels", "dropper fallback"]]) {
      for (const m of bh[key] || []) if (m && m.provider && m.id) addBhRole(`${m.provider}/${m.id}`, role);
    }
  } catch { /* blackhole config absent: no worker-model links */ }

  function resolveModelId(rawModel) {
    if (modelIds.has(rawModel)) return rawModel;
    const suffix = `/${rawModel}`;
    const matches = [...modelIds].filter((m) => m.endsWith(suffix));
    if (matches.length === 1) return matches[0];
    modelIds.add(rawModel);
    return rawModel;
  }

  const rootDefaultModelRaw = String(settings.defaultModel ?? "");
  const rootDefaultModelResolved = resolveModelId(rootDefaultModelRaw);
  modelIds.add(rootDefaultModelResolved);
  const sortedModelIds = [...modelIds].sort();

  const nodes = [];
  const edges = [];

  function pushNode(n) {
    nodes.push(n);
  }
  function pushEdge(e) {
    edges.push(e);
  }

  // Types metadata for layout containers (order matters for column layouts)
  const types = [
    { id: "root", label: "Root agent", scopeNote: "Root session configured by pi/settings.json; not an AGENT.md definition." },
    { id: "definition", label: "Agent definitions", scopeNote: "model, thinking, skills apply in both launch modes; subagent.* applies only to talk_to_agent launches; subagent.max_turns is enforced only for subagents." },
    { id: "model", label: "Models", scopeNote: "Scoped models (enabledModels in pi/settings.json, Pi's cycling subset, not the full available catalog) plus any model referenced by a definition or a pi-blackhole worker." },
    { id: "skill", label: "Skills", scopeNote: "Workspace skills in pi/skills/ load via discovery when skills is omitted. Private skills under agents/<name>/skills/ always load." },
    { id: "tool", label: "Tools", scopeNote: "Plain tool names from subagent.tools, root defaultTools (+mod), and private scoped tools. MCP wildcards are modeled on MCP server nodes and in compiledToolTokens." },
    { id: "mcp", label: "MCP servers", scopeNote: "Servers in pi/mcp.json. subagent.mcp scoping applies only to talk_to_agent launches; mcp: [] passes --no-mcp there." },
    { id: "package", label: "Packages", scopeNote: "npm packages listed in pi/settings.json (loaded from agent dir)." },
    { id: "extension", label: "Local extensions", scopeNote: "Custom extensions under pi/extensions/, auto-discovered by Pi in every session. Registered tools link extension -> tool." },
    { id: "command", label: "Commands", scopeNote: "Human-run slash commands registered by workspace extensions via registerCommand. Pi built-in commands are not enumerated." },
    { id: "surface", label: "Surface artifacts", scopeNote: "Zellij config, layouts, plugin aliases, and helper scripts in zellij/ at the repo root." },
  ];

  // Root agent node. Pi's default tool selection is read,bash,edit,write:
  // a defaultTools list of only +/- entries modifies that inherited selection,
  // plain names replace it, and an explicit [] disables all built-ins.
  const PI_DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
  const rootDefaultToolTokens = Array.isArray(settings.defaultTools) ? settings.defaultTools : null;
  const resolvedDefaultTools = (() => {
    if (rootDefaultToolTokens === null) return [...PI_DEFAULT_TOOLS];
    if (rootDefaultToolTokens.length === 0) return [];
    const plain = rootDefaultToolTokens.filter((t) => !t.startsWith("+") && !t.startsWith("-"));
    const sel = plain.length ? [...plain] : [...PI_DEFAULT_TOOLS];
    for (const t of rootDefaultToolTokens) {
      if (t.startsWith("+") && !sel.includes(t.slice(1))) sel.push(t.slice(1));
      else if (t.startsWith("-")) {
        const i = sel.indexOf(t.slice(1));
        if (i >= 0) sel.splice(i, 1);
      }
    }
    return sel;
  })();
  const rootPlainTools = resolvedDefaultTools.filter((t) => !t.includes("*") && !t.startsWith("mcp__"));
  pushNode({
    id: "root:agent",
    type: "root",
    name: "root agent",
    label: "Root agent",
    subtitle: `${rootDefaultModelResolved} · workspace discovery`,
    origin: "config",
    filePath: rel(workspaceRoot, path.join(workspaceRoot, "pi/settings.json")),
    badges: ["pi/settings.json", `inherits ${workspaceSkills.length} workspace skills`],
    summary: {
      defaultModel: rootDefaultModelRaw === rootDefaultModelResolved ? rootDefaultModelResolved : `${rootDefaultModelRaw} -> ${rootDefaultModelResolved}`,
      defaultThinkingLevel: String(settings.defaultThinkingLevel ?? ""),
      defaultTools: resolvedDefaultTools.join(", ") || "(none)",
      scopedModels: enabledModels.length,
      packages: packages.length,
      workspaceSkills: `${workspaceSkills.length} (via discovery)`,
    },
    detail: {
      defaultModelRaw: rootDefaultModelRaw,
      defaultModelResolved: rootDefaultModelResolved,
      defaultModelMatchedBySuffix: rootDefaultModelRaw !== rootDefaultModelResolved,
      defaultThinkingLevel: settings.defaultThinkingLevel ?? null,
      defaultToolsRaw: rootDefaultToolTokens ?? [],
      defaultToolsResolved: resolvedDefaultTools,
      scopedModels: enabledModels,
      packageSpecs: packages,
      skillDiscovery: "workspace (pi/skills)",
    },
  });

  let blackholePackageId = null;
  for (const p of packages) {
    const clean = String(p).replace(/^npm:/, "");
    const lastAt = clean.lastIndexOf("@");
    const nameOnly = lastAt > 0 ? clean.slice(0, lastAt) : clean;
    const id = `package:${p}`;
    if (nameOnly === "pi-blackhole") blackholePackageId = id;
    pushNode({
      id,
      type: "package",
      name: nameOnly,
      label: nameOnly,
      subtitle: p,
      origin: "config",
      filePath: "pi/settings.json",
      badges: ["from settings"],
      summary: { spec: clean, version: lastAt > 0 ? clean.slice(lastAt + 1) : "" },
      detail: { spec: String(p), packageName: nameOnly },
    });
  }

  // Models
  for (const modelId of sortedModelIds) {
    const id = `model:${modelId}`;
    const usedBy = defRecords.filter((r) => resolveModelId(r.def.model) === modelId).map((r) => r.def.name);
    const scoped = enabledModels.includes(modelId);
    const isRootDefault = modelId === rootDefaultModelResolved;
    const badges = [];
    if (isRootDefault) badges.push("root default");
    if (scoped) badges.push("scoped");
    else badges.push("not scoped");
    badges.push(usedBy.length ? `used by ${usedBy.length}` : "unused by definitions");
    const bhRoles = [...(blackholeRoles.get(modelId) || [])];
    if (bhRoles.length) badges.push(`pi-blackhole ${bhRoles.join(", ")}`);
    pushNode({
      id,
      type: "model",
      name: shortModelName(modelId),
      label: shortModelName(modelId),
      subtitle: modelId,
      origin: "config",
      filePath: "pi/settings.json",
      badges,
      summary: {
        provider: modelId.includes("/") ? modelId.slice(0, modelId.indexOf("/")) : "unqualified",
        scopedInSettings: scoped,
        usedByDefinitions: usedBy.length,
      },
      detail: {
        modelId,
        shortName: shortModelName(modelId),
        scopedInSettings: scoped,
        isRootDefault,
        referencedByDefinitions: usedBy,
        referencedCount: usedBy.length,
        blackholeRoles: bhRoles,
      },
    });
    if (modelId === rootDefaultModelResolved) {
      pushEdge({ source: "root:agent", target: id, kind: "root-default-model", explicit: true, modes: ["root"], label: "defaultModel" });
    }
  }

  if (blackholePackageId) {
    for (const [modelId, roles] of blackholeRoles) {
      pushEdge({ source: blackholePackageId, target: `model:${modelId}`, kind: "uses-model", explicit: true, modes: ["subagent", "root"], label: `pi-blackhole ${[...roles].join(", ")}` });
    }
  }

  // Skills: workspace first, then private skills grouped right after with origin marker
  const skillNodesMeta = [];
  for (const ws of workspaceSkills) {
    const id = `skill:${ws.dirName}`;
    const inheritedBy = defRecords.filter((r) => !r.def.skillsPresent).map((r) => r.def.name);
    const explicitBy = defRecords
      .filter((r) => r.def.skillsPresent && r.explicitSkillPaths.some((p) => rel(workspaceRoot, p) === ws.relDir))
      .map((r) => r.def.name);
    skillNodesMeta.push({
      id,
      node: {
        id,
        type: "skill",
        name: ws.name,
        label: ws.name,
        subtitle: ws.description.length > 110 ? ws.description.slice(0, 107) + "..." : ws.description,
        origin: "workspace",
        filePath: `${ws.relDir}/SKILL.md`,
        badges: [`inherited by ${inheritedBy.length} of ${defRecords.length}`],
        summary: {
          origin: "workspace",
          inheritedBy: `${inheritedBy.length} of ${defRecords.length}`,
          explicitlyLoadedBy: explicitBy.length,
        },
        detail: {
          skillName: ws.name,
          description: ws.description,
          origin: "workspace",
          directory: ws.relDir,
          ownerDefinition: null,
          inheritedByDefinitions: inheritedBy,
          explicitlyLoadedBy: explicitBy,
        },
      },
      absDir: ws.absDir,
    });
  }

  for (const r of defRecords) {
    for (const privName of r.privateSkills) {
      const privDir = path.join(workspaceRoot, "agents", r.def.name, "skills", privName);
      const skillFile = path.join(privDir, "SKILL.md");
      let skillDisplayName = privName;
      let description = "";
      if (existsSync(skillFile)) {
        const parsed = parseDefinition(readFileSync(skillFile, "utf8"));
        skillDisplayName = parsed.name || privName;
        description = parsed.description || "";
      }
      const id = `skill:private:${r.def.name}/${privName}`;
      skillNodesMeta.push({
        id,
        node: {
          id,
          type: "skill",
          name: skillDisplayName,
          label: `${skillDisplayName} (private)`,
          subtitle: description ? description.slice(0, 107) : `agents/${r.def.name}/skills/${privName}`,
          origin: "private",
          filePath: rel(workspaceRoot, skillFile),
          badges: ["private skill", `always loads for ${r.def.name}`],
          summary: { origin: "private", owner: r.def.name, inheritedBy: "n/a (private)" },
          detail: {
            skillName: skillDisplayName,
            description,
            origin: "private",
            directory: `agents/${r.def.name}/skills/${privName}`,
            ownerDefinition: r.def.name,
            inheritedByDefinitions: [],
            explicitlyLoadedBy: [],
          },
        },
        absDir: privDir,
      });
      pushEdge({
        source: `definition:${r.def.name}`,
        target: id,
        kind: "loads-skill-private",
        explicit: true,
        modes: ["subagent", "root"],
        label: "private --skill",
      });
    }
  }
  for (const s of skillNodesMeta) pushNode(s.node);

  // Tool nodes (builtins, extension tool codemode, private scoped tools)
  const toolNames = new Set();
  for (const r of defRecords) {
    for (const t of r.def.tools) {
      if (!t.startsWith("mcp__") && !t.includes("*")) toolNames.add(t);
    }
    for (const pt of r.privateTools) toolNames.add(pt);
  }
  for (const t of rootPlainTools) toolNames.add(t);
  for (const toolName of [...toolNames].sort()) {
    const isPrivate = defRecords.some((r) => r.privateTools.includes(toolName));
    const declaredBy = defRecords.filter((r) => r.def.tools.includes(toolName)).map((r) => r.def.name);
    const id = `tool:${toolName}`;
    pushNode({
      id,
      type: "tool",
      name: toolName,
      label: toolName,
      subtitle: isPrivate ? `private scoped tool (${defRecords.filter((r) => r.privateTools.includes(toolName)).map((r) => r.def.name).join(", ")})` : toolName === "codemode" ? "codemode tool" : "tool name in subagent.tools / defaults",
      origin: isPrivate ? "private" : "builtin",
      filePath: isPrivate ? `agents/${defRecords.find((r) => r.privateTools.includes(toolName)).def.name}/tools/${toolName}.ts` : null,
      badges: isPrivate ? ["private tool file (-e)"] : declaredBy.length ? [`declared by ${declaredBy.length}`] : ["root default modifier"],
      summary: {
        declaredByCount: declaredBy.length,
        origin: isPrivate ? "private scoped" : "builtin/known",
      },
      detail: {
        toolName,
        origin: isPrivate ? "private" : "builtin",
        declaredByDefinitions: declaredBy,
      },
    });
  }

  // MCP server nodes
  for (const server of mcpServers) {
    const id = `mcp:${server}`;
    const declaredBy = defRecords.filter((r) => r.def.mcpPresent && r.def.mcp.includes(server)).map((r) => r.def.name);
    const disabledBy = defRecords.filter((r) => r.def.mcpPresent && r.def.mcp.length === 0).map((r) => r.def.name);
    pushNode({
      id,
      type: "mcp",
      name: server,
      label: server,
      subtitle: "pi/mcp.json mcpServers entry",
      origin: "config",
      filePath: "pi/mcp.json",
      badges: [`declared by ${declaredBy.length}`, `--no-mcp for ${disabledBy.length}`],
      summary: {
        declaredBy: declaredBy.join(", ") || "none",
        subagentNoMcpCount: disabledBy.length,
      },
      detail: {
        serverName: server,
        declaredByDefinitions: declaredBy,
        disabledBySubagentNoMcpDefinitions: disabledBy,
        toolPattern: `mcp__${normalizeServer(server)}__*`,
      },
    });
  }

  // Definition nodes and edges
  for (const r of defRecords) {
    const d = r.def;
    const id = `definition:${d.name}`;
    const skillDiscovery = !d.skillsPresent ? "inherited" : d.skills.length === 0 ? "none" : "explicit";
    const badges = [];
    badges.push(
      skillDiscovery === "inherited"
        ? `inherits ${workspaceSkills.length} skills`
        : skillDiscovery === "none"
          ? "skills: [] (--no-skills)"
          : `skills: ${d.skills.join(", ")}`,
    );
    if (r.privateSkills.length) badges.push(`+ private: ${r.privateSkills.join(", ")}`);
    if (r.noMcp) badges.push("subagent: --no-mcp");
    else if (d.mcpPresent && d.mcp.length > 0) badges.push(`subagent mcp: ${d.mcp.join(", ")}`);
    if (d.thinking === "") badges.push("thinking unset");
    const modelSummary = `${d.model}`;
    pushNode({
      id,
      type: "definition",
      name: d.name,
      label: d.name,
      subtitle: d.description.length > 110 ? d.description.slice(0, 107) + "..." : d.description,
      origin: "workspace",
      filePath: r.relPath,
      badges,
      summary: {
        model: modelSummary,
        thinking: d.thinking || "(default)",
        "subagent.max_turns": d.maxTurns ? `${d.maxTurns} (subagent only)` : "(unset)",
        skills: skillDiscovery === "inherited" ? `all ${workspaceSkills.length} (discovery)` : d.skills.join(", ") || "none",
        "subagent.tools": d.toolsPresent ? d.tools.join(", ") : "(default tools)",
        compiledTools: r.sub.toolsCsv || "(none)",
      },
      detail: {
        path: r.relPath,
        absPath: r.absPath,
        description: d.description,
        model: d.model,
        thinking: d.thinking,
        maxTurns: d.maxTurns,
        maxTurnsNumber: d.maxTurns ? Number(d.maxTurns) : null,
        skillsPresent: d.skillsPresent,
        skills: d.skills,
        skillDiscovery,
        noSkillsFlag: r.noSkills,
        privateSkills: r.privateSkills,
        skillPaths: r.sub.skillPaths.map((p) => rel(workspaceRoot, p)),
        toolsPresent: d.toolsPresent,
        declaredTools: d.tools,
        compiledToolsCsv: r.sub.toolsCsv,
        compiledToolTokens: r.sub.toolsCsv ? r.sub.toolsCsv.split(",") : [],
        privateTools: r.privateTools,
        mcpPresent: d.mcpPresent,
        mcp: d.mcp,
        mcpDisabledInSubagent: r.noMcp,
        harnessOverride: d.harnessOverride,
        rootModeIgnored: {
          toolsAndMcp: ["subagent.tools", "subagent.mcp"],
          maxTurnsEnforced: false,
          privateToolsStillLoadedViaE: true,
          rootHasToolsFlag: r.rootC.argv.includes("--tools"),
          rootHasNoMcpFlag: r.rootC.argv.includes("--no-mcp"),
        },
      },
    });

    // Edges from definition
    const modelNodeId = `model:${resolveModelId(d.model)}`;
    pushEdge({ source: id, target: modelNodeId, kind: "uses-model", explicit: true, modes: ["subagent", "root"], label: "model" });

    if (!d.skillsPresent) {
      for (const ws of workspaceSkills) {
        pushEdge({
          source: id,
          target: `skill:${ws.dirName}`,
          kind: "inherits-skill-discovery",
          explicit: false,
          modes: ["subagent", "root"],
          label: "workspace discovery (not a --skill flag)",
        });
      }
    } else {
      for (const sk of d.skills) {
        const targetRel = sk.includes("/") ? sk.replace(/\/$/, "") : `pi/skills/${sk}`;
        const hit = skillNodesMeta.find((s) => rel(workspaceRoot, s.absDir) === targetRel);
        if (!hit) continue;
        pushEdge({
          source: id,
          target: hit.node.id,
          kind: "loads-skill-explicit",
          explicit: true,
          modes: ["subagent", "root"],
          label: "--skill",
        });
      }
    }

    for (const t of d.tools) {
      if (t.startsWith("mcp__")) {
        const m = MCP_PREFIX_RE.exec(t);
        if (m) {
          const server = mcpServers.find((s) => normalizeServer(s) === m[1]);
          if (server) {
            pushEdge({ source: id, target: `mcp:${server}`, kind: "declares-mcp-tool-pattern", explicit: true, modes: ["subagent"], label: t });
          }
        }
      } else if (!t.includes("*")) {
        pushEdge({ source: id, target: `tool:${t}`, kind: "declares-tool", explicit: true, modes: ["subagent"], label: "subagent.tools" });
      }
    }

    for (const privTool of r.privateTools) {
      pushEdge({ source: id, target: `tool:${privTool}`, kind: "private-tool-file", explicit: true, modes: ["subagent", "root"], label: "private tool (-e)" });
    }

    if (d.mcpPresent) {
      for (const server of d.mcp) {
        if (mcpServers.includes(server)) {
          pushEdge({ source: id, target: `mcp:${server}`, kind: "declares-mcp", explicit: true, modes: ["subagent"], label: "subagent.mcp" });
        }
      }
    }
  }

  // Root edges to skills (implicit only; for inspector completeness, never canvas-drawn)
  for (const ws of workspaceSkills) {
    pushEdge({
      source: "root:agent",
      target: `skill:${ws.dirName}`,
      kind: "inherits-skill-discovery",
      explicit: false,
      modes: ["root"],
      label: "workspace discovery",
    });
  }
  const knownRootToolIds = new Set(nodes.filter((n) => n.type === "tool").map((n) => n.id));
  for (const t of rootPlainTools) {
    if (knownRootToolIds.has(`tool:${t}`)) {
      pushEdge({ source: "root:agent", target: `tool:${t}`, kind: "root-default-tool", explicit: true, modes: ["root"], label: "default tool" });
    }
  }

  // Local extensions under pi/extensions (auto-discovered by Pi in every session).
  // Entries: top-level *.ts files and directories containing index.ts (lib/ and
  // config-only dirs such as pi-permission-system/ are not entry points).
  const extRoot = path.join(workspaceRoot, "pi/extensions");
  const registeredNames = (files, kind) => {
    const re = new RegExp("register" + kind + "\\(\\{\\s*name:\\s*\"([^\"]+)\"", "g");
    const names = [];
    for (const f of files) {
      for (const m of readFileSync(f, "utf8").matchAll(re)) if (!names.includes(m[1])) names.push(m[1]);
    }
    return names;
  };
  if (existsSync(extRoot)) {
    const knownToolIds = new Set(nodes.filter((n) => n.type === "tool").map((n) => n.id));
    const knownCommandIds = new Set();
    for (const entry of readdirSync(extRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const entryPath = path.join(extRoot, entry.name);
      let files = null;
      let extName = null;
      let entryRel = null;
      if (entry.isFile() && entry.name.endsWith(".ts")) {
        files = [entryPath];
        extName = entry.name.replace(/\.ts$/, "");
        entryRel = rel(workspaceRoot, entryPath);
      } else if (entry.isDirectory() && existsSync(path.join(entryPath, "index.ts"))) {
        files = readdirSync(entryPath, { recursive: true }).filter((f) => f.endsWith(".ts")).map((f) => path.join(entryPath, f));
        extName = entry.name;
        entryRel = rel(workspaceRoot, path.join(entryPath, "index.ts"));
      } else {
        continue;
      }
      const tools = registeredNames(files, "Tool");
      const commands = [];
      for (const f of files) for (const m of readFileSync(f, "utf8").matchAll(/registerCommand\("([^"]+)"/g)) if (!commands.includes(m[1])) commands.push(m[1]);
      const provides = tools.length
        ? `provides ${tools.join(", ")}${commands.length ? ` + ${commands.length} command${commands.length > 1 ? "s" : ""}` : ""}`
        : commands.length ? `command /${commands.join(", /")}` : "local extension";
      const extId = `extension:${extName}`;
      pushNode({
        id: extId, type: "extension", name: extName, label: extName, subtitle: provides,
        origin: "extension", filePath: entryRel, badges: [],
        summary: { provides: [...tools, ...commands.map((c) => "/" + c)].join(", ") || "(none)" },
        detail: { entry: entryRel, tools, commands },
      });
      pushEdge({ source: "root:agent", target: extId, kind: "loads-extension", explicit: true, modes: ["subagent", "root"], label: "pi/extensions" });
      for (const cmd of commands) {
        const cmdId = `command:${cmd}`;
        if (!knownCommandIds.has(cmdId)) {
          knownCommandIds.add(cmdId);
          pushNode({
            id: cmdId, type: "command", name: cmd, label: `/${cmd}`, subtitle: `via ${extName} extension`,
            origin: "extension", filePath: entryRel, badges: [], summary: {},
            detail: { providedBy: extName },
          });
        }
        pushEdge({ source: extId, target: cmdId, kind: "provides-command", explicit: true, modes: ["root"], label: "registerCommand" });
      }
      for (const t of tools) {
        const toolId = `tool:${t}`;
        if (!knownToolIds.has(toolId)) {
          knownToolIds.add(toolId);
          pushNode({
            id: toolId, type: "tool", name: t, label: t, subtitle: `via ${extName} extension`,
            origin: "extension", filePath: entryRel, badges: [], summary: {},
            detail: { providedBy: extName },
          });
        }
        pushEdge({ source: extId, target: toolId, kind: "provides-tool", explicit: true, modes: ["subagent", "root"], label: "registerTool" });
      }
    }
  }

  // Surface artifacts: Zellij config, layouts, and scripts in zellij/ at the
  // repo root. Best-effort: absent dir means no surface nodes.
  const zellijDir = path.join(workspaceRoot, "zellij");
  if (existsSync(zellijDir)) {
    const surfNode = (id, name, label, subtitle, relPath, detail) => pushNode({
      id, type: "surface", name, label, subtitle, origin: "surface", filePath: relPath, badges: [], summary: {}, detail,
    });
    const cfgAbs = path.join(zellijDir, "config.kdl");
    let aliases = [];
    if (existsSync(cfgAbs)) {
      aliases = [...readFileSync(cfgAbs, "utf8").matchAll(/^\s+([a-z][a-z0-9-]*)\s+location="zellij:/gm)].map((m) => m[1]);
      surfNode("surface:zellij-config", "config.kdl", "Zellij config", `${aliases.length} plugin aliases`, rel(workspaceRoot, cfgAbs), { aliases, bytes: statSync(cfgAbs).size });
      surfNode("surface:zellij-plugins", "plugins", "Built-in plugins", aliases.join(", "), rel(workspaceRoot, cfgAbs), { aliases });
      pushEdge({ source: "surface:zellij-config", target: "surface:zellij-plugins", kind: "defines-plugins", explicit: true, modes: ["subagent", "root"], label: "plugins {}" });
    }
    const layoutsDir = path.join(zellijDir, "layouts");
    if (existsSync(layoutsDir)) {
      for (const f of readdirSync(layoutsDir).filter((f) => f.endsWith(".kdl")).sort()) {
        const base = f.replace(/\.kdl$/, "");
        surfNode(`surface:layout:${base}`, f, `Layout ${base}`, "Zellij layout", rel(workspaceRoot, path.join(layoutsDir, f)), { bytes: statSync(path.join(layoutsDir, f)).size });
      }
    }
    const scriptsDir = path.join(zellijDir, "scripts");
    if (existsSync(scriptsDir)) {
      for (const f of readdirSync(scriptsDir).filter((f) => statSync(path.join(scriptsDir, f)).isFile()).sort()) {
        surfNode(`surface:script:${f}`, f, f, "Zellij helper script", rel(workspaceRoot, path.join(scriptsDir, f)), { bytes: statSync(path.join(scriptsDir, f)).size });
      }
    }
  }

  // Runtime activations: running a command (or a background tool call) can
  // setActiveTools() a tool that starts inactive. Provenance:
  // peer-chat/index.ts setPeerSendActive (via /invite, /peer-inbox);
  // subagents/agent-tools.ts setStopActive (after background dispatch).
  const ACTIVATIONS = [
    ["command:invite", "tool:peer_send", "opts in: activates peer_send", ["root"]],
    ["command:peer-inbox", "tool:peer_send", "opts in: activates peer_send", ["root"]],
    ["tool:talk_to_agent", "tool:stop_agent", "activates after background dispatch", ["subagent", "root"]],
  ];
  const allNodeIds = new Set(nodes.map((n) => n.id));
  for (const [src, dst, label, modes] of ACTIVATIONS) {
    if (allNodeIds.has(src) && allNodeIds.has(dst)) {
      pushEdge({ source: src, target: dst, kind: "activates-tool", explicit: true, modes, label });
    }
  }

  // Sanity: no dangling edge endpoints, no duplicate node ids
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (nodeIds.size !== nodes.length) throw new Error("duplicate node ids");
  for (const e of edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      throw new Error(`dangling edge ${e.source} -> ${e.target} (${e.kind})`);
    }
  }

  return {
    schemaVersion: 1,
    workspaceRoot,
    sourceNote: "Declared launcher configuration from AGENT.md and pi/settings.json compiled via compileDefinition; not live session state.",
    types,
    counts: {
      nodes: nodes.length,
      edges: edges.length,
      explicitEdges: edges.filter((e) => e.explicit).length,
      byType: Object.fromEntries(types.map((t) => [t.id, nodes.filter((n) => n.type === t.id).length])),
    },
    nodes,
    edges,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] || "/tmp";
  mkdirSync(outDir, { recursive: true });
  const graph = buildGraph(WORKSPACE_ROOT);
  writeFileSync(path.join(outDir, "graph.json"), JSON.stringify(graph, null, 2) + "\n");
  console.log(JSON.stringify(graph.counts, null, 2));
  for (const t of graph.types) {
    const sample = graph.nodes.find((n) => n.type === t.id);
    console.log(`\n[${t.id}] sample label:`, sample?.label, "| badges:", JSON.stringify(sample?.badges));
  }
}
