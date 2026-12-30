// Pure workspace-skill name resolution for concept-map definition nodes.
// Browser copy: build.ts inlines this file (types and export list
// stripped) before client.js; client passes its workspace-skill list
// explicitly. No globals, no DOM.

export type WsSkillEntry =
	| string
	| { name: string; disableModelInvocation?: boolean };

function wsSkillNameOf(entry: WsSkillEntry): string {
	return typeof entry === "string" ? entry : entry.name;
}

function resolveWsSkillName(
	raw: string,
	wsSkills: Array<WsSkillEntry>,
): string | null {
	for (const entry of wsSkills) {
		const nm = wsSkillNameOf(entry);
		if (raw === nm || raw.endsWith("/" + nm)) return nm;
	}
	return null;
}

function effectiveSkillNames(
	d: { skillsPresent?: boolean; skills?: Array<string> },
	wsSkills: Array<WsSkillEntry>,
): Array<string> {
	// Discovery inheritance reaches only model-invocable skills;
	// explicitly named skills still resolve (including hidden ones).
	if (!d.skillsPresent)
		return wsSkills
			.filter((s) => typeof s === "string" || !s.disableModelInvocation)
			.map((s) => wsSkillNameOf(s));
	return (d.skills || [])
		.map((raw) => resolveWsSkillName(raw, wsSkills))
		.filter((n): n is string => n !== null);
}

export { effectiveSkillNames, resolveWsSkillName };
