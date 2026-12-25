// Codemode script (run via the codemode tool, not bun): full pipeline per
// commit: signals -> packed -U0 diff -> jev-1.16 classify -> merge
// guardrail (scripts/review-merge.ts) -> dispatch decision JSON.
// Supersedes review-classify.codemode.js (CP3 prototype).
/* global models, tools */

const LANE_PROBABILITY_THRESHOLD = 0.5;
const STABILITY_RERUNS = 2;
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

async function classifyCommit(commit) {
	const sigRes = await tools.bash({
		command: `cd ${WT} && bun run scripts/review-signals.ts --commit ${commit}`,
	});
	const s = JSON.parse(sigRes.output);
	const packedRes = await tools.bash({
		command: `cd ${WT} && git show ${commit} --format= --unified=0 | bun run scripts/review-pack.ts`,
	});
	const state = {
		tierFloor: s.hardTierFloor,
		filesChanged: s.filesChanged,
		effectiveAdditions: s.effectiveAdditions,
		effectiveDeletions: s.effectiveDeletions,
		skipFacts: s.skipFacts,
		sensitiveTags: s.sensitiveTags,
		packedDiff: packedRes.output,
	};
	const r = await models.classify(jev, { state, questions });
	return { signals: s, state, result: r };
}

const results = [];
for (const commit of commits) {
	const { signals, result } = await classifyCommit(commit);
	const a = result.answers;
	const model = {
		tier: a.tier.choice,
		confidence: a.tier.confidence,
		needsArchitect:
			(a.needs_architect?.probability ?? 0) >= LANE_PROBABILITY_THRESHOLD,
		needsCommentLane:
			(a.needs_comment?.probability ?? 0) >= LANE_PROBABILITY_THRESHOLD,
	};
	const inputJson = JSON.stringify({ signals, model });
	const mergeRes = await tools.bash({
		command: `cd ${WT} && cat > /tmp/merge-in.json <<'EOF'\n${inputJson}\nEOF\nbun run scripts/review-merge.ts /tmp/merge-in.json`,
	});
	results.push({
		commit,
		floor: signals.hardTierFloor,
		model,
		blast_radius: a.blast_radius?.score ?? null,
		decision: JSON.parse(mergeRes.output),
		usage: result.usage ?? null,
		stopReason: result.stopReason,
	});
}

// Stability: re-classify 7468809 twice more, tier only.
const stability = [];
{
	const sigRes = await tools.bash({
		command: `cd ${WT} && bun run scripts/review-signals.ts --commit 7468809`,
	});
	const s = JSON.parse(sigRes.output);
	const packedRes = await tools.bash({
		command: `cd ${WT} && git show 7468809 --format= --unified=0 | bun run scripts/review-pack.ts`,
	});
	for (let i = 0; i < STABILITY_RERUNS; i++) {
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
		stability.push(r.answers.tier.choice);
	}
}
return { results, stability7468809: ["tier1_standard (CP5 main run)", ...stability] };
