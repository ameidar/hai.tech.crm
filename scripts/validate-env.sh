#!/bin/bash
# validate-env.sh — Compare docker-compose.yml env vars against .env
# Called by deploy.sh before build. Blocks deploy if required vars are missing.
set -euo pipefail

COMPOSE_FILE="${1:-docker-compose.yml}"
ENV_FILE="${2:-.env}"

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "❌ $COMPOSE_FILE not found"; exit 1
fi
if [ ! -f "$ENV_FILE" ]; then
  echo "❌ $ENV_FILE not found"; exit 1
fi

# Extract required vars (${VAR} with no default)
REQUIRED=$(grep -oP '\$\{([A-Z_][A-Z0-9_]*)\}' "$COMPOSE_FILE" \
  | sed 's/[${}]//g' | sort -u)

# Extract optional vars (${VAR:-...} with a default)
OPTIONAL=$(grep -oP '\$\{([A-Z_][A-Z0-9_]*):-' "$COMPOSE_FILE" \
  | sed 's/[${}:-]//g' | sort -u)

# Build set of keys present in .env (non-empty lines, ignore comments)
ENV_KEYS=$(grep -oP '^[A-Z_][A-Z0-9_]*(?==)' "$ENV_FILE" | sort -u)

# Skip build-time vars injected by deploy.sh itself
SKIP_VARS="APP_VERSION COMMIT_SHA GIT_BRANCH BUILD_TIME"

MISSING_REQ=()
MISSING_OPT=()

for var in $REQUIRED; do
  # skip build-time vars
  skip=false
  for s in $SKIP_VARS; do [ "$var" = "$s" ] && skip=true; done
  $skip && continue

  if ! echo "$ENV_KEYS" | grep -qx "$var"; then
    MISSING_REQ+=("$var")
  fi
done

for var in $OPTIONAL; do
  skip=false
  for s in $SKIP_VARS; do [ "$var" = "$s" ] && skip=true; done
  $skip && continue

  if ! echo "$ENV_KEYS" | grep -qx "$var"; then
    MISSING_OPT+=("$var")
  fi
done

echo "🔍 Env validation: $COMPOSE_FILE vs $ENV_FILE"
echo "   Required vars: $(echo "$REQUIRED" | wc -w) | Optional vars: $(echo "$OPTIONAL" | wc -w)"
echo "   Keys in .env:  $(echo "$ENV_KEYS" | wc -w)"

if [ ${#MISSING_OPT[@]} -gt 0 ]; then
  echo ""
  echo "⚠️  Optional vars missing from .env (using defaults):"
  for var in "${MISSING_OPT[@]}"; do
    # show the default value
    default=$(grep -oP "\\\$\\{${var}:-([^}]*)\\}" "$COMPOSE_FILE" | head -1 | sed "s/.*:-//;s/}//" )
    echo "   $var  (default: ${default:-empty})"
  done
fi

if [ ${#MISSING_REQ[@]} -gt 0 ]; then
  echo ""
  echo "❌ REQUIRED vars missing from .env (NO default — will be empty in container):"
  for var in "${MISSING_REQ[@]}"; do
    echo "   $var"
  done
  echo ""
  echo "⛔ Deploy blocked. Add the missing vars to $ENV_FILE and retry."
  echo "   To skip this check: SKIP_ENV_CHECK=1 ./deploy.sh"
  exit 1
fi

echo "✅ All required env vars present."
