# shellcheck shell=sh
# Metadata contract for commands in bin/bench-commands/.
#
# A command's header is the run of comment and blank lines after the shebang.
# It ends at the first line of code. Leading whitespace before a comment is
# allowed. Both shell (`#`) and Node (`//`) comment prefixes are recognized,
# so extensionless Node commands (for example `bench agents`, which cannot
# use `#` comments) declare the same fields. Recognized fields:
#
#   # bench-requires: git zellij
#   # bench-requires-optional: less fzf
#
# Tokens are command names ([A-Za-z0-9._+-]+). Repeated fields are unioned.
# Metadata is declarative: commands keep their own runtime checks, since
# invoking a command file directly bypasses the dispatcher.

_bench_meta_field() {
    _bench_file=$1
    _bench_field=$2
    _bench_mode=$3
    [ -f "$_bench_file" ] || return 0
    awk -v field="$_bench_field" -v mode="$_bench_mode" '
        NR == 1 { next }
        /^[[:space:]]*$/ { next }
        /^[[:space:]]*(#|\/\/)/ {
            line = $0
            sub(/^[[:space:]]+/, "", line)
            sub(/^(#|\/\/) /, "", line)
            prefix = field ":"
            if (index(line, prefix) == 1) {
                count = split(substr(line, length(prefix) + 1), parts, /[[:space:]]+/)
                for (i = 1; i <= count; i++) {
                    token = parts[i]
                    if (token == "") continue
                    valid = token ~ /^[A-Za-z0-9._+-]+$/
                    if (mode == "valid" && valid && !seen[token]++) print token
                    if (mode == "invalid" && !valid) print token
                }
            }
            next
        }
        { exit }
    ' "$_bench_file"
}

# Print the valid tool names declared in FIELD.
bench_meta_tools() {
    _bench_meta_field "$1" "$2" valid
}

# Print the tokens in FIELD that do not match the tool-name grammar.
bench_meta_invalid() {
    _bench_meta_field "$1" "$2" invalid
}

# Fail (127) when a required tool from the command's header is not resolvable.
bench_meta_require() {
    for _bench_tool in $(bench_meta_tools "$1" bench-requires); do
        if command -v "$_bench_tool" >/dev/null 2>&1; then
            continue
        fi
        printf 'bench: %s requires %s, which was not found\n' "${1##*/}" "$_bench_tool" >&2
        return 127
    done
}
