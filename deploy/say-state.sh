#!/usr/bin/env bash
# For CI, after a failure: how each container of `deploy/local.ts` is, and the last words of those that are not well, as
# annotations. They hold invented data; what looks like a key or a password is blanked all the same.
set -uo pipefail
project=approval-desk-local
annotate="$(dirname "$0")/../.github/annotate.sh"
blank() { sed -E 's/[0-9a-f]{64}|eyJ[A-Za-z0-9._-]+|sb_secret_[A-Za-z0-9_-]+/***/g'; }

state=$(docker compose --project-name "$project" ps --all --format '{{.Service}}: {{.Status}}' 2>&1)
printf '%s\n' "${state:-No container was made.}" | bash "$annotate" error "The containers"

for id in $(docker ps --all --quiet --filter "label=com.docker.compose.project=$project"); do
  part=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id")
  how=$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")
  case "$part: $how" in
    web:* | bridge:* | temporal:*) ;; # their words help in any case
    *": running 0 healthy" | *": exited 0 "*) continue ;;
  esac
  {
    echo "$how"
    docker logs --tail 40 "$id" 2>&1
    docker inspect --format '{{if .State.Health}}{{range .State.Health.Log}}health check {{.ExitCode}}: {{.Output}}{{println}}{{end}}{{end}}' "$id" | tail -n 5
  } | blank | tail -c 3000 | bash "$annotate" error "$part"
done

# The bridge keeps an error's words to itself. So its worker is started once more, with the same limits, by a script that does not.
bridge="$project-bridge-1"
image=$(docker inspect --format '{{.Config.Image}}' "$bridge" 2>/dev/null)
if [ -n "$image" ] && [ "$(docker inspect --format '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$bridge" 2>/dev/null)" != "true healthy" ]; then
  timeout 90 docker run --rm --interactive --init --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
    --cpus 0.5 --memory 768m --pids-limit 200 --network "${project}_bridge-temporal" --env TEMPORAL_ADDRESS=temporal:7233 \
    "$image" node --input-type=module - <"$(dirname "$0")/why-bridge.mjs" 2>&1 |
    blank | tail -c 3000 | bash "$annotate" error "Why the bridge does not start"
fi
