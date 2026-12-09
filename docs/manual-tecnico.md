# Manual técnico de ConectaRD

Guía de instalación, estructura, configuración y operación para desarrollo y mantenimiento. Las instrucciones de configuración completa de Supabase, migraciones, proveedores OAuth y secretos de funciones se mantienen en el [README del proyecto](../README.md); consúltalo antes de desplegar porque contiene los valores y pasos vigentes.

## 1. Tecnología y arquitectura

- **Interfaz:** Angular 22 e Ionic 9, TypeScript y SCSS.
- **Backend gestionado:** Supabase Auth, PostgreSQL, Row Level Security (RLS), Storage, Realtime y Edge Functions en Deno.
- **Aplicación instalable/nativa:** Capacitor 8; `appId` `com.conectard.app`, nombre `ConectaRD` y directorio web `www`.
- **Pruebas y auditoría:** Vitest/Angular, PGlite para pruebas de base de datos y utilidades propias para validar funciones y consistencia entre cliente y SQL.

La aplicación separa las páginas por módulos cargados bajo demanda (`src/app/features`), piezas comunes (`shared`) y lógica transversal (`core`). El cliente aplica guardas y oculta acciones según rol, pero la autorización efectiva debe residir también en RLS y funciones SQL; la interfaz nunca sustituye la seguridad de Supabase.

## 2. Preparar un entorno local

Requisitos: Node.js/npm compatibles con las dependencias fijadas en `package-lock.json`, Git y acceso al proyecto de Supabase.

Desde la carpeta raíz:

```powershell
npm.cmd install
Copy-Item .env.example .env
```

Edita `.env` con los valores de desarrollo:

```env
NEXT_PUBLIC_SUPABASE_URL=https://TU-PROYECTO.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_TU_CLAVE
NEXT_PUBLIC_SUPABASE_SIGNUP_OTP=false
NEXT_PUBLIC_APP_URL=
```

Arranca la aplicación con `npm.cmd start` y abre `http://localhost:8100`. El script previo sincroniza la configuración pública de Supabase en `src/assets/supabase-config.json`; ese archivo es generado y no se debe editar a mano. El servidor local y `npm start` son para desarrollo; el service worker de producción está deshabilitado intencionalmente en ese modo.

`NEXT_PUBLIC_*` termina dentro del cliente. Solo coloca allí URL y clave publicable de Supabase. Nunca pongas una clave `service_role`, claves de IA, Resend, VAPID ni contraseñas en `.env` del frontend, en código cliente o en Git. `.env` está excluido por `.gitignore`.

## 3. Estructura principal

```text
src/app/core/          servicios, guardas, modelos, permisos, reglas, i18n y utilidades
src/app/shared/        componentes, directivas, pipes y validadores reutilizables
src/app/features/      landing, auth, home, explore, reports, events, admin, etc.
src/theme/             tokens y temas visuales
src/styles/            estilos compartidos
supabase/migrations/   migraciones SQL ordenadas y aditivas
supabase/functions/    funciones Edge y código compartido Deno
tests/                 pruebas de base de datos, funciones y auditorías
scripts/               tareas de entorno, generación, Capacitor y utilidades
android/, ios/         proyectos nativos sincronizados con Capacitor
docs/                  manuales, diseño e informes
```

Las rutas se definen en `src/app/app-routing.module.ts`. Las rutas privadas usan `authGuard`; gestión y administración agregan `roleGuard`. Los reportes públicos y el detalle de jornadas se cargan bajo `/explorar`, `/reporte/...` y `/jornadas/...`; las áreas privadas incluyen `/inicio`, `/perfil`, `/reportes`, `/gestion` y `/admin`.

## 4. Supabase: base de datos, autenticación y archivos

1. Usa un proyecto separado para desarrollo/pruebas y producción. Confirma el proyecto activo antes de aplicar SQL o desplegar funciones.
2. Sigue el orden y los ajustes de Authentication documentados en [Configurar Supabase](../README.md#configurar-supabase). Incluye configurar OAuth y URL de retorno para cada entorno.
3. Las migraciones aplicadas se consideran inmutables: crea una nueva migración con marca de tiempo para cada cambio de esquema, permisos o políticas. Revisa RLS, políticas de Storage, funciones y disparadores juntos.
4. `npm.cmd run supabase:setup` genera `supabase/setup-completo.sql` a partir de migraciones para entornos que necesiten el script consolidado. No uses el consolidado para saltarte el procedimiento de migración del entorno remoto sin revisar el README.
5. Los archivos de reportes se almacenan en Supabase Storage bajo las políticas definidas por SQL; no relajes una política para “arreglar” una subida sin verificar que respete la identidad, propiedad y visibilidad de revisión.

El comportamiento central del reporte es: creación privada/en revisión → aprobación administrativa y publicación → participación/gestión del responsable → resolución. Valida la visibilidad en vistas públicas y en RLS, no solo filtrando tarjetas en Angular.

## 5. Funciones Edge y secretos

Las funciones viven en `supabase/functions/`. Las funciones opcionales incluyen asistente y clasificación de imágenes, resumen semanal, avisos Web Push y API pública. La app puede funcionar parcialmente si una integración no está desplegada, pero el botón relacionado avisará o no estará disponible.

Los nombres de secretos, configuración de cron y comandos de despliegue dependen de cada integración y se detallan en el README bajo **Inteligencia artificial**, **Resumen semanal por correo** y **Avisos con la app cerrada**. Administra secretos mediante `supabase secrets set ...` o el panel seguro de Supabase. Despliega únicamente las funciones que hayas configurado y verificado.

Para modificar funciones locales, usa Deno y las convenciones del directorio. No devuelvas al cliente secretos ni datos que una persona no debería ver; verifica autenticación/autorización del lado servidor y limita entradas y cuotas.

## 6. Capacitor y plataformas móviles

El proyecto web es la fuente para las vistas de Android/iOS. Con las credenciales de entorno configuradas:

```powershell
npm.cmd run cap:sync:android
npm.cmd run cap:open:android
```

Para iOS (requiere macOS y Xcode):

```powershell
npm.cmd run cap:sync:ios
npm.cmd run cap:open:ios
```

Los comandos `cap:sync:*` compilan Angular y sincronizan `www` con el proyecto nativo. Después, abre Android Studio o Xcode para compilar, firmar y ejecutar en emulador/dispositivo. Tras instalar o actualizar un plugin nativo, vuelve a sincronizar. Prueba permisos de cámara, ubicación, notificaciones y enlaces dentro de cada plataforma; las capacidades del navegador y las nativas no siempre se comportan igual.

## 7. Idiomas y cambios de interfaz

La aplicación ofrece español, inglés y creole haitiano. Las cadenas de interfaz se mantienen en `src/app/core/i18n/messages.ts` y `phrases.ts`; el traductor y la carga están en el mismo directorio. Al añadir o cambiar texto visible, incluye su traducción y comprueba pluralización, variables y diseño en los tres idiomas.

Los temas y tokens globales viven en `src/theme` y los estilos compartidos en `src/styles`. Prefiere componentes y servicios compartidos para evitar lógicas duplicadas. Para un nuevo flujo, actualiza también guardas/permisos y la autorización correspondiente en base de datos.

## 8. Comandos del proyecto

| Comando | Uso |
|---|---|
| `npm.cmd start` | Servidor de desarrollo en `localhost:8100` (sin service worker). |
| `npm.cmd run build` | Compilación de producción en `www`. |
| `npm.cmd test` | Pruebas unitarias/componentes configuradas con Angular. |
| `npm.cmd run lint` | Reglas de lint del proyecto. |
| `npm.cmd run test:db` | Pruebas SQL contra PostgreSQL en memoria/PGlite; no contra la base remota. |
| `npm.cmd run test:functions` | Pruebas de las Edge Functions con servicios externos simulados. |
| `npm.cmd run audit` | Auditoría de consultas, esquema/permisos y rutas usadas por la app. |
| `npm.cmd run supabase:setup` | Genera el SQL consolidado de las migraciones. |
| `npm.cmd run push:setup` | Genera/configura claves VAPID como secretos de Supabase; consulta primero el README. |
| `npm.cmd run cap:sync:android` / `cap:sync:ios` | Compila y sincroniza el proyecto nativo. |

## 9. Flujo de trabajo recomendado

1. Actualiza tu rama y comprueba `git status` antes de editar.
2. Mantén cada cambio enfocado. Si toca SQL, agrega una migración nueva y pruebas de permisos/RLS.
3. Si agregas una ruta, confirma módulos, guardas y enlaces. Si agregas texto, actualiza las traducciones.
4. Ejecuta las verificaciones adecuadas al cambio (`lint`, `test`, `test:db`, `test:functions`, `audit` y/o `build`). Nunca afirmes que pasó una comprobación que no se ejecutó.
5. Revisa `git diff`, elimina secretos y artefactos generados que no deban versionarse, y documenta cambios operativos.
6. Antes de hacer push, comprueba la rama y el remoto; el procedimiento de colaboración está en el [README](../README.md#colaborar).

## 10. Diagnóstico inicial

- **Falta URL/clave:** revisa `.env`, el nombre exacto de las variables y vuelve a ejecutar `npm.cmd start` o `npm.cmd run build`.
- **La función SQL no aparece:** comprueba que se aplicó la migración correspondiente y refresca el esquema de API de Supabase si procede. Consulta el mensaje PGRST y la función nombrada antes de volver a desplegar.
- **Error de permisos al guardar/subir:** revisa usuario autenticado, rol, RLS y política del bucket. No hagas público un bucket con datos privados como atajo.
- **Google no vuelve a la app:** compara los redirect URLs de Supabase y las URLs autorizadas configuradas en Google con el entorno actual.
- **Push o correo no llegan:** confirma despliegue, secretos, permisos del navegador/dispositivo y suscripción. En desarrollo local el service worker no está activo.
- **Cambios nativos no aparecen:** vuelve a compilar y sincronizar con `cap:sync:android` o `cap:sync:ios`, luego reconstruye desde el IDE nativo.

