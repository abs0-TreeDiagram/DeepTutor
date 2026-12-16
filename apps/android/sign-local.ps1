# Local Windows builds only. DPAPI binds the password to the current Windows user.
[CmdletBinding()]
param([switch]$InitializeKey)
$ErrorActionPreference = "Stop"
$keyDirectory = Join-Path $PSScriptRoot ".local-signing"
$store = Join-Path $keyDirectory "lite.p12"
$secret = Join-Path $keyDirectory "password.dpapi"
$signer = Join-Path $env:ANDROID_HOME "build-tools\35.0.0\lib\apksigner.jar"
$align = Join-Path $env:ANDROID_HOME "build-tools\35.0.0\zipalign.exe"
$java = Join-Path $env:JAVA_HOME "bin\java.exe"
$keytool = Join-Path $env:JAVA_HOME "bin\keytool.exe"
$unsigned = Join-Path $PSScriptRoot "app\build\outputs\apk\release\app-release-unsigned.apk"
$release = Join-Path $PSScriptRoot "dist"
$version = (Select-String -LiteralPath (Join-Path $PSScriptRoot "app\build.gradle") -Pattern "versionName '([0-9.]+)'").Matches[0].Groups[1].Value
$apk = Join-Path $release "DeepTutor-Lite-$version.apk"
foreach ($required in @($java, $keytool, $unsigned, $align, $signer)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing file: $required" }
}
if ($InitializeKey) {
    if ((Test-Path -LiteralPath $store) -or (Test-Path -LiteralPath $secret)) {
        throw "A key or password already exists. Run without -InitializeKey to sign an update."
    }
    [IO.Directory]::CreateDirectory($keyDirectory) | Out-Null
    $bytes = [byte[]]::new(36)
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    $value = ConvertTo-SecureString -AsPlainText -Force -String ([Convert]::ToBase64String($bytes))
    $value | ConvertFrom-SecureString | Set-Content -LiteralPath $secret -Encoding ascii
}
if (-not (Test-Path -LiteralPath $secret)) {
    throw "Local signing key is unavailable. Restore your key or use -InitializeKey for a first install."
}
$secure = ConvertTo-SecureString (Get-Content -LiteralPath $secret -Raw).Trim()
$env:DT_ANDROID_LOCAL_SIGN_PASS = ([System.Net.NetworkCredential]::new("", $secure)).Password
try {
    if ($InitializeKey) {
        & $keytool -genkeypair -alias lite -keyalg RSA -keysize 3072 -validity 10950 -dname 'CN=DeepTutor Lite Local' -storetype PKCS12 -keystore $store -storepass:env DT_ANDROID_LOCAL_SIGN_PASS
        if ($LASTEXITCODE -ne 0) { throw "Key generation failed." }
    }
    [IO.Directory]::CreateDirectory($release) | Out-Null
    & $java -jar $signer sign --ks $store --ks-key-alias lite --ks-pass env:DT_ANDROID_LOCAL_SIGN_PASS --v4-signing-enabled false --out $apk $unsigned
    if ($LASTEXITCODE -ne 0) { throw "Signing failed." }
} finally {
    Remove-Item -LiteralPath Env:DT_ANDROID_LOCAL_SIGN_PASS
}
& $java -jar $signer verify --verbose --print-certs $apk
if ($LASTEXITCODE -ne 0) { throw "Signature verification failed." }
& $align -c -P 16 4 $apk
if ($LASTEXITCODE -ne 0) { throw "Alignment verification failed." }
$hash = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $([IO.Path]::GetFileName($apk))" | Set-Content -LiteralPath "$apk.sha256" -Encoding ascii
Get-Item -LiteralPath $apk | Select-Object FullName,Length
Write-Output "SHA256  $hash"
