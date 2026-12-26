#!/bin/sh
# Update the Pi version pinned in this workspace, keeping every copy in sync:
# the pi pin in mise.toml, @earendil-works/pi-coding-agent and typebox in
# package.json (typebox must equal the typebox pi-coding-agent@<version>
# depends on), package-lock.json (via npm install), the installed pi
# binary (via mise install), and lastChangelogVersion in pi/settings.json.
# Seeding that field makes Pi's first launch on the new version a no-op
# (no dirty settings.json, no repeated What's New); /changelog still
# shows the full history. tests/extension-check.sh enforces the pi,
# typebox, and lastChangelogVersion matches; this script is the write side.
#
# Usage: sh scripts/update-pi.sh [--dry-run] [VERSION]
#   No VERSION: resolve with `mise latest pi`, which respects mise's
#   minimum_release_age gate. Explicit versions must also pass that gate:
#   a version hidden by `mise ls-remote pi` is refused in preflight.
#   --dry-run prints the plan without writing or installing anything.
set -eu

pkg="@earendil-works/pi-coding-agent"

printf_err() { printf '%s\n' "$*" >&2; }
die() { printf_err "update-pi: $*"; exit 1; }

usage() {
	printf '%s\n' \
		'Usage: sh scripts/update-pi.sh [--dry-run] [VERSION]' \
		'' \
		"Update the workspace Pi pin in sync everywhere: mise.toml, package.json" \
		"(@earendil-works/pi-coding-agent plus typebox matched to that build)," \
		'package-lock.json, the installed pi binary, and lastChangelogVersion' \
		"in pi/settings.json. Without VERSION, resolve via mise latest pi" \
		'(respecting minimum_release_age).'
}

dry_run=0
target=""
for arg in "$@"; do
	case "$arg" in
	--dry-run) dry_run=1 ;;
	--help | -h) usage; exit 0 ;;
	-*) die "unknown option: $arg (usage: update-pi.sh [--dry-run] [VERSION])" ;;
	*)
		[ -z "$target" ] || die "unexpected extra argument: $arg"
		target=$arg
		;;
	esac
done

# Bootstrap only locates the sibling library by script path; root
# discovery itself is the shared workspace_root_from primitive.
script_dir=$(CDPATH='' cd -P "$(dirname "$0")" && pwd) ||
	die "could not resolve script directory from $0"
# shellcheck source=../bin/lib/workspace-env.sh
. "$script_dir/../bin/lib/workspace-env.sh"
repo_root=$(workspace_root_from "$0") ||
	die "could not find the workspace root from $0"
cd "$repo_root"
for tool in node npm mise; do
	command -v "$tool" >/dev/null 2>&1 || die "$tool not found on PATH; run through mise (mise run update:pi)"
done

current_pi=$(sed -n 's/^pi = "\([^"]*\)"/\1/p' mise.toml | head -n 1)
[ -n "$current_pi" ] || die "no pi pin found in mise.toml"
settings=pi/settings.json
current_changelog=$(node -p "require('./$settings').lastChangelogVersion || ''" 2>/dev/null || printf '')
pkg_pi=$(node -p "require('./package.json').devDependencies['$pkg']")
pkg_typebox=$(node -p "require('./package.json').dependencies.typebox")

[ -n "$target" ] || target=$(mise latest pi 2>/dev/null)
printf '%s\n' "$target" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' ||
	die "not an exact x.y.z version: '$target'"

# Preflight: refuse before writing if either registry lacks the version, or
# the typebox dependency pi pins is not an exact version we can mirror.
upstream_typebox=$(npm view "$pkg@$target" dependencies.typebox 2>/dev/null) ||
	die "no $pkg@$target on npm"
printf '%s\n' "$upstream_typebox" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' ||
	die "$pkg@$target depends on typebox '$upstream_typebox' (not exact); update typebox in package.json by hand"
mise ls-remote pi 2>/dev/null | grep -Fxq "$target" ||
	die "pi $target is not available under mise's minimum_release_age gate (mise ls-remote pi); refusing to pin it"
if [ "$target" = "$current_pi" ] && [ "$target" = "$pkg_pi" ] && [ "$upstream_typebox" = "$pkg_typebox" ] && [ "$target" = "$current_changelog" ]; then
	printf 'update-pi: pi %s and typebox %s already in sync\n' "$target" "$upstream_typebox"
	exit 0
fi

printf 'update-pi: pi %s -> %s; typebox %s -> %s\n' "$current_pi" "$target" "$pkg_typebox" "$upstream_typebox"
if [ "$dry_run" -eq 1 ]; then
	printf 'update-pi: dry run; would update mise.toml, package.json, package-lock.json, %s, then run: mise install pi\n' "$settings"
	exit 0
fi

backup_dir=$(mktemp -d)
cp mise.toml package.json package-lock.json "$settings" "$backup_dir/"
restore_on_failure() {
	status=$?
	if [ "$status" -ne 0 ]; then
		cp "$backup_dir/mise.toml" "$backup_dir/package.json" "$backup_dir/package-lock.json" .
		cp "$backup_dir/settings.json" "$settings"
		printf_err 'update-pi: failed; restored mise.toml, package.json, package-lock.json, pi/settings.json from backup'
	fi
	rm -rf "$backup_dir"
	exit "$status"
}
trap restore_on_failure EXIT

sed "s/^pi = \"[^\"]*\"/pi = \"$target\"/" mise.toml >mise.toml.tmp
mv mise.toml.tmp mise.toml
grep -Fxq "pi = \"$target\"" mise.toml || die "mise.toml edit did not stick"

npm install --save-dev --save-exact "$pkg@$target"
if [ "$upstream_typebox" != "$pkg_typebox" ]; then
	npm install --save-exact "typebox@$upstream_typebox"
fi
mise install pi

node -e '
	const fs = require("fs");
	const path = process.argv[1];
	const settings = JSON.parse(fs.readFileSync(path, "utf8"));
	settings.lastChangelogVersion = process.argv[2];
	// No trailing newline, matching the format Pi itself writes.
	fs.writeFileSync(path, JSON.stringify(settings, null, 2));
' "$repo_root/$settings" "$target" || die "failed to seed lastChangelogVersion in $settings"

# Verify every copy landed before declaring success.
[ "$(sed -n 's/^pi = "\([^"]*\)"/\1/p' mise.toml | head -n 1)" = "$target" ] ||
	die "verification failed: mise.toml pi pin"
[ "$(node -p "require('./package.json').devDependencies['$pkg']")" = "$target" ] ||
	die "verification failed: package.json pi-coding-agent pin"
[ "$(node -p "require('./package.json').dependencies.typebox")" = "$upstream_typebox" ] ||
	die "verification failed: package.json typebox pin"
[ "$(node -p "require('./node_modules/$pkg/package.json').dependencies.typebox")" = "$upstream_typebox" ] ||
	die "verification failed: installed pi-coding-agent typebox dependency"
[ "$(node -p "require('./$settings').lastChangelogVersion || ''")" = "$target" ] ||
	die "verification failed: $settings lastChangelogVersion"
installed_pi=$(mise exec -- pi --version 2>/dev/null)
[ "$installed_pi" = "$target" ] || die "verification failed: installed pi is '$installed_pi', want '$target'"

trap - EXIT
rm -rf "$backup_dir"
printf 'update-pi: pi %s, typebox %s synced (mise.toml, package.json, package-lock.json, installed binary, %s)\n' "$target" "$upstream_typebox" "$settings"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
	git diff --stat -- mise.toml package.json package-lock.json "$settings"
fi
printf 'update-pi: next: review the diff, then run: mise run check\n'
