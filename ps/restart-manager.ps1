param([Parameter(Mandatory=$true)][string]$Target)
$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class PoofRM
{
    [StructLayout(LayoutKind.Sequential)]
    struct RM_UNIQUE_PROCESS { public int dwProcessId; public FILETIME ProcessStartTime; }

    const int RmRebootReasonNone = 0;
    const int CCH_RM_MAX_APP_NAME = 255;
    const int CCH_RM_MAX_SVC_NAME = 63;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_APP_NAME + 1)] public string strAppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = CCH_RM_MAX_SVC_NAME + 1)] public string strServiceShortName;
        public int ApplicationType;
        public uint AppStatus;
        public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }

    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint pSessionHandle, int dwSessionFlags, string strSessionKey);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint pSessionHandle);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint pSessionHandle, uint nFiles, string[] rgsFilenames,
        uint nApplications, RM_UNIQUE_PROCESS[] rgApplications, uint nServices, string[] rgsServiceNames);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint dwSessionHandle, out uint pnProcInfoNeeded, ref uint pnProcInfo,
        [In, Out] RM_PROCESS_INFO[] rgAffectedApps, ref uint lpdwRebootReasons);

    public static List<string[]> GetLockers(string[] files)
    {
        List<string[]> result = new List<string[]>();
        uint handle;
        string key = Guid.NewGuid().ToString();
        if (RmStartSession(out handle, 0, key) != 0) return result;
        try
        {
            if (RmRegisterResources(handle, (uint)files.Length, files, 0, null, 0, null) != 0) return result;
            uint needed = 0, count = 0, reasons = RmRebootReasonNone;
            int res = RmGetList(handle, out needed, ref count, null, ref reasons);
            if (res == 234)
            {
                RM_PROCESS_INFO[] info = new RM_PROCESS_INFO[needed];
                count = needed;
                res = RmGetList(handle, out needed, ref count, info, ref reasons);
                if (res == 0)
                {
                    for (int i = 0; i < count; i++)
                    {
                        result.Add(new string[] {
                            info[i].Process.dwProcessId.ToString(),
                            info[i].strAppName == null ? "" : info[i].strAppName,
                            info[i].strServiceShortName == null ? "" : info[i].strServiceShortName,
                            info[i].ApplicationType.ToString(),
                            info[i].bRestartable ? "1" : "0"
                        });
                    }
                }
            }
        }
        finally { RmEndSession(handle); }
        return result;
    }
}
'@
Add-Type -TypeDefinition $src -Language CSharp | Out-Null

$files = @()
if (Test-Path -LiteralPath $Target -PathType Container) {
    $lp = if ($Target.StartsWith('\\?\')) { $Target } else { '\\?\' + (Resolve-Path -LiteralPath $Target).ProviderPath }
    try { $files = @([System.IO.Directory]::EnumerateFiles($lp) | Select-Object -First 400) } catch { $files = @() }
    try { $files += @([System.IO.Directory]::EnumerateDirectories($lp) | Select-Object -First 200) } catch { }
} elseif (Test-Path -LiteralPath $Target -PathType Leaf) {
    $files = @($Target)
}

if ($files.Count -eq 0) { '[]'; exit 0 }

$rows = [PoofRM]::GetLockers([string[]]$files)
$seen = @{}
$out = @()
foreach ($r in $rows) {
    $procId = [int]$r[0]
    if ($seen.ContainsKey($procId)) { continue }
    $seen[$procId] = $true
    $pname = ''; $ppath = ''
    try { $p = Get-Process -Id $procId -ErrorAction Stop; $pname = $p.ProcessName; $ppath = $p.Path } catch { }
    $out += [ordered]@{
        pid = $procId; name = $pname; path = $ppath
        app = $r[1]; service = $r[2]; type = $r[3]; restartable = ($r[4] -eq '1')
    }
}
if ($out.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($out) -Compress -Depth 4 }
