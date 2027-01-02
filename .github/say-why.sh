#!/usr/bin/env bash
# Runs a command and, when it fails, repeats the telling lines as an annotation, which can be read on the pull request
# without opening the log. Only for jobs that work on invented data. Usage: say-why.sh <command> [arguments]
set -uo pipefail
log=$(mktemp)
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  why=$(grep -iE 'fail|error|not ok|have:|want:|expected|detail|context|plan|warning' "$log" | tail -n 40)
  # GitHub's own escapes for a message of more than one line.
  why=$(printf '%s\n--- the last lines ---\n%s' "$why" "$(tail -n 15 "$log")" | head -c 6000)
  why=${why//'%'/%25}
  why=${why//$'\r'/}
  why=${why//$'\n'/%0A}
  echo "::error title=Why it failed::$why"
fi
rm -f "$log"
exit "$status"
