// Pure workspace-skill name resolution for concept-map definition nodes.
// Browser copy: build.mjs inlines this file (export list stripped) before
// client.js; client passes its workspace-skill list explicitly. No globals, no DOM.
function wsSkillNameOf(entry) {
	return typeof entry === "string" ? entry : entry.name;
}
function resolveWsSkillName(raw, wsSkills) {
	for (var i = 0; i < wsSkills.length; i++) {
		var nm = wsSkillNameOf(wsSkills[i]);
		if (raw === nm || raw.endsWith("/" + nm)) return nm;
	}
	return null;
}
function effectiveSkillNames(d, wsSkills) {
	if (!d.skillsPresent)
		return wsSkills.map(function (s) {
			return wsSkillNameOf(s);
		});
	return (d.skills || [])
		.map(function (raw) {
			return resolveWsSkillName(raw, wsSkills);
		})
		.filter(Boolean);
}
export { resolveWsSkillName, effectiveSkillNames };
