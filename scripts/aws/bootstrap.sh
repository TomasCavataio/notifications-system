#!/usr/bin/env bash
set -euo pipefail

DEPLOY_REGION="sa-east-1"
AWS_ACCOUNT_ID=""
BILLING_EMAIL=""
GITHUB_REPOSITORY="TomasCavataio/notifications-system"

usage() {
  echo "Uso: $0 --account-id 123456789012 --billing-email correo@proveedor.com [--github-repository propietario/repositorio]"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --account-id) AWS_ACCOUNT_ID="${2:-}"; shift 2 ;;
    --billing-email) BILLING_EMAIL="${2:-}"; shift 2 ;;
    --github-repository) GITHUB_REPOSITORY="${2:-}"; shift 2 ;;
    --help) usage; exit 0 ;;
    *) echo "Argumento desconocido: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ ! "$AWS_ACCOUNT_ID" =~ ^[0-9]{12}$ ]]; then
  echo "--account-id debe tener exactamente 12 dígitos." >&2
  exit 2
fi
if [[ ! "$BILLING_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
  echo "--billing-email no es válido." >&2
  exit 2
fi
if [[ ! "$GITHUB_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "--github-repository debe tener formato propietario/repositorio." >&2
  exit 2
fi

for required_command in aws node corepack; do
  if ! command -v "$required_command" >/dev/null 2>&1; then
    echo "Falta el comando requerido: $required_command" >&2
    exit 1
  fi
done

NODE_MAJOR_VERSION="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR_VERSION < 22 )); then
  echo "Node.js 22 o posterior es obligatorio; se detectó $(node --version)." >&2
  exit 1
fi

SCRIPT_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(cd "$SCRIPT_DIRECTORY/../.." && pwd)"
cd "$REPOSITORY_ROOT"

ACTUAL_ACCOUNT_ID="$(aws sts get-caller-identity --region "$DEPLOY_REGION" --query Account --output text)"
if [[ "$ACTUAL_ACCOUNT_ID" != "$AWS_ACCOUNT_ID" ]]; then
  echo "Cuenta incorrecta: AWS respondió $ACTUAL_ACCOUNT_ID, pero se autorizó $AWS_ACCOUNT_ID." >&2
  exit 1
fi

echo "Cuenta verificada: $ACTUAL_ACCOUNT_ID; región fija: $DEPLOY_REGION."
corepack enable
pnpm install --frozen-lockfile
pnpm build

pnpm --filter @sl-notify/infra cdk bootstrap "aws://$AWS_ACCOUNT_ID/$DEPLOY_REGION"
pnpm --filter @sl-notify/infra cdk deploy SanLorenzo-Foundation \
  --require-approval never \
  -c stage=bootstrap \
  -c expectedAccountId="$AWS_ACCOUNT_ID" \
  -c billingEmail="$BILLING_EMAIL" \
  -c githubRepository="$GITHUB_REPOSITORY"

echo "Bootstrap finalizado. GitHub ya puede solicitar credenciales temporales mediante OIDC."
