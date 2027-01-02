#!/usr/bin/env node
// Merge rule for adaptive PR review triage: deterministic floor first,
// decision-model verdict second, human override above both.
//
// The sensor (review-signals.ts) emits facts and a hard floor;
// a decision model (Jev via the codemode classify call in SKILL.md
// step 2, where the packed diff stays inside the call) may
// raise the tier but never lower it. This file is the maintained,
// testable form of that merge so the rule does not live only in a
// prompt. Lane dispatch stays with the root session; the lanes decided
// here are the contract it dispatches against:
//
// - reviewer: required at tier1_standard and tier2_high_risk.
// - comment: required when code comment lines changed (lane hint);
//   a model bool may only add it, never remove a hinted lane.
// - architect: optional; hinted by governing-docs/public-api/breaking/
//   dependency signals, or added by a confident model bool.
// tier0_trivial dispatches no reviewer, but hinted comment/architect
// lanes still dispatch: a comment-only or governing-docs change is
// below reviewer depth, not below all review.
//
// Usage: node .pi/skills/review-triage/scripts/review-merge.ts INPUT.json
// INPUT.json: { "signals": <review-signals output>,
//               "model"?: { "tier": ..., "confidence": 0..1,
//                            "needsArchitect"?: bool,
//                            "needsCommentLane"?: bool },
//               "forceTier"?: ... }
// Output is one JSON decision object on stdout.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReviewSignals, ReviewTier } from "./review-signals.ts";

export const LOW_CONFIDENCE_THRESHOLD = 0.6;

const TIER_RANK: Record<ReviewTier, number> = {
	tier0_trivial: 0,
	tier1_standard: 1,
	tier2_high_risk: 2,
};

export interface ModelVerdict {
	tier: ReviewTier;
	confidence: number;
	needsArchitect?: boolean;
	needsCommentLane?: boolean;
}

export interface ReviewDecision {
	tier: ReviewTier;
	source: "force" | "floor" | "model" | "floor-low-confidence";
	needsHumanConfirmation: boolean;
	lanes: { reviewer: boolean; architect: boolean; comment: boolean };
}

type SignalFacts = Pick<
	ReviewSignals,
	"hardTierFloor" | "laneHints" | "commentLinesAdded" | "commentLinesRemoved"
>;

function lanesFor(
	tier: ReviewTier,
	signals: SignalFacts,
	optional: { architect: boolean; comment: boolean },
): ReviewDecision["lanes"] {
	const active = TIER_RANK[tier] >= TIER_RANK.tier1_standard;
	return {
		reviewer: active,
		architect: signals.laneHints.architect || optional.architect,
		comment:
			signals.laneHints.comment ||
			signals.commentLinesAdded + signals.commentLinesRemoved > 0 ||
			optional.comment,
	};
}

export function mergeReviewDecision(
	signals: SignalFacts,
	model?: ModelVerdict,
	forceTier?: ReviewTier,
): ReviewDecision {
	if (forceTier !== undefined) {
		return {
			tier: forceTier,
			source: "force",
			needsHumanConfirmation: false,
			lanes: lanesFor(forceTier, signals, {
				architect: false,
				comment: false,
			}),
		};
	}
	if (model === undefined) {
		return {
			tier: signals.hardTierFloor,
			source: "floor",
			needsHumanConfirmation: false,
			lanes: lanesFor(signals.hardTierFloor, signals, {
				architect: false,
				comment: false,
			}),
		};
	}
	// A non-finite or out-of-range confidence is not evidence; treat it
	// as low confidence rather than letting NaN slip past the compare.
	const confidenceUsable =
		Number.isFinite(model.confidence) &&
		model.confidence >= 0 &&
		model.confidence <= 1;
	if (!confidenceUsable || model.confidence < LOW_CONFIDENCE_THRESHOLD) {
		// Low confidence dispatches only what the floor already earned;
		// raising on a split probability is a human decision.
		return {
			tier: signals.hardTierFloor,
			source: "floor-low-confidence",
			needsHumanConfirmation: true,
			lanes: lanesFor(signals.hardTierFloor, signals, {
				architect: false,
				comment: false,
			}),
		};
	}
	const modelRaises = TIER_RANK[model.tier] > TIER_RANK[signals.hardTierFloor];
	const tier = modelRaises ? model.tier : signals.hardTierFloor;
	return {
		tier,
		source: modelRaises ? "model" : "floor",
		needsHumanConfirmation: false,
		lanes: lanesFor(tier, signals, {
			architect: model.needsArchitect === true,
			comment: model.needsCommentLane === true,
		}),
	};
}

interface MergeInput {
	signals: SignalFacts;
	model?: ModelVerdict;
	forceTier?: ReviewTier;
}

type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| { [key: string]: JsonValue };

function isRecord(value: unknown): value is { [key: string]: JsonValue } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTier(value: unknown): value is ReviewTier {
	return (
		value === "tier0_trivial" ||
		value === "tier1_standard" ||
		value === "tier2_high_risk"
	);
}

function parseMergeInput(value: unknown): MergeInput {
	if (!isRecord(value) || !isRecord(value.signals)) {
		throw new Error("input needs a signals object");
	}
	const raw = value.signals;
	// Fail loud on a missing/invalid floor: coercing to tier0 would
	// silently dispatch little or nothing on malformed sensor output.
	if (!isTier(raw.hardTierFloor)) {
		throw new Error("input signals.hardTierFloor must be a valid tier");
	}
	if (!isRecord(raw.laneHints)) {
		throw new Error("input signals.laneHints must be an object");
	}
	const hints = raw.laneHints;
	const countField = (key: string): number => {
		const value = raw[key];
		if (value === undefined) {
			return 0;
		}
		if (typeof value !== "number" || !Number.isFinite(value)) {
			throw new Error(
				`input signals.${key} must be a finite number when present`,
			);
		}
		return value;
	};
	const signals: SignalFacts = {
		hardTierFloor: raw.hardTierFloor,
		laneHints: {
			comment: hints.comment === true,
			architect: hints.architect === true,
		},
		commentLinesAdded: countField("commentLinesAdded"),
		commentLinesRemoved: countField("commentLinesRemoved"),
	};
	let model: ModelVerdict | undefined;
	if (value.model !== undefined && !isRecord(value.model)) {
		throw new Error("input model must be an object when present");
	}
	if (isRecord(value.model)) {
		if (!isTier(value.model.tier)) {
			throw new Error("input model.tier must be a valid tier");
		}
		model = {
			tier: value.model.tier,
			confidence:
				typeof value.model.confidence === "number" ? value.model.confidence : 0,
			needsArchitect: value.model.needsArchitect === true,
			needsCommentLane: value.model.needsCommentLane === true,
		};
	}
	if (value.forceTier !== undefined && !isTier(value.forceTier)) {
		throw new Error(
			"input forceTier must be a valid tier (tier0_trivial, tier1_standard, tier2_high_risk)",
		);
	}
	return {
		signals,
		model,
		forceTier: value.forceTier,
	};
}

function main(argv: Array<string>): void {
	const inputPath = argv[0];
	if (inputPath === undefined) {
		throw new Error("usage: review-merge.ts INPUT.json");
	}
	const parsed: unknown = JSON.parse(readFileSync(inputPath, "utf8"));
	const input = parseMergeInput(parsed);
	const decision = mergeReviewDecision(
		input.signals,
		input.model,
		input.forceTier,
	);
	process.stdout.write(`${JSON.stringify(decision, null, "\t")}\n`);
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	const [, , ...args] = process.argv;
	main(args);
}
