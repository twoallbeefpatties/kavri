#!/bin/sh
# Copies the data of a Docker setup from when Kavri was called Tymora, then starts Kavri with it.
# The old volume is only read, so it stays as a spare copy.
set -eu
cd "$(dirname "$0")/.."

old=${OLD_VOLUME:-tymora_data}
new=${COMPOSE_PROJECT_NAME:-kavri}_data

docker volume inspect "$old" >/dev/null 2>&1 || { echo "There is no volume named $old, so there is nothing to move."; exit 1; }

docker compose build
in_new() { docker run --rm --user root --entrypoint sh -v "$new:/to" "$@"; }

docker compose create >/dev/null
if ! in_new kavri -c '[ -z "$(ls /to/*.sqlite 2>/dev/null)" ]'; then
  echo "$new already holds a database. Nothing was changed."
  exit 1
fi

# Copying a database that is in use could miss the latest changes.
running=$(docker ps --quiet --filter "volume=$old")
if [ -n "$running" ]; then
  echo "Stopping the old server."
  docker stop $running >/dev/null
fi

in_new -v "$old:/from:ro" kavri -c 'cp -a /from/. /to/'
docker compose up --detach --wait
echo
echo "Kavri is running with your data. The old container is stopped, and $old is still there as a spare copy."
