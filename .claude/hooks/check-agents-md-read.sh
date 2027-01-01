#!/usr/bin/env bash
# PreToolUse hook: blocks Edit/Write/NotebookEdit until AGENTS.md has been read
# earlier in this same session's transcript.
set -euo pipefail

input=$(cat)
tool_name=$(printf '%s' "$input" | jq -r '.tool_name // empty')

case "$tool_name" in
  Edit|Write|NotebookEdit) ;;
  *) exit 0 ;;
esac

transcript_path=$(printf '%s' "$input" | jq -r '.transcript_path // empty')
if [ -z "$transcript_path" ] || [ ! -f "$transcript_path" ]; then
  exit 0
fi

found=$(jq -c '
  select(.type=="assistant") | .message.content[]? | select(.type=="tool_use") |
  select(
    (.name=="Read" and (.input.file_path // "" | test("AGENTS\\.md$"))) or
    (.name=="Bash" and (.input.command // "" | test("AGENTS\\.md")))
  )
' "$transcript_path" 2>/dev/null | head -1)

if [ -n "$found" ]; then
  exit 0
fi

echo "Blocked: read AGENTS.md at the repository root before editing any file here. It defines role boundaries, the branching model, and verification requirements. Read it now, then retry." >&2
exit 2
