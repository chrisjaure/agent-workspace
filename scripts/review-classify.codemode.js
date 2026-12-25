// Codemode script (run via the codemode tool, not bun): for each commit,
// extract signals + packed -U0 diff, then classify with pinned jev-1.16.
// The model reads the actual diff; signals are labeled context and the
// deterministic tierFloor is stated as a hard lower bound in the criteria.
/* global models, tools */
const WT = "/home/chrisjaure/agent-workspace-review-triage";
const commits = ["7468809", "7ee86b3", "c31a4ed", "118b625", "d6bc8b0", "7c001a5"];
const jev = await models.getModelOfType("classifier", "opencode-go", "jev-1.16");

const questions = {
	tier: {
		type: "choice",
		instructions:
			"Judge the minimum review tier this diff needs. Never choose below state.tierFloor. Judge what the diff does, not its size alone.",
		criteria: {
			tier0_trivial:
				"Mechanical or documentation-only change with no behavior change: docs, comments, pure renames, formatting, generated files. Safe to skip human review.",
			tier1_standard:
				"Ordinary behavior change with contained blast radius, covered by existing tests or easily verified. One standard review pass suffices.",
			tier2_high_risk:
				"Change that could break production, security posture, data, or public contracts: auth/permissions, migrations, secrets, exported API removal, sensitive paths, or wide cross-cutting change. Needs deep or specialist review.",
		},
	},
	blast_radius: {
		type: "score",
		instructions: "How far could breakage from this diff propagate?",
		criteria: [
			"Isolated to a single local path",
			"One module or subsystem",
			"Several modules or a shared component",
			"System-wide or public-contract surface",
		],
	},
	needs_architect: {
		type: "bool",
		instructions:
			"Does this diff need an architecture review lane (contracts, structure, governing docs, cross-cutting design)?",
		criteria: {
			true: "Touches public contracts, architecture, governing docs, or cross-cutting structure",
			false: "Contained change with no architectural consequence",
		},
	},
	needs_comment: {
		type: "bool",
		instructions:
			"Is comment/documentation quality a primary review concern for this diff?",
		criteria: {
			true: "Large comment or docs changes whose accuracy matters",
			false: "Comments are incidental to this diff",
		},
	},
};

const results = [];
for (const commit of commits) {
	const sigRes = await tools.bash({
		command: `cd ${WT} && bun run scripts/review-signals.ts --commit ${commit}`,
	});
	const s = JSON.parse(sigRes.output);
	const packedRes = await tools.bash({
		command: `cd ${WT} && git show ${commit} --format= --unified=0 | bun run scripts/review-pack.ts`,
	});
	const r = await models.classify(jev, {
		state: {
			tierFloor: s.hardTierFloor,
			filesChanged: s.filesChanged,
			effectiveAdditions: s.effectiveAdditions,
			effectiveDeletions: s.effectiveDeletions,
			skipFacts: s.skipFacts,
			sensitiveTags: s.sensitiveTags,
			packedDiff: packedRes.output,
		},
		questions,
	});
	results.push({
		commit,
		floor: s.hardTierFloor,
		answers: r.answers,
		usage: r.usage ?? null,
		stopReason: r.stopReason,
		error: r.errorMessage ?? null,
	});
}
return results;
