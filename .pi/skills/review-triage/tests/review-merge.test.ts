// Run: sh tests/extension-check.sh, or node --test .pi/skills/review-triage/tests/review-merge.test.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { mergeReviewDecision } from "../scripts/review-merge.ts";
import type { ModelVerdict } from "../scripts/review-merge.ts";
import type { ReviewSignals } from "../scripts/review-signals.ts";

function facts(
	overrides: Partial<ReviewSignals> = {},
): Pick<
	ReviewSignals,
	"hardTierFloor" | "laneHints" | "commentLinesAdded" | "commentLinesRemoved"
> {
	return {
		hardTierFloor: "tier1_standard",
		laneHints: { comment: true, architect: false },
		commentLinesAdded: 1,
		commentLinesRemoved: 0,
		...overrides,
	};
}

function cliDecision(input: unknown): { tier: string; source: string } {
	const dir = mkdtempSync(path.join(tmpdir(), "review-merge-"));
	const inputPath = path.join(dir, "input.json");
	writeFileSync(inputPath, JSON.stringify(input));
	const script = path.join(import.meta.dirname, "../scripts/review-merge.ts");
	const parsed: unknown = JSON.parse(
		execFileSync(process.execPath, [script, inputPath], { encoding: "utf8" }),
	);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("merge CLI output must be an object");
	}
	const fields = new Map(Object.entries(parsed));
	const tier = fields.get("tier");
	const source = fields.get("source");
	return {
		tier: typeof tier === "string" ? tier : "",
		source: typeof source === "string" ? source : "",
	};
}

describe("mergeReviewDecision", () => {
	test("no model ships the deterministic floor", () => {
		const decision = mergeReviewDecision(facts());
		assert.equal(decision.tier, "tier1_standard");
		assert.equal(decision.source, "floor");
		assert.deepEqual(decision.lanes, {
			reviewer: true,
			architect: false,
			comment: true,
		});
	});

	test("a confident model raises the tier and may add optional lanes", () => {
		const model: ModelVerdict = {
			tier: "tier2_high_risk",
			confidence: 0.9,
			needsArchitect: true,
		};
		const decision = mergeReviewDecision(facts(), model);
		assert.equal(decision.tier, "tier2_high_risk");
		assert.equal(decision.source, "model");
		assert.equal(decision.lanes.architect, true);
		assert.equal(decision.needsHumanConfirmation, false);
	});

	test("a model can never lower the floor, nor suppress a hinted lane", () => {
		const model: ModelVerdict = {
			tier: "tier0_trivial",
			confidence: 0.95,
			needsCommentLane: false,
		};
		const decision = mergeReviewDecision(facts(), model);
		assert.equal(decision.tier, "tier1_standard");
		assert.equal(decision.lanes.comment, true);
	});

	test("low confidence dispatches floor lanes only and asks a human", () => {
		const model: ModelVerdict = {
			tier: "tier2_high_risk",
			confidence: 0.55,
			needsArchitect: true,
		};
		const decision = mergeReviewDecision(facts(), model);
		assert.equal(decision.tier, "tier1_standard");
		assert.equal(decision.source, "floor-low-confidence");
		assert.equal(decision.needsHumanConfirmation, true);
		assert.equal(decision.lanes.architect, false);
	});

	test("tier0 dispatches hinted optional lanes but no reviewer", () => {
		const decision = mergeReviewDecision(
			facts({
				hardTierFloor: "tier0_trivial",
				laneHints: { comment: true, architect: true },
			}),
		);
		assert.equal(decision.tier, "tier0_trivial");
		assert.deepEqual(decision.lanes, {
			reviewer: false,
			architect: true,
			comment: true,
		});
	});

	test("non-finite confidence is low confidence, never a raise", () => {
		const model: ModelVerdict = {
			tier: "tier2_high_risk",
			confidence: Number.NaN,
			needsArchitect: true,
		};
		const decision = mergeReviewDecision(facts(), model);
		assert.equal(decision.source, "floor-low-confidence");
		assert.equal(decision.needsHumanConfirmation, true);
		assert.equal(decision.lanes.architect, false);
	});

	test("a forced tier wins and lanes are recomputed from it", () => {
		const decision = mergeReviewDecision(
			facts({ hardTierFloor: "tier2_high_risk" }),
			{ tier: "tier2_high_risk", confidence: 0.99 },
			"tier0_trivial",
		);
		assert.equal(decision.tier, "tier0_trivial");
		assert.equal(decision.source, "force");
		assert.deepEqual(decision.lanes, {
			reviewer: false,
			architect: false,
			comment: true,
		});
	});
});

describe("review-merge CLI input validation", () => {
	const validSignals = {
		hardTierFloor: "tier1_standard",
		laneHints: { comment: false, architect: false },
	};

	test("a present but invalid forceTier fails loud instead of being dropped", () => {
		assert.throws(() =>
			cliDecision({ signals: validSignals, forceTier: "tier1" }),
		);
	});

	test("missing laneHints fails loud instead of silently dropping lanes", () => {
		assert.throws(() =>
			cliDecision({ signals: { hardTierFloor: "tier0_trivial" } }),
		);
	});

	test("a valid forceTier wins", () => {
		const decision = cliDecision({
			signals: validSignals,
			forceTier: "tier0_trivial",
		});
		assert.equal(decision.tier, "tier0_trivial");
		assert.equal(decision.source, "force");
	});

	test("a missing or invalid floor fails loud instead of coercing to tier0", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "review-merge-"));
		const inputPath = path.join(dir, "input.json");
		writeFileSync(inputPath, JSON.stringify({ signals: {} }));
		const script = path.join(import.meta.dirname, "../scripts/review-merge.ts");
		assert.throws(() => execFileSync(process.execPath, [script, inputPath]));
	});
});
