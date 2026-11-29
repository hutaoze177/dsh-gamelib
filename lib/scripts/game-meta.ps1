# game-meta.ps1 — 游戏条目的元数据判定规则（唯一实现）
#
# 为什么要有这个文件：
# 之前 build-index.ps1（全量扫盘）和 dsh-gamelib/lib/index.js 里内联的 psScript
# （增量重建）各自复制了一份判定逻辑，改规则必须改两处，漏一处就会出现
# 「全量重建后 genre 对了、增量重建后又变回旧的」这种鬼打墙。
# 现在两份都 dot-source 这个文件，规则只在这里写一次。
#
# 用法（两边都一样）：
#   . "$PSScriptRoot\game-meta.ps1"
#   $genre = Get-GameGenre -Name $dirName -Engine $engine -MainExe $exe -IsWebGame $false
#
# 注意：本文件必须保存为 UTF-8 带 BOM，否则 Windows PowerShell 5.1 会按 GBK
# 解析中文正则，直接报「字符串缺少终止符」。

# ---------- 常量 ----------

# 明显不是游戏主程序的 exe
$script:JunkExePattern = '(?i)^(unins\d*|uninstall|setup|install|vcredist|dxsetup|dxwebsetup|UnityCrashHandler\d*|UnityPlayer|crashreport|crashpad|notification_helper|7z|WinRAR|ffmpeg|curl|node|python|dotnet)\.exe$|(?i)(unins|CrashHandler|vcredist|dxsetup|vc_redist|ReiPatcher|AutoTranslator|XUnity|MelonLoader|Doorstop|BepInEx)'

# 引擎/工具写进版本信息的占位串，一律不当作游戏名
$script:EngineJunkPattern = '(?i)^(created with|made with|built with|a gamemaker game|gamemaker|unity\b|unity[a-z]*$|unreal\b|unreal[a-z]*$|godot\b|rpg maker|rpg developer bakin|bakin|renpy|ren''py|wolf rpg|nw\.?js|electron|game$|application|product|default|mono|baselib|my game|untitled|test|player|[\uAC00-\uD7AF\u3130-\u318F])'

# 编码崩坏（韩文乱码区 / 私用区 / 带圈字符）
$script:MojibakePattern = '[\uAC00-\uD7AF\u3130-\u318F\uE000-\uF8FF\u3200-\u33FF\u3400-\u4DBF]'

# 别名里的噪声词：不具辨识度，留着只会让搜索乱命中
$script:NoiseAliasPattern = '^(汉化版|官方中文|官方繁体中文|官方中文版|中文版|完整版|正式版|最终版|DL版|DL官方中文|更新|简\+繁|简体|繁体|攻略|全动态|内层|PC版|破解版|生肉|无修|无码|汉化|中文|版)$'

# ---------- 小工具 ----------

# List 去重追加：PowerShell 的 List.Add 返回 void，用 [void] 吞掉索引回显
function Add-TagOnce {
    param(
        [System.Collections.Generic.List[string]]$List,
        [string]$Value
    )
    if ([string]::IsNullOrWhiteSpace($Value)) { return }
    if ($List.Contains($Value)) { return }
    [void]$List.Add($Value)
}

# ---------- 类型（genre） ----------

# 玩法类型的识别词。顺序即优先级：越靠前越具体。
$script:PlayGenreWords = @('SLG', 'RPG', 'ACT', 'ADV', 'AVG', 'SIM', 'PZL', 'STG', 'TAB')

# 维度类型的识别词：可以多个并存（3D + VR 是两件事，不是一件事）
$script:DimensionWords = @('3D', '2D', 'VR')

<#
.SYNOPSIS
    判定一个游戏条目的类型标签，返回逗号分隔的多值（如 "3D,VR" 或 "SLG"）。
.DESCRIPTION
    为什么返回多值：原来 `[3D-VR]xxx` 会被整串当成一个标签，页面上显示成
    「3D-VR」这么一个词，主人看着像一个词、点 VR 又筛不出来。3D 和 VR 本来
    就是两个独立维度，必须拆开。
.PARAMETER Name
    目录名（作者通常在这里标类型，如 `[3D-SLG]游戏名`）。
.PARAMETER Engine
    引擎名，仅作兜底线索（RenPy/Wolf/RPG Maker 基本都是 RPG）。
.PARAMETER MainExe
    主程序文件名，兜底线索。
.PARAMETER IsWebGame
    是否网页游戏（没有 exe、有大的 .html）。
#>
function Get-GameGenre {
    param(
        [string]$Name = '',
        [string]$Engine = '',
        [string]$MainExe = '',
        [bool]$IsWebGame = $false
    )

    $tags = New-Object System.Collections.Generic.List[string]

    # ---- 1. 方括号前缀：作者自己标的，最可信 ----
    if ($Name -match '^\s*[\[【]([^\]】]{1,24})[\]】]') {
        $head = "$($Matches[1])".Trim()

        # PC / RJ号 / VJ号 / 汉化 / 中文 / 生肉 这类前缀不是类型
        if ($head -match '(?i)^(PC|RJ\d+.*|VJ\d+.*|汉化.*|中文.*|新作|全动态|生肉|日文.*|无修|破解.*)$') {
            $head = ''
        }

        if ($head) {
            # 维度词按分隔符拆开：`3D-VR` → 3D + VR，`2D/SLG` → 2D + SLG
            foreach ($part in ($head -split '[-_/＋+]')) {
                $p = $part.Trim()
                if ($p -match '(?i)^(3D|2D|VR)$') {
                    Add-TagOnce $tags ($p.ToUpperInvariant())
                }
            }
            # 玩法词
            foreach ($k in $script:PlayGenreWords) {
                if ($head -match ('(?i)(^|[^A-Za-z])' + $k + '([^A-Za-z]|$)')) {
                    Add-TagOnce $tags $k
                    break
                }
            }
            # 粘连写法：`PCSLG` / `DLSFG` 这种把发行标记和类型糊在一起的，拆开
            foreach ($k in $script:PlayGenreWords) {
                if ($head -match ('(?i)(PC|DL|RS|RJ)' + $k + '$')) {
                    Add-TagOnce $tags $k
                    break
                }
            }
            # 短前缀整体当一个标签（如 `[催眠]`），但已经拆出维度/玩法时不再重复加
            if ($tags.Count -eq 0 -and $head.Length -le 8) {
                Add-TagOnce $tags $head
            }
        }
    }

    # ---- 2. 整个目录名里的维度词（不限前缀）----
    #    很多游戏目录叫 `XXX VR 版`、`Project Exhibitionist 3D`
    foreach ($k in $script:DimensionWords) {
        if ($Name -match ('(?i)(^|[^A-Za-z0-9])' + $k + '([^A-Za-z0-9]|$)')) {
            Add-TagOnce $tags $k
        }
    }

    # ---- 3. 还没有玩法类型就在全名里找 ----
    $hasPlay = $false
    foreach ($t in $tags) {
        if ($script:PlayGenreWords -contains $t) { $hasPlay = $true; break }
    }
    if (-not $hasPlay) {
        foreach ($k in $script:PlayGenreWords) {
            if ($Name -match ('(?i)(^|[^A-Za-z])' + $k + '([^A-Za-z]|$)')) {
                Add-TagOnce $tags $k
                $hasPlay = $true
                break
            }
        }
    }

    # ---- 4. 主程序名兜底 ----
    if (-not $hasPlay -and $MainExe) {
        foreach ($k in $script:PlayGenreWords) {
            if ($MainExe -match ('(?i)(^|[^A-Za-z])' + $k + '([^A-Za-z]|$)')) {
                Add-TagOnce $tags $k
                $hasPlay = $true
                break
            }
        }
    }

    # ---- 5. 形态 / 引擎兜底 ----
    #    引擎能给出相当可靠的形态线索，比留空有用得多：
    #      Unreal        —— 2D 项目极罕见，一律按 3D
    #      GameMaker     —— 绝大多数是 2D
    #      RenPy/KiriKiri/Wolf —— 视觉小说，按 ADV
    #      RPG Maker     —— RPG
    #    Unity 不推：3D/2D 项目五五开，猜了反而误导。
    # 网页游戏有两条线索，任一条成立都算：
    #   - $IsWebGame：扫描时「没有 exe 且有大于 10MB 的 .html 入口」推出来的
    #   - $Engine 是 HTML/Web：来自引擎映射表
    # 这两条不完全重合（dol 的入口 html 够大，很多小体量文字游戏不够），
    # 只认前一条会漏掉一半网页游戏。
    if ($IsWebGame -or $Engine -match '(?i)html|web') { Add-TagOnce $tags '网页' }

    if (-not $hasPlay) {
        if ($Engine -match '(?i)ren.?py|kirikiri|wolf|hsp3') { Add-TagOnce $tags 'ADV'; $hasPlay = $true }
        elseif ($Engine -match '(?i)rpg maker|bakin') { Add-TagOnce $tags 'RPG'; $hasPlay = $true }
    }

    if ($Engine -match '(?i)unreal') { Add-TagOnce $tags '3D' }
    elseif ($Engine -match '(?i)game.?maker|flash') { Add-TagOnce $tags '2D' }

    # ---- 6. 统一顺序 ----
    #    同一组标签必须永远同一个顺序，否则 `3D,SLG` 和 `SLG,3D` 会变成两个
    #    不同的分组键 —— UI 上看着像两种类型，按类型统计也会被拆成两组。
    #    维度词（3D/2D/VR）在前，玩法词在后，其余按加进来的顺序兜底。
    $ordered = New-Object System.Collections.Generic.List[string]
    foreach ($d in $script:DimensionWords) {
        if ($tags.Contains($d)) { Add-TagOnce $ordered $d }
    }
    foreach ($p in $script:PlayGenreWords) {
        if ($tags.Contains($p)) { Add-TagOnce $ordered $p }
    }
    foreach ($t in $tags) { Add-TagOnce $ordered $t }

    return ($ordered -join ',')
}

# ---------- 别名 ----------

<#
.SYNOPSIS
    从目录名提取别名候选，分号分隔。
.PARAMETER Name
    游戏目录名。
#>
function Get-GameAliases {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name)) { return '' }

    $set = New-Object System.Collections.Generic.List[string]

    $add = {
        param($v)
        $v = ($v -replace '[\s\u3000]+', ' ').Trim()
        if ($v.Length -lt 2) { return }
        if ($v -match $script:NoiseAliasPattern) { return }
        if ($v -match '^[vV]?\d+(\.\d+)*[a-zA-Z]?$') { return }   # 纯版本号
        if ($v -match '^[\d\.\s\-_]+$') { return }                 # 纯数字/标点
        if (-not $set.Contains($v)) { [void]$set.Add($v) }
    }

    & $add $Name

    # 中文/日文/英文分段：按空格切
    foreach ($seg in ($Name -split '[\s\u3000]+')) {
        & $add ($seg -replace '[\[\]【】（）()]', '').Trim()
    }

    # 去掉括号内容后的主干
    $noBracket = $Name -replace '【[^】]*】', '' -replace '\[[^\]]*\]', '' -replace '（[^）]*）', '' -replace '\([^\)]*\)', ''
    & $add ($noBracket -replace '[\s\u3000]+', ' ').Trim()

    # 剥版本号 / 汉化版 / 官方中文 等尾部噪声
    $stripped = $noBracket -replace '(?i)\s*v?\d+(\.\d+)*[a-z]?\s*(ver|版|正式版|完整版|汉化版|官方中文版|中文版|官方繁体中文)?', ''
    $stripped = $stripped -replace '(汉化版|官方中文版|官方繁体中文|中文版|完整版|正式版|最终版|DL版|更新)', ''
    & $add ($stripped -replace '[\s\u3000]+', ' ').Trim()

    # 括号内的内容本身也可能是关键名（如 [ぶちこめハイキック]）
    foreach ($m in [regex]::Matches($Name, '【([^】]+)】|\[([^\]]+)\]|（([^）]+)）|\(([^\)]+)\)')) {
        foreach ($g in $m.Groups) {
            if ($g.Success -and $g.Value -ne $m.Value -and $g.Value.Length -ge 3) { & $add $g.Value }
        }
    }

    # 只保留字母数字汉字，作为宽松匹配
    $loose = ($Name -replace '[^\w\u4e00-\u9fff\u3040-\u30ff]', '')
    if ($loose.Length -ge 3) { & $add $loose }

    return (($set | Select-Object -Unique) -join ';')
}

# ---------- 汉化 / MOD ----------

<#
.SYNOPSIS
    判定是否有汉化。文件线索或目录名线索任一成立即为有。
.PARAMETER Name
    游戏目录名。
.PARAMETER RelativePaths
    该目录下所有文件的相对路径数组。
#>
function Test-GameTranslated {
    param(
        [string]$Name = '',
        [string[]]$RelativePaths = @()
    )
    $byFile = @($RelativePaths | Where-Object { $_ -match '(汉化|Translation|translation|\.chs|zh_CN)' }).Count -gt 0
    if ($byFile) { return 'yes' }
    # 很多 DL / STEAM 官方中文版根本不会放 Translation 目录，只能看目录名
    if ($Name -match '(?i)(汉化|中文|官中|简中|繁中|简\+繁|简繁|机翻|精翻|汉化版|STEAM官方中文|DL官方中文)') {
        return 'yes'
    }
    return ''
}

<#
.SYNOPSIS
    判定是否装过 MOD，返回 MOD 类型名或空串。
.PARAMETER RelativePaths
    该目录下所有文件的相对路径数组。
#>
function Get-GameModded {
    param([string[]]$RelativePaths = @())
    if (@($RelativePaths | Where-Object { $_ -match 'BepInEx[\\/]' }).Count -gt 0) { return 'BepInEx' }
    return ''
}
