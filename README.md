# ConectaRD

Aplicación web desarrollada con Ionic y Angular para conectar a las personas con iniciativas y necesidades de sus comunidades en República Dominicana.

## Manuales

- [Manual de usuario](docs/manual-usuario.md): cuentas, reportes, jornadas, voluntariado y funciones de la aplicación.
- [Manual técnico](docs/manual-tecnico.md): instalación, arquitectura, Supabase, funciones, Capacitor y mantenimiento.

## Requisitos

- Node.js y npm instalados.
- Acceso al proyecto de Supabase de ConectaRD.

## Preparar el proyecto

Desde PowerShell, en la carpeta del proyecto:

```powershell
npm.cmd install
Copy-Item .env.example .env
```

Abre `.env` y reemplaza los valores de ejemplo con la URL del proyecto Supabase y su clave publicable:

```env
NEXT_PUBLIC_SUPABASE_URL=https://TU-PROYECTO.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_TU_CLAVE
```

`.env` contiene configuración local y está excluido de Git. No agregues claves secretas o `service_role` a la aplicación ni al repositorio.

## Ejecutar localmente

```powershell
npm.cmd start
```

Abre [http://localhost:8100](http://localhost:8100). Para comprobar una compilación de producción:

```powershell
npm.cmd run build
```

## Configurar Supabase

1. En el panel del proyecto, abre **SQL Editor** y ejecuta una vez la migración [supabase/migrations/20261102000000_create_profiles.sql](supabase/migrations/20261102000000_create_profiles.sql).
2. En **Authentication → Sign In / Providers → Email**, **desactiva Confirm email**. El registro no pide código: la cuenta se crea y se pasa al login. El correo se comprueba con el código que se envía la **primera vez que la cuenta entra desde cada dispositivo**; después ese dispositivo queda recordado 90 días.
3. Para Google, habilita el proveedor Google en esa misma sección y configura sus credenciales OAuth.
4. En **Authentication → URL Configuration**, permite `http://localhost:8100/auth/login` y `http://localhost:8100/landing` como URL de retorno. Al publicar la app, añade las URL equivalentes de producción.
5. En Google Cloud, configura como URI de retorno autorizada la URL de callback que muestra Supabase para el proveedor Google.
5b. Otras redes sociales: ver [Redes sociales](#redes-sociales-rf-01) más abajo.
6. Ejecuta también, si todavía no se aplicó, [supabase/migrations/20261102010000_prevent_self_assigned_roles.sql](supabase/migrations/20261102010000_prevent_self_assigned_roles.sql) para proteger los roles solicitados durante el registro.

7. Ejecuta, en este orden, las migraciones de perfil, verificación y reportes:
   - [20261111000000_profile_editing.sql](supabase/migrations/20261111000000_profile_editing.sql): edición de perfil y bucket `avatars` para fotos (RF-05).
   - [20261111010000_organization_verification.sql](supabase/migrations/20261111010000_organization_verification.sql): solicitudes de verificación, bucket privado `verification-documents` y revisión por administradores (RF-06).
   - [20261111020000_reports_anonymous.sql](supabase/migrations/20261111020000_reports_anonymous.sql): tabla `reports` y vista pública `public_reports`, que nunca muestra el autor de un reporte anónimo (RF-07).
   - [20261112000000_roles_permissions.sql](supabase/migrations/20261112000000_roles_permissions.sql): roles y permisos (RF-03): aprobar voluntarios, cambiar roles desde el panel y permitir que instituciones cambien el estado de los reportes.
   - [20261113000000_report_media.sql](supabase/migrations/20261113000000_report_media.sql): fotos y videos de los reportes (RF-10, RF-11, RF-12): bucket público `report-media` y tabla `report_media`. Los archivos se guardan por id de reporte, nunca por usuario, para no romper el anonimato.
   - [20261114000000_report_lifecycle.sql](supabase/migrations/20261114000000_report_lifecycle.sql): ciclo de vida del reporte (RF-15, RF-16, RF-17): editar o eliminar el reporte propio durante 24 horas (`update_own_report`, `delete_own_report`), cambio de estado con historial público (`set_report_status`, `public_report_history`; la institución solo en su jurisdicción y el administrador solo rechaza o restaura) y evidencia "Antes y Después" (`report_evidence`, carpeta `<reporte>/evidencia/`). Reemplaza a `update_report_status`.
   - [20261115000000_realtime_map.sql](supabase/migrations/20261115000000_realtime_map.sql): mapa en tiempo real y filtros (RF-18, RF-20): avisa por el canal público de Realtime `public-reports` cada vez que se crea, cambia o elimina un reporte (solo envía el id; la app vuelve a leer la vista pública), añade índices para los filtros y búsqueda sin distinguir tildes (extensión `unaccent`).
   - [20261116000000_community.sql](supabase/migrations/20261116000000_community.sql): módulo 4 (RF-23 a RF-31): apoyos "Me afecta" (`toggle_report_support`), comentarios con respuestas (`add/edit/delete_report_comment`, vista `public_report_comments` que no revela al autor de un reporte anónimo), "Sumarme como voluntario" (`toggle_report_volunteer`; la ONG participante puede marcar "En proceso" o "Resuelto"), jornadas comunitarias con pase de lista por QR (`community_events`, `event_attendees`, `check_in_event`; el código del QR nunca es público) e insumos con registro público de donaciones y su uso (`resource_requests`, `resource_donations`, `resource_usages`; no se puede registrar más uso del recibido).
   - [20261117000000_hardening.sql](supabase/migrations/20261117000000_hardening.sql): depuración completa (160 pruebas de flujos por rol). Arregla que **ninguna subida de archivos funcionaba** (una política de storage leía una columna sin permiso y bloqueaba todas), que ONG e instituciones no podían pedir insumos, ligar reportes a jornadas ni subir evidencia, que el autor de un reporte anónimo quedaba expuesto al sumarse o pedir insumos, y que cualquiera sin sesión podía enviar avisos falsos al mapa en vivo (Supabase concede EXECUTE a `anon` aunque se haga `revoke ... from public`).
   - [20261118000000_engagement.sql](supabase/migrations/20261118000000_engagement.sql): módulo 5 (RF-32 a RF-38): filtro de lenguaje ofensivo aplicado por la base de datos (`blocked_terms`), centro de notificaciones en tiempo real (`notifications`, creadas por disparadores), puntos y medallas con protección contra trampas (`point_events`, `user_badges`, `my_progress`), ranking público (`leaderboard`), denuncias y bandeja de moderación (`flag_content`, `admin_flag_queue`, `resolve_flags`) y datos del resumen semanal (`weekly_digest_rows`, solo `service_role`). El envío del correo semanal está en `supabase/functions/weekly-digest` (ver "Resumen semanal por correo" más abajo).
   - [20261119000000_admin_console.sql](supabase/migrations/20261119000000_admin_console.sql): consola de administración (RF-39 a RF-43, RF-52): bloqueo de cuentas que impide publicar y también iniciar sesión (`admin_set_user_block`, `banned_until`), registro de auditoría inalterable escrito por disparadores (`admin_audit_log`, `admin_audit_entries`), listas paginadas de usuarios y reportes con el autor real de los anónimos (`admin_users_page`, `admin_reports_page`, `admin_user_detail`) y resumen con series diarias, categorías, provincias y tiempo de respuesta por institución (`admin_dashboard`).
   - [20261120000000_assignment_ai.sql](supabase/migrations/20261120000000_assignment_ai.sql): módulos 6 y 7. RF-42: cada reporte se asigna solo a la institución responsable según provincia, municipio y categoría (gana la más específica; si empatan, la de menos carga), con aviso a la institución, reasignación manual (`admin_assign_report`) y zona de atención editable por la administración (`admin_set_institution_scope`, `admin_institutions`); solo la institución asignada gestiona el reporte. RF-45: reportes parecidos a menos de 150 m (`nearby_similar_reports`, que la app muestra antes de enviar), marca automática de posible duplicado y unión con el original que traslada apoyos y voluntarios (`admin_resolve_duplicate`). RF-46: huella de cada foto y datos de cámara calculados en el teléfono; las fotos repetidas de otra persona o sin datos de cámara quedan marcadas para la moderación (`media_flags`). RF-44 y RF-47: límite diario de uso de la inteligencia artificial (`consume_ai_quota`).
   - [20261121000000_platform.sql](supabase/migrations/20261121000000_platform.sql): módulo 8. RF-51: teléfonos de contacto y ubicaciones de las alertas cifrados con AES-256 (pgcrypto) con una clave guardada en Supabase Vault (`conectard_data_key`); el teléfono completo solo lo ve un administrador y queda en la auditoría (`admin_contact_phone`). RF-53: si una cuenta de administración o de institución activa la verificación en dos pasos, sus permisos especiales exigen la sesión verificada (`mfa_satisfied`, aal2). RF-57: estadísticas abiertas (`public_stats`). RF-58: sensores IoT con clave propia (solo se guarda su huella SHA-256) que crean un reporte cuando una medición pasa el límite (`iot_submit_reading`). RF-59: zonas catastrales importadas en GeoJSON y tipo de terreno de cada reporte (`admin_import_cadastral_zones`, `land_status`). RF-61: alertas por radio de distancia (`save_alert_subscription`). RF-62: constancias de voluntariado verificables (`issue_volunteer_certificate`, `verify_certificate`). RF-63: encuesta de satisfacción al resolverse un reporte (`submit_report_survey`, `admin_satisfaction`). Además, el filtro de lenguaje ofensivo reconoce los plurales.
   - [20261125000000_atomic_event_save.sql](supabase/migrations/20261125000000_atomic_event_save.sql): guardar o editar una jornada y sus reportes vinculados en una sola transacción (`save_community_event`), para que un fallo al enlazar reportes no deje cambios parciales.
8. Para tener un administrador que revise verificaciones, ejecuta en el SQL Editor (cambiando el correo):

   ```sql
   update public.profiles set role = 'administrator', verification_status = 'approved'
   where id = (select id from auth.users where email = 'correo-del-admin@ejemplo.com');
   ```

   Ese usuario verá **Administración** en la barra superior (`/admin`). Desde ahí, en **Usuarios y roles**, puede nombrar a otros administradores sin volver a usar SQL.

### Inteligencia artificial (RF-44 y RF-47)

La sugerencia de categoría a partir de la foto (`supabase/functions/classify-report-photo`) y el asistente (`supabase/functions/assistant-chat`) usan Gemini (`gemini-4-hydrogen`, con `gemini-3.5-flash-lite` de respaldo, ambos con razonamiento bajo). Las claves nunca llegan a la app: se guardan como secretos de las funciones de Supabase. Para activarlas, con la [CLI de Supabase](https://supabase.com/docs/guides/cli) enlazada al proyecto:

```bash
supabase secrets set GEMINI_API_KEY=<tu clave de aistudio.google.com>
supabase secrets set GEMINI_MODEL=gemini-4-hydrogen
supabase functions deploy classify-report-photo
supabase functions deploy assistant-chat
```

El proyecto debe estar enlazado con `supabase link --project-ref <project-ref>` y la CLI debe tener una sesión iniciada (`supabase login`). El `project-ref` aparece al comienzo del dominio del proyecto en Supabase. La clave se pega directamente en la terminal y no se comparte en el chat ni se agrega al archivo `.env` de la aplicación.

Mientras no estén desplegadas o les falte su secreto, la app no muestra la sugerencia de foto y el asistente avisa que todavía no está activado; el resto de la app funciona igual. Cada persona tiene un límite diario de 30 fotos analizadas y 40 mensajes. Para usar otro modelo de Gemini en las dos funciones: `supabase secrets set GEMINI_MODEL=<modelo>` (opcional).

### Resumen semanal por correo (RF-35)

Cada lunes a las 9:00 a. m. (hora de RD) se envía con [Resend](https://resend.com) un correo a quien lo tiene activado en su perfil. Solo lo recibe quien tuvo novedades esa semana. La migración [20261206000000_weekly_digest_schedule.sql](supabase/migrations/20261206000000_weekly_digest_schedule.sql) lo programa con `pg_cron` y guarda el secreto de la tarea en Vault, así que nada secreto queda en el código. Para activarlo:

```bash
supabase secrets set RESEND_API_KEY=<tu clave de resend.com>
supabase functions deploy weekly-digest --no-verify-jwt --use-api
```

Luego, en la consola de administración (Resumen), toca **Enviarme un resumen de prueba**. Así compruebas que llega y además la función guarda la dirección del proyecto que usa la tarea de los lunes. Sin dominio propio, Resend solo envía al correo con el que se creó la cuenta de Resend (remitente `onboarding@resend.dev`). Para enviar a todo el mundo, verifica un dominio en Resend y configura `DIGEST_FROM="ConectaRD <resumen@tu-dominio.do>"`. También puedes configurar `APP_URL` con la dirección pública de la app, para el botón del correo.

### Avisos con la app cerrada (RF-34)

Los avisos usan **Web Push**, el estándar de los navegadores, sin Firebase. Funcionan en Android, en computadoras y en iPhone con la app instalada en la pantalla de inicio. Cada vez que se crea una notificación, el disparador `notifications_push` le pide a la función `send-push` que la envíe a los dispositivos de esa persona. El service worker de Angular muestra el aviso y, al tocarlo, abre la pantalla correspondiente. El cifrado (RFC 8291) y la firma VAPID (RFC 8292) están en [webpush.ts](supabase/functions/_shared/webpush.ts). Para activarlo:

```bash
npm.cmd run push:setup
supabase functions deploy send-push --no-verify-jwt --use-api
```

El primer comando genera las claves VAPID y las guarda como secretos de Supabase; la clave privada no se muestra en ningún momento. Después, ejecuta la migración [20261206010000_web_push.sql](supabase/migrations/20261206010000_web_push.sql) en el SQL Editor y activa "Avisos en este dispositivo" en Notificaciones. Hay un botón para enviar un aviso de prueba. Solo funciona en la versión publicada (`npm.cmd run build`), porque `npm start` no usa service worker.

### Plataforma (módulo 8)

- **App instalable y sin conexión (RF-48, RF-60):** la versión publicada (`npm.cmd run build`) incluye el service worker de Angular (`ngsw-config.json`) y el manifiesto (`src/manifest.webmanifest`). Guarda la app, el mapa, las fotos y los reportes públicos para abrir más rápido y verlos sin conexión. El formulario de reportes guarda automáticamente texto, ubicación y multimedia en IndexedDB, separado por cuenta, para retomarlo sin conexión; se borra al publicar. En Ajustes está el botón "Instalar" y el modo "Ahorro de datos". En `npm start` (desarrollo) el service worker está apagado a propósito.
- **Tema, idioma y accesibilidad (RF-49, RF-54, RF-56):** tema claro, oscuro o del sistema; español, inglés y creole haitiano. Los menús y ajustes usan claves de `src/app/core/i18n/messages.ts`; el resto de las pantallas se traduce con el diccionario `src/app/core/i18n/phrases.ts` (unas 1.800 frases), que solo se descarga si el idioma no es español. Para traducir un texto nuevo, añade `['español', 'English', 'Kreyòl']` a ese archivo; `{0}`, `{1}` marcan partes que cambian. Lo que escriben las personas no se traduce; enlace "Saltar al contenido", foco visible, movimiento reducido y contraste AA comprobado con axe-core en las pantallas principales.
- **Dictado por voz (RF-55):** botón "Dictar" en la descripción del reporte (usa el reconocimiento de voz del navegador; si no lo tiene, el botón no aparece).
- **API de datos abiertos (RF-57):** `supabase functions deploy public-api --no-verify-jwt`. La documentación está en `/datos-abiertos` y la especificación en `<proyecto>/functions/v1/public-api/v1/openapi.json`.
- **Resumen semanal por correo (RF-35):** despliega `weekly-digest` (configurada sin JWT porque valida `CRON_SECRET`) y configura `RESEND_API_KEY`, `DIGEST_FROM`, `APP_URL` y `CRON_SECRET`. Programa el cron de los lunes a las 13:00 UTC desde SQL Editor; usa Vault para almacenar URL y secreto de la llamada programada.
- **Sensores (RF-58):** se registran en Consola → Sensores (la clave se muestra una sola vez). Cada sensor envía sus mediciones así:

  ```bash
  curl -X POST "https://<proyecto>.supabase.co/rest/v1/rpc/iot_submit_reading" \
    -H "apikey: <clave pública>" -H "Content-Type: application/json" \
    -d '{"device_token":"crd_iot_...","reading":42}'
  ```

- **Catastro (RF-59):** Consola → Catastro, subir un GeoJSON oficial (FeatureCollection de polígonos con la propiedad `tipo`: público, privado o protegido).
- **Copias de seguridad (RF-65):** `.github/workflows/backup.yml` guarda cada día la base de datos y los archivos de todos los buckets de Supabase, cifrados con AES-256 y retenidos 30 días en GitHub. Necesita los secretos `SUPABASE_DB_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` y `BACKUP_PASSPHRASE` (ver las instrucciones dentro del archivo, incluida la restauración).

La confirmación del correo se activa en el panel de Supabase, no con SQL. El SQL de perfiles enlaza cada perfil con una cuenta de `auth.users`; no crea una forma alternativa de iniciar sesión. El correo integrado de Supabase usa el enlace predeterminado mientras el panel no permita editar la plantilla.

## Redes sociales (RF-01)

La pantalla de acceso muestra **solo las redes activadas** en Supabase (las consulta en `/auth/v1/settings`). Al activar una red en Supabase, su botón aparece solo, sin tocar código. Si se pulsa una red que no está activada, la app muestra un aviso en lugar de ir a la página de error de Supabase.

Todas usan la misma **URL de callback**, que Supabase muestra al abrir cualquier proveedor en **Authentication → Sign In / Providers** (tiene la forma `https://<tu-proyecto>.supabase.co/auth/v1/callback`). En cada red hay que registrarla como URL de redirección.

| Red | Dónde se crea la app | Qué se pega en Supabase | A tener en cuenta |
|---|---|---|---|
| **Google** | Google Cloud → APIs y servicios → Credenciales → ID de cliente OAuth (aplicación web) | Client ID y Client Secret | Ya está activado. |
| **Apple** | [developer.apple.com](https://developer.apple.com) → Identifiers (App ID + **Services ID**) y Keys (clave de *Sign in with Apple*) | Services ID, Team ID, Key ID y la clave `.p8` | Requiere la membresía de Apple Developer (de pago). |
| **Microsoft** | [portal.azure.com](https://portal.azure.com) → App registrations → New registration (cuentas personales y de organizaciones) → Certificates & secrets | Application (client) ID, el *secret* y la URL `https://login.microsoftonline.com/common` | En Supabase el proveedor se llama **Azure**. |
| **LinkedIn** | [linkedin.com/developers](https://www.linkedin.com/developers) → Create app (pide una página de LinkedIn) → Products → **Sign In with LinkedIn using OpenID Connect** → Auth | Client ID y Client Secret | En Supabase el proveedor se llama **LinkedIn (OIDC)**. |
| **Facebook, X e Instagram** | — | — | **Retiradas.** Facebook y X se quitaron por decisión del equipo; Instagram no existe en Supabase. Para volver a agregar Facebook o X basta con añadirlas en `core/constants/social-providers.ts` y activarlas en Supabase. |

Las cuentas creadas con cualquier red social empiezan con perfil de **ciudadano**.

Cuando una red pida **URL de política de privacidad** o **de términos**, usa las páginas públicas de la app: `https://<tu-dominio>/privacidad` y `https://<tu-dominio>/terminos`. Deben ser direcciones publicadas en internet: las redes no aceptan `localhost`.

## Estructura del proyecto

```
src/
├── main.ts                                    Arranque (carga el diccionario de idiomas si no es español)
├── app/
│   ├── app.module.ts, app-routing.module.ts   Módulo raíz y rutas (cada sección se carga al visitarla)
│   ├── core/                                  Lo que existe una sola vez en toda la app
│   │   ├── services/     Conexión con Supabase: auth, reportes, comunidad, jornadas, notificaciones,
│   │   │                 avisos push, IA, administración, perfiles, roles, seguridad (2FA), plataforma…
│   │   ├── guards/       authGuard, roleGuard, sessionGuard y guestOnlyGuard
│   │   ├── models/       Tipos de datos (Profile, Report, CommunityEvent, AppNotification…)
│   │   ├── constants/    Catálogos (categorías, estados, roles), geografía, permisos y reglas de estados
│   │   ├── i18n/         Idiomas: claves (messages.ts), diccionario de pantallas (phrases.ts) y traductor
│   │   └── utils/        Funciones puras: fechas, textos, mapas, multimedia, errores, push, PDF…
│   ├── shared/                                Piezas reutilizables por cualquier sección
│   │   ├── components/   Barra superior e inferior, tarjetas y detalle de reportes, comentarios,
│   │   │                 insumos, selector de fotos, asistente, campanita, iconos…
│   │   ├── directives/   *appCan (mostrar según el rol), contador animado
│   │   ├── pipes/        | t (traducción)
│   │   ├── validators/   Validadores de formularios
│   │   └── shared.module.ts
│   └── features/                              Una carpeta por sección, con su módulo, rutas y páginas
│       ├── landing/        Página pública (+ landing.content.ts con los textos)
│       ├── auth/           Acceso, registro, confirmación y recuperación de contraseña
│       ├── home/           Inicio con sesión: cifras de la comunidad, mapa 3D y reportes cercanos
│       ├── explore/        Mapa y lista de reportes con filtros, agrupación y mapa de calor (map/)
│       ├── reports/        Nuevo reporte, mis reportes y edición
│       ├── report-detail/  Detalle de un reporte: apoyo, comentarios, voluntarios, insumos, historial
│       ├── events/         Jornadas comunitarias: lista, detalle con QR y formulario
│       ├── ranking/        Ranking de participación
│       ├── notifications/  Centro de notificaciones y avisos en el dispositivo
│       ├── profile/        Mi perfil, puntos y medallas
│       ├── verification/   Verificación de ONG e instituciones
│       ├── management/     Gestión de reportes para instituciones y ONG
│       ├── admin/          Consola de administración (resumen, usuarios, reportes, denuncias…)
│       ├── settings/       Ajustes: tema, idioma, alertas por zona, 2FA, constancias
│       ├── open-data/      Datos abiertos y verificación de constancias
│       └── legal/          Términos de uso y política de privacidad
├── theme/_tokens.scss    Colores, tipografías, radios y sombras (variables CSS, tema claro y oscuro)
├── styles/               Estilos compartidos por las páginas internas
└── assets/               Imágenes, iconos y supabase-config.json (generado desde .env)
supabase/
├── migrations/           Cambios de la base de datos, en orden (no se editan las ya aplicadas)
├── setup-completo.sql    Todas las migraciones juntas (npm.cmd run supabase:setup)
├── functions/            Funciones del servidor (Deno)
│   ├── _shared/          Código compartido: Gemini, Web Push, resumen semanal, datos abiertos
│   ├── assistant-chat/   Asistente con IA (RF-47)
│   ├── classify-report-photo/  Categoría sugerida por foto (RF-44)
│   ├── weekly-digest/    Resumen semanal por correo (RF-35)
│   ├── send-push/        Avisos con la app cerrada (RF-34)
│   └── public-api/       API pública de datos abiertos (RF-57)
└── templates/            Plantillas de correo
tests/                    Pruebas de la base de datos, de las funciones y revisiones automáticas
android/, ios/            App nativa con Capacitor (npx.cmd cap sync)
scripts/                  Servidor local, .env, SQL completo, claves de avisos, copias de seguridad
docs/                     Diseño (design/) e informes del proyecto (informes/)
```

**Convenciones**
- Cada componente tiene sus archivos `.ts`, `.html` y `.scss` en su propia carpeta; las pruebas van al lado (`*.spec.ts`).
- Una página nueva va en `features/<sección>/pages/<página>/` y se declara en el módulo de su sección.
- Un servicio que usan varias secciones va en `core/services/`; sus tipos, en `core/models/`.
- Las funciones sin estado (fechas, textos, mapas) van en `core/utils/` y se reutilizan; no se copian en cada componente.
- Los textos fijos y los datos de ejemplo van en archivos aparte (`*.content.ts`, `*.constants.ts`), no dentro del componente. Un texto nuevo de pantalla se agrega también a `core/i18n/phrases.ts`.
- Para cambiar la base de datos, crea una migración nueva en `supabase/migrations/` y ejecuta `npm.cmd run supabase:setup`.

## Pruebas

| Comando | Qué prueba |
|---|---|
| `npm.cmd test` | La app (componentes, servicios, guardas, traducción) |
| `npm.cmd run lint` | Reglas de estilo y errores comunes del código |
| `npm.cmd run test:db` | La base de datos real (`setup-completo.sql`) en un Postgres en memoria que imita Supabase: permisos, RLS, flujos completos de cada módulo |
| `npm.cmd run test:functions` | Las funciones del servidor con la red simulada (IA, resumen, avisos push con cifrado comparado contra la librería de referencia, API pública) |
| `npm.cmd run audit` | Que cada consulta de la app coincida con las tablas, columnas, funciones y permisos de la base de datos, y que todos los enlaces lleven a rutas que existen |

Ninguna prueba usa el proyecto real de Supabase ni claves reales.

## Colaborar

Antes de empezar a trabajar, actualiza tu copia local:

```powershell
git pull origin main
```

Después de hacer y guardar cambios, súbelos con un mensaje que describa el cambio:

```powershell
git add .
git commit -m "Describe el cambio"
git push
```
# Aplicación móvil con Capacitor

El proyecto conserva su aplicación Ionic/Angular web y puede empaquetarse como app nativa con Capacitor.

1. Instala las dependencias: `npm install`.
2. Configura las variables de entorno que requiere la app y compila/sincroniza los recursos: `npm run cap:sync`.
3. Abre el proyecto Android con `npm run cap:open:android` o el iOS con `npm run cap:open:ios`.

Para trabajar solo con una plataforma, usa `npm run cap:sync:android` o `npm run cap:sync:ios`. Android requiere Android Studio y un Android SDK configurado para compilar y ejecutar. iOS requiere macOS, Xcode y CocoaPods. Las carpetas `android/` e `ios/` son proyectos nativos versionables; Capacitor las crea con `npx cap add android` y `npx cap add ios` después de instalar `@capacitor/android` y `@capacitor/ios`.
