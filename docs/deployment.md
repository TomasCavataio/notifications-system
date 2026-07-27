# Despliegue automatizado en AWS

La infraestructura no se configura servicio por servicio desde la consola. CDK crea y actualiza tres stacks, y GitHub Actions realiza los despliegues posteriores con credenciales temporales OIDC.

| Stack | Responsabilidad | Momento de alta |
|---|---|---|
| `SanLorenzo-Foundation` | KMS, S3, DynamoDB, SQS/DLQ, CloudTrail, presupuesto y rol OIDC | bootstrap inicial |
| `SanLorenzo-EmailIdentity` | SES, DKIM, MAIL FROM y eventos | cuando se conoce el dominio |
| `SanLorenzo-Application` | Lambda, API, Cognito, WAF, CloudFront y frontend | después de DNS/SES |

Los stacks de producción tienen termination protection. Buckets, tablas, clave KMS, logs y Cognito tienen políticas de retención; DynamoDB añade protección de borrado.

## Contexto validado

| Variable de GitHub | Ejemplo | Uso |
|---|---|---|
| `AWS_ACCOUNT_ID` | `123456789012` | cuenta dedicada autorizada |
| `SENDER_DOMAIN` | `avisos.sanlorenzo.gob.ar` | identidad SES y dominio From |
| `HOSTED_UI_PREFIX` | `sl-notificaciones-prod` | hostname único de Cognito |
| `BILLING_EMAIL` | correo controlado por el proveedor | alertas de USD 10, 20 y 30 |
| `MONTHLY_BUDGET_USD` | `35` | presupuesto mensual |
| `ALLOWED_TEST_RECIPIENTS` | lista separada por comas | simulador SES y emails internos |

Producción rechaza Account IDs mal formados, otra región, emails inválidos y valores que contengan `example`, `localhost`, `replace-me`, `changeme` o `todo`. La región está fijada en `sa-east-1` tanto en CDK como en el workflow.

## Único bootstrap local

Seguir primero [Alta segura de la cuenta AWS](aws-account-onboarding.md). Con una sesión temporal en la cuenta dedicada:

```bash
pnpm aws:bootstrap -- \
  --account-id ID_CUENTA \
  --billing-email EMAIL_FACTURACION
```

El script comprueba la cuenta con STS, instala exactamente el lockfile, construye el proyecto, ejecuta `cdk bootstrap` y despliega `FoundationStack`. También crea el proveedor OIDC y `SanLorenzoGithubDeployRole`; nunca genera access keys.

## Configuración única de GitHub

1. Crear el environment `production` en el repositorio.
2. Añadir al menos un required reviewer y desactivar que el iniciador se autoapruebe, si la configuración del repositorio ofrece esa opción.
3. Crear las seis variables de la tabla anterior como repository/environment variables; no son secrets.
4. No guardar `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` ni credenciales AWS en GitHub.

El rol solo confía en el subject OIDC exacto `repo:TomasCavataio/notifications-system:environment:production`. El workflow solo se inicia manualmente desde `main`, exige escribir `DESPLEGAR_PRODUCCION`, espera la aprobación del environment y verifica de nuevo cuenta y región.

## Dos despliegues operativos

Desde **Actions → Desplegar producción → Run workflow**:

1. Elegir `email-identity` para actualizar Foundation y crear SES. El resumen del job muestra los tres CNAME DKIM, MX, SPF y nombre DMARC. La aplicación cara permanece apagada.
2. Entregar esos registros, no credenciales DNS, al administrador municipal.
3. Cuando SES/DNS y el acceso productivo estén listos, elegir `all` para desplegar la aplicación completa.

El frontend recibe API, Cognito y callback mediante `runtime-config.js` generado por CDK. No hay que copiar outputs a `.env.production` ni hacer un segundo despliegue de CloudFront.

## DNS municipal

El resumen automatizado entrega valores concretos equivalentes a:

| Tipo | Nombre | Valor |
|---|---|---|
| CNAME × 3 | tokens DKIM proporcionados por SES | destinos DKIM proporcionados por SES |
| MX | `bounce.DOMINIO` | prioridad 10, `feedback-smtp.sa-east-1.amazonses.com` |
| TXT | `bounce.DOMINIO` | `v=spf1 include:amazonses.com ~all` |
| TXT | `_dmarc.DOMINIO` | política acordada y `rua` autorizada |

No necesitamos acceso al panel DNS ni una contraseña. El administrador publica los registros y confirma hostname, tipo, valor y TTL. Antes de enviar se verifica que no exista otro SPF incompatible en el mismo hostname.

## Producción y cuota SES

El sandbox y las cuotas son regionales. En `sa-east-1`, solicitar acceso productivo, 100.000 destinatarios por 24 horas y 20 mensajes por segundo. Describir: notificaciones administrativas contratadas, lista municipal, canario, desuscripción por campaña y pausas reputacionales.

La concesión puede ser menor. El dispatcher consulta la cuota real, reserva margen y usa el 80 % de la tasa autorizada.

## Outputs y smoke tests

Cada despliegue guarda `outputs/cdk-outputs.json` durante siete días como artefacto privado y añade al resumen:

- URLs web/API y Cognito cuando existe la aplicación;
- identidad SES y registros DNS;
- nombres técnicos necesarios para operación.

Después comprueba por AWS CLI cuenta, región, termination protection, S3, DynamoDB, SQS/DLQ, SES y Configuration Set. En despliegue completo también espera la propagación y valida `/health` y CloudFront. No envía emails.

## Usuario inicial

Tras el despliegue completo, usar el `UserPoolId` del output:

```bash
aws cognito-idp admin-create-user \
  --region sa-east-1 \
  --user-pool-id USER_POOL_ID \
  --username OPERADOR_EMAIL \
  --user-attributes Name=email,Value=OPERADOR_EMAIL Name=email_verified,Value=true
```

El operador cambia la contraseña temporal y registra TOTP. No se permite auto-registro.

## Rollback

CloudFormation conserva el último estado estable si falla un stack. No ejecutar `cdk destroy` en producción. Para revertir código, revertir el commit en Git, validar CI y ejecutar nuevamente el workflow; para datos o cambios con reemplazos, detenerse y revisar el `cdk diff` antes de continuar.
