#!/usr/bin/env bash
# Waits for GitHub to merge the pull requests the weekly watch opened (it does
# once their required checks pass), and fails when one is still open at the
# end: its CI is red, or the merge was refused. That one gets a comment, and
# waits for a person. One a person closed meanwhile was dealt with.
#
# Usage: wait-for-merge.sh <pull request url>...   (GH_TOKEN set)
set -euo pipefail

# an hour in all: a CI run lasts some 6 minutes, 35 at its own timeouts
polls="${POLLS:-60}"
poll_seconds="${POLL_SECONDS:-60}"

pending=("$@")
for ((poll = 1; poll <= polls && ${#pending[@]} > 0; poll++)); do
  still_open=()
  for pull in "${pending[@]}"; do
    state="$(gh pr view "$pull" --json state --jq .state)"
    if [ "$state" = OPEN ]; then
      still_open+=("$pull")
    else
      echo "$pull: $state"
    fi
  done
  # the +: bash 3.2 (macOS) calls an empty array unset
  pending=(${still_open[@]+"${still_open[@]}"})
  if [ "${#pending[@]}" -gt 0 ] && [ "$poll" -lt "$polls" ]; then
    sleep "$poll_seconds"
  fi
done

[ "${#pending[@]}" -gt 0 ] || exit 0
for pull in "${pending[@]}"; do
  echo "::error::$pull was not merged: its CI did not pass, or GitHub refused the merge"
  gh pr comment "$pull" --body "Not merged by itself: the CI did not pass on this version, or GitHub refused the merge. It stays open for a person."
done
exit 1
