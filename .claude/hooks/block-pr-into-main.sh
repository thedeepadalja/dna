#!/usr/bin/env bash
# PreToolUse hook: blocks any `gh pr create` that targets main or omits --base.
set -euo pipefail

input=$(cat)
tool_name=$(printf '%s' "$input" | jq -r '.tool_name // empty')
[ "$tool_name" = "Bash" ] || exit 0

command=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')

if ! printf '%s' "$command" | grep -qE '(^|[;&|]) *gh +pr +create'; then
  exit 0
fi

if printf '%s' "$command" | grep -qE -- '--base[ =]["'"'"']?main\b'; then
  echo "Blocked: this repository never opens PRs into main. main is owner-merged only in release batches. Use --base dev instead." >&2
  exit 2
fi

if ! printf '%s' "$command" | grep -qE -- '--base[ =]'; then
  echo "Blocked: gh pr create must explicitly pass --base dev in this repository. Retry with --base dev." >&2
  exit 2
fi

exit 0
