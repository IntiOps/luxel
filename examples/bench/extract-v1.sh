#!/usr/bin/env bash
# Extracts the v1 builds (dist + server) from the registry images into .bench-v1/, so v1
# can be benchmarked natively on this machine next to v2:
#   node .bench-v1/01-react-spa/server/server.mjs .bench-v1/01-react-spa/dist
set -euo pipefail
cd "$(dirname "$0")/.."
R="${LUXEL_EXAMPLES_REGISTRY:?set LUXEL_EXAMPLES_REGISTRY to the registry that holds the v1 images}"
for pair in 01-react-spa:react-spa-v1 02-react-astro:react-astro-v1; do
  example=${pair%%:*}; tag=${pair#*:}
  docker image inspect "$R:$tag" >/dev/null 2>&1 || docker pull --platform linux/amd64 "$R:$tag"
  container=$(docker create --platform linux/amd64 "$R:$tag")
  rm -rf ".bench-v1/$example" && mkdir -p ".bench-v1/$example"
  docker cp "$container:/app/dist" ".bench-v1/$example/dist"
  docker cp "$container:/app/server" ".bench-v1/$example/server"
  docker rm "$container" >/dev/null
  echo "extracted $tag -> .bench-v1/$example"
done
