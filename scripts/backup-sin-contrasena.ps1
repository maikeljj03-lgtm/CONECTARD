# Copia de seguridad de ConectaRD SIN la contraseña de la base de datos.
#
# Usa la sesión de la terminal de Supabase (supabase login + supabase link), que ya está hecha
# en esta PC. No necesita la contraseña de la base, ni Docker, ni pg_dump.
#
# Uso (en la terminal de VS Code, dentro de la carpeta del proyecto):
#   powershell -ExecutionPolicy Bypass -File scripts\backup-sin-contrasena.ps1
#
# Qué guarda, en Escritorio\CONECTARD\backups\AAAA-MM-DD_HHMM\:
#   1-estructura.sql   Tablas, vistas, funciones, triggers y permisos (supabase/setup-completo.sql del proyecto).
#   2-datos.sql        Todos los datos de la app (esquema public) y las cuentas (auth.users, auth.identities),
#                      como INSERT listos para restaurar.
#   LEEME.txt          Cómo restaurarla.
# Las fotos y documentos subidos viven en Storage (archivos), no en la base: este script no los descarga.

$ErrorActionPreference = 'Stop'
# La terminal de Supabase responde en UTF-8: sin esto PowerShell 5.1 estropea los acentos de los datos.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Invoke-RemoteQuery([string]$sql) {
  $tmp = [IO.Path]::GetTempFileName() + '.sql'
  $errFile = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($tmp, $sql, (New-Object Text.UTF8Encoding $false))
  # La terminal de Supabase escribe avisos («Target: project …») por la salida de errores aunque todo
  # vaya bien: no se tratan como error; solo cuenta el código de salida.
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & npx.cmd --yes supabase db query --remote --read-only --output-format json -f $tmp 2> $errFile
    $code = $LASTEXITCODE
    $errLines = @(Get-Content $errFile -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch 'Target: project' })
    if ($code -ne 0) {
      $message = (@($errLines) + @($out) | Where-Object { $_ }) -join [Environment]::NewLine
      throw "Código de salida ${code}: $message"
    }
    return (@($out) -join [Environment]::NewLine)
  } finally {
    $ErrorActionPreference = $prev
    Remove-Item $tmp, $errFile -ErrorAction SilentlyContinue
  }
}

# Saca de la respuesta (sea cual sea su forma JSON) los textos de la columna "sql".
function Get-SqlValues([string]$raw) {
  $found = New-Object System.Collections.Generic.List[string]
  function Walk($node) {
    if ($null -eq $node) { return }
    if ($node -is [string]) { if ($node -match '^(insert into|--)') { $found.Add($node) }; return }
    if ($node -is [System.Collections.IEnumerable]) { foreach ($n in $node) { Walk $n }; return }
    foreach ($p in $node.PSObject.Properties) { Walk $p.Value }
  }
  try { Walk ($raw | ConvertFrom-Json) } catch { }
  return $found
}

Write-Host 'Comprobando la sesión de Supabase…'
try {
  $tablesRaw = Invoke-RemoteQuery @"
select string_agg(table_schema || '.' || table_name, ',' order by table_schema = 'auth' desc, table_name) as list
from information_schema.tables
where table_type = 'BASE TABLE'
  and (table_schema = 'public' or (table_schema = 'auth' and table_name in ('users', 'identities')));
"@
} catch {
  Write-Host ''
  Write-Host 'No se pudo consultar la base con la sesión de Supabase.' -ForegroundColor Red
  Write-Host "$_"
  Write-Host ''
  Write-Host 'Si dice que no hay sesión o que el proyecto no está enlazado, haz esto y vuelve a ejecutar el script:' -ForegroundColor Yellow
  Write-Host '  npx.cmd supabase login'
  Write-Host '  npx.cmd supabase link --project-ref kzggjnvmcosqdwgrkrya'
  exit 1
}
$listMatch = [regex]::Match($tablesRaw, '(?:public|auth)\.[a-z0-9_]+(?:,(?:public|auth)\.[a-z0-9_]+)*')
if (-not $listMatch.Success) {
  Write-Host 'La respuesta de Supabase no trae la lista de tablas. Respuesta recibida:' -ForegroundColor Red
  Write-Host $tablesRaw
  exit 1
}
$tables = $listMatch.Value -split ','
Write-Host "Tablas encontradas: $($tables.Count)"

$dir = Join-Path ([Environment]::GetFolderPath('Desktop')) ('CONECTARD\backups\' + (Get-Date -Format 'yyyy-MM-dd_HHmm'))
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Copy-Item (Join-Path $root 'supabase\setup-completo.sql') (Join-Path $dir '1-estructura.sql')

$data = New-Object System.Text.StringBuilder
[void]$data.AppendLine('-- Datos de ConectaRD - copia del ' + (Get-Date -Format 'dd/MM/yyyy HH:mm'))
[void]$data.AppendLine('-- Restaurar: primero 1-estructura.sql y después este archivo (SQL Editor de Supabase, Run).')
[void]$data.AppendLine('-- Mientras se carga se desactivan los disparadores y las claves foráneas, y se reactivan al final.')
[void]$data.AppendLine('set session_replication_role = replica;')
[void]$data.AppendLine('')

# Plantilla de la consulta por tabla. {S} y {T} se cambian por el esquema y la tabla.
# (Comillas simples de PowerShell: aquí $ es un carácter normal, que format() de Postgres necesita.)
$template = @'
select format(
  '-- %1$s.%2$s (%3$s filas)' || chr(10) ||
  'insert into %1$I.%2$I (%4$s) overriding system value select %4$s from json_populate_recordset(null::%1$I.%2$I, %5$L) on conflict do nothing;',
  '{S}', '{T}', (select count(*) from {S}.{T}),
  (select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
     from information_schema.columns
     where table_schema = '{S}' and table_name = '{T}' and is_generated = 'NEVER'),
  coalesce((select json_agg(t)::text from {S}.{T} t), '[]')
) as sql;
'@

$failed = @()
$i = 0
foreach ($t in $tables) {
  $i++
  $parts = $t -split '\.', 2
  $schema = $parts[0]
  $name = $parts[1]
  Write-Host ('  [{0}/{1}] {2}…' -f $i, $tables.Count, $t) -NoNewline
  $sql = $template.Replace('{S}', $schema).Replace('{T}', $name)
  try {
    $raw = Invoke-RemoteQuery $sql
    $values = Get-SqlValues $raw
    if ($values.Count -eq 0) { throw "respuesta sin datos: $($raw.Substring(0, [Math]::Min(200, $raw.Length)))" }
    foreach ($v in $values) { [void]$data.AppendLine($v); [void]$data.AppendLine('') }
    Write-Host ' listo' -ForegroundColor Green
  } catch {
    Write-Host ' ERROR' -ForegroundColor Red
    $failed += ($t + ': ' + ("$_" -split "`n")[0])
  }
}

[void]$data.AppendLine('set session_replication_role = origin;')
[IO.File]::WriteAllText((Join-Path $dir '2-datos.sql'), $data.ToString(), (New-Object Text.UTF8Encoding $false))

$readme = @"
Copia de seguridad de ConectaRD - $(Get-Date -Format 'dd/MM/yyyy HH:mm')
Hecha con la sesión de la terminal de Supabase (sin contraseña de la base).

Archivos:
  1-estructura.sql  Tablas, vistas, funciones, triggers y permisos (supabase/setup-completo.sql del proyecto).
  2-datos.sql       Datos de la app (public) y cuentas de usuario (auth.users, auth.identities).

Restaurar en Supabase (SQL Editor, New query, Run):
  1. Pega 1-estructura.sql y dale a Run.
  2. Pega 2-datos.sql y dale a Run.

Los teléfonos de contacto van cifrados con la llave del proyecto: se leen si restauras en el
mismo proyecto de Supabase; en un proyecto nuevo quedan guardados pero no se pueden descifrar.

Ojo: estos archivos tienen datos personales (correos, nombres, teléfonos cifrados).
No los subas a GitHub ni los compartas.
"@
[IO.File]::WriteAllText((Join-Path $dir 'LEEME.txt'), $readme, (New-Object Text.UTF8Encoding $true))

Write-Host ''
Get-ChildItem $dir | ForEach-Object { Write-Host ('  {0,-18} {1,10:N0} KB' -f $_.Name, [math]::Ceiling($_.Length / 1KB)) }
Write-Host ''
if ($failed.Count) {
  Write-Host "La copia se guardó, pero $($failed.Count) tabla(s) no se pudieron leer:" -ForegroundColor Yellow
  $failed | ForEach-Object { Write-Host "  $_" }
  exit 1
}
Write-Host "Copia de seguridad terminada en $dir" -ForegroundColor Green
