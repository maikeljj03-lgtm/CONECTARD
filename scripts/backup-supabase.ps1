# Copia de seguridad de la base de datos de ConectaRD (Supabase) en archivos .sql
#
# Uso (en la terminal de VS Code, dentro de la carpeta del proyecto):
#   powershell -ExecutionPolicy Bypass -File scripts\backup-supabase.ps1
#
# Qué guarda, en Escritorio\CONECTARD\backups\AAAA-MM-DD_HHMM\:
#   1-estructura.sql   Tablas, vistas, funciones, triggers y políticas (esquema public).
#   2-datos.sql        Los datos: perfiles, reportes, comentarios, jornadas… (public) y las cuentas (auth).
#   3-completo.dump    Copia completa (public, auth y storage) en formato de pg_restore.
#   LEEME.txt          Cómo restaurarla.
# Las fotos y documentos subidos viven en Storage (archivos), no en la base: este script no los descarga.
#
# Necesita pg_dump (PostgreSQL 17 o más nuevo). Si no lo tienes:
#   winget install -e --id PostgreSQL.PostgreSQL.17
# La cadena de conexión se pide al ejecutar el script (no se guarda en ningún archivo):
#   Supabase → botón «Connect» (arriba) → «Session pooler» → copia la URI y pon tu contraseña donde dice [YOUR-PASSWORD].

$ErrorActionPreference = 'Stop'

# 1) Buscar pg_dump
$pgDump = (Get-Command pg_dump -ErrorAction SilentlyContinue).Source
if (-not $pgDump) {
  $found = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue |
    Sort-Object { [int]($_.Directory.Parent.Name -replace '\D', '') } -Descending | Select-Object -First 1
  if ($found) { $pgDump = $found.FullName }
}
if (-not $pgDump) {
  Write-Host ''
  Write-Host 'Falta pg_dump (la herramienta de copias de PostgreSQL).' -ForegroundColor Yellow
  Write-Host 'Instálala con este comando y vuelve a ejecutar el script:'
  Write-Host '  winget install -e --id PostgreSQL.PostgreSQL.17' -ForegroundColor Cyan
  exit 1
}
$version = (& $pgDump --version) -replace '[^\d.]', ' ' -split ' ' | Where-Object { $_ } | Select-Object -First 1
Write-Host "Usando pg_dump $version ($pgDump)"

# 2) Pedir la cadena de conexión sin mostrarla en pantalla
Write-Host ''
Write-Host 'Pega la cadena de conexión de Supabase (Connect → Session pooler), con tu contraseña puesta.'
Write-Host 'Se ve así: postgresql://postgres.kzggjnvmcosqdwgrkrya:TU-CLAVE@aws-0-us-west-2.pooler.supabase.com:5432/postgres'
$secure = Read-Host 'Cadena de conexión' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $uri = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
$uri = $uri.Trim()
if ($uri -notmatch '^postgres(ql)?://') {
  Write-Host 'Eso no parece una cadena de conexión (debe empezar con postgresql://).' -ForegroundColor Red
  exit 1
}
if ($uri -match '\[YOUR-PASSWORD\]') {
  Write-Host 'Te faltó cambiar [YOUR-PASSWORD] por tu contraseña de la base de datos.' -ForegroundColor Red
  exit 1
}

# 3) Carpeta de esta copia
$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path ([Environment]::GetFolderPath('Desktop')) ('CONECTARD\backups\' + (Get-Date -Format 'yyyy-MM-dd_HHmm'))
New-Item -ItemType Directory -Force -Path $dir | Out-Null

function Invoke-Dump([string]$label, [string[]]$dumpArgs) {
  Write-Host "  $label…" -NoNewline
  & $pgDump "--dbname=$uri" @dumpArgs 2>&1 | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { $script:dumpErrors += "$_" }
  if ($LASTEXITCODE -ne 0) { Write-Host ' ERROR' -ForegroundColor Red; return $false }
  Write-Host ' listo' -ForegroundColor Green
  return $true
}

$script:dumpErrors = @()
Write-Host ''
Write-Host "Guardando la copia en $dir"
$ok = $true
$ok = (Invoke-Dump '1/3 Estructura (public)' @('--schema-only', '--schema=public', '--no-owner', '--no-privileges', "--file=$dir\1-estructura.sql")) -and $ok
$ok = (Invoke-Dump '2/3 Datos (public y cuentas de auth)' @('--data-only', '--schema=public', '--table=auth.users', '--table=auth.identities', '--inserts', '--no-owner', "--file=$dir\2-datos.sql")) -and $ok
$ok = (Invoke-Dump '3/3 Copia completa (public, auth, storage)' @('--format=custom', '--schema=public', '--schema=auth', '--schema=storage', '--no-owner', "--file=$dir\3-completo.dump")) -and $ok

@"
Copia de seguridad de ConectaRD — $(Get-Date -Format 'dd/MM/yyyy HH:mm')

Archivos:
  1-estructura.sql  Tablas, vistas, funciones, triggers y políticas (esquema public).
  2-datos.sql       Datos de la app (public) y cuentas de usuario (auth.users, auth.identities).
  3-completo.dump   Copia completa (public, auth, storage) para pg_restore.

Restaurar en una base nueva de Supabase:
  - Solo la estructura: pega 1-estructura.sql en el SQL Editor y dale a Run
    (o usa supabase/setup-completo.sql del proyecto, que es lo mismo pero comentado).
  - Todo, desde la terminal:
      pg_restore --dbname="CADENA-DE-CONEXION" --no-owner --clean --if-exists 3-completo.dump

Ojo: estos archivos tienen datos personales (correos, nombres, teléfonos cifrados).
No los subas a GitHub ni los compartas.
"@ | Set-Content -Encoding utf8 -Path (Join-Path $dir 'LEEME.txt')

Write-Host ''
if ($ok) {
  Get-ChildItem $dir | ForEach-Object { '  {0,-18} {1,10:N0} KB' -f $_.Name, [math]::Ceiling($_.Length / 1KB) } | Write-Host
  Write-Host ''
  Write-Host 'Copia de seguridad terminada.' -ForegroundColor Green
} else {
  Write-Host 'La copia no se completó. Detalle:' -ForegroundColor Red
  $script:dumpErrors | Select-Object -First 8 | ForEach-Object { Write-Host "  $_" }
  Write-Host ''
  Write-Host 'Si dice "password authentication failed": la contraseña de la base no es correcta.'
  Write-Host 'Si dice "server version mismatch": instala un pg_dump más nuevo (winget install -e --id PostgreSQL.PostgreSQL.17).'
  Write-Host 'Si dice "could not translate host name" o "timeout": usa la cadena del Session pooler, no la Direct connection.'
  exit 1
}
