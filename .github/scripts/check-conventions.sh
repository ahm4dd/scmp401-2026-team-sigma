#!/usr/bin/env bash
# Enforces Rule 05: branch names, Conventional Commit subjects, PR title, and
# "Closes #<issue>" in the PR body. Inputs arrive as environment variables so
# untrusted PR text is never interpolated into the shell.
#
# Required env: HEAD_REF, BASE_REF, PR_TITLE, PR_BODY, BASE_SHA, HEAD_SHA
set -euo pipefail

types='feat|fix|docs|refactor|test|chore|ci|perf|style|build|revert'
scopes='auth|accounts|risk|transfers|payments|admin|outbox|database|api-types|ui|web|standards|srs|arch|tests|release|repo|deps'
subject_re='^('"${types}"')\(('"${scopes}"')\)!?: [a-z0-9`].*[^.]$'
branch_re='^(feature|fix|docs|test|chore|ci|refactor|perf)/[a-z0-9]+(-[a-z0-9]+)*$'
max_len=72
status=0

error() {
  echo "::error::$1"
  status=1
}

check_subject() {
  local subject="$1" label="$2"
  if ((${#subject} > max_len)); then
    error "${label} is ${#subject} characters (max ${max_len}): ${subject}"
  fi
  if ! [[ ${subject} =~ ${subject_re} ]]; then
    error "${label} must be '<type>(<scope>): <lowercase summary>' without a trailing period: ${subject}"
  fi
}

# Branch name
if [[ ${BASE_REF} == 'main' ]]; then
  [[ ${HEAD_REF} == 'develop' ]] || error "PRs into main must come from develop (got '${HEAD_REF}')."
elif ! [[ ${HEAD_REF} =~ ${branch_re} ]]; then
  error "Branch '${HEAD_REF}' must match <type>/<kebab-topic>, e.g. feature/transfers-ordered-locks."
fi

# PR title
check_subject "${PR_TITLE}" 'PR title'

# Every non-merge commit in the PR
while IFS= read -r subject; do
  [[ -n ${subject} ]] && check_subject "${subject}" 'Commit subject'
done < <(git log --no-merges --format=%s "${BASE_SHA}..${HEAD_SHA}")

# Issue link for PRs into develop
if [[ ${BASE_REF} == 'develop' ]]; then
  if ! grep -Eiq '(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' <<<"${PR_BODY}"; then
    error "PR body must link its issue with 'Closes #<issue>'."
  fi
fi

if ((status == 0)); then
  echo 'All conventions satisfied.'
fi
exit "${status}"
