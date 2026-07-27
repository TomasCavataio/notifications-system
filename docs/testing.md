# Pruebas y aceptación

## Automatizadas

`pnpm test` cubre actualmente:

- máquina de estados y umbrales reputacionales;
- escaping de variables, sintaxis y URLs seguras;
- emails, dominios y métricas;
- CSV/XLSX, límite de 70.000 filas y exceso rechazado;
- saneamiento e inmutabilidad de plantillas;
- normalización de eventos SES;
- agregados de dominios, enlaces y recomendaciones;
- síntesis CDK sin ciclos y presencia de colas/DLQ, tablas, MFA y eventos SES.

`pnpm typecheck`, `pnpm build` y `pnpm synth` son obligatorios antes de desplegar.

El workflow repite estas comprobaciones, valida la configuración productiva y, después de CloudFormation, ejecuta `scripts/aws/smoke-tests.mjs`. Los smoke tests comprueban cuenta, región, protección de stacks, almacenamiento, tablas, colas y SES; cuando la aplicación está desplegada también validan API `/health` y CloudFront sin enviar emails.

Generar un XLSX sintético de carga:

```bash
pnpm generate:fixture 70000
```

El fichero se crea en `tmp/` y nunca se envía. Debe validarse en un stack de ensayo para medir importación, consulta y generación de informes.

Referencia local del 21/07/2026 (no es un SLA): el parser leyó las 70.000 filas y 5 columnas en 0,8 s; la generación en memoria de PDF + XLSX detallado para 70.000 destinatarios tardó 2,0 s y produjo un Excel de 2,7 MB.

## Integración previa al envío

Usar el SES Mailbox Simulator en `sa-east-1` para `success`, `bounce` y `complaint`. Verificar eventos duplicados, tardíos y fuera de orden reenviando copias a la cola de ensayo. Provocar un mensaje en cada DLQ y confirmar la alarma, luego redirigir solo ese mensaje tras corregir la causa.

## E2E de aceptación

1. Subir un archivo con email inválido, ID conflictivo y URL local; la campaña no puede liberarse.
2. Corregir o excluir con motivo; validar hasta `READY`.
3. Previsualizar, probar contra allowlist y alcanzar `INTERNAL_TESTED`.
4. Ejecutar canario, comprobar la pausa automática en `AWAITING_APPROVAL` y registrar evidencia.
5. Liberar, pausar y reanudar sin duplicar intentos.
6. Forzar un resultado ambiguo y comprobar que queda `UNKNOWN` sin reintento automático.
7. Confirmar desuscripción y cancelación de filas pendientes del mismo email.
8. Generar los tres cortes y reconciliar dashboard, PDF, Excel, filas y eventos.
9. Verificar expiración de URLs, aislamiento S3 y ausencia de PII en CloudWatch.

## Criterio de salida productiva

No se autoriza el envío real hasta que estén verdes las pruebas automatizadas y E2E, SES esté fuera del sandbox, DNS esté verificado, la cuota cubra el operativo, la allowlist sea correcta y se hayan registrado las aceptaciones municipal y del canario.
