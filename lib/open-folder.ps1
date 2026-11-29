param([Parameter(Mandatory = $true)][string]$Folder)

# 打开资源管理器并把窗口激活到最前。由 dsh-gamelib 的 /gamelib/api/open 调用。
# 输出：ok / opened / missing，退出码 0=成功 2=目录不存在

$ErrorActionPreference = 'Stop'

Add-Type -Namespace Gam -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
public delegate bool EnumProc(IntPtr h, IntPtr p);
'@

$SW_RESTORE     = 9
$HWND_TOPMOST   = [IntPtr](-1)
$HWND_NOTOPMOST = [IntPtr](-2)
$SWP_NOSIZE     = 0x0001
$SWP_NOMOVE     = 0x0002
$SWP_SHOWWINDOW = 0x0040
$EXPLORER_CLASSES = @('CabinetWClass', 'ExploreWClass')

$target = [System.IO.Path]::GetFullPath($Folder).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $target -PathType Container)) {
  Write-Output "missing: $target"
  exit 2
}

Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $target + '"')
Start-Sleep -Milliseconds 180

$want = [System.IO.Path]::GetFileName($target)
$deadline = (Get-Date).AddSeconds(3.0)
$found = [IntPtr]::Zero

while ((Get-Date) -lt $deadline -and $found -eq [IntPtr]::Zero) {
  $hits = New-Object System.Collections.Generic.List[IntPtr]
  $cb = [Gam.Win+EnumProc]{
    param([IntPtr]$h, [IntPtr]$p)
    if (-not [Gam.Win]::IsWindowVisible($h)) { return $true }
    $cls = New-Object System.Text.StringBuilder 256
    [void][Gam.Win]::GetClassNameW($h, $cls, 256)
    if ($EXPLORER_CLASSES -contains $cls.ToString()) {
      $txt = New-Object System.Text.StringBuilder 512
      [void][Gam.Win]::GetWindowTextW($h, $txt, 512)
      $title = $txt.ToString()
      if ($title -eq $want -or $title.StartsWith($want + ' ')) { $hits.Add($h) | Out-Null }
    }
    return $true
  }
  [void][Gam.Win]::EnumWindows($cb, [IntPtr]::Zero)
  if ($hits.Count -gt 0) { $found = $hits[$hits.Count - 1] }
  if ($found -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 120 }
}

if ($found -eq [IntPtr]::Zero) {
  Write-Output "opened: $target (no window matched)"
  exit 0
}

[void][Gam.Win]::ShowWindow($found, $SW_RESTORE)
if (-not [Gam.Win]::SetForegroundWindow($found)) {
  # 系统不让抢前台时，短暂置顶再取消，只为把它抬上来，不留永久 TOPMOST
  [void][Gam.Win]::SetWindowPos($found, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOSIZE -bor $SWP_NOMOVE -bor $SWP_SHOWWINDOW)
  [void][Gam.Win]::SetWindowPos($found, $HWND_NOTOPMOST, 0, 0, 0, 0, $SWP_NOSIZE -bor $SWP_NOMOVE -bor $SWP_SHOWWINDOW)
  [void][Gam.Win]::SetForegroundWindow($found)
}
Write-Output "ok: $target"
exit 0
