# Seguridad y privacidad

## Controles implementados

- Cognito sin auto-registro, contraseña robusta y TOTP obligatorio.
- API administrativa con autorizador Cognito; solo desuscripción `GET/POST /u/{token}` es pública.
- WAF con reglas administradas y límite por IP.
- KMS con rotación para S3, DynamoDB, SQS y secreto de desuscripción.
- Buckets privados, TLS obligatorio, versionado y descargas firmadas de 15 minutos.
- DynamoDB con PITR, protección contra borrado y TTL.
- SQS por función, DLQ y alarmas.
- IAM separado por Lambda según las tablas y buckets que necesita.
- CloudTrail con eventos de datos para fuentes e informes.
- Auditoría de configuración, pruebas, canario, aprobación, pausas y resolución manual.
- HTML saneado, variables escapadas, iframes de preview con sandbox y sin scripts.
- URLs HTTPS con bloqueo de `localhost`, loopback, IP privada y host fuera de allowlist.
- Token de desuscripción HMAC sin PII y supresión limitada a campaña.
- Logs estructurados únicamente con IDs técnicos y errores truncados.
- GitHub Actions mediante OIDC restringido al repositorio y environment de producción, sin access keys almacenadas.
- Account ID, región fija, placeholders, rama, confirmación escrita y aprobación humana validados antes de desplegar.
- Termination protection en los tres stacks de producción y retención adicional en datos persistentes.

## Datos y minimización

El XLSX fuente puede contener DNI, patentes u otros campos. Solo se copian a DynamoDB las variables que el archivo aporta porque pueden ser necesarias para renderizar; los informes detallados limitan su salida a ID, email y evidencia de entrega. El PDF es agregado.

Antes de producción conviene reducir la plantilla y el mapeo a las columnas estrictamente necesarias. `Ruta_Adjunto_PDF` no se procesa y los adjuntos están fuera de alcance.

## Decisiones pendientes de la Municipalidad

- Titular y subdominio exacto usado como remitente.
- Direcciones From, Reply-To y buzón que atenderá respuestas.
- Persona autorizada para cambiar DNS.
- Política DMARC inicial y dirección autorizada para reportes agregados.
- Texto legal, identidad del responsable y alcance de la desuscripción.
- Evidencia de base jurídica, contrato de encargado/proveedor, confidencialidad y atención de derechos.
- Aceptación documentada de almacenamiento y tratamiento en AWS São Paulo.
- Canal y referencia válidos para aprobar el canario.
- Lista exacta de operadores internos y revisión periódica de accesos.

El despliegue técnico no sustituye la revisión legal argentina ni la autorización formal para tratar los datos entregados.

## Respuesta y eliminación

Los datos operativos expiran a los 365 días. Como S3 tiene versionado y los recursos usan retención para evitar borrado accidental, una solicitud de eliminación anticipada requiere un procedimiento administrado que abarque versiones, tablas, copias de recuperación y artefactos. Debe quedar auditada.

Ante una exposición: pausar campañas activas, revocar sesiones/credenciales, preservar CloudTrail, identificar recursos afectados por IDs técnicos, notificar conforme al contrato y ejecutar el plan legal acordado. No copiar PII a tickets ni canales de chat.
