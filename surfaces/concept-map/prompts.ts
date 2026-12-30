// Pure prompt builders for concept-map definition nodes.
// Browser copy: build.ts inlines this file (types and export list
// stripped) before client.js; client passes its workspace-skill list
// explicitly. The prompt state ({action, skills, model, mcp}) is supplied
// by the caller, never read from the DOM here. No globals, no DOM.

export interface PromptDetail {
	absPath?: string;
	model?: string;
	thinking?: string;
	skillsPresent?: boolean;
	skills?: Array<string>;
	privateSkills?: Array<string>;
	privateTools?: Array<string>;
	declaredTools?: Array<string>;
	mcp?: Array<string>;
	mcpPresent?: boolean;
	maxTurns?: number | string;
}

export interface PromptNode {
	name: string;
	filePath?: string;
	detail: PromptDetail;
}

export interface PromptState {
	action?: string;
	skills?: Array<string>;
	model?: string;
	mcp?: Array<string>;
}

export type WsSkills =
	| Array<string | { name: string; disableModelInvocation?: boolean }>
	| number
	| undefined;
function workspaceSkillCount(wsSkills: WsSkills): number {
	// Count only model-invocable skills: discovery never reaches the rest.
	if (Array.isArray(wsSkills))
		return wsSkills.filter(
			(s) => typeof s === "string" || !s.disableModelInvocation,
		).length;
	return typeof wsSkills === "number" ? wsSkills : 0;
}
function thinkingNote(d: { thinking?: string }): string {
	return d.thinking
		? "`" + d.thinking + "`"
		: "unset (no thinking: line; do not add one)";
}
function currentSkillsState(d: PromptDetail, wsSkills: WsSkills): string {
	if (!d.skillsPresent)
		return (
			"skills is currently omitted, so this definition inherits workspace skill discovery (all " +
			workspaceSkillCount(wsSkills) +
			" model-invocable workspace skills in pi/skills/)"
		);
	if (!d.skills || d.skills.length === 0)
		return "skills is currently explicitly set to [] (no workspace skills; discovery is off)";
	return "skills is currently explicitly set to: " + d.skills.join(", ");
}
function privateNote(d: PromptDetail): string {
	var priv = d.privateSkills || [];
	if (priv.length)
		return (
			"Private skills for this definition (" +
			priv
				.map(function (s) {
					return "`" + s + "`";
				})
				.join(", ") +
			") are passed via --skill and always load regardless of the skills: setting; they are not part of the workspace skills list you write."
		);
	return "This definition has no private skills; private skills, when present, always load via --skill regardless of the skills: setting.";
}
function scopeSkillsPrompt(
	node: PromptNode,
	targets: Array<string>,
	wsSkills?: WsSkills,
): string {
	var d = node.detail,
		defName = node.name,
		filePath = d.absPath || node.filePath || "";
	var yaml = targets.length
		? "skills:\n" +
			targets
				.map(function (s) {
					return "  - " + s;
				})
				.join("\n")
		: "skills: []";
	return [
		"I'd like to narrow down which workspace skills " +
			defName +
			" loads. Please edit the frontmatter of " +
			filePath +
			" for me.",
		"Right now " +
			currentSkillsState(d, wsSkills) +
			". Its current model is `" +
			d.model +
			"` and thinking is " +
			thinkingNote(d) +
			(d.privateSkills && d.privateSkills.length ? "; " + privateNote(d) : ""),
		"Here is the thing to get right: writing any `skills:` list (even `skills: []`) turns on --no-skills and disables workspace skill discovery, so only the listed workspace skills plus private skills load. Leaving `skills` omitted instead keeps discovery on and loads every model-invocable workspace skill. Private skills always load via --skill regardless of this setting, so " +
			(d.privateSkills && d.privateSkills.length
				? d.privateSkills
						.map(function (s) {
							return "`" + s + "`";
						})
						.join(", ") + " will still load"
				: "any private skills will still load") +
			".",
		targets.length
			? "Please write exactly this skills list in the frontmatter (under the top-level keys, before subagent:):\n\n" +
				yaml +
				"\n\nThat should leave " +
				defName +
				" loading only " +
				targets
					.map(function (s) {
						return "`" + s + "`";
					})
					.join(", ") +
				" from workspace skills, plus its private skills."
			: "Please write exactly `skills: []` in the frontmatter. That should leave " +
				defName +
				" loading no workspace skills at all, plus any private skills.",
		"Scope to keep in mind when you edit: model, thinking, and skills affect both talk_to_agent launches and peer `bench agent " +
			defName +
			"` launches; subagent.* (max_turns, tools, mcp) affects only talk_to_agent launches, so leave those alone here.",
		"Please preserve everything else exactly as it is: model (`" +
			d.model +
			"`), thinking (" +
			thinkingNote(d) +
			"), " +
			(d.maxTurns ? "subagent.max_turns: " + d.maxTurns + ", " : "") +
			"subagent.tools (" +
			((d.declaredTools || []).join(", ") || "unset") +
			"), and subagent.mcp (" +
			((d.mcp || []).join(", ") || "[]") +
			"). Edit ONLY the frontmatter in that one file (" +
			filePath +
			"): do not touch the body below the closing ---, and do not touch any other file.",
		"When you are done, briefly report what you changed (the new skills list) and confirm the preserved fields above were left unchanged.",
	].join("\n\n");
}
function changeModelPrompt(node: PromptNode, targetModel: string): string {
	var d = node.detail,
		defName = node.name,
		filePath = d.absPath || node.filePath || "";
	return [
		"Could you switch " +
			defName +
			" to a different model? Please edit the frontmatter of " +
			filePath +
			".",
		"It currently uses `" +
			d.model +
			"`; I'd like it to use `" +
			targetModel +
			"` (full provider-qualified id). The top-level `model:` field applies to both launch modes (talk_to_agent and peer `bench agent " +
			defName +
			"`), so this one change covers both.",
		"Please change only the model line to:\n\nmodel: " +
			targetModel +
			"\n\nPreserve everything else exactly: thinking (" +
			thinkingNote(d) +
			"), skills (" +
			(d.skillsPresent
				? (d.skills || []).length
					? (d.skills || []).join(", ")
					: "[]"
				: "omitted, inheriting workspace discovery") +
			"), subagent.max_turns (" +
			(d.maxTurns || "unset") +
			"), subagent.tools (" +
			((d.declaredTools || []).join(", ") || "unset") +
			"), subagent.mcp (" +
			((d.mcp || []).join(", ") || "[]") +
			"), and the body below the closing ---. Edit ONLY the frontmatter in that one file and do not touch any other file.",
		"Briefly report the old and new model when you are done.",
	].join("\n\n");
}
function restrictMcpPrompt(node: PromptNode, targets: Array<string>): string {
	var d = node.detail,
		defName = node.name,
		filePath = d.absPath || node.filePath || "";
	var yaml = targets.length
		? "subagent:\n  mcp:\n" +
			targets
				.map(function (s) {
					return "    - " + s;
				})
				.join("\n")
		: "subagent:\n  mcp: []";
	var normWild = targets.map(function (s) {
		return "mcp__" + s.replace(/-/g, "_") + "__*";
	});
	var privTools = d.privateTools || [];
	return [
		"I'd like to adjust which MCP servers " +
			defName +
			" can use in subagent launches. Please edit the frontmatter of " +
			filePath +
			".",
		"It currently declares subagent.mcp as " +
			(d.mcpPresent
				? (d.mcp || []).length
					? (d.mcp || []).join(", ")
					: "[]"
				: "unset") +
			" and subagent.tools as " +
			((d.declaredTools || []).join(", ") || "unset") +
			(privTools.length
				? "; it also has private tool" +
					(privTools.length > 1 ? "s" : "") +
					" (" +
					privTools.join(", ") +
					") which still load via -e (private tool files) regardless of this change"
				: "") +
			". Its model is `" +
			d.model +
			"` and thinking is " +
			thinkingNote(d) +
			".",
		"Please write exactly this under subagent: in the frontmatter:\n\n" +
			yaml +
			"\n\n" +
			(targets.length
				? "With a non-empty list, MCP is scoped to " +
					targets.join(", ") +
					" for talk_to_agent launches, and when subagent.tools is non-empty the launcher auto-adds " +
					normWild
						.map(function (s) {
							return "`" + s + "`";
						})
						.join(", ") +
					" wildcard(s) to the compiled tool allowlist unless an exact mcp__" +
					targets
						.map(function (s) {
							return s.replace(/-/g, "_");
						})
						.join(", mcp__") +
					"__... entry is already present in subagent.tools."
				: "Writing mcp: [] disables MCP for talk_to_agent launches (--no-mcp in subagent mode); there will be no mcp__ tools in the compiled allowlist."),
		"Two rules worth noting: subagent.mcp (and subagent.tools) apply ONLY to talk_to_agent launches; peer root launches (`bench agent " +
			defName +
			'`) ignore them entirely (root argv omits --tools and --no-mcp). And a non-empty mcp together with subagent.tools: [] fails launch compile ("no tools can load them"), so do NOT set subagent.tools: [] as part of this change.',
		"Preserve everything else exactly: model (`" +
			d.model +
			"`), thinking (" +
			thinkingNote(d) +
			"), skills (" +
			(d.skillsPresent
				? (d.skills || []).length
					? (d.skills || []).join(", ")
					: "[]"
				: "omitted, inheriting workspace discovery") +
			"), subagent.max_turns (" +
			(d.maxTurns || "unset") +
			"), subagent.tools (" +
			((d.declaredTools || []).join(", ") || "unset") +
			") unchanged (note the wildcard behaviour above in your reply instead of editing tools), and the body below the closing ---. Edit ONLY the frontmatter in that one file (" +
			filePath +
			") and do not touch any other file.",
		"Briefly report the new subagent.mcp list, whether a wildcard was/is expected to be auto-added, and confirm the preserved fields were left unchanged.",
	].join("\n\n");
}
function generatePrompt(
	node: PromptNode,
	promptState: PromptState,
	wsSkills?: WsSkills,
): string {
	if (promptState.action === "model")
		return changeModelPrompt(node, promptState.model || "");
	if (promptState.action === "mcp")
		return restrictMcpPrompt(node, promptState.mcp || []);
	return scopeSkillsPrompt(node, promptState.skills || [], wsSkills);
}
export {
	thinkingNote,
	currentSkillsState,
	privateNote,
	scopeSkillsPrompt,
	changeModelPrompt,
	restrictMcpPrompt,
	generatePrompt,
};
