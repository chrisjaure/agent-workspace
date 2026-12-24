#!/usr/bin/env python3
"""Deterministic checks for a skill directory. Stdlib only.

Usage: check_skill.py <skill-dir> [--index-root DIR] [--extra-keys a,b] [--json]

Checks spec bounds, frontmatter keys, resource existence, and coupling
patterns. Judgment calls (description quality, collisions, invocation
mode, triggering) are intentionally not decided here; this script only
reports the measurements and the invocation key's presence/value.
Exit code 1 if any error-level finding, 0 otherwise.
"""

import argparse
import json
import re
import sys
from pathlib import Path

BASE_KEYS = {"name", "description", "license", "compatibility", "metadata", "allowed-tools"}
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
KEY_RE = re.compile(r"^([A-Za-z0-9_-]+):\s*(.*)$")
REF_EXTS = (".md", ".py", ".sh", ".json", ".txt", ".yaml", ".yml")


def parse_frontmatter(text):
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, text
    fields, current = {}, None
    for i, line in enumerate(lines[1:], start=1):
        if line.strip() == "---":
            return fields, "\n".join(lines[i + 1:])
        m = KEY_RE.match(line)
        if m:
            current = m.group(1)
            fields[current] = m.group(2).strip()
        elif current is not None:
            fields[current] += "\n" + line
    return None, text


def unquote(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("skill_dir")
    ap.add_argument("--index-root", default=None,
                    help="directory whose subdirectories are sibling skills (default: skill parent)")
    ap.add_argument("--extra-keys", default="",
                    help="comma-separated harness-supported frontmatter keys beyond the spec set")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    skill_dir = Path(args.skill_dir).resolve()
    errors, warnings, info = [], [], {}

    def err(cid, msg):
        errors.append({"check_id": cid, "message": msg})

    def warn(cid, msg):
        warnings.append({"check_id": cid, "message": msg})

    skill_md = skill_dir / "SKILL.md"
    if not skill_md.is_file():
        err("SPEC-00", f"no SKILL.md in {skill_dir}")
        return report(errors, warnings, info, args.json)

    text = skill_md.read_text(encoding="utf-8")
    fields, body = parse_frontmatter(text)
    if fields is None:
        err("SPEC-01", "missing or unterminated YAML frontmatter")
        return report(errors, warnings, info, args.json)

    # name
    name = unquote(fields.get("name", ""))
    info["name"] = name
    if not name:
        err("SPEC-02", "name is missing or empty")
    else:
        if not NAME_RE.match(name):
            err("SPEC-02", f"name {name!r} is not lowercase letters/digits/single hyphens")
        if len(name) > 64:
            err("SPEC-02", f"name is {len(name)} characters (max 64)")
        if name != skill_dir.name:
            err("SPEC-02", f"name {name!r} does not match directory {skill_dir.name!r}")

    # description
    desc = unquote(fields.get("description", ""))
    info["description_len"] = len(desc)
    if not desc:
        err("SPEC-03", "description is missing or empty")
    elif len(desc) > 1024:
        err("SPEC-03", f"description is {len(desc)} characters (max 1024)")
    elif len(desc) > 800:
        warn("SPEC-03", f"description is {len(desc)} characters, approaching the 1024 cap")

    # frontmatter keys
    allowed = BASE_KEYS | {k.strip() for k in args.extra_keys.split(",") if k.strip()}
    unknown = sorted(set(fields) - allowed)
    if unknown:
        err("SPEC-04", f"non-spec frontmatter keys: {', '.join(unknown)} (allowed: {', '.join(sorted(allowed))})")
    if "disable-model-invocation" in fields:
        info["disable_model_invocation"] = unquote(fields["disable-model-invocation"])
    else:
        info["disable_model_invocation"] = "absent (mode undecided by frontmatter; ask the user)"
    if "compatibility" in fields and len(unquote(fields["compatibility"])) > 500:
        err("SPEC-04", "compatibility exceeds 500 characters")

    # body budget (token figure is a chars/4 estimate, labelled as such)
    body_lines = len(body.splitlines())
    est_tokens = round(len(body) / 4)
    info.update(body_lines=body_lines, est_body_tokens_chars_div_4=est_tokens)
    if body_lines >= 500:
        err("SPEC-05", f"SKILL.md body is {body_lines} lines (budget under 500)")
    if est_tokens >= 5000:
        warn("SPEC-05", f"body is roughly {est_tokens} tokens by chars/4 estimate (budget about 5000)")

    # referenced files exist; unreferenced bundled files flagged
    refs = set()
    for token in re.findall(r"`([^`]+)`", body) + re.findall(r"\]\(([^)]+)\)", body):
        token = token.strip()
        if (not token or token.endswith("/")
                or token.startswith(("http://", "https://", "#", "/", "~/"))
                or "<" in token or "*" in token or " " in token):
            continue
        is_path_ref = (
            ("/" in token and (token.startswith(("./", "references/", "scripts/", "assets/"))
                              or token.endswith(REF_EXTS)))
            or ("/" not in token and token.endswith(".md"))
        )
        if is_path_ref:
            refs.add(token)
    for ref in sorted(refs):
        if not (skill_dir / ref).exists():
            err("SPEC-06", f"referenced file does not exist: {ref}")
    bundled = [p for p in skill_dir.rglob("*") if p.is_file() and p.name != "SKILL.md"]
    for path in bundled:
        rel = path.relative_to(skill_dir).as_posix()
        if rel not in refs and path.name not in body:
            warn("SPEC-06", f"unreferenced file in skill directory: {rel}")

    # decoupling: sibling references and absolute home paths
    index_root = Path(args.index_root).resolve() if args.index_root else skill_dir.parent
    siblings = sorted(
        p.name for p in index_root.iterdir()
        if p.is_dir() and p.name != skill_dir.name and (p / "SKILL.md").is_file()
    ) if index_root.is_dir() else []
    info["sibling_count"] = len(siblings)
    for sib in siblings:
        patterns = [f"`{sib}`", f"{sib}/SKILL.md", f"/skill:{sib}"]
        for pat in patterns:
            if pat in body or pat in text.split("---", 2)[1]:
                err("COUPLE-01", f"direct reference to sibling skill {sib!r} via {pat}")
    if re.search(r"/(?:home|Users)/[^/\s`]+/", body):
        err("COUPLE-01", "absolute home-directory path in body (non-portable)")

    return report(errors, warnings, info, args.json)


def report(errors, warnings, info, as_json):
    if as_json:
        print(json.dumps({"errors": errors, "warnings": warnings, "info": info}, indent=2))
    else:
        for e in errors:
            print(f"FAIL {e['check_id']}: {e['message']}")
        for w in warnings:
            print(f"WARN {w['check_id']}: {w['message']}")
        print(f"info: {json.dumps(info, sort_keys=True)}")
        print("verdict: " + ("FAIL" if errors else "PASS"))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
