#!/usr/bin/env bash
# Claude Code UserPromptSubmit hook.
# Appends every prompt sent to Claude, word for word, to PROMPTS.md.
# Logs nothing before the competition starts (2026-12-11 16:30 IST).
set -euo pipefail

START_EPOCH="${PROMPT_LOG_START_EPOCH:-1796986800}"   # 2026-12-11 16:30 IST
LOG_FILE="${PROMPT_LOG_FILE:-${CLAUDE_PROJECT_DIR:-$(pwd)}/PROMPTS.md}"

input="$(cat)"

if [ "$(date +%s)" -lt "$START_EPOCH" ]; then
  exit 0
fi

prompt="$(printf '%s' "$input" | jq -r '.prompt // empty')"
# Strip clipboard-paste wrapper tags; keep the pasted text itself.
prompt="$(printf '%s' "$prompt" | sed -E '/^<\/?pasted_content( id="[^"]*")?>$/d')"
if [ -z "$prompt" ]; then
  exit 0
fi

if [ ! -f "$LOG_FILE" ]; then
  cat > "$LOG_FILE" <<'EOF'
# Prompts used

Stark Vibe-a-thon, 11 December 2026. Tool: Claude Code with Claude Opus 5.5.

This file lists every prompt given to Claude during the event, word for word and in order, with the time it was sent (IST). A Claude Code hook appends each prompt automatically, so nothing here was edited or left out.
EOF
fi

count="$(grep -c '^## Prompt ' "$LOG_FILE" || true)"
n=$(( ${count:-0} + 1 ))

printf '\n## Prompt %d (%s IST)\n\n````text\n%s\n````\n' "$n" "$(date '+%H:%M')" "$prompt" >> "$LOG_FILE"
