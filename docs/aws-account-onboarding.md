# Alta segura de la cuenta AWS

Este documento limita a pasos verificables las acciones manuales necesarias antes del primer despliegue.

## 1. Crear una cuenta dedicada

- Crear una cuenta AWS exclusiva para la plataforma, no usar una cuenta personal con otros proyectos.
- Usar un email corporativo controlado y recuperable para root.
- Guardar la contraseña root en un gestor de contraseñas.
- Activar MFA de root inmediatamente, preferiblemente con dos dispositivos o llaves compatibles según la política disponible.
- No crear access keys para root.
- Completar contactos principal, de facturación, operaciones y seguridad.
- Configurar el medio de pago y revisar que la moneda/impuestos sean los esperados.

Resultado a registrar: Account ID de 12 dígitos, email propietario, custodios de MFA y fecha de alta. Nunca guardar contraseña, seed TOTP ni códigos de recuperación en el repositorio.

## 2. Crear acceso administrativo temporal

Configurar IAM Identity Center o el mecanismo organizativo disponible y crear un operador administrativo nominal para el bootstrap. Preferir AWS CLI con SSO/credenciales temporales. Evitar usuarios IAM con access keys permanentes.

Comprobar antes de ejecutar nada:

```bash
aws sts get-caller-identity
aws configure get region
```

La cuenta debe coincidir con el Account ID registrado. Todos los comandos del proyecto fuerzan `sa-east-1`; una región por defecto distinta no autoriza desplegar en ella.

## 3. Ejecutar el bootstrap único

Desde una copia limpia de `main`:

```bash
pnpm aws:bootstrap -- \
  --account-id ID_CUENTA \
  --billing-email EMAIL_FACTURACION
```

El script se detiene si STS devuelve otra cuenta. Crea el toolkit de CDK y `SanLorenzo-Foundation`, incluidos:

- cifrado, almacenamiento, colas y auditoría;
- presupuesto con avisos reales de USD 10, 20 y 30;
- proveedor OIDC de GitHub;
- rol `SanLorenzoGithubDeployRole` restringido al repositorio y environment de producción.

Al finalizar, cerrar la sesión administrativa. Los despliegues ordinarios se harán desde GitHub con tokens de una hora como máximo.

## 4. Proteger GitHub

En `TomasCavataio/notifications-system`:

1. Crear el environment `production`.
2. Configurar required reviewer y evitar autoaprobación del iniciador cuando sea posible.
3. Asegurar protección de `main`: pull request o, para cambios urgentes, CI verde antes de fusionar.
4. Crear estas variables:

| Nombre | Responsable | Cuándo se conoce |
|---|---|---|
| `AWS_ACCOUNT_ID` | proveedor | al crear la cuenta |
| `SENDER_DOMAIN` | Municipalidad | reunión/DNS |
| `HOSTED_UI_PREFIX` | proveedor | puede fijarse como `sl-notificaciones-prod` |
| `BILLING_EMAIL` | proveedor | alta de cuenta |
| `MONTHLY_BUDGET_USD` | proveedor | recomendado `35` |
| `ALLOWED_TEST_RECIPIENTS` | proveedor | antes de probar |

Incluir inicialmente `success@simulator.amazonses.com` en la allowlist. Añadir únicamente buzones internos controlados. No configurar secrets AWS.

## 5. Crear identidad y entregar DNS

Ejecutar manualmente el workflow con alcance `email-identity`. Escribir la confirmación exacta y hacer que el revisor autorice. Descargar o copiar del resumen la tabla DNS.

Enviar a San Lorenzo únicamente:

- dominio afectado;
- tipo, nombre, valor y TTL de cada registro;
- fecha límite solicitada;
- petición de captura o exportación que confirme lo publicado.

No solicitar usuario, contraseña, token, zona exportada completa ni “credenciales DNS”.

## 6. Tramitar SES

En Amazon SES, región São Paulo:

- solicitar salida del sandbox;
- solicitar objetivo de 100.000 destinatarios por 24 horas y 20 mensajes por segundo;
- completar la descripción del caso de uso y controles;
- esperar que DKIM y MAIL FROM aparezcan verificados;
- verificar DMARC por DNS y que el remitente pertenezca al dominio autorizado.

No contratar IP dedicada, Global Deliverability ni validación de emails para el MVP.

## 7. Desplegar aplicación y crear operador

Cuando DNS y SES estén listos, ejecutar el workflow con alcance `all`. Los smoke tests deben quedar verdes. Crear el primer usuario Cognito con el comando documentado en [Despliegue automatizado](deployment.md) y completar TOTP.

## 8. Checklist de salida

- [ ] Cuenta dedicada, contactos y MFA de root comprobados.
- [ ] Sin access keys de root ni credenciales AWS en GitHub.
- [ ] Presupuesto y emails de aviso confirmados.
- [ ] Environment `production` con revisión manual.
- [ ] CI de `main` en verde.
- [ ] Account ID y `sa-east-1` confirmados en el job.
- [ ] DKIM, MAIL FROM/SPF y DMARC verificados.
- [ ] SES fuera del sandbox y cuota suficiente.
- [ ] Smoke tests verdes.
- [ ] Usuario Cognito nominal con TOTP.
- [ ] Aceptación municipal de São Paulo/confidencialidad archivada.
- [ ] Prueba interna y canario aún requieren aprobación antes del envío general.

## Recuperación

Si se usa por error otra cuenta o región, los scripts se detienen antes del despliegue. Si falla CloudFormation, no improvisar cambios en consola: conservar eventos, corregir el código/configuración y repetir el workflow. Si se sospecha compromiso, deshabilitar el rol OIDC o quitar temporalmente la confianza, revocar sesiones, preservar CloudTrail y seguir el runbook de incidente.
