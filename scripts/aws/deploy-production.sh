#!/usr/bin/env bash
set -euo pipefail

DEPLOY_REGION="sa-east-1"
: "${AWS_ACCOUNT_ID:?Falta AWS_ACCOUNT_ID}"
: "${SENDER_DOMAIN:?Falta SENDER_DOMAIN}"
: "${HOSTED_UI_PREFIX:?Falta HOSTED_UI_PREFIX}"
: "${BILLING_EMAIL:?Falta BILLING_EMAIL}"
: "${ALLOWED_TEST_RECIPIENTS:?Falta ALLOWED_TEST_RECIPIENTS}"

MONTHLY_BUDGET_USD="${MONTHLY_BUDGET_USD:-35}"
GITHUB_REPOSITORY="${GITHUB_REPOSITORY:-TomasCavataio/notifications-system}"
OUTPUT_FILE="${OUTPUT_FILE:-outputs/cdk-outputs.json}"
DEPLOY_SCOPE="${DEPLOY_SCOPE:-all}"

if [[ ! "$AWS_ACCOUNT_ID" =~ ^[0-9]{12}$ ]]; then
  echo "AWS_ACCOUNT_ID debe tener exactamente 12 dígitos." >&2
  exit 2
fi

ACTUAL_ACCOUNT_ID="$(aws sts get-caller-identity --region "$DEPLOY_REGION" --query Account --output text)"
if [[ "$ACTUAL_ACCOUNT_ID" != "$AWS_ACCOUNT_ID" ]]; then
  echo "Despliegue bloqueado: cuenta real $ACTUAL_ACCOUNT_ID; cuenta autorizada $AWS_ACCOUNT_ID." >&2
  exit 1
fi
if [[ "${AWS_REGION:-$DEPLOY_REGION}" != "$DEPLOY_REGION" ]]; then
  echo "Despliegue bloqueado: AWS_REGION debe ser $DEPLOY_REGION." >&2
  exit 1
fi

mkdir -p "$(dirname "$OUTPUT_FILE")"

CDK_CONTEXT=(
  -c stage=prod
  -c expectedAccountId="$AWS_ACCOUNT_ID"
  -c senderDomain="$SENDER_DOMAIN"
  -c hostedUiPrefix="$HOSTED_UI_PREFIX"
  -c billingEmail="$BILLING_EMAIL"
  -c monthlyBudgetUsd="$MONTHLY_BUDGET_USD"
  -c allowedTestRecipients="$ALLOWED_TEST_RECIPIENTS"
  -c githubRepository="$GITHUB_REPOSITORY"
)

case "$DEPLOY_SCOPE" in
  email-identity)
    CDK_TARGETS=(SanLorenzo-Foundation SanLorenzo-EmailIdentity)
    ;;
  all)
    CDK_TARGETS=(SanLorenzo-Foundation SanLorenzo-EmailIdentity SanLorenzo-Application)
    ;;
  *)
    echo "DEPLOY_SCOPE debe ser email-identity o all." >&2
    exit 2
    ;;
esac

pnpm build
pnpm --filter @sl-notify/infra cdk diff "${CDK_TARGETS[@]}" "${CDK_CONTEXT[@]}"
pnpm --filter @sl-notify/infra cdk deploy "${CDK_TARGETS[@]}" \
  --require-approval never \
  --outputs-file "$OUTPUT_FILE" \
  "${CDK_CONTEXT[@]}"

echo "Despliegue finalizado. Outputs guardados en $OUTPUT_FILE."
