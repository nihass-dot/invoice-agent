#!/usr/bin/env bash
# Shows what it reads as an annotation, which can be read on the pull request without opening the log.
# Only for jobs that work on invented data. Usage: <command> | annotate.sh <error|notice> <title>
set -euo pipefail
text=$(cat)
# GitHub's own escapes for a message of more than one line.
text=${text//'%'/%25}
text=${text//$'\r'/}
text=${text//$'\n'/%0A}
echo "::$1 title=$2::$text"
