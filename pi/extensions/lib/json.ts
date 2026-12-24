// Shared JSON-value parsing for extension code that reads untyped
// payloads (subagent local wire, subagent-result details, peer-chat
// message details): narrows unknown input to JsonValue/JsonObject or
// rejects it. subagents/wire.ts re-exports these for its consumers.

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| Array<JsonValue>
	| JsonObject;

export interface JsonObject {
	[key: string]: JsonValue;
}

export function toJsonValue(value: unknown): JsonValue | undefined {
	switch (typeof value) {
		case "string":
		case "number":
		case "boolean":
			return value;
		case "object": {
			if (value === null) {
				return null;
			}
			if (Array.isArray(value)) {
				const out: Array<JsonValue> = [];
				for (const item of value) {
					const parsed = toJsonValue(item);
					if (parsed === undefined) {
						return undefined;
					}
					out.push(parsed);
				}
				return out;
			}
			const entries: Array<[string, JsonValue]> = [];
			for (const [key, entry] of Object.entries(value)) {
				const parsed = toJsonValue(entry);
				if (parsed === undefined) {
					return undefined;
				}
				entries.push([key, parsed]);
			}
			return Object.fromEntries(entries);
		}
		default:
			return undefined;
	}
}

export function toJsonObject(value: unknown): JsonObject | undefined {
	const parsed = toJsonValue(value);
	return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed
		: undefined;
}
