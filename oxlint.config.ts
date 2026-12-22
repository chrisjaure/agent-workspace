import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";
export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	ignorePatterns: cloudflare.ignorePatterns,
	rules: {
		"no-magic-numbers": [
			"error",
			{ ignore: [-1, 0, 1], enforceConst: true, detectObjects: false },
		],
		// Exported signatures carry their contract so doc comments do
		// not have to restate return types.
		"typescript/explicit-module-boundary-types": [
			"error",
			{ allowArgumentsExplicitlyTypedAsAny: true },
		],
	},
	overrides: [
		{
			// Tests intentionally fire-and-forget fake-host promises and use
			// bare ports/timeouts; the substantive type rules still apply.
			files: ["**/*.{test,spec}.{ts,tsx,mts,cts}"],
			rules: {
				"typescript/no-floating-promises": "off",
				"no-magic-numbers": "off",
			},
		},
	],
});
