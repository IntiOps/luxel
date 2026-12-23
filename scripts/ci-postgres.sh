#!/usr/bin/env bash
# PostgreSQL for a CI job, on 127.0.0.1:54329: `npm run db:up` (docker compose) where the Compose plugin exists
# (GitHub's hosted image), and the same container with plain `docker run` where it does not (a minimal
# runner image may have the docker client only). Same image, user, database, settings and tmpfs as
# docker-compose.yml; the password is the documented local-development default of that file.
set -euo pipefail
cd "$(dirname "$0")/.."
if docker compose version >/dev/null 2>&1; then
  exec npm run db:up
fi
echo "no docker compose plugin: starting the postgres service of docker-compose.yml with docker run"
port="${LUXEL_PG_PORT:-54329}"
docker rm -f luxel-ci-postgres >/dev/null 2>&1 || true
docker run -d --name luxel-ci-postgres \
  -e POSTGRES_USER=luxel -e "POSTGRES_PASSWORD=${LUXEL_PG_PASSWORD:-luxel_local_dev}" -e POSTGRES_DB=luxel \
  -p "127.0.0.1:${port}:5432" --tmpfs /var/lib/postgresql/data \
  postgres:17-alpine postgres -c max_connections=400 >/dev/null
for _ in $(seq 60); do
  # over TCP: the server that initializes the data directory listens on the socket only and is then restarted
  if docker exec luxel-ci-postgres pg_isready -q -h 127.0.0.1 -U luxel -d luxel; then
    echo "postgres is ready on 127.0.0.1:${port}"
    exit 0
  fi
  sleep 1
done
docker logs luxel-ci-postgres | tail -20
echo "postgres did not become ready" >&2
exit 1
