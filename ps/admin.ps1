param()
$ErrorActionPreference = 'SilentlyContinue'
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
$out = [ordered]@{
  isAdmin = $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  user    = $id.Name
  elevated= $id.Owner -ne $null -and $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  os      = (Get-CimInstance Win32_OperatingSystem).Caption
  build   = [System.Environment]::OSVersion.Version.Build
  is64    = [Environment]::Is64BitOperatingSystem
  session = (Get-Process -Id $PID).SessionId
}
$out | ConvertTo-Json -Compress
