<#
.SYNOPSIS
  建立/刷新游戏库索引，供 find-game.ps1 秒级检索，避免反复扫盘。
.DESCRIPTION
  只读扫描一次，产出 index.csv（机器用）+ game-catalog.md（人读目录）。
  引擎字段优先沿用 game-engine-map.csv，不重复推理。
.PARAMETER Roots
  游戏库根目录列表，默认 D:\h game\benti 与 E:\AThe-game（移动硬盘）。
  某个根不存在时（移动硬盘没插），该根的旧记录会原样保留，不会被清空。
.PARAMETER MaxDepth
  收集 exe / 特征文件的深度，默认 5（够用且快）
.EXAMPLE
  .\build-index.ps1
  .\build-index.ps1 -Roots 'D:\h game\benti','E:\AThe-game'
#>
param(
    # 数据目录：index.csv / icons / game-names.csv 都写在这里。
    # 默认是脚本所在目录（开发者直接在 kit 里跑时方便），
    # 插件调用时一律显式传 -Dir 指向用户数据目录，
    # 这样脚本能放进插件包，而不会往包目录里写运行时数据。
    [string]$Dir = '',
    # 游戏库根目录列表。留空时从 <Dir>\config.json 的 libraryRoots 读。
    [string[]]$Roots = @(),
    [int]$MaxDepth = 5
)

$ErrorActionPreference = 'Stop'
# 脚本目录：game-meta.ps1 这类规则文件跟着脚本走
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
# 数据目录：输出（index.csv / icons / catalog）落在这里
$here = if ($Dir) { $Dir } else { $scriptDir }
if (-not (Test-Path -LiteralPath $here)) { New-Item -ItemType Directory -Path $here -Force | Out-Null }

# Roots 没传就看 config.json
if ($Roots.Count -eq 0) {
    $cfgPath = Join-Path $here 'config.json'
    if (Test-Path -LiteralPath $cfgPath) {
        try {
            $cfg = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cfg.libraryRoots) { $Roots = @($cfg.libraryRoots) }
        } catch { }
    }
}
if ($Roots.Count -eq 0) {
    Write-Host '没有可扫描的游戏库目录：请传 -Roots，或在 <数据目录>\config.json 里写 libraryRoots。' -ForegroundColor Yellow
    exit 3
}
$indexCsv = Join-Path $here 'index.csv'
$catalogMd = Join-Path $here 'game-catalog.md'

# 游戏图标：从主 exe 抠 32x32 存成 png，供 library.html 直接引用
$iconDir = Join-Path $here 'icons'
if (-not (Test-Path -LiteralPath $iconDir)) { New-Item -ItemType Directory -Path $iconDir -Force | Out-Null }
$iconOk = $true
try { Add-Type -AssemblyName System.Drawing -ErrorAction Stop } catch { $iconOk = $false; Write-Host 'System.Drawing 不可用，本轮跳过图标提取' -ForegroundColor Yellow }

# ---------- 1. 载入已有引擎地图（避免重复推理） ----------
$engineLookup = @{}
$mapPath = Join-Path $here 'game-engine-map.csv'
if (-not (Test-Path -LiteralPath $mapPath)) { $mapPath = Join-Path (Split-Path -Parent $here) 'game-engine-map.csv' }
if (Test-Path -LiteralPath $mapPath) {
    foreach ($r in (Import-Csv -LiteralPath $mapPath)) {
        $engineLookup[$r.Game] = $r.Engine
    }
    Write-Host ("引擎地图已载入: {0} 条" -f $engineLookup.Count) -ForegroundColor Cyan
}

# ---------- 2. 元数据规则（共享脚本） ----------
# 类型 / 别名 / 汉化 / MOD 的判定全部集中在 game-meta.ps1。
# dsh-gamelib 的增量重建也 dot-source 同一份，改规则只改那一个文件。
. (Join-Path $scriptDir 'game-meta.ps1')

# ---------- 3. 扫描 ----------
# 已知的非游戏目录（解包残留 / 存档 / 翻译），不参与检索
$notGame = @('META-INF','Monster','Save','Translations','BENTI','BepInEx','Managed','StreamingAssets','_Data','www','game','bin','data','lib')

# 旧索引：某个根整块缺失（移动硬盘没插）时拿它兜底，别让那批游戏凭空消失
$oldRows = @()
if (Test-Path -LiteralPath $indexCsv) {
    $oldRows = @(Import-Csv -LiteralPath $indexCsv -Encoding UTF8)
}

$dirs = @()
$carryRows = @()
$missingRoots = New-Object System.Collections.Generic.List[string]
foreach ($root in $Roots) {
    $rootPath = $root.TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $rootPath)) {
        $missingRoots.Add($rootPath)
        $kept = @($oldRows | Where-Object { $_.Path -and $_.Path.StartsWith($rootPath + '\') })
        $carryRows += $kept
        Write-Host ("跳过不存在的根 {0}（沿用旧记录 {1} 条）" -f $rootPath, $kept.Count) -ForegroundColor Yellow
        continue
    }
    $found = @(Get-ChildItem -LiteralPath $rootPath -Directory -Force -ErrorAction SilentlyContinue |
               Where-Object { $notGame -notcontains $_.Name })
    Write-Host ("扫描 {0} → {1} 个目录" -f $rootPath, $found.Count) -ForegroundColor Cyan
    $dirs += $found
}
Write-Host ("合计 {0} 个目录（深度 {1}）..." -f $dirs.Count, $MaxDepth) -ForegroundColor Cyan

$rows = New-Object System.Collections.Generic.List[object]
$i = 0
$sw = [System.Diagnostics.Stopwatch]::StartNew()

foreach ($d in $dirs) {
    $i++
    if ($i % 25 -eq 0) {
        Write-Progress -Activity '建立索引' -Status ("{0}/{1} {2}" -f $i, $dirs.Count, $d.Name) -PercentComplete (($i / $dirs.Count) * 100)
    }

    $files = @(Get-ChildItem -LiteralPath $d.FullName -Recurse -Depth $MaxDepth -File -Force -ErrorAction SilentlyContinue)

    # 汇总大小
    $sizeGB = 0
    try {
        $sizeGB = [math]::Round((($files | Measure-Object -Property Length -Sum).Sum) / 1GB, 2)
    } catch { $sizeGB = 0 }

    # 可执行文件：先剔掉卸载器/安装器/崩溃上报/工具链，再按大小降序
    $junkExe = '(?i)^(unins\d*|uninstall|setup|install|vcredist|dxsetup|dxwebsetup|UnityCrashHandler\d*|UnityPlayer|crashreport|crashpad|notification_helper|7z|WinRAR|ffmpeg|curl|node|python|dotnet)\.exe$|(?i)(unins|CrashHandler|vcredist|dxsetup|vc_redist|ReiPatcher|AutoTranslator|XUnity|MelonLoader|Doorstop|BepInEx)'
    $allExes = @($files | Where-Object { $_.Extension -eq '.exe' })
    $exes = @($allExes | Where-Object { $_.Name -notmatch $junkExe } | Sort-Object Length -Descending)
    if ($exes.Count -eq 0) { $exes = @($allExes | Sort-Object Length -Descending) }
    $exeNames = ($exes | Select-Object -First 4 | ForEach-Object { $_.Name }) -join ';'
    $mainExe = if ($exes.Count -gt 0) { $exes[0].Name } else { '' }

    # 纯网页游戏识别：整个目录一个 exe 都没有，但存在 >10MB 的 .html 入口
    #（例：dol\Degrees of Lewdity.html 36,227,517 B + img\ 上万张图）
    $webEntry = $files |
        Where-Object { $_.Extension -eq '.html' -and $_.Length -gt 10MB } |
        Sort-Object Length -Descending |
        Select-Object -First 1
    $isWebGame = ($allExes.Count -eq 0 -and $null -ne $webEntry)
    if ($isWebGame) { $mainExe = $webEntry.Name }

    # 非游戏目录标记：一个 exe 都没有、文件也没几个
    if ($exes.Count -eq 0 -and $files.Count -lt 30) { $isGame = $false } else { $isGame = $true }
    if (-not $isGame) { continue }

    # 是否已有 BepInEx / 汉化 / 存档等标记
    $rels = @($files | ForEach-Object { $_.FullName.Substring($d.FullName.Length).TrimStart('\','/') })
    $modded = Get-GameModded -RelativePaths $rels
    $hasTrans = Test-GameTranslated -Name $d.Name -RelativePaths $rels

    $engine = if ($engineLookup.ContainsKey($d.Name)) { $engineLookup[$d.Name] } else { 'unknown' }
    # 实测优先：无 exe + 大 html 入口 ⇒ 网页游戏，覆盖 map 里的 unknown
    if ($isWebGame) { $engine = 'HTML/Web' }

    # ---- 展示用元数据：库根序号 / 类型 / 真实名字 / 图标 ----
    # 这一条属于第几个库根（1 = 路径一，2 = 路径二…）
    $rootIndex = 0
    for ($ri = 0; $ri -lt $Roots.Count; $ri++) {
        if ($d.Parent.FullName.TrimEnd('\', '/') -eq $Roots[$ri].TrimEnd('\', '/')) { $rootIndex = $ri + 1; break }
    }

    # 类型：规则集中在 game-meta.ps1 的 Get-GameGenre（支持 3D,VR 这种多值）
    $genre = Get-GameGenre -Name $d.Name -Engine $engine -MainExe $mainExe -IsWebGame $isWebGame

    # 真实名字：ProductName → FileDescription →（目录名没信息量时）exe 文件名 → 清洗目录名
    $displayName = ''
    $mainExeInfo = if ($exes.Count -gt 0) { $exes[0] } else { $null }
    # 引擎/工具写进版本信息的占位串，一律不当作游戏名
    $engineJunk = '(?i)^(created with|made with|built with|a gamemaker game|gamemaker|unity\b|unity[a-z]*$|unreal\b|unreal[a-z]*$|godot\b|rpg maker|rpg developer bakin|bakin|renpy|ren''py|wolf rpg|nw\.?js|electron|game$|application|product|default|mono|baselib|my game|untitled|test|player|[\uAC00-\uD7AF\u3130-\u318F])'
    # 乱码指纹：inject.exe 这类注入器的版本信息是 GBK 字节被硬解出来的，
    # 结果满是韩文字母、私用区、CJK 兼容区/扩展 A 的生僻字。正常游戏名不会长这样。
    $mojibake = '[\uAC00-\uD7AF\u3130-\u318F\uE000-\uF8FF\u3200-\u33FF\u3400-\u4DBF]'
    if ($mainExeInfo) {
        try {
            $pn = "$($mainExeInfo.VersionInfo.ProductName)".Trim()
            if ($pn -and $pn -notmatch $engineJunk -and $pn -notmatch $mojibake) { $displayName = $pn }
        } catch { }
        if (-not $displayName) {
            try {
                $fd = "$($mainExeInfo.VersionInfo.FileDescription)".Trim()
                # 水印/工具串：短得像随手填的、带引擎名、带「分享」、带网址，都不是游戏名
                $fdBad = (-not $fd) -or ($fd -match $mojibake) -or
                         ($fd -match $engineJunk) -or
                         ($fd -match '(?i)(crash handler|crash report|gamemaker|rpg editor|wolf rpg|pixel game maker|mv player|(^|\.)player$|汉化工具|一键汉化|汉化包|thief|bakin|renpy|分享|汉化组|搬运|整理|赞助|资源|www\.|https?:)') -or
                         ($fd.Length -lt 3) -or
                         ($fd.Length -lt 6 -and $d.Name.Length -gt 10)
                if (-not $fdBad) { $displayName = $fd }
            } catch { }
        }
    }
    # 目录名本身没信息量（RJ 号 / 纯编号）时，才退一步拿主 exe 的文件名当名字
    if (-not $displayName -and $mainExeInfo -and ($d.Name -match '^(?i)(RJ\d+|VJ\d+|\d{3,}|[a-z]{1,3}\d{2,})\b')) {
        $stem = [System.IO.Path]::GetFileNameWithoutExtension($mainExeInfo.Name)
        if ($stem -and $stem -notmatch '(?i)^(game|app|application|main|start|launcher|play|player|inject|nw|electron|baselib|unityplayer|unitycrashhandler\d*)$') { $displayName = $stem }
    }
    if (-not $displayName) {
        $displayName = $d.Name -replace '^\s*[\[【][^\]】]{1,12}[\]】]\s*', ''
        $displayName = $displayName -replace '(?i)\s*(DL|STEAM|Steam)?\s*官方(中文|繁体中文)?\s*[【\[][^】\]]*[】\]]\s*$', ''
        $displayName = $displayName -replace '(?i)\s*(汉化版|汉化|官方中文|中文版|简体中文|繁体中文|日文原版|生肉)\s*$', ''
        # 结尾的版本号 + 语言标记（「ReturnAtis 0.51Ver Chs」→「ReturnAtis」）
        $displayName = $displayName -replace '(?i)\s+[vV]?\d+(\.\d+)+\s*([vV]er(?:sion)?)?\s*(Chs|CHS|chs|中文版?)?\s*$', ''
        $displayName = ($displayName -replace '\s{2,}', ' ').Trim()
    }

    # 类型补算：目录名里没写的，真名里有时会带（比如清洗掉引擎名之后的标题）
    if (-not $genre -and $displayName) {
        foreach ($k in 'SLG', 'RPG', 'ACT', 'ADV', 'AVG', 'SIM', 'PZL', 'STG', 'TAB', 'VR') {
            if ($displayName -match ('(?i)(^|[^A-Za-z])' + $k + '([^A-Za-z]|$)')) { $genre = $k; break }
        }
    }

    # 别名：同一个游戏的另一种语言写法（日文目录名 ↔ 英文程序名）。页面把它放灰字里，两种语言都能搜到。
    $alias = ''
    $aliasCands = New-Object System.Collections.Generic.List[string]
    if ($mainExeInfo) { $aliasCands.Add([System.IO.Path]::GetFileNameWithoutExtension($mainExeInfo.Name)) }
    if ($pn) { $aliasCands.Add($pn) }
    if ($fd) { $aliasCands.Add($fd) }
    foreach ($c in $aliasCands) {
        $c = "$c".Trim()
        if (-not $c) { continue }
        if ($c -eq $displayName -or $c -eq $d.Name) { continue }
        if ($c -match $mojibake) { continue }
        if ($c -match $engineJunk) { continue }
        if ($c -match '(?i)(crash handler|crash report|gamemaker|rpg editor|wolf rpg|pixel game maker|mv player|shipping$|win64|win32|_data|分享|汉化组|搬运|整理|赞助)') { continue }
        if ($c -match '(?i)^(game|app|application|main|start|launcher|play|player|inject|nw|electron|baselib|unityplayer|unitycrashhandler\d*|unins\d*|setup|install|vcredist|dxsetup)$') { continue }
        # 只差空格/下划线/连字符 = 同一个名字的另一种写法，不必当别名重复显示
        if (($c -replace '[\s_\-\.]','') -eq ($displayName -replace '[\s_\-\.]','')) { continue }
        if ($c -match '(?i)^(startup|launcher\d*|game\d*|new ?project.*|untitled.*|template.*)$') { continue }
        if ($c.Length -lt 4) { continue }
        $alias = $c
        break
    }

    # 图标：从主 exe 抠出来存成 png（已存在就复用，不重复写盘）
    $iconFile = ''
    if ($iconOk -and $mainExeInfo) {
        try {
            $md5 = [System.Security.Cryptography.MD5]::Create()
            $hash = [BitConverter]::ToString($md5.ComputeHash([Text.Encoding]::UTF8.GetBytes($d.Name))).Replace('-', '').ToLower()
            $md5.Dispose()
            $iconFile = $hash.Substring(0, 10) + '.png'
            $iconPath = Join-Path $iconDir $iconFile
            $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($mainExeInfo.FullName)
            if ($ico) {
                if (-not (Test-Path -LiteralPath $iconPath)) {
                    $bmp = $ico.ToBitmap()
                    try { $bmp.Save($iconPath, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $bmp.Dispose() }
                }
                $ico.Dispose()
            } else {
                $iconFile = ''
            }
        } catch {
            $iconFile = ''
        }
    }

    $rows.Add([pscustomobject]@{
        Game     = $d.Name
        Engine   = $engine
        SizeGB   = $sizeGB
        MainExe  = $mainExe
        Exes     = $exeNames
        Aliases  = (Get-GameAliases -Name $d.Name)
        Modded   = $modded
        HasTrans = $hasTrans
        Path     = $d.FullName
        Drive    = ([System.IO.Path]::GetPathRoot($d.FullName)).TrimEnd('\', '/')
        RootIndex = $rootIndex
        Genre    = $genre
        DisplayName = $displayName
        Alias = $alias
        Icon     = $iconFile
        IndexedAt = (Get-Date).ToString('yyyy-MM-dd')
    })
}
# 缺失根的旧记录补回来（这几条本轮没有扫描到，但仍是库的一部分）
foreach ($r in $carryRows) {
    # 旧索引可能还没有 Drive 列，补一个，别让移动硬盘那批丢掉标签
    if (-not $r.PSObject.Properties['Drive'] -or -not $r.Drive) {
        $dv = ''
        try { $dv = ([System.IO.Path]::GetPathRoot("$($r.Path)")).TrimEnd('\', '/') } catch { $dv = '' }
        $r | Add-Member -NotePropertyName Drive -NotePropertyValue $dv -Force
    }
    # 旧索引可能还没有这几列，补空值，页面按空处理
    foreach ($col in 'RootIndex', 'Genre', 'DisplayName', 'Alias', 'Icon') {
        if (-not $r.PSObject.Properties[$col]) { $r | Add-Member -NotePropertyName $col -NotePropertyValue '' -Force }
    }
    $rows.Add($r)
}


# 手填真名/类型覆盖（game-names.csv）：放在这里，重建一次也不会把手写的名字冲掉
$labelCsv = Join-Path $here 'game-names.csv'
if (Test-Path -LiteralPath $labelCsv) {
    $labels = @(Import-Csv -LiteralPath $labelCsv -Encoding UTF8)
    $labelMap = @{}
    foreach ($l in $labels) {
        $key = "$($l.Key)".Trim()
        if (-not $key) { continue }
        $labelMap[$key] = $l
        $m = [regex]::Match($key, '^(?i)(RJ\d+|VJ\d+)')
        if ($m.Success) { $labelMap[$m.Groups[1].Value.ToUpper()] = $l }
    }
    $applied = 0
    foreach ($r in $rows) {
        $l = $labelMap["$($r.Game)".Trim()]
        if (-not $l) {
            $m = [regex]::Match("$($r.Game)".Trim(), '^(?i)(RJ\d+|VJ\d+)')
            if ($m.Success) { $l = $labelMap[$m.Groups[1].Value.ToUpper()] }
        }
        if ($l) {
            if ("$($l.Name)".Trim()) { $r.DisplayName = "$($l.Name)".Trim() }
            if ("$($l.Alias)".Trim()) { $r.Alias = "$($l.Alias)".Trim() }
            if ("$($l.Genre)".Trim()) { $r.Genre = "$($l.Genre)".Trim() }
            $applied++
        }
    }
    if ($applied -gt 0) { Write-Host ("套用 game-names.csv 手工名 {0} 条" -f $applied) -ForegroundColor Green }
}
Write-Progress -Activity '建立索引' -Completed
$sw.Stop()

# ---------- 4. 写 CSV ----------
$rows | Sort-Object Game, Path | Export-Csv -LiteralPath $indexCsv -Encoding UTF8 -NoTypeInformation
Write-Host ("`n索引已写入: {0}  ({1} 条, 耗时 {2:N1}s)" -f $indexCsv, $rows.Count, $sw.Elapsed.TotalSeconds) -ForegroundColor Green

# ---------- 5. 生成人读目录 ----------
$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine('# 游戏库目录')
[void]$sb.AppendLine('')
[void]$sb.AppendLine(('> 自动生成于 {0}，共 {1} 个游戏 / {2} GB' -f (Get-Date).ToString('yyyy-MM-dd HH:mm'), $rows.Count, [math]::Round((($rows | Measure-Object -Property SizeGB -Sum).Sum), 1)))
if ($missingRoots.Count -gt 0) {
    [void]$sb.AppendLine(('> ⚠ 本次未挂载：{0}（这些库沿用上次记录）' -f ($missingRoots -join '、')))
}
[void]$sb.AppendLine('> 重建：`build-index.ps1`　检索：`find-game.ps1 -Query 关键词`')
[void]$sb.AppendLine('')

$order = @(
    'Unity (Mono)','Unity (IL2CPP)','Unreal','Godot','RPG Maker MV/MZ','RPG Maker XP/VX','RPG Maker (generic)',
    'RPG Developer Bakin','KiriKiri','RenPy','GameMaker','SofthouseSeal / ISM','HSP3','Custom .tad packer',
    'HTML/Web','Flash','Unity (packed exe)','Wolf RPG','NScripter','Artemis','Construct','Live2D','unknown'
)

foreach ($eng in $order) {
    $grp = @($rows | Where-Object { $_.Engine -eq $eng })
    if ($grp.Count -eq 0) { continue }
    [void]$sb.AppendLine(('## {0}（{1} 个 / {2} GB）' -f $eng, $grp.Count, [math]::Round((($grp | Measure-Object -Property SizeGB -Sum).Sum), 1)))
    [void]$sb.AppendLine('')
    foreach ($g in ($grp | Sort-Object Game)) {
        $note = @()
        if ($g.Modded)   { $note += $g.Modded }
        if ($g.HasTrans) { $note += '有汉化' }
        $suffix = if ($note.Count) { ' `' + ($note -join '/') + '`' } else { '' }
        [void]$sb.AppendLine(('- **{0}** — {1} GB{2}' -f $g.Game, $g.SizeGB, $suffix))
    }
    [void]$sb.AppendLine('')
}
# 兜底：order 里没列到的引擎
$leftover = @($rows | Where-Object { $order -notcontains $_.Engine })
if ($leftover.Count -gt 0) {
    [void]$sb.AppendLine('## 其他')
    [void]$sb.AppendLine('')
    foreach ($g in ($leftover | Sort-Object Engine, Game)) {
        [void]$sb.AppendLine(('- **{0}** — {1} GB — {2}' -f $g.Game, $g.SizeGB, $g.Engine))
    }
    [void]$sb.AppendLine('')
}

$utf8bom = New-Object System.Text.UTF8Encoding($true)
[System.IO.File]::WriteAllText($catalogMd, $sb.ToString(), $utf8bom)
Write-Host ("人读目录已写入: {0}" -f $catalogMd) -ForegroundColor Green

Write-Host "`n=== 引擎分布 ===" -ForegroundColor Cyan
$rows | Group-Object Engine | Sort-Object Count -Descending | ForEach-Object {
    $s = [math]::Round((($_.Group | Measure-Object -Property SizeGB -Sum).Sum), 1)
    Write-Host ("{0,-24} {1,4} 个  {2,7} GB" -f $_.Name, $_.Count, $s)
}