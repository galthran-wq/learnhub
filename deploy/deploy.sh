#!/usr/bin/env bash
# Pull the tracked branch and redeploy the learnhub Compose project from this clone.
#   deploy/deploy.sh            pull + rebuild + restart changed services
#   deploy/deploy.sh --no-pull  rebuild the current checkout
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then
  echo "missing .env (see deploy/env.example)" >&2
  exit 1
fi
chmod 600 .env

if [[ "${1:-}" != "--no-pull" ]]; then
  git fetch --quiet origin
  git merge --ff-only --quiet "@{upstream}"
fi
echo "deploying $(git rev-parse --short HEAD) ($(git rev-parse --abbrev-ref HEAD))"

docker compose up -d --build --remove-orphans
docker image prune -f --filter "label=com.docker.compose.project=learnhub" >/dev/null || true

for _ in $(seq 1 30); do
  if docker compose exec -T api python -c \
      "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)" 2>/dev/null; then
    echo "api healthy"
    docker compose ps
    exit 0
  fi
  sleep 2
done
echo "api did not become healthy" >&2
docker compose logs --tail 50 api >&2
exit 1
