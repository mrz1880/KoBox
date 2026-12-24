#!/usr/bin/env bash
# Runs the CI on a pull request the weekly watch opened, and merges it once
# every check passed: the Tuesday window then installs it, and goes back by
# itself if the box does not hold. A pull request whose CI fails stays open
# for a person, with a comment saying so.
#
# A pull request opened with the workflow token triggers no workflow, and
# neither does its merge: the CI is started by hand on the branch, then on
# main, whose newest commit the Tuesday window only installs once green.
#
# Usage: merge-when-green.sh <branch>   (GH_TOKEN set, run from the clone)
set -euo pipefail

branch="$1"
sha="$(git rev-parse "origin/$branch")"
gh workflow run kobox-ci.yml --ref "$branch"

run=""
for _ in $(seq 1 30); do
  run="$(gh run list --workflow kobox-ci.yml --branch "$branch" --event workflow_dispatch \
    --json databaseId,headSha --jq "map(select(.headSha == \"$sha\"))[0].databaseId // empty")"
  [ -n "$run" ] && break
  sleep 10
done
if [ -z "$run" ]; then
  echo "no CI run started on $branch" >&2
  exit 1
fi

if gh run watch "$run" --exit-status --interval 60 >/dev/null; then
  gh pr merge "$branch" --squash --delete-branch
  gh workflow run kobox-ci.yml --ref main
  echo "$branch merged"
else
  gh pr comment "$branch" --body "The CI did not pass on this version: it stays open for a person. Run: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run"
  echo "$branch left open: its CI failed"
fi
