param([string]$Dir = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
$htmlPath = Join-Path $Dir 'library.html'
$csvPath  = Join-Path $Dir 'index.csv'

$rows = Import-Csv -LiteralPath $csvPath -Encoding UTF8
if(-not $rows -or $rows.Count -lt 1){ throw "index.csv has no rows" }

function JEsc([string]$s){
  if($null -eq $s){ return '' }
  return $s.Replace('\','\\').Replace('"','\"').Replace("`r",'\r').Replace("`n",'\n').Replace("`t",'\t')
}

$sb = New-Object System.Text.StringBuilder
[void]$sb.Append('const DATA = [')
$first = $true
foreach($r in $rows){
  if(-not $first){ [void]$sb.Append(',') }
  $first = $false
  $m = 0; if($r.Modded){ $m = 1 }
  $t = 0; if($r.HasTrans){ $t = 1 }
  # 盘符：优先用索引里的 Drive 列，旧索引没有就从路径推断
  $d = ''
  if($r.PSObject.Properties['Drive'] -and $r.Drive){ $d = $r.Drive }
  elseif($r.Path){ try { $d = [System.IO.Path]::GetPathRoot($r.Path).TrimEnd('\', '/') } catch { $d = '' } }
  # 展示元数据：库根序号（1=路径一）/ 类型 / 真实名字 / 图标文件名
  $s = ''
  if($r.PSObject.Properties['RootIndex'] -and "$($r.RootIndex)".Trim() -ne ''){ $s = "$($r.RootIndex)".Trim() }
  $g2 = ''
  if($r.PSObject.Properties['Genre']){ $g2 = "$($r.Genre)".Trim() }
  $dn = ''
  if($r.PSObject.Properties['DisplayName']){ $dn = "$($r.DisplayName)".Trim() }
  $ic = ''
  if($r.PSObject.Properties['Icon']){ $ic = "$($r.Icon)".Trim() }
  # 别名：另一种语言的写法，页面放在灰字里
  $a = ''
  if($r.PSObject.Properties['Alias']){ $a = "$($r.Alias)".Trim() }
  [void]$sb.Append('{"n":"' + (JEsc $r.Game) + '","e":"' + (JEsc $r.Engine) + '","g":"' + (JEsc $r.SizeGB) + '","x":"' + (JEsc $r.MainExe) + '","m":' + $m + ',"t":' + $t + ',"d":"' + (JEsc $d) + '","s":"' + (JEsc $s) + '","g2":"' + (JEsc $g2) + '","dn":"' + (JEsc $dn) + '","a":"' + (JEsc $a) + '","ic":"' + (JEsc $ic) + '","p":"' + (JEsc $r.Path) + '"}')
}
[void]$sb.Append('];')
$dataLine = $sb.ToString()

$lines = [System.IO.File]::ReadAllLines($htmlPath, [System.Text.Encoding]::UTF8)
$hit = -1
for($i=0; $i -lt $lines.Count; $i++){
  if($lines[$i].StartsWith('const DATA = [')){ $hit = $i; break }
}
if($hit -lt 0){ throw "const DATA line not found in library.html" }

$lines[$hit] = $dataLine
$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($htmlPath, $lines, $enc)

"rows=$($rows.Count) dataLineChars=$($dataLine.Length) replacedLine=$($hit+1) fileBytes=$((Get-Item -LiteralPath $htmlPath).Length)"