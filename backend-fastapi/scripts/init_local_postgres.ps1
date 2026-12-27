# Initializes local PostgreSQL 19 database 'hrms', loads all 78 domain tables + 2 outbox/inbox
# tables and reference seeds, and writes gitignored backend-fastapi/.env.
param(
    [string]$PostgresHost = "localhost",
    [int]$PostgresPort = 5432,
    [string]$SuperUser = "postgres",
    [string]$AppUser = "hrms_app",
    [string]$AppPassword = "hrms_local_dev_password",
    [string]$DatabaseName = "hrms",
    [switch]$WithDevSeed
)

$ErrorActionPreference = "Stop"

$psqlExe = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending |
    Select-Object -First 1 -ExpandProperty FullName

if (-not $psqlExe) {
    throw "psql.exe not found under C:\Program Files\PostgreSQL\*\bin\psql.exe"
}

Write-Host "Using psql: $psqlExe"
$sec = Read-Host -AsSecureString "Enter password for PostgreSQL superuser '$SuperUser'"
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
    $env:PGPASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

Write-Host "Creating role '$AppUser' and database '$DatabaseName' if missing..."
& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d postgres -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$AppUser') THEN EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', '$AppUser', '$AppPassword'); END IF; END `$`$;"
$dbExists = & $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DatabaseName';"
if ("$dbExists".Trim() -ne "1") {
    & $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $DatabaseName OWNER $AppUser ENCODING 'UTF8';"
}

# Superuser creates pgcrypto extension / conditional PostGIS and grants schema privileges
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$backendRoot = Split-Path -Parent $scriptDir
$schemaPath = Join-Path $backendRoot "sql\001_hrms_schema.sql"
$seedPath = Join-Path $backendRoot "sql\002_seed_reference_data.sql"

Write-Host "Applying schema ($schemaPath)..."
& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -v ON_ERROR_STOP=1 -f $schemaPath

Write-Host "Applying reference seeds ($seedPath)..."
& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -v ON_ERROR_STOP=1 -f $seedPath

Write-Host "Granting table and sequence privileges to '$AppUser'..."
& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -v ON_ERROR_STOP=1 -c "GRANT USAGE, CREATE ON SCHEMA public TO $AppUser; GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO $AppUser; GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO $AppUser;"

# Generate local .env if missing
$envFile = Join-Path $backendRoot ".env"
if (-not (Test-Path $envFile)) {
    $bytes = New-Object byte[] 32
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $encKey = [Convert]::ToBase64String($bytes)

@"
APP_ENV=development
PORT=8000

DATABASE_URL=postgresql+asyncpg://${AppUser}:${AppPassword}@${PostgresHost}:${PostgresPort}/${DatabaseName}
DATABASE_SYNC_URL=postgresql+psycopg://${AppUser}:${AppPassword}@${PostgresHost}:${PostgresPort}/${DatabaseName}

HRMS_FIELD_ENCRYPTION_KEY=${encKey}

ENTRA_TENANT_ID=
ENTRA_CLIENT_ID=
ENTRA_AUDIENCE=
SHARED_CORE_BASE_URL=
SERVICE_BUS_CONNECTION_STRING=
AZURE_OPENAI_ENDPOINT=
AZURE_OPENAI_DEPLOYMENT=
"@ | Set-Content -Path $envFile -Encoding UTF8
}

# Stamp baseline Alembic revision and run forward migrations using table-owner role if venv exists
$alembicExe = Join-Path $backendRoot ".venv\Scripts\alembic.exe"
$alembicIni = Join-Path $backendRoot "alembic.ini"
if (Test-Path $alembicExe) {
    Push-Location $backendRoot
    $prevSyncUrl = $env:DATABASE_SYNC_URL
    $escapedPass = [uri]::EscapeDataString($env:PGPASSWORD)
    $env:DATABASE_SYNC_URL = "postgresql+psycopg://${SuperUser}:${escapedPass}@${PostgresHost}:${PostgresPort}/${DatabaseName}"
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $hasAlembic = (& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -tAc "SELECT COALESCE(to_regclass('public.alembic_version')::text, '');").Trim()
        $currentRev = ""
        if ($hasAlembic) {
            $currentRev = (& $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -tAc "SELECT COALESCE(max(version_num), '') FROM public.alembic_version;").Trim()
        }
        if (-not $currentRev) {
            Write-Host "Stamping baseline Alembic revision 0001_initial_hrms_schema..."
            & $alembicExe -c $alembicIni stamp 0001_initial_hrms_schema 2>&1 | Write-Host
            if ($LASTEXITCODE -ne 0) { throw "alembic stamp failed with exit code $LASTEXITCODE" }
        }
        Write-Host "Running Alembic upgrade head..."
        & $alembicExe -c $alembicIni upgrade head 2>&1 | Write-Host
        if ($LASTEXITCODE -ne 0) { throw "alembic upgrade failed with exit code $LASTEXITCODE" }
    } finally {
        $ErrorActionPreference = $prevPref
        $env:DATABASE_SYNC_URL = $prevSyncUrl
        Pop-Location
    }
    & $psqlExe -h $PostgresHost -p $PostgresPort -U $SuperUser -d $DatabaseName -v ON_ERROR_STOP=1 -c "GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO $AppUser;"
}

# Switch to app user credentials for optional dev seed & connection check
$env:PGPASSWORD = $AppPassword
if ($WithDevSeed) {
    foreach ($seedFile in @("003_dev_seed_r1.sql", "004_dev_seed_mock_offices.sql")) {
        $devSeedPath = Join-Path $backendRoot "sql\$seedFile"
        Write-Host "Applying optional dev seed ($devSeedPath)..."
        & $psqlExe -h $PostgresHost -p $PostgresPort -U $AppUser -d $DatabaseName -v ON_ERROR_STOP=1 -f $devSeedPath
        if ($LASTEXITCODE -ne 0) { throw "Dev seed $seedFile failed with exit code $LASTEXITCODE" }
    }
}
$tableCount = & $psqlExe -h $PostgresHost -p $PostgresPort -U $AppUser -d $DatabaseName -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';"
$env:PGPASSWORD = ""

Write-Host "Connected as '$AppUser' to '$DatabaseName'. Public base tables count: $("$tableCount".Trim())"
