#!/bin/sh
# Hermetic checks for .githooks/pre-commit: staged Markdown and
# TypeScript are formatted into the index; a staged file that also
# has unstaged changes blocks.
# A fake oxfmt on PATH (strips trailing whitespace) stands in for the
# real formatter so the hook logic is tested without tool downloads.
set -eu

# Env config (GIT_CONFIG_*) outranks the local config set below, so a
# surrounding pi session's injected core.hooksPath would point this
# test repo at the wrong hooks. Strip it, mirroring clearGitConfigEnv()
# in tests/session-provenance.test.ts.
for _k in $(env | sed -n 's/^\(GIT_CONFIG_[A-Za-z0-9_]*\)=.*/\1/p'); do
	unset "$_k"
done

repo_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/shim" "$tmp/repo"
cat >"$tmp/shim/oxfmt" <<'EOF'
#!/bin/sh
# Fake `oxfmt --stdin-filepath <file>`: strip trailing whitespace per line.
sed 's/[[:space:]]*$//'
EOF
chmod +x "$tmp/shim/oxfmt"

cd "$tmp/repo"
git init -q
git config user.email test@example.invalid
git config user.name "Precommit Test"
# Hooks copied into the test repo: they self-scope to the repo owning
# .githooks/, so a cross-repo hooksPath would no-op.
cp -R "$repo_root/.githooks" .githooks
git config core.hooksPath "$tmp/repo/.githooks"
export PATH="$tmp/shim:$PATH"

fail() {
    printf 'FAIL: %s\n' "$1" >&2
    exit 1
}

# Staged trailing whitespace is formatted into the committed blob.
printf '# Title   \n\nbody\t \n' >doc.md
git add doc.md
git commit -q -m "formatted"
git show HEAD:doc.md | grep -q 'Title $' && fail "trailing whitespace survived commit"
git show HEAD:doc.md | grep -q '^# Title$' || fail "formatted heading missing"

# Needs formatting plus unstaged changes: commit is refused (A1 policy).
printf '# Two   \n' >doc2.md
git add doc2.md
printf '# Two   \nun unstaged line\n' >doc2.md
if git commit -q -m "blocked" 2>/dev/null; then
    fail "commit with partial staging was not blocked"
fi
[ "$(git log --format=%s -1)" = "formatted" ] || fail "blocked commit moved HEAD"

# Unstage the blocked file so later commits are not blocked by it.
git restore --staged doc2.md

# TypeScript is formatted into the committed blob too.
mkdir -p pi/extensions
printf 'export const x = 1   \n' >pi/extensions/code.ts
git add pi/extensions/code.ts
git commit -q -m "formatted ts"
git show HEAD:pi/extensions/code.ts | grep -q '1 $' && fail "trailing whitespace survived TS commit"

# JSON is outside the formatter scope (tool-written) and untouched.
printf '{ "x": 1   }\n' >config.json
git add config.json
git commit -q -m "json untouched"
git show HEAD:config.json | grep -q '1   }$' || fail "JSON was formatted by the hook"

printf 'ok: precommit hook\n'
