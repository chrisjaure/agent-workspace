// Run: sh tests/extension-check.sh, or node --test .pi/skills/review-triage/tests/review-log.test.ts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	appendRunRecord,
	classifyRun,
	loadRuns,
	parseRunRecord,
	summarizeRuns,
} from "../scripts/review-log.ts";
import type { RunRecord } from "../scripts/review-log.ts";

function record(overrides: Partial<RunRecord>): RunRecord {
	return parseRunRecord({
		ts: "2027-01-02T00:00:00.000Z",
		label: "main..feat/x",
		floorTier: "tier1_standard",
		finalTier: "tier1_standard",
		source: "floor",
		lanes: ["reviewer"],
		...overrides,
	});
}

describe("classifyRun", () => {
	test("no force-tier is none, whatever the tiers", () => {
		assert.equal(classifyRun(record({})), "none");
	});

	test("forcing above the triage tier is an under-call miss", () => {
		assert.equal(
			classifyRun(
				record({
					floorTier: "tier0_trivial",
					finalTier: "tier0_trivial",
					forceTier: "tier1_standard",
				}),
			),
			"under",
		);
	});

	test("trivial called triage but forced to deep review is serious", () => {
		assert.equal(
			classifyRun(
				record({
					floorTier: "tier0_trivial",
					finalTier: "tier0_trivial",
					forceTier: "tier2_high_risk",
				}),
			),
			"serious-under",
		);
	});

	test("forcing below the triage tier is an over-call miss", () => {
		assert.equal(
			classifyRun(
				record({
					floorTier: "tier2_high_risk",
					finalTier: "tier2_high_risk",
					forceTier: "tier1_standard",
				}),
			),
			"over",
		);
	});

	test("low-confidence model tier does not count as triage tier for misses", () => {
		// Floor tier1, model said tier2 unsure, maintainer forces tier1: no miss.
		assert.equal(
			classifyRun(
				record({
					modelTier: "tier2_high_risk",
					confidence: 0.42,
					forceTier: "tier1_standard",
					finalTier: "tier1_standard",
					source: "force",
				}),
			),
			"none",
		);
	});
});

describe("summarizeRuns", () => {
	test("plain counts over the window, serious miss flagged", () => {
		const runs = [
			record({
				floorTier: "tier0_trivial",
				finalTier: "tier0_trivial",
				forceTier: "tier2_high_risk",
			}),
			record({
				modelTier: "tier2_high_risk",
				confidence: 0.9,
				finalTier: "tier2_high_risk",
				source: "model",
			}),
			record({ needsHumanConfirmation: true, raisedAfterLowConfidence: true }),
		];
		const summary = summarizeRuns(runs);
		assert.equal(summary.seriousUnder, 1);
		assert.equal(summary.modelRaised, 1);
		assert.equal(summary.lowConfidenceRaised, 1);
		assert.match(summary.lines[0] ?? "", /last 3 of 3 runs/);
		assert.match(summary.lines[1] ?? "", /Serious miss/);
	});

	test("empty log says so plainly", () => {
		assert.deepEqual(summarizeRuns([]).lines, [
			"Monitoring: no recorded runs yet.",
		]);
	});
});

describe("appendRunRecord/loadRuns", () => {
	test("round-trips through a temp state dir", () => {
		const dir = mkdtempSync(path.join(tmpdir(), "rt-log-"));
		appendRunRecord(dir, record({ label: "a" }));
		appendRunRecord(dir, record({ label: "b" }));
		assert.deepEqual(
			loadRuns(dir).map((r) => r.label),
			["a", "b"],
		);
		assert.deepEqual(loadRuns(path.join(dir, "missing")), []);
	});
});

describe("parseRunRecord", () => {
	test("rejects unknown tiers and bad lanes", () => {
		assert.throws(() => record({ floorTier: "tier9" }), /floorTier/);
		assert.throws(
			() =>
				parseRunRecord({
					label: "x",
					floorTier: "tier0_trivial",
					finalTier: "tier0_trivial",
					lanes: [1],
				}),
			/lanes/,
		);
	});
});
