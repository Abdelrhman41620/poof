param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$Privileges
)
$ErrorActionPreference = 'SilentlyContinue'

$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class PoofPosix
{
    [StructLayout(LayoutKind.Sequential)]
    struct IO_STATUS_BLOCK
    {
        public IntPtr Status;
        public IntPtr Information;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct LUID { public uint LowPart; public int HighPart; }

    [StructLayout(LayoutKind.Sequential)]
    struct LUID_AND_ATTRIBUTES { public LUID Luid; public uint Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_PRIVILEGES { public uint PrivilegeCount; public LUID_AND_ATTRIBUTES Privileges; }

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LookupPrivilegeValue(string system, string name, out LUID luid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TOKEN_PRIVILEGES newState,
        uint bufferLength, IntPtr previousState, IntPtr returnLength);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("ntdll.dll")]
    static extern int NtSetInformationFile(IntPtr handle, out IO_STATUS_BLOCK iosb, IntPtr info,
        int length, int infoClass);

    const uint TOKEN_ADJUST_PRIVILEGES = 0x0020;
    const uint TOKEN_QUERY = 0x0008;
    const uint SE_PRIVILEGE_ENABLED = 0x0002;

    const uint GENERIC_READ = 0x80000000;
    const uint DELETE = 0x00010000;
    const uint FILE_READ_ATTRIBUTES = 0x0080;
    const uint SYNCHRONIZE = 0x00100000;
    const uint FILE_SHARE_ALL = 0x00000007;
    const uint OPEN_EXISTING = 3;
    const uint FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
    const uint FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;

    const int FileDispositionInformation = 13;
    const int FileDispositionInformationEx = 64;
    const uint FILE_DISPOSITION_FLAG_DELETE = 0x1;
    const uint FILE_DISPOSITION_FLAG_POSIX_SEMANTICS = 0x2;
    const uint FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE = 0x10;

    public static List<string> EnablePrivileges()
    {
        string[] wanted = { "SeTakeOwnershipPrivilege", "SeRestorePrivilege", "SeBackupPrivilege",
                            "SeDebugPrivilege", "SeSecurityPrivilege" };
        List<string> enabled = new List<string>();
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, out token))
            return enabled;
        foreach (string name in wanted)
        {
            LUID luid;
            if (!LookupPrivilegeValue(null, name, out luid)) continue;
            TOKEN_PRIVILEGES tp = new TOKEN_PRIVILEGES();
            tp.PrivilegeCount = 1;
            tp.Privileges = new LUID_AND_ATTRIBUTES();
            tp.Privileges.Luid = luid;
            tp.Privileges.Attributes = SE_PRIVILEGE_ENABLED;
            if (AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero))
                enabled.Add(name);
        }
        CloseHandle(token);
        return enabled;
    }

    // Deletes a file or an empty directory even while another process holds an open handle,
    // provided that handle was opened with FILE_SHARE_DELETE. This is the POSIX unlink behaviour:
    // the name goes now, the bytes go when the last handle closes.
    public static int PosixDelete(string path)
    {
        IntPtr h = CreateFileW(path, DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE, FILE_SHARE_ALL,
            IntPtr.Zero, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, IntPtr.Zero);
        if (h == (IntPtr)(-1)) return Marshal.GetLastWin32Error();

        int result = -1;
        try
        {
            IntPtr buffer = Marshal.AllocHGlobal(4);
            try
            {
                uint flags = FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS |
                             FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE;
                Marshal.WriteInt32(buffer, (int)flags);
                IO_STATUS_BLOCK iosb;
                result = NtSetInformationFile(h, out iosb, buffer, 4, FileDispositionInformationEx);
                if (result != 0)
                {
                    Marshal.WriteInt32(buffer, 1);
                    result = NtSetInformationFile(h, out iosb, buffer, 4, FileDispositionInformation);
                }
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
        finally { CloseHandle(h); }
        return result;
    }
}
'@

Add-Type -TypeDefinition $src -Language CSharp | Out-Null

$out = [ordered]@{
    path = $Path; ok = $false; privileges = @(); deleted = 0; failed = 0
    errors = @(); posixSupported = $true
}

if ($Privileges) {
    $out.privileges = @([PoofPosix]::EnablePrivileges())
}

function To-Long([string]$p) {
    if ($p.StartsWith('\\?\')) { return $p }
    if ($p.StartsWith('\\')) { return '\\?\UNC\' + $p.Substring(2) }
    return '\\?\' + $p
}

function Test-Node([string]$p) {
    try { [void][System.IO.File]::GetAttributes($p); return $true } catch { return $false }
}

$root = To-Long $Path
if (-not (Test-Node $root)) {
    $out.ok = $true
    $out | ConvertTo-Json -Compress -Depth 4
    exit 0
}

$files = New-Object System.Collections.ArrayList
$dirs = New-Object System.Collections.ArrayList
$stack = New-Object System.Collections.Stack
$stack.Push($root)
while ($stack.Count -gt 0) {
    $cur = $stack.Pop()
    $attr = [System.IO.FileAttributes]::Normal
    try { $attr = [System.IO.File]::GetAttributes($cur) } catch { continue }
    $isDir = ($attr -band [System.IO.FileAttributes]::Directory) -ne 0
    $isLink = ($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
    if ($isDir -and -not $isLink) {
        [void]$dirs.Add($cur)
        try { foreach ($c in [System.IO.Directory]::EnumerateFileSystemEntries($cur)) { $stack.Push($c) } } catch { }
    } else {
        [void]$files.Add($cur)
    }
}

foreach ($f in $files) {
    $rc = [PoofPosix]::PosixDelete($f)
    if ($rc -eq 0) { $out.deleted++ }
    else {
        if ($rc -eq -1073741822 -or $rc -eq 0xC0000003) { $out.posixSupported = $false }
        $out.failed++
        if ($out.errors.Count -lt 12) { $out.errors += [ordered]@{ path = $f; ntstatus = ('0x{0:X8}' -f $rc) } }
    }
}

$sorted = @($dirs | Sort-Object -Property Length -Descending)
foreach ($d in $sorted) {
    $rc = [PoofPosix]::PosixDelete($d)
    if ($rc -eq 0) { $out.deleted++ }
    else {
        $out.failed++
        if ($out.errors.Count -lt 12) { $out.errors += [ordered]@{ path = $d; ntstatus = ('0x{0:X8}' -f $rc) } }
    }
}

$out.ok = -not (Test-Node $root)
$out | ConvertTo-Json -Compress -Depth 4
