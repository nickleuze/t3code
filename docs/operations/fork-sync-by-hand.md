# Rebase the fork by hand

The daily [fork sync](../../.github/workflows/fork-sync.yml) rebases `nick/patches` onto upstream's
newest release. When it can't, it publishes nothing and leaves a `nick/sync-conflict/<tag>` branch.
This is the procedure for finishing that rebase by hand, for a person or an agent.

## Set up

1. Target: the first line of `.github/scripts/fork-upstream-tags.sh` (`<tag> <commit>`). Fetch the
   commit: `git fetch upstream <commit>`.
2. Make a worktree from `origin/nick/patches` next to the main checkout, never inside it, and run
   `pnpm install --frozen-lockfile` there.
3. Run every rebase command with the budget merge driver and without hooks, as the sync does:

   ```sh
   cp .github/scripts/fork-merge-budget.sh "$TMPDIR/"
   echo 'apps/server/src/provider/agentContextBudget.json merge=fork-budget' > "$TMPDIR/budget-attributes"
   git -c core.hooksPath=/dev/null -c core.attributesFile="$TMPDIR/budget-attributes" \
     -c "merge.fork-budget.driver='$TMPDIR/fork-merge-budget.sh' %O %A %B" \
     rebase --onto <commit> "$(git merge-base HEAD <commit>)"
   ```

   Never change `git config`: worktrees share it with the main checkout.

## Resolve conflicts

- Keep upstream's change and the patch's intent. Read the patch (`git show REBASE_HEAD`) and the
  upstream commits that touched the same lines (`git log <old base>..<commit> -- <file>`).
- Each feature is one patch, and the fork's user docs live only in `docs/user/fork.md`. A conflict in
  another `docs/user` file means a patch edited upstream's docs: take upstream's file.
- `apps/web/src/routeTree.gen.ts` is generated: take upstream's and regenerate it with the TanStack
  router generator.
- Keep every patch. If upstream has landed a feature a patch carries ("drop once it lands
  upstream"), stop and report instead of dropping it.

## Check

Run from the worktree, with `node_modules/.bin` on `PATH`:

1. `vp run --concurrency-limit 2 typecheck`. A task that exits with 137 ran out of memory; run that
   package's typecheck on its own. Fix type errors in the working tree, then fold the fixes into the
   patches that own the lines: `python3 .github/scripts/fork-fixup-by-blame.py <commit>`.
2. `vp build` in `apps/web`.
3. `vp lint` and `vp fmt --check` on the files the patches change
   (`git diff --name-only <commit>..HEAD`).
4. `.github/scripts/fork-check-tests.sh <commit>`: it fails only for tests that pass on upstream.
5. `vp test run` in `apps/web` for the `*.browser.test.tsx` files beside the changed web files.
6. The patch count is unchanged, `<commit>` is an ancestor of `HEAD`, and no conflict markers remain.

## Publish

1. `git push --force-with-lease=nick/patches:<old head> origin HEAD:nick/patches`. The push starts
   [Fork release](../../.github/workflows/fork-release.yml); wait for it to publish.
2. If the target is still upstream's newest release, run the sync once
   (`gh workflow run fork-sync.yml -R nickleuze/t3code --ref nick/patches`). It finds `nick/patches`
   up to date and deletes the stale `nick/sync-conflict/*` branches.
3. Remove the worktree and its branch.

Stop and report without pushing when a check still fails after two attempts at fixing it, or when a
conflict needs a product decision.
