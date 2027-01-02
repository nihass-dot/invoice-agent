#!/usr/bin/env bash
# Runs a command and, when it fails, repeats the telling lines as an annotation (annotate.sh). Only for jobs that work on
# invented data. Usage: say-why.sh <command> [arguments]
set -uo pipefail
log=$(mktemp)
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  why=$(grep -iE 'fail|error|not ok|have:|want:|expected|detail|context|plan|warning' "$log" | tail -n 40 | tail -c 4000)
  printf '%s\n--- the last lines ---\n%s' "$why" "$(tail -n 15 "$log" | tail -c 2000)" | bash "$(dirname "$0")/annotate.sh" error "Why it failed"
fi
rm -f "$log"
exit "$status"
