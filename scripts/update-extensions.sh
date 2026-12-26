#!/bin/sh
# Update the Pi extension package pins in pi/settings.json to the newest
# npm release that is at least MIN_RELEASE_AGE_DAYS old. pi/README.md links
# package names without versions, so bumps need no README edit; the name-set
# check in tests/docs-check.sh still applies. This is the
# write side for the pins that Pi itself does not check at startup when
# they are exact versions; the scheduled update-versions workflow runs it.
#
# The write also rebuilds extensionChangelogVersions from the new pins:
# Pi keys that map by the full "npm:<name>@<version>" source, so every
# bump otherwise orphans the old key and adds a new line at next launch,
# dirtying pi/settings.json. Seeding the new key here (and dropping all
# others) makes that startup write a no-op; it matches Pi's own behavior
# for a brand-new source key, which records the version without showing
# a changelog.
#
# Usage: sh scripts/update-extensions.sh [--dry-run]
#   Every npm package in pi/settings.json must be pinned to an exact
#   x.y.z version ("npm:<name>@<version>"); unpinned or non-npm entries
#   are refused. Set MIN_RELEASE_AGE_DAYS (default 1) to change the
#   release-age gate. --dry-run prints the plan without writing anything.
set -eu

printf_err() { printf '%s\n' "$*" >&2; }
die() { printf_err "update-extensions: $*"; exit 1; }

usage() {
	printf '%s\n' \
		'Usage: sh scripts/update-extensions.sh [--dry-run]' \
		'' \
		"Update the Pi extension pins in pi/settings.json" \
		"to the newest npm release at least MIN_RELEASE_AGE_DAYS (default 1) old." \
		'Every packages entry must be an npm spec pinned to an exact x.y.z version.'
}

dry_run=0
for arg in "$@"; do
	case "$arg" in
	--dry-run) dry_run=1 ;;
	--help | -h) usage; exit 0 ;;
	*) die "unknown argument: $arg (usage: update-extensions.sh [--dry-run])" ;;
	esac
done

min_days=${MIN_RELEASE_AGE_DAYS:-1}
printf '%s\n' "$min_days" | grep -Eq '^[0-9]+$' ||
	die "MIN_RELEASE_AGE_DAYS must be a non-negative integer: '$min_days'"

# Bootstrap only locates the sibling library by script path; root
# discovery itself is the shared workspace_root_from primitive.
script_dir=$(CDPATH='' cd -P "$(dirname "$0")" && pwd) ||
	die "could not resolve script directory from $0"
# shellcheck source=../bin/lib/workspace-env.sh
. "$script_dir/../bin/lib/workspace-env.sh"
repo_root=$(workspace_root_from "$0") ||
	die "could not find the workspace root from $0"
cd "$repo_root"
for tool in node npm; do
	command -v "$tool" >/dev/null 2>&1 || die "$tool not found on PATH; run through mise (mise run update:extensions)"
done

settings=pi/settings.json
[ -f "$settings" ] || die "$settings not found"

# Print one "<name>\t<current-version>" line per packages entry. Only
# string npm specs pinned to an exact version are supported.
list_packages() {
	node -e '
		const settings = require(process.argv[1]);
		for (const entry of settings.packages || []) {
			if (typeof entry !== "string" || !entry.startsWith("npm:")) {
				console.error("unsupported packages entry: " + JSON.stringify(entry));
				process.exit(1);
			}
			const spec = entry.slice("npm:".length);
			const at = spec.lastIndexOf("@");
			if (at <= 0) {
				console.error("package is not pinned to an exact version: " + entry);
				process.exit(1);
			}
			console.log(spec.slice(0, at) + "\t" + spec.slice(at + 1));
		}
	' "$repo_root/$settings"
}

# Print the newest exact x.y.z release of $1 newer than $2 and
# published at least min_days ago, or nothing when no release passes
# the gate. Never proposes a downgrade: a current pin younger than
# the gate must stay until a newer release ages past it.
resolve_target() {
	resolve_dir=$(mktemp -d)
	npm view "$1" versions --json >"$resolve_dir/versions.json" 2>/dev/null ||
		die "no npm package named $1"
	npm view "$1" time --json >"$resolve_dir/time.json" 2>/dev/null ||
		die "no publish times for $1"
	node -e '
		const fs = require("fs");
		const versions = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
		const times = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
		const cutoff = Date.now() - Number(process.argv[3]) * 86400000;
		const exact = /^[0-9]+\.[0-9]+\.[0-9]+$/;
		const key = (v) => v.split(".").map(Number);
		const current = key(process.argv[4]);
		let best = null;
		for (const version of versions) {
			if (!exact.test(version)) continue;
			const parts = key(version);
			const newer = parts[0] > current[0] ||
				(parts[0] === current[0] && parts[1] > current[1]) ||
				(parts[0] === current[0] && parts[1] === current[1] && parts[2] > current[2]);
			if (!newer) continue;
			const published = Date.parse(times[version] || "");
			if (Number.isNaN(published) || published > cutoff) continue;
			if (!best) { best = version; continue; }
			const a = key(version), b = key(best);
			if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) ||
				(a[0] === b[0] && a[1] === b[1] && a[2] > b[2])) best = version;
		}
		if (best) console.log(best);
	' "$resolve_dir/versions.json" "$resolve_dir/time.json" "$min_days" "$2"
	rm -rf "$resolve_dir"
}

plan=$(mktemp)
trap 'rm -f "$plan"' EXIT INT TERM

list_packages | while IFS=$(printf '\t') read -r name current; do
	printf '%s\n' "$current" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' ||
		die "package $name is not pinned to an exact version: '$current'"
	target=$(resolve_target "$name" "$current")
	[ -n "$target" ] || target=$current
	if [ "$target" != "$current" ]; then
		printf '%s\t%s\t%s\n' "$name" "$current" "$target" >>"$plan"
	fi
done

if [ ! -s "$plan" ]; then
	printf 'update-extensions: all packages already at newest release >= %s days old\n' "$min_days"
	exit 0
fi

while IFS=$(printf '\t') read -r name current target; do
	printf 'update-extensions: %s %s -> %s\n' "$name" "$current" "$target"
done <"$plan"
if [ "$dry_run" -eq 1 ]; then
	printf 'update-extensions: dry run; would update %s\n' "$settings"
	exit 0
fi

backup_dir=$(mktemp -d)
cp "$settings" "$backup_dir/"
restore_on_failure() {
	status=$?
	if [ "$status" -ne 0 ]; then
		cp "$backup_dir/settings.json" "$settings"
		printf_err 'update-extensions: failed; restored pi/settings.json from backup'
	fi
	rm -rf "$backup_dir"
	exit "$status"
}
trap restore_on_failure EXIT

while IFS=$(printf '\t') read -r name current target; do
	tmp_file=$(mktemp)
	sed "s|\"npm:$name@$current\"|\"npm:$name@$target\"|" "$settings" >"$tmp_file"
	mv "$tmp_file" "$settings"
	grep -Fxq "    \"npm:$name@$target\"," "$settings" ||
		grep -Fxq "    \"npm:$name@$target\"" "$settings" ||
		die "verification failed: $settings pin for $name"
done <"$plan"

node -e '
	const fs = require("fs");
	const path = process.argv[1];
	const settings = JSON.parse(fs.readFileSync(path, "utf8"));
	const changelog = {};
	for (const entry of settings.packages || []) {
		const spec = entry.slice("npm:".length);
		const at = spec.lastIndexOf("@");
		const key = JSON.stringify({ source: entry, scope: "user" });
		changelog[key] = spec.slice(at + 1);
	}
	settings.extensionChangelogVersions = changelog;
	// No trailing newline, matching the format Pi itself writes.
	fs.writeFileSync(path, JSON.stringify(settings, null, 2));
' "$repo_root/$settings" || die "failed to rebuild extensionChangelogVersions in $settings"
node -e '
	const fs = require("fs");
	const settings = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
	const valid = new Set((settings.packages || []).map((entry) => JSON.stringify({ source: entry, scope: "user" })));
	const seen = settings.extensionChangelogVersions || {};
	for (const key of Object.keys(seen)) {
		if (!valid.has(key)) { console.error("stale extensionChangelogVersions key: " + key); process.exit(1); }
	}
	for (const key of valid) {
		if (seen[key] !== JSON.parse(key).source.split("@").pop()) { console.error("extensionChangelogVersions not seeded for: " + key); process.exit(1); }
	}
' "$repo_root/$settings" || die "verification failed: $settings extensionChangelogVersions"

trap - EXIT
rm -rf "$backup_dir"
printf 'update-extensions: synced (%s)\n' "$settings"
printf 'update-extensions: next: review the diff, then run: mise run check\n'
