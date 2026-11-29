<#
.SYNOPSIS
把 game-names.csv 里手填的真名/类型套到 index.csv，再重建网页。

.DESCRIPTION
只覆盖 DisplayName 与 Genre，不重新扫描磁盘，几秒完成。
Key 列支持目录名，也支持 RJ 号（写 RJ01129998 就能命中 RJ01129998 那条）。
Name 列留空 = 不改真名；Genre 列留空 = 不改类型。

.EXAMPLE
.\apply-labels.ps1
#>
param([string]$Dir = $PSScriptRoot)

$ErrorActionPreference = 'Stop'
$indexCsv  = Join-Path $Dir 'index.csv'
$labelCsv  = Join-Path $Dir 'game-names.csv'
$htmlScript = Join-Path $Dir 'build-library-html.ps1'

if (-not (Test-Path -LiteralPath $labelCsv)) { Write-Host "没有 $labelCsv，先建一个" -ForegroundColor Yellow; exit 1 }
if (-not (Test-Path -LiteralPath $indexCsv)) { Write-Host "没有 $indexCsv，先跑 build-index.ps1" -ForegroundColor Yellow; exit 1 }

$labels = @(Import-Csv -LiteralPath $labelCsv -Encoding UTF8)
$rows   = @(Import-Csv -LiteralPath $indexCsv -Encoding UTF8)

$map = @{}
foreach ($l in $labels) {
    $key = "$($l.Key)".Trim()
    if (-not $key) { continue }
    $map[$key] = $l
    $m = [regex]::Match($key, '^(?i)(RJ\d+|VJ\d+)')
    if ($m.Success) { $map[$m.Groups[1].Value.ToUpper()] = $l }
}

$renamed = 0; $aliased = 0; $genred = 0; $missing = New-Object System.Collections.Generic.List[string]
foreach ($r in $rows) {
    $l = $map["$($r.Game)".Trim()]
    if (-not $l) {
        $m = [regex]::Match("$($r.Game)".Trim(), '^(?i)(RJ\d+|VJ\d+)')
        if ($m.Success) { $l = $map[$m.Groups[1].Value.ToUpper()] }
    }
    if ($l) {
        if ("$($l.Name)".Trim())  { $r.DisplayName = "$($l.Name)".Trim(); $renamed++ }
        if ("$($l.Alias)".Trim()) { $r.Alias = "$($l.Alias)".Trim(); $aliased++ }
        if ("$($l.Genre)".Trim()) { $r.Genre = "$($l.Genre)".Trim(); $genred++ }
    }
}

# 表里有、库里没有的 Key 提醒一下，避免拼错白填
foreach ($k in @($map.Keys)) {
    if (-not (@($rows | Where-Object { $_.Game -eq $k }).Count)) { $missing.Add($k) }
}

$rows | Export-Csv -LiteralPath $indexCsv -Encoding UTF8 -NoTypeInformation
& $htmlScript -Dir $Dir | Out-Null

Write-Host ("手工真名 {0} 条 · 手工别名 {1} 条 · 手工类型 {2} 条 · 索引共 {3} 条" -f $renamed, $aliased, $genred, $rows.Count) -ForegroundColor Green
if ($missing.Count -gt 0) {
    $uniq = @($missing | Where-Object { $_ -match '[\u4e00-\u9fff]' -or $_.Length -gt 6 } | Select-Object -Unique)
    if ($uniq.Count -gt 0) { Write-Host ("注意：这些 Key 在库里找不到对应游戏 → {0}" -f ($uniq -join '、')) -ForegroundColor Yellow }
}