#!/usr/bin/env bash
# The one way to merge. Run it in your worktree, on a branch with an open
# pull request. One merge at a time per machine: it brings main into the
# branch, runs check.sh on the result, and squash merges. When the repo uses
# GitHub's merge queue it adds the pull request to the queue instead.
#
# Usage: scripts/dev/merge.sh
# Exit status: 0 merged or queued, 1 not merged, 2 it could not start.
set -euo pipefail

stop() {
  echo "merge: $1" >&2
  exit "${2:-1}"
}

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)" || exit 2
branch=$(git branch --show-current)
[[ -n $branch && $branch != main ]] || stop "run it on your own branch, not main" 2
[[ -z $(git status --porcelain) ]] || stop "commit your changes first" 2
command -v flock >/dev/null || stop "needs flock (util-linux)" 2

number=$(gh pr view "$branch" --json number,state -q 'select(.state == "OPEN") | .number') ||
  stop "GitHub query failed, or $branch has no pull request" 2
[[ -n $number ]] || stop "$branch has no open pull request" 2
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner) || stop "GitHub query failed" 2
# shellcheck disable=SC2016 # GraphQL variables, not shell ones
queue=$(gh api graphql -f owner="${repo%/*}" -f name="${repo#*/}" \
  -f query='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { mergeQueue(branch: "main") { id } } }' \
  -q '.data.repository.mergeQueue.id // ""') || stop "GitHub query failed" 2

# All worktrees share the common git folder, so they share this lock. The
# system releases it when this script ends, however it ends.
lock=$(git rev-parse --path-format=absolute --git-common-dir)/merge.lock
exec 9>>"$lock"
if ! flock -n 9; then
  echo "merge: waiting for $(cat "$lock")"
  flock -w 1800 9 || stop "still locked after 30 minutes by $(cat "$lock")"
fi
echo "$branch (process $$)" >"$lock"

# Main can move while the checks run (another machine merged), so check
# again until what was tested is what gets merged.
for _ in 1 2 3; do
  git fetch -q origin main
  tested=$(git rev-parse origin/main)
  if ! git merge -q --no-edit origin/main; then
    git merge --abort
    stop "conflicts with main. Merge origin/main, fix them, and run this again"
  fi
  # Exit 3 means a tool was missing: not a pass, so it stops here too.
  scripts/dev/check.sh 9>&- || stop "the checks did not all pass on top of main"
  [[ -z $(git status --porcelain) ]] || stop "the checks changed files; commit them first"
  git push -q origin "HEAD:refs/heads/$branch"
  if [[ -n $queue ]]; then
    gh pr merge "$number"
    echo "merge: #$number is in the merge queue"
    exit 0
  fi
  git fetch -q origin main
  if [[ $(git rev-parse origin/main) == "$tested" ]]; then
    gh pr merge "$number" --squash --match-head-commit "$(git rev-parse HEAD)"
    # The repo may delete merged branches by itself. gh's --delete-branch
    # would switch to main, which another worktree has checked out.
    if git ls-remote --exit-code --heads origin "refs/heads/$branch" >/dev/null; then
      git push -q origin --delete "refs/heads/$branch"
    fi
    echo "merge: merged #$number"
    exit 0
  fi
  echo "merge: main moved during the checks; checking again"
done
stop "main kept moving; try again, or turn on the merge queue"
