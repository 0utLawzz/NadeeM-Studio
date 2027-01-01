# Windows-local environment recovery using DPAPI CurrentUser (no plaintext backup).
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidateSet('Backup','Verify','Restore')][string]$Mode,
 [Parameter(Mandatory)][string]$Source,
 [string]$Output
)
$ErrorActionPreference='Stop'
if (-not [OperatingSystem]::IsWindows()) { throw 'This recovery tool must run under the original Windows user.' }
Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
$entropy=[System.Text.Encoding]::UTF8.GetBytes('NadeeM Studio environment recovery v1')
$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser
$src=(Resolve-Path -LiteralPath $Source).ProviderPath
if(-not [System.IO.File]::Exists($src)){throw 'Source file not found.'}
function WriteNew([string]$Target,[byte[]]$Bytes){
 if(-not $Target){throw 'An explicit new output file is required.'}
 $full=[System.IO.Path]::GetFullPath($Target)
 if($full -eq $src){throw 'Source and output must be different.'}
 if(-not [System.IO.Directory]::Exists([System.IO.Path]::GetDirectoryName($full))){throw 'Output parent folder must already exist.'}
 $f=[System.IO.File]::Open($full,[System.IO.FileMode]::CreateNew,[System.IO.FileAccess]::Write,[System.IO.FileShare]::None)
 try{$f.Write($Bytes,0,$Bytes.Length);$f.Flush()}finally{$f.Dispose()}
 return $full
}
function Digest([byte[]]$b){return [Convert]::ToBase64String([System.Security.Cryptography.SHA256]::HashData($b))}
if($Mode -eq 'Backup'){
 $plain=[System.IO.File]::ReadAllBytes($src)
 try{
  $enc=[System.Security.Cryptography.ProtectedData]::Protect($plain,$entropy,$scope)
  $check=[System.Security.Cryptography.ProtectedData]::Unprotect($enc,$entropy,$scope)
  try{if((Digest $plain) -ne (Digest $check)){throw 'Encrypted copy failed round-trip verification.'}}finally{[Array]::Clear($check,0,$check.Length)}
  $where=WriteNew $Output $enc
  Write-Output "Encrypted environment backup verified: $where"
 }finally{[Array]::Clear($plain,0,$plain.Length)}
}else{
 $enc=[System.IO.File]::ReadAllBytes($src)
 $plain=[System.Security.Cryptography.ProtectedData]::Unprotect($enc,$entropy,$scope)
 try{
  if($Mode -eq 'Verify'){Write-Output 'Encrypted environment backup is readable by the current Windows user.'}
  else{$where=WriteNew $Output $plain;Write-Output "Environment recovered to NEW file: $where"}
 }finally{[Array]::Clear($plain,0,$plain.Length)}
}
