#!/usr/bin/env python3
"""Folds uncommitted fixes into the fork patches that own the changed lines.

Usage: fork-fixup-by-blame.py <upstream commit>

Each hunk of the working tree's changes goes to the patch (a commit in
<upstream>..HEAD) that last touched the lines it replaces, or for an insertion,
the line before it. A hunk in lines no patch touched goes to the newest patch
that changed its file, else the newest patch. The fixups are then squashed in,
so the number of patches stays the same.
"""
import re
import subprocess
import sys
from collections import OrderedDict


def git(*args, check=True):
    return subprocess.run(["git", *args], capture_output=True, text=True, check=check).stdout


upstream = sys.argv[1]
patches = git("rev-list", f"{upstream}..HEAD").split()
if not patches:
    sys.exit("No fork patches above the upstream commit.")
diff = git("diff", "-U0", "--no-color", "--no-ext-diff", "HEAD")
if not diff.strip():
    sys.exit(0)


def owner_of(path, start, count):
    lines = range(start, start + count) if count > 0 else [max(start, 1)]
    for line in lines:
        out = git("blame", "-l", "-s", "-L", f"{line},{line}", "HEAD", "--", path, check=False)
        sha = out.split()[0].lstrip("^") if out else ""
        if sha in patches:
            return sha
    touched = git("log", "--format=%H", f"{upstream}..HEAD", "--", path).split()
    return touched[0] if touched else patches[0]


groups = OrderedDict()
for file_diff in re.split(r"(?=^diff --git )", diff, flags=re.M):
    if not file_diff.strip():
        continue
    head, *hunks = re.split(r"(?=^@@ )", file_diff, flags=re.M)
    match = re.search(r"^(?:\+\+\+ b|--- a)/(.*)$", head, re.M)
    if match is None or not hunks:
        # A binary or mode-only change: give it to the newest patch.
        groups.setdefault(patches[0], OrderedDict()).setdefault(head, [])
        continue
    path = match.group(1)
    for hunk in hunks:
        start, count = re.match(r"@@ -(\d+)(?:,(\d+))?", hunk).groups()
        sha = owner_of(path, int(start), 1 if count is None else int(count))
        groups.setdefault(sha, OrderedDict()).setdefault(head, []).append(hunk)

for sha, files in groups.items():
    patch = "".join(head + "".join(hunks) for head, hunks in files.items())
    subprocess.run(["git", "apply", "--cached", "--unidiff-zero", "-"], input=patch, text=True, check=True)
    subject = git("log", "-1", "--format=%s", sha).strip()
    git("commit", "-q", "--no-verify", "-m", f"fixup! {subject}")
    print(f"{len(sum(files.values(), []))} hunk(s) -> {sha[:10]} {subject}")

git("checkout", "--", ".")
subprocess.run(
    ["git", "-c", "core.hooksPath=/dev/null", "rebase", "-q", "-i", "--autosquash", upstream],
    env={**__import__("os").environ, "GIT_SEQUENCE_EDITOR": "true"},
    check=True,
)
