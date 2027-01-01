#!/usr/bin/env bash
# Starts the three images the way compose.yaml does (read-only, no rights) and looks inside (spec 006 criteria 3 and 4).
# Usage: check-images.sh <web image> <agent image> <bridge image>
set -euo pipefail
web="$1" agent="$2" bridge="$3"
locked=(--read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges)
started=()
trap '[ ${#started[@]} -eq 0 ] || docker rm --force "${started[@]}" > /dev/null' EXIT

fail() { echo "FAILED: $1" >&2; exit 1; }

# Waits for a container's own health check command to succeed.
wait_for() {
  local container="$1"; shift
  for _ in $(seq 1 30); do
    docker exec "$container" "$@" 2> /dev/null && return
    sleep 1
  done
  docker logs "$container" >&2
  fail "it does not answer"
}

for image in "$web" "$agent" "$bridge"; do
  echo "== $image"
  user=$(docker run --rm --entrypoint id "$image" -u)
  [ "$user" != 0 ] || fail "it runs as root"
  files=$(docker run --rm --user 0 --entrypoint find "$image" / -xdev -name '.env*')
  [ -z "$files" ] || fail "it holds $files"
  # A name of a secret with a value, in the settings or in what the image was built with.
  if docker image inspect --format '{{json .Config.Env}}' "$image" | grep -E '(TOKEN|PASSWORD|SERVICE_ROLE_KEY|API_KEY)='; then fail "it has a secret's name in its settings"; fi
  if docker history --no-trunc --format '{{.CreatedBy}}' "$image" | grep -E '(TOKEN|PASSWORD|SERVICE_ROLE_KEY|API_KEY)='; then fail "a secret's name was used to build it"; fi
done

echo "== the web app starts and says it is well"
id=$(docker run --detach "${locked[@]}" --tmpfs /app/.next/cache:uid=1000,gid=1000 "$web"); started+=("$id")
wait_for "$id" node -e "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

echo "== the agent starts and loads its prompts"
id=$(docker run --detach "${locked[@]}" --env AGENT_SERVICE_TOKEN=only-for-this-check-0123456789abcdef --env EXTRACTION_PROVIDER=fake "$agent"); started+=("$id")
wait_for "$id" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/healthz')"
docker exec "$id" python -c "from agent_service.prompts import PROMPT_VERSION, load_prompt; prompt = load_prompt(PROMPT_VERSION); assert prompt.system and prompt.user"

echo "== the bridge reads its settings, loads the engine's client and is not ready without one"
settings=(--env SUPABASE_URL=http://127.0.0.1:9 --env SUPABASE_SERVICE_ROLE_KEY=none --env AGENT_SERVICE_URL=http://127.0.0.1:9
  --env AGENT_SERVICE_TOKEN=only-for-this-check-0123456789abcdef --env TEMPORAL_ADDRESS=127.0.0.1:9)
docker run --rm "${locked[@]}" "${settings[@]}" "$bridge" node src/main.ts --check
if docker run --rm "${locked[@]}" "$bridge" node src/healthcheck.ts /tmp; then fail "it is healthy without having started"; fi
said=$(docker run --rm "${locked[@]}" "${settings[@]}" "$bridge" || true)
[[ "$said" == *"Is the workflow engine running?"* ]] || fail "it said: $said"
echo "All three are fine."
