# Arquitectura y modelo

## Flujo

```mermaid
flowchart LR
    U["Operador con MFA"] --> CF["React · CloudFront"]
    CF --> API["API Gateway · Cognito"]
    API --> DB["DynamoDB"]
    API --> S3["S3 cifrado con KMS"]
    API --> IQ["SQS importación"]
    IQ --> IMP["Lambda valida CSV/XLSX"]
    IMP --> DB
    EB["EventBridge cada minuto"] --> DISP["Dispatcher al 80 % de cuota"]
    DISP --> SQ["SQS envío + DLQ"]
    SQ --> SEND["Lambda de envío"]
    SEND --> SES["Amazon SES v2"]
    SES --> EBUS["EventBridge de eventos SES"]
    EBUS --> EQ["SQS eventos + DLQ"]
    EQ --> EVT["Lambda deduplica y reconcilia"]
    EVT --> DB
    SCH["EventBridge Scheduler"] --> REP["Lambda de informes"]
    REP --> S3
```

## Stacks y despliegue

`FoundationStack` contiene los recursos persistentes y el acceso OIDC; `EmailIdentityStack` contiene SES y entrega eventos a la cola persistente; `ApplicationStack` consume ambos y puede reemplazarse sin borrar datos. Las dependencias son unidireccionales: `Foundation → EmailIdentity → Application`.

GitHub Actions valida el repositorio sin credenciales en cada push. El workflow productivo es exclusivamente manual, asume un rol temporal vinculado al environment `production`, despliega en orden y ejecuta smoke tests. El primer bootstrap de Foundation es la única operación local con permisos administrativos.

La aplicación procesa una fila como una unidad independiente. El dispatcher puede encolar un mismo mensaje más de una vez, pero el worker solo reclama la transición condicional `PENDING → SENDING`; así se evita un segundo intento normal. Un resultado de SES que no se pueda clasificar con seguridad queda en `UNKNOWN` y no se reintenta sin evidencia y decisión manual.

## Estados

Campaña:

`DRAFT → VALIDATING → READY → INTERNAL_TESTED → CANARY_RUNNING → AWAITING_APPROVAL → RUNNING → SEND_COMPLETE → CLOSED`

`PAUSED` conserva el estado anterior para reanudar. `FAILED` devuelve una importación fallida a revisión. Las transiciones se validan en el paquete de dominio y los cambios sensibles generan auditoría.

Fila:

`INVALID`, `EXCLUDED`, `PENDING`, `SENDING`, `ACCEPTED`, `DELIVERED`, `DELAYED`, `BOUNCED`, `COMPLAINT`, `UNSUBSCRIBED`, `UNKNOWN` y `NOT_SENT`.

## Persistencia

| Recurso | Contenido | Retención |
|---|---|---|
| S3 de fuentes | CSV/XLSX original y versiones | 365 días |
| S3 de informes | PDF agregado y XLSX restringido | 365 días |
| Campaigns | configuración, hashes, contadores y cortes | 365 días tras margen operativo |
| Recipients | email, variables necesarias y trazabilidad por fila | 365 días |
| Events | eventos SES deduplicados | 365 días más margen de 7 días |
| Audit | aprobaciones y operaciones | 365 días |
| Templates | versiones inmutables, sin PII | permanente |
| Suppressions | hash de email limitado a la campaña | expiración de campaña |

Las tablas con datos operativos usan TTL, cifrado KMS, recuperación a un punto en el tiempo y protección contra borrado. Los buckets son privados, versionados y exigen TLS.

## Métricas

- `accepted`: SES devolvió un `MessageId`.
- `delivered`: el servidor receptor aceptó el mensaje.
- `notSent`: inválido, excluido, desuscrito antes de enviar o fallo definitivo.
- rebote: permanente, transitorio o indeterminado según el evento SES.
- apertura/clic: eventos totales y destinatarios únicos; los clics se agregan también por URL.
- spam: solo quejas notificadas, nunca una estimación de carpeta de destino.

La deduplicación usa un SHA-256 estable de mensaje, tipo, timestamp y datos propios del evento. Las actualizaciones protegen estados terminales frente a eventos fuera de orden y los contadores únicos se calculan desde el valor anterior atómico de DynamoDB.
