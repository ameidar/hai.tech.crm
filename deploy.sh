#!/bin/bash
# HaiTech CRM - Production Deploy Script
# Usage: ./deploy.sh
set -e

echo "🚀 HaiTech CRM Deploy"
echo "====================="

# Ensure we're on main
BRANCH=$(git branch --show-current)
if [ "$BRANCH" != "main" ]; then
  echo "⚠️  Switching to main branch..."
  git checkout main
fi

# Pull latest
echo "📥 Pulling latest from main..."
git pull origin main

# Validate .env against docker-compose.yml
if [ "${SKIP_ENV_CHECK:-}" != "1" ]; then
  echo ""
  ./scripts/validate-env.sh docker-compose.yml .env
  echo ""
fi

# Snapshot container env before deploy (for post-deploy diff)
ENV_BEFORE=$(mktemp)
docker exec haitech-api env 2>/dev/null | sort > "$ENV_BEFORE" || true

# Capture version metadata (passed as Docker build args)
export APP_VERSION=$(node -p "require('./backend/package.json').version")
export COMMIT_SHA=$(git rev-parse --short HEAD)
export GIT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
export BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "📌 Version: v${APP_VERSION} · ${COMMIT_SHA} · ${GIT_BRANCH} · ${BUILD_TIME}"

# Build frontend
echo "🔨 Building frontend..."
docker run --rm -v $(pwd)/frontend:/app -w /app node:22-alpine sh -c "npm install && npm run build"

# Copy to backend
echo "📋 Copying frontend build..."
rm -rf backend/frontend-dist/*
cp -r frontend/dist/* backend/frontend-dist/

# Rebuild and restart containers (build args picked from exported env vars)
echo "🐳 Rebuilding Docker containers..."
docker compose up -d --build --force-recreate

# Wait for API to be healthy
echo "⏳ Waiting for API..."
sleep 10

# Run migrations
echo "📊 Running database migrations..."
docker exec haitech-api npx prisma migrate deploy || echo "⚠️  Migration warning (may need manual resolve)"

# NOTE: Git tagging is intentionally NOT done from production.
# Run `scripts/tag-release.sh` from the dev machine (187.124.2.69) after merge to main
# to create and push the vX.Y.Z tag. Production has no git write credentials by design.

# Post-deploy env diff
ENV_AFTER=$(mktemp)
docker exec haitech-api env 2>/dev/null | sort > "$ENV_AFTER" || true
DIFF=$(diff "$ENV_BEFORE" "$ENV_AFTER" || true)
rm -f "$ENV_BEFORE" "$ENV_AFTER"
if [ -n "$DIFF" ]; then
  echo ""
  echo "🔄 Env changes after deploy:"
  echo "$DIFF" | grep -E '^[<>]' | grep -v -E '(HOSTNAME|HOME|PATH|PWD|SHLVL)' | head -30
fi

# Verify
echo ""
echo "✅ Deploy complete!"
echo "🔗 https://crm.orma-ai.com"
echo "📊 Running version:"
curl -s http://localhost:3001/api/version | head -c 400
echo ""
docker ps --format 'table {{.Names}}\t{{.Status}}' | grep haitech
