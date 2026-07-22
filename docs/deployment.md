# Despliegue AWS y configuración DNS/SES

## Requisitos

- Cuenta AWS dedicada y credenciales con permiso para desplegar CDK.
- Node.js 22+, pnpm 11, AWS CLI y CDK bootstrap en `sa-east-1`.
- Dominio o subdominio de envío aprobado por la Municipalidad.
- Referencia escrita de aceptación del tratamiento de datos en São Paulo.

No use los valores `example.invalid` incluidos en `infra/cdk.json`: son marcadores deliberadamente no productivos.

## Contexto de CDK

| Clave | Ejemplo | Finalidad |
|---|---|---|
| `senderDomain` | `avisos.sanlorenzo.gob.ar` | identidad SES y dominio From |
| `webCallbackUrl` | URL de CloudFront | CORS y callback Cognito |
| `hostedUiPrefix` | `sl-notificaciones-prod` | dominio único del Hosted UI |
| `billingEmail` | correo del proveedor | alarma de presupuesto |
| `monthlyBudgetUsd` | `50` | presupuesto mensual inicial |
| `allowedTestRecipients` | lista separada por comas | destinos internos y simulador SES |

## Despliegue inicial en dos pasos

CloudFront obtiene su hostname durante el primer despliegue. Por eso el alta inicial se hace en dos pasos; las actualizaciones posteriores son normales.

```bash
aws sts get-caller-identity
pnpm install --frozen-lockfile
pnpm build
pnpm cdk bootstrap aws://ID_CUENTA/sa-east-1
pnpm cdk deploy -c senderDomain=DOMINIO -c hostedUiPrefix=PREFIJO -c billingEmail=EMAIL -c allowedTestRecipients=LISTA
```

Copiar de los outputs `ApiUrl`, `WebUrl`, `UserPoolId`, `UserPoolClientId` y `HostedUiUrl`. Crear `apps/web/.env.production`:

```dotenv
VITE_API_URL=API_URL
VITE_AUTH_MODE=cognito
VITE_COGNITO_AUTHORITY=https://cognito-idp.sa-east-1.amazonaws.com/USER_POOL_ID
VITE_COGNITO_CLIENT_ID=USER_POOL_CLIENT_ID
VITE_REDIRECT_URI=WEB_URL
```

Reconstruir y actualizar Cognito/CORS con la URL definitiva:

```bash
pnpm --filter @sl-notify/web build
pnpm cdk deploy -c senderDomain=DOMINIO -c webCallbackUrl=WEB_URL -c hostedUiPrefix=PREFIJO -c billingEmail=EMAIL -c allowedTestRecipients=LISTA
```

Guardar siempre los mismos valores de contexto en el pipeline de despliegue. Un cambio accidental de dominio de envío crea una identidad SES diferente.

## DNS que debe proporcionar la Municipalidad

El stack muestra en sus outputs tres pares `DkimNName` / `DkimNValue`. Publicar cada par como CNAME. Para el dominio MAIL FROM `bounce.DOMINIO` publicar:

| Tipo | Nombre | Valor |
|---|---|---|
| MX | `bounce.DOMINIO` | prioridad 10, `feedback-smtp.sa-east-1.amazonses.com` |
| TXT | `bounce.DOMINIO` | `v=spf1 include:amazonses.com ~all` |
| TXT | `_dmarc.DOMINIO` | política DMARC acordada; comenzar con monitorización y dirección `rua` autorizada |

Antes de enviar, comprobar también que no exista otro TXT SPF incompatible en el mismo hostname. DKIM debe aparecer como `SUCCESS`, MAIL FROM como verificado y DMARC debe estar publicado. La aplicación repite esas comprobaciones en el preflight.

## Producción y cuota SES

El sandbox y las cuotas son regionales. En `sa-east-1`, solicitar a AWS:

- acceso de producción;
- 100.000 destinatarios por 24 horas;
- 20 mensajes por segundo;
- descripción clara: notificaciones administrativas contratadas, lista municipal, canario, desuscripción por campaña y umbrales automáticos.

La concesión puede ser menor. El dispatcher consulta la cuota real cada minuto, reserva margen y usa como máximo el 80 % de la tasa autorizada. Si se agota la capacidad de 24 horas, deja las filas en `PENDING` y continúa automáticamente cuando vuelve a haber cuota.

## Usuario inicial

Con el `UserPoolId` del stack:

```bash
aws cognito-idp admin-create-user --region sa-east-1 --user-pool-id USER_POOL_ID --username OPERADOR_EMAIL --user-attributes Name=email,Value=OPERADOR_EMAIL Name=email_verified,Value=true
```

El operador debe cambiar la contraseña temporal y registrar TOTP en el primer acceso. No se permite auto-registro.

## Verificación previa a producción

1. Confirmar región `sa-east-1` en outputs y consola.
2. Confirmar identidad, Easy DKIM, SPF de MAIL FROM y DMARC.
3. Confirmar salida del sandbox y cuota real.
4. Configurar `allowedTestRecipients` solo con direcciones controladas y simulador SES.
5. Crear usuario Cognito y verificar MFA.
6. Confirmar alarmas de cada DLQ, CloudTrail y destinatario del presupuesto.
7. Ejecutar simulador SES y una prueba interna real.
8. Registrar la aceptación municipal de residencia y confidencialidad.
