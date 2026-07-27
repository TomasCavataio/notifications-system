# San Lorenzo · Notificaciones masivas

Aplicación interna para importar hasta 70.000 infracciones desde CSV/XLSX, validar y mapear sus columnas, crear plantillas seguras, ejecutar pruebas y canarios con Amazon SES, enviar con control de cuota y producir informes auditables a las 24 h, 72 h y 7 días.

El MVP está preparado para una única cuenta AWS en `sa-east-1`. No incluye adjuntos, multicliente, integración directa con sistemas municipales ni segmentación avanzada.

## Componentes

- `apps/web`: panel React/Vite en español, autenticado con Cognito y MFA.
- `apps/api`: API y workers Lambda para importación, envío, eventos, desuscripción e informes.
- `packages/domain`: contratos, validadores, motor de plantillas, estados y cálculos.
- `infra`: infraestructura AWS CDK completa.
- `.github/workflows`: CI y despliegue productivo con OIDC y aprobación.
- `docs`: arquitectura, despliegue, operación, seguridad y criterios de aceptación.

## Desarrollo

Requiere Node.js 22 o posterior y pnpm 11.

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm synth
```

Para abrir solo el panel en modo local:

```bash
cp .env.example apps/web/.env.local
# Cambiar VITE_AUTH_MODE a mock. Para datos ficticios locales, usar VITE_DEMO_MODE=true.
pnpm dev
```

El modo `mock` es exclusivamente de desarrollo. La infraestructura productiva siempre crea Cognito con MFA obligatorio y no expone la API administrativa sin su autorizador.

## Primer archivo municipal

El mapeo previsto para `multasExcel.xlsx` es:

| Columna fuente | Campo de plataforma |
|---|---|
| `ID_Unico` | `record_id` |
| `Email` | `email` |
| `URL_Acta_Personalizada` | `secure_url` |
| `Ruta_Adjunto_PDF` | ignorada |

El archivo recibido sirve para verificar la estructura, pero no debe enviarse: las primeras filas no tienen email y sus enlaces personalizados usan `localhost`. La validación de la plataforma los bloquea.

## Documentación

- [Arquitectura y modelo](docs/architecture.md)
- [Despliegue AWS y DNS/SES](docs/deployment.md)
- [Alta segura de la cuenta AWS](docs/aws-account-onboarding.md)
- [Runbook de campaña](docs/runbook.md)
- [Seguridad y privacidad](docs/security.md)
- [Pruebas y aceptación](docs/testing.md)
