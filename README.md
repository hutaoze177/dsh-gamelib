# dsh-gamelib · 本地游戏库插件

[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.2--rc.5-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)
[![license](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4)](#已知限制)

> **一句话**：让 DSH 能「看见」你的本地游戏库 —— 侧栏可以像卡片一样浏览，
> AI 可以听懂「库里有几个 Unreal 游戏」「打开 XXX 的文件夹」这种话。

## 长什么样

### 在 DSH 里

<p align="center">
  <img src="docs/screenshots/in-app.png" alt="游戏库在 DSH 右侧栏里">
</p>

### 点这个胶囊打开

<p align="center">
  <img src="docs/screenshots/pill.png" alt="游戏库胶囊" width="420">
</p>

顶部是统计和筛选（游戏数 / 总容量 / 汉化 / 已改 BepInEx / 大于 5GB / 按库根过滤），
下面是卡片列表，每张卡显示图标、类型标签（`3D` `SLG` `VR` 是分开的多个标签）、
汉化与 MOD 标记、体积。

### 点任意一行展开详情

<div align="center">
  <img src="docs/screenshots/detail.png" alt="展开详情" width="440">
</div>

详情里能看到主程序、完整路径、盘位、引擎、类型、大小、汉化和 MOD 状态，
还有**打开文件夹**和**复制路径**两个按钮 —— 所以「库里有几个 Unreal 游戏」
和「打开 XXX 的文件夹」这两件事，人点也行、让 AI 做也行。

> 截图里的游戏名做了遮盖处理，生成这些图时工作区会话和历史消息也一并盖掉了。

---

## 从插件市场一键安装（推荐）

1. 打开 DSH 侧栏的**插件**
2. 在**实验性插件**下启用**自定义插件索引**
3. 切到**发现**标签页，添加索引源：

```
https://raw.githubusercontent.com/hutaoze177/dsh-gamelib/main/index.json
```

4. 找到「本地游戏库」，点安装

装完重启 DSH，然后看下面的[首次配置](#首次配置)。

> 插件市场按 `git+https://...#<commit>` 精确锁定版本安装，索引里的 commit 会随发版更新。

---

## 装什么


**只有一个包：`dsh-gamelib`。** 它同时提供宿主侧（扫盘、页面、AI 工具）和界面侧
（输入框上方的胶囊按钮、侧栏「游戏库」卡片）。

> 早期版本拆成 `dsh-gamelib` + `dsh-gamelib-button` 两个包，v0.2.0 起合并。
> 如果装过旧版，先把 `dsh-gamelib-button` 从 bundles 里删掉，否则两边都会注册侧栏卡片。

## 安装

DSH 的插件是「包实体 + bundles 清单」两件事，没有安装命令。

### 1. 复制包

```powershell
$dst = "$env:USERPROFILE\.dsh\profiles\desktop\node_modules"
Copy-Item .\dsh-gamelib "$dst\dsh-gamelib" -Recurse -Force
```

### 2. 加进 profile 的 bundles

编辑 `%USERPROFILE%\.dsh\profiles\desktop\package.json`，在 `dsh.profile.bundles` 数组末尾加一行：

```jsonc
"dsh": {
  "profile": {
    "bundles": [
      // …原有的…
      "dsh-gamelib"
    ]
  }
}
```

> 顺手也把它写进 `dependencies`（值 `"file:./local-plugins/dsh-gamelib"`），
> 否则下次跑 `pnpm install` 时它会被当成孤儿目录清掉 —— 这个坑踩过。

### 3. 重启 DSH

宿主面代码只在启动时加载，必须重启一次。

### 4. 检查装好了

打开 DSH 后，点输入框上方的 **🎮 游戏库** 胶囊或右侧栏「添加标签 → 游戏库」，能看到游戏库列表或首次配置引导即可。

也可以在**已登录 DSH 的浏览器会话**里打开 `http://127.0.0.1:<DSH端口>/api/gamelib/ping`（未携带 DSH 登录凭证直接访问会返回 `401 unauthorized`），应该看到：

```json
{"ok":true,"stage":2,"channel":"connection.fetch","games":0,"roots":[]}
```

> 端口每次重启 DSH 都会变，去「设置 → 通用」或看日志里的 `dsh web:` 地址。所有接口均走 DSH 官方 `connection.fetch.register` 鉴权通道，不再另起独立端口。

## 首次配置

第一次打开游戏库页面时，会看到一张引导页。要做的事只有一件：**告诉插件你的游戏库在哪**。

编辑这个文件（引导页上也会显示完整路径）：

```
%USERPROFILE%\.dsh-gamelib\config.json
```

```json
{
  "libraryRoots": [
    "D:\\Games",
    "E:\\SteamLibrary\\steamapps\\common"
  ]
}
```

> Windows 路径里的反斜杠要写两个：`D:\\Games` 而不是 `D:\Games`。

改完刷新页面，点「开始扫描」。第一次大约 1 分钟（取决于游戏数量和硬盘速度），之后都是增量重建。

### 换数据目录位置

设环境变量 `DSH_GAMELIB_DIR` 即可，比如放到移动硬盘：

```powershell
[Environment]::SetEnvironmentVariable('DSH_GAMELIB_DIR', 'F:\dsh-gamelib', 'User')
```

数据目录里有：`index.csv`（索引本体）、`icons\`（游戏图标）、`config.json`（配置）、
`game-names.csv`（手工改名表）、几个 `.ps1`（判定规则，可以自己改）。

---

## 用

### 侧栏

1. 点输入框上方的 **游戏库** 胶囊，或
2. 设置 → 侧边卡片 → 侧栏内容 → 添加「游戏库」

面板里可以：按类型/汉化/MOD/体积/库根筛选，点任意行展开详情（修改真名/灰名/类型标签、打开文件夹、复制路径），顶部支持增量刷新与全量重建。

### 让 AI 用

直接说人话：

```
库里有几个 Unreal 的游戏
帮我找 3D 催眠 那个
dol 在哪，多大
打开 扶她★咖啡厅 的文件夹
```

对应三个工具：`gamelib_search` / `gamelib_info` / `gamelib_open`。

---

## 接口

装好之后这些地址经 DSH 官方 `/api` 闸门（`connection.admit()` + `owner` 校验）可用：

| 地址 | 说明 |
|---|---|
| `GET /api/gamelib/ping` | 自检：通道状态、条数、库根 |
| `POST /api/gamelib/rpc` | 统一操作通道，JSON 请求体 `{ "method": "...", "payload": {} }`（支持 `list` / `label` / `open` / `rebuild` / `rebuildStatus` / `diag`） |
| `GET /api/gamelib/icon?name=<hex>.png` | 游戏图标（仅允许十六进制文件名） |

> 侧栏面板以原生 React 组件直接渲染在 DSH 主文档内，通过同源 `/api/gamelib/*` 经官方 `connection` 通道通信，不另起监听端口。

---

## 卸载

1. 从 `bundles` 和 `dependencies` 里删掉 `dsh-gamelib`
2. 删掉 `node_modules\dsh-gamelib`
3. 重启 DSH
4. 想彻底清干净再删 `%USERPROFILE%\.dsh-gamelib`

---

## 已知限制

- **只支持 Windows**：扫盘、图标提取、打开文件夹都走 PowerShell（`build-index.ps1` 用 `System.Drawing` 抠 exe 图标）。
- **类型标签覆盖率约 40%**：只从目录名、引擎、主程序名推断。Unity 游戏目录名里没写 3D/2D 的就判断不出来，剩下的可以在页面上手工改。
- **图标来自主 exe**：没有 exe 的网页游戏没有图标。
- **不处理压缩包**：只扫已经解压好的目录。

## 排错

**装完 `/api/gamelib/ping` 404**
→ bundles 没加对，或者包目录名字不对。看 DSH 日志里的 `cannot resolve profile bundle`（注意：未带 DSH 登录态直接访问 `/api/gamelib/ping` 返回 `401` 说明接口已挂上且鉴权生效）。

**页面空白 / 一直显示引导页**
→ 看 `%USERPROFILE%\.dsh-gamelib\config.json` 里的路径存不存在。引导页上「当前游戏库目录」那一栏会标出「（不存在）」。

**看不到「游戏库」侧栏面板或胶囊**
→ 确认 `dsh-gamelib` 已加入 profile 的 `bundles` 并重启 DSH，查看 `desktop-next.log` 里是否有 `[gamelib][client-diag] {"event":"sidebar-tab-registered", ...}`。

**重建报「没有可扫描的游戏库目录」**
→ `config.json` 里 `libraryRoots` 是空的，或者路径全都不存在。

**脚本报「字符串缺少终止符」之类**
→ `.ps1` 文件被编辑器存成了无 BOM 的 UTF-8。Windows PowerShell 5.1 会按 GBK 解析中文。
   用记事本另存为「UTF-8 带 BOM」，或：
   ```powershell
   $p = '...\game-meta.ps1'
   $s = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
   [System.IO.File]::WriteAllText($p, $s, (New-Object System.Text.UTF8Encoding($true)))
   ```

---

## 许可

MIT
