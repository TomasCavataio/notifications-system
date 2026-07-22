# Runbook de campaña

## Preparación

La lista debe recibirse al menos 96 horas antes. Guardar en la evidencia del proyecto el archivo original, la persona que lo entregó y su fecha. El sistema calcula y congela el SHA-256 durante la validación.

1. Crear campaña con remitente, Reply-To, dominios HTTPS permitidos y referencia de residencia de datos.
2. Subir CSV/XLSX. La URL firmada de carga vence a los 15 minutos.
3. Inspeccionar encabezados y cinco filas; no se procesa ninguna dirección en este paso.
4. Mapear `record_id`, `email` y, cuando proceda, `secure_url`.
5. Crear/seleccionar una versión de plantilla. Debe incluir `{{unsubscribe_url}}`.
6. Validar. Corregir el archivo o excluir explícitamente cada fila inválida con un motivo común auditado.
7. Revisar advertencias de emails repetidos: varias infracciones válidas generan varios mensajes.

Los IDs duplicados con contenido distinto bloquean la campaña. Duplicados idénticos se excluyen. Emails dudosos no se corrigen; URL HTTP, local, privada o fuera de allowlist queda inválida.

## Pruebas y canario

1. Revisar al menos tres previsualizaciones con filas diferentes cuando el dataset sea heterogéneo.
2. Ejecutar dry-run y SES Mailbox Simulator.
3. Enviar prueba con prefijo `[TEST]` a un destino incluido en `allowedTestRecipients`.
4. Ejecutar el preflight.
5. Lanzar canario real, normalmente 250 mensajes. La selección se distribuye por dominios de correo.
6. Esperar eventos y revisar entrega, rebotes, quejas y contenido recibido.
7. La campaña se detiene en `AWAITING_APPROVAL`. Registrar aprobador municipal y referencia comprobable.

Ningún entorno no productivo debe tener una allowlist amplia. El simulador SES cubre entrega, rebote y queja sin afectar reputación.

## Liberación

El botón de liberar vuelve a comprobar identidad SES, autenticación DNS, sandbox, cuota, remitente, Reply-To, URLs y aprobación. El dispatcher trabaja cada minuto al 80 % de la tasa concedida.

- Aviso: rebotes permanentes ≥ 2,5 % o quejas ≥ 0,05 %, tras 500 aceptados.
- Pausa automática: rebotes permanentes ≥ 5 % o quejas ≥ 0,1 %, tras 500 aceptados.

Una pausa impide nuevos reclamos; los mensajes ya en ejecución pueden terminar. Reanudar solo después de documentar la causa y revisar las colas. Nunca reintentar manualmente una fila `UNKNOWN` sin comprobar eventos SES y registrar una referencia.

## Desuscripción

El enlace y las cabeceras one-click contienen un token HMAC, no el email. La supresión solo existe dentro de esa campaña. Al confirmar, todas las filas aún `PENDING` para el mismo hash pasan a `UNSUBSCRIBED` y se cuentan como no enviadas.

## Informes

Al terminar el despacho se programan automáticamente:

- 24 h: evolución inicial;
- 72 h: entregable contractual principal;
- 7 días: cierre con eventos tardíos.

El PDF no contiene PII. El Excel contiene ID, email, estado y diagnóstico necesario, y solo se descarga autenticado con URL de 15 minutos. Comprobar que los hashes de ambos artefactos aparecen en la campaña.

## Incidentes

| Señal | Acción inmediata |
|---|---|
| DLQ con mensajes | pausar si afecta envío, inspeccionar tipo y no redirigir en masa |
| Quejas/rebotes sobre umbral | mantener pausa automática, revisar fuente y remitente |
| `UNKNOWN` | buscar `MessageId`/evento sin exponer PII en logs; resolver una fila por vez |
| Cuota diaria agotada | no intervenir; el dispatcher reanudará con capacidad |
| Identidad o DKIM fallido | pausar, corregir DNS, esperar verificación y repetir preflight |
| Cifras no reconciliadas | no entregar informe; comparar filas, eventos deduplicados y hashes |

CloudWatch no debe contener emails, DNI ni patentes. Para localizar una fila usar `campaignId`, `rowId`, hash o `MessageId`.
