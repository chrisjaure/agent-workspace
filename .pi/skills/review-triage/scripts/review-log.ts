#!/usr/bin/env node
// Built-in effectiveness monitoring: append one record per triage run and
// summarize rolling override counts in plain language. Records carry only
// merge-output fields plus two human facts (force-tier, accepted
// low-confidence raise); the deciding agent never updates counts by judgment.
//
// Usage:
//   node review-log.ts record <record.json> [--state-dir <dir>]
//   node review-log.ts summary [--last <n>] [--state-dir <dir>]

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const TIER_TRIVIAL = "tier0_trivial";
const TIER_STANDARD = "tier1_standard";
const TIER_DEEP = "tier2_high_risk";
const RANK_TRIVIAL = 0;
const RANK_STANDARD = 1;
const RANK_DEEP = 2;
const DEFAULT_WINDOW = 20;
const CONFIDENCE_OK = 0.6;

export interface RunRecord {
	ts: string;
	label: string;
	floorTier: string;
	modelTier?: string;
	confidence?: number;
	forceTier?: string;
	finalTier: string;
	source: string;
	needsHumanConfirmation?: boolean;
	raisedAfterLowConfidence?: boolean;
	lanes: Array<string>;
}

function tierRank(tier: string): number {
	if (tier === TIER_DEEP) {
		return RANK_DEEP;
	}
	if (tier === TIER_STANDARD) {
		return RANK_STANDARD;
	}
	return tier === TIER_TRIVIAL ? RANK_TRIVIAL : -1;
}

function isTier(value: string): boolean {
	return tierRank(value) >= RANK_TRIVIAL;
}

function fieldMap(value: unknown): Map<string, unknown> {
	const map = new Map<string, unknown>();
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return map;
	}
	for (const [key, entry] of Object.entries(value)) {
		map.set(key, entry);
	}
	return map;
}

function stringValue(fields: Map<string, unknown>, key: string): string {
	const value = fields.get(key);
	return typeof value === "string" ? value : "";
}

function tierField(
	fields: Map<string, unknown>,
	key: string,
	required: boolean,
): string | undefined {
	const value = fields.get(key);
	if (value === undefined && !required) {
		return undefined;
	}
	if (typeof value !== "string" || !isTier(value)) {
		throw new Error(
			`run record: ${key} must be a known tier, got ${JSON.stringify(value)}`,
		);
	}
	return value;
}

export function parseRunRecord(value: unknown): RunRecord {
	const fields = fieldMap(value);
	if (fields.size === 0) {
		throw new Error("run record: expected a JSON object");
	}
	const label = fields.get("label");
	if (typeof label !== "string" || label === "") {
		throw new Error("run record: label must be a non-empty string");
	}
	const lanes: Array<string> = [];
	const lanesValue = fields.get("lanes") ?? [];
	if (!Array.isArray(lanesValue)) {
		throw new Error("run record: lanes must be an array of strings");
	}
	for (const lane of lanesValue) {
		if (typeof lane !== "string") {
			throw new Error("run record: lanes must be an array of strings");
		}
		lanes.push(lane);
	}
	const confidence = fields.get("confidence");
	if (
		confidence !== undefined &&
		(typeof confidence !== "number" || !Number.isFinite(confidence))
	) {
		throw new Error(
			"run record: confidence must be a finite number when present",
		);
	}
	const tsValue = fields.get("ts");
	return {
		ts: typeof tsValue === "string" ? tsValue : new Date().toISOString(),
		label,
		floorTier: tierField(fields, "floorTier", true) ?? "",
		modelTier: tierField(fields, "modelTier", false),
		confidence,
		forceTier: tierField(fields, "forceTier", false),
		finalTier: tierField(fields, "finalTier", true) ?? "",
		source: stringValue(fields, "source"),
		needsHumanConfirmation: fields.get("needsHumanConfirmation") === true,
		raisedAfterLowConfidence: fields.get("raisedAfterLowConfidence") === true,
		lanes,
	};
}

// Tier triage produced before any human force-tier: the model only counts
// when its confidence cleared the merge threshold or the human accepted
// its low-confidence raise.
export function triageTier(record: RunRecord): string {
	if (record.forceTier === undefined) {
		return record.finalTier;
	}
	const model = record.modelTier;
	const modelApplies =
		model !== undefined &&
		((record.confidence ?? 0) >= CONFIDENCE_OK ||
			record.raisedAfterLowConfidence === true);
	return modelApplies && tierRank(model) > tierRank(record.floorTier)
		? model
		: record.floorTier;
}

export type RunClass = "under" | "over" | "serious-under" | "none";

export function classifyRun(record: RunRecord): RunClass {
	if (record.forceTier === undefined) {
		return "none";
	}
	const triage = triageTier(record);
	if (tierRank(record.forceTier) > tierRank(triage)) {
		const serious =
			tierRank(triage) === RANK_TRIVIAL &&
			tierRank(record.forceTier) === RANK_DEEP;
		return serious ? "serious-under" : "under";
	}
	return tierRank(record.forceTier) < tierRank(triage) ? "over" : "none";
}

export interface RunSummary {
	total: number;
	shown: number;
	under: number;
	over: number;
	seriousUnder: number;
	lowConfidence: number;
	lowConfidenceRaised: number;
	modelRaised: number;
	lines: Array<string>;
}

export function summarizeRuns(
	records: Array<RunRecord>,
	window = DEFAULT_WINDOW,
): RunSummary {
	const shown = records.slice(-window);
	const summary: RunSummary = {
		total: records.length,
		shown: shown.length,
		under: 0,
		over: 0,
		seriousUnder: 0,
		lowConfidence: 0,
		lowConfidenceRaised: 0,
		modelRaised: 0,
		lines: [],
	};
	for (const record of shown) {
		const cls = classifyRun(record);
		if (cls === "under") {
			summary.under += 1;
		}
		if (cls === "over") {
			summary.over += 1;
		}
		if (cls === "serious-under") {
			summary.seriousUnder += 1;
		}
		if (record.needsHumanConfirmation === true) {
			summary.lowConfidence += 1;
		}
		if (record.raisedAfterLowConfidence === true) {
			summary.lowConfidenceRaised += 1;
		}
		if (
			record.modelTier !== undefined &&
			tierRank(record.modelTier) > tierRank(record.floorTier) &&
			(record.confidence ?? 0) >= CONFIDENCE_OK
		) {
			summary.modelRaised += 1;
		}
	}
	if (shown.length === 0) {
		summary.lines.push("Monitoring: no recorded runs yet.");
		return summary;
	}
	summary.lines.push(
		`Monitoring (last ${shown.length} of ${summary.total} runs): ` +
			`you raised the tier above triage ${summary.under} time(s), ` +
			`lowered it ${summary.over} time(s); ` +
			`the classifier was unsure ${summary.lowConfidence} time(s) and you accepted its raise ${summary.lowConfidenceRaised} time(s); ` +
			`the classifier usefully raised the floor ${summary.modelRaised} time(s).`,
	);
	if (summary.seriousUnder > 0) {
		summary.lines.push(
			`Serious miss in window: ${summary.seriousUnder} deep-review change(s) triage first called trivial.`,
		);
	}
	return summary;
}

export function stateDir(explicit?: string): string {
	return explicit ?? path.join(import.meta.dirname, "..", "state");
}

export function appendRunRecord(dir: string, record: RunRecord): string {
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "runs.jsonl");
	appendFileSync(file, `${JSON.stringify(record)}\n`);
	return file;
}

export function loadRuns(dir: string): Array<RunRecord> {
	const file = path.join(dir, "runs.jsonl");
	if (!existsSync(file)) {
		return [];
	}
	return readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => parseRunRecord(JSON.parse(line) as unknown));
}

function argValue(args: Array<string>, flag: string): string | undefined {
	const index = args.indexOf(flag);
	return index >= 0 ? args[index + 1] : undefined;
}

function main(): void {
	const [, , command, ...rest] = process.argv;
	const dir = stateDir(argValue(rest, "--state-dir"));
	if (command === "record") {
		const file = rest.find(
			(a) => !a.startsWith("-") && a !== argValue(rest, "--state-dir"),
		);
		if (file === undefined) {
			throw new Error(
				"usage: review-log.ts record <record.json> [--state-dir <dir>]",
			);
		}
		const record = parseRunRecord(
			JSON.parse(readFileSync(file, "utf8")) as unknown,
		);
		appendRunRecord(dir, record);
		return;
	}
	if (command === "summary") {
		const lastArg = argValue(rest, "--last");
		const window = lastArg === undefined ? DEFAULT_WINDOW : Number(lastArg);
		if (!Number.isInteger(window) || window <= 0) {
			throw new Error("summary: --last must be a positive integer");
		}
		for (const line of summarizeRuns(loadRuns(dir), window).lines) {
			process.stdout.write(`${line}\n`);
		}
		return;
	}
	throw new Error(
		"usage: review-log.ts record <record.json> | summary [--last <n>]",
	);
}

if (path.resolve(process.argv[1] ?? "") === import.meta.filename) {
	try {
		main();
	} catch (error) {
		process.stderr.write(
			`${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	}
}
