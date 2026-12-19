#!/usr/bin/env bash
# Build and publish to the aboveus container (~/docker/aboveus), served at https://aboveus.aminox.dev
set -euo pipefail
cd "$(dirname "$0")"
TARGET="${ABOVEUS_DEPLOY_DIR:-$HOME/docker/aboveus}"
npm run build
rsync -a --delete dist/ "$TARGET/data/html/"
if ! cmp -s deploy/nginx.conf "$TARGET/nginx.conf"; then
  cp deploy/nginx.conf "$TARGET/nginx.conf"
  docker exec aboveus nginx -t && docker exec aboveus nginx -s reload
fi
echo "Publicado en $TARGET/data/html"
