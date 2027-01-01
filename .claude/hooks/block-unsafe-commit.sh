#!/usr/bin/env bash
# PreToolUse hook: blocks git commit, gh issue create, and gh pr create calls
# that contain AI attribution trailers, AI model mentions, or private workspace refs.
set -euo pipefail

input=$(cat)
tool_name=$(printf '%s' "$input" | jq -r '.tool_name // empty')
[ "$tool_name" = "Bash" ] || exit 0

command=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')

if ! printf '%s' "$command" | grep -qE '(^|[;&|]) *(git +commit|gh +(issue|pr) +(create|comment|edit))'; then
  exit 0
fi

if printf '%s' "$command" | grep -qiE 'Co-Authored-By:.*\b(anthropic|claude|gemini|google|openai|chatgpt|copilot|cursor|bot)\b'; then
  echo "Blocked: remove AI Co-Authored-By trailers. All commits, issues, and PRs stay strictly under the owner's name." >&2
  exit 2
fi

# Allow references to the consumer filename CLAUDE.md, but block standalone AI model/tool names.
scrubbed=$(printf '%s' "$command" | sed -E 's/CLAUDE\.md//g')
if printf '%s' "$scrubbed" | grep -qiE '\b(anthropic|claude|gemini|antigravity|sonnet|opus|haiku|openai|chatgpt)\b'; then
  echo "Blocked: remove AI model or tool names from commit messages, issues, and PRs." >&2
  exit 2
fi

if printf '%s' "$command" | grep -qiE '(\.brain/|prompt-to-both|ptb-lead|/Users/deepadalja)'; then
  echo "Blocked: remove private repository or local machine paths before writing to git or GitHub." >&2
  exit 2
fi

exit 0
