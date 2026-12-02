# dsh-gamelib · 本地游戏库插件

[![DSH](https://img.shields.io/badge/DSH-%E2%89%A50.2.2--rc.5-4f46e5)](https://github.com/deepseek-ai/deepseek-harness)
[![license](https://img.shields.io/badge/license-MIT-22c55e)](LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-0078d4)](#已知限制)

> **一句话**：让 DSH 能「看见」你电脑上的本地游戏库 —— 右侧栏随时像书架一样翻看整理，聊天时也能直接让 AI 帮你找游戏、查信息、打开所在文件夹。

## 它长什么样

装好重启后，输入框上方会多出一颗 **🎮 游戏库** 胶囊；在右侧栏点击「添加标签 → 游戏库」也能打开。

<p align="center">
  <img src="docs/screenshots/in-app.png" alt="游戏库在 DSH 右侧栏里">
</p>

<p align="center">
  <img src="docs/screenshots/pill.png" alt="输入框上方的游戏库胶囊" width="420">
</p>

面板顶部会汇总展示当前收录的游戏总数、总占用空间以及汉化数量（例如几百个游戏、几百 GB 容量一目了然）。下面是带游戏图标的列表卡片，每一行标出了盘位、类型标签（`3D`、`SLG`、`VR` 等多标签分开展示）、汉化/MOD 标记、引擎和体积；侧栏拉窄时次要标签会自动隐藏，保证游戏名始终清晰。

点开任意一行，详情会直接在原地展开：

<div align="center">
  <img src="docs/screenshots/detail.png" alt="原地展开的游戏详情" width="440">
</div>

> 截图里的游戏名及会话内容均已做遮盖处理。

---

## 平时怎么用

### 在侧栏里翻看与整理

- **多关键词搜索**：在搜索框输入游戏名、真名、别名、类型、引擎、主程序名或路径都能命中，多个关键词用空格隔开会同时匹配。
- **一键筛选**：顶部的筛选条支持按「全部」「已改 BepInEx」「有汉化」「大于 5GB」过滤，也可以按配置好的不同磁盘目录（`#1`、`#2`…）单独查看。
- **原地编辑与快捷操作**：展开详情后，可以直接点「打开文件夹」拉起资源管理器，或「复制路径」；还能就地修改「真名」「灰名（别名）」，或者点类型标签上的 `×` / `+` 增删多值标签（连续点选后会在 600ms 内自动防抖保存，不会刷新丢失当前搜索和滚动位置）。
- **保持索引最新**：硬盘里新拷了游戏或删掉旧目录后，点右上角的「增量刷新」几秒就能同步变动；如果大幅整理过目录结构，可以点旁边的「全量」，再点击一次确认就会完整重扫一遍（约 1 分钟）。

### 直接让 AI 帮你找和开

聊天时不用记任何命令，直接说日常语言就行，比如：

- 「帮我查一下库里有哪些 Unreal 引擎的游戏」
- 「那个 3D 动作游戏占了多少 GB，装在哪个盘？」
- 「把 XXX 的游戏文件夹打开」

背后由 `gamelib_search`、`gamelib_info`、`gamelib_open` 三个工具负责检索与安全打开（只会打开已配置游戏库根目录以内的路径）。

---

## 安装与首次配置

> **环境要求**：DSH `>=0.2.2-rc.5 <0.3.0`，Windows 系统。

### 1. 安装插件

用 DSH CLI 一行安装（推荐）：

```powershell
dsh plugin --profile <profile> add github:hutaoze177/dsh-gamelib
```

也可以直接在 DSH 插件市场安装：打开侧栏 **插件** → 在「实验性插件」下启用「自定义插件索引」→ 切到「发现」页添加索引源 `https://raw.githubusercontent.com/hutaoze177/dsh-gamelib/main/index.json` → 找到「本地游戏库」点击安装。

安装完成后重启一次 DSH，让宿主侧服务和 AI 工具生效。

### 2. 告诉插件游戏放在哪

第一次点开「游戏库」时，如果还没扫描过，面板会直接展示首次使用引导页：

1. 打开数据目录下的配置文件 `%USERPROFILE%\.dsh-gamelib\config.json`（引导页上可一键复制路径），把你存放游戏的根目录写进 `libraryRoots`：

```json
{
  "libraryRoots": [
    "D:\\Games",
    "E:\\SteamLibrary\\steamapps\\common"
  ]
}
```

> 注意：JSON 里的 Windows 反斜杠要写成双斜杠 `\\`。

2. 回到侧栏引导页点「刷新」确认目录识别无误，然后点击「开始全量扫描」。首次全量扫描视磁盘速度大约需要 1 分钟，之后平时用「增量刷新」只需几秒。

### 数据目录在哪里

索引、缓存图标与扫描脚本默认存放在 `%USERPROFILE%\.dsh-gamelib\` 下（包括索引文件 `index.csv`、配置文件 `config.json`、图标目录 `icons/`、手工标注表 `game-names.csv` 以及判定规则脚本）。如果想把这套数据挪到移动硬盘或其他盘符，设置用户环境变量 `DSH_GAMELIB_DIR` 指向目标目录即可。

---

## 已知限制

- **仅支持 Windows**：目录扫描、从主程序提取图标、唤起资源管理器均依赖 Windows PowerShell。
- **不处理压缩包**：只索引已经解压好的游戏目录。
- **标签与图标来源**：游戏图标从主 exe 中提取，没有 exe 的网页游戏会显示占位图标；自动推断的类型标签覆盖约 40%，其余可在侧栏详情里随手补齐。

## 常见问题

**一直显示首次使用引导页、列表出不来？**
检查 `%USERPROFILE%\.dsh-gamelib\config.json` 里的 `libraryRoots` 是否填对、盘符是否已连接（例如移动硬盘是否插上），改完后点引导页右上角的「刷新」再开始扫描。

**看不到「游戏库」胶囊或侧栏入口？**
确认已经重启过 DSH，并在当前使用的 profile 中启用了 `dsh-gamelib`。可以查看 DSH 日志 `%USERPROFILE%\.dsh\logs\desktop-next.log` 里是否有 `[gamelib][client-diag] {"event":"sidebar-tab-registered", ...}` 记录。

**扫描或改名脚本报「字符串缺少终止符」之类的语法错？**
多半是手动编辑 `.ps1` 脚本时保存成了无 BOM 的 UTF-8，导致 Windows PowerShell 5.1 按 GBK 解码失败。用编辑器另存为「UTF-8 带 BOM」即可解决。

---

## 卸载

通过 `dsh plugin --profile <profile> remove dsh-gamelib` 或在 DSH 插件界面卸载并重启即可；如果想连同扫描索引、图标缓存一并清理，再删除 `%USERPROFILE%\.dsh-gamelib\` 目录。

---

<details>
<summary>技术细节：架构、鉴权与接口说明（面向开发者与维护者）</summary>

- **运行方式**：侧栏面板是纯原生 React 组件，直接渲染在 DSH 主文档内（未使用 iframe），不另起独立监听端口。插件后端 `inject` 仅声明 `['tools', 'connection']`。
- **鉴权与通道**：前端请求同源发往 `/api/gamelib/*`，后端通过官方 `ctx.connection.fetch.register()` 挂载到共享 `/api` prefix 路由下，统一由 `dsh-client-connection` 的 `connection.admit()` 校验（Host/Origin 围栏 + Cookie/Peer 身份与 `owner` 校验）。插件自身不包含任何独立鉴权或绕行逻辑。
- **核心接口**：
  - `POST /api/gamelib/rpc`：JSON 请求体 `{ "method": "...", "payload": {...} }`，分发 `list`、`label`、`open`、`rebuild`、`rebuildStatus`、`diag`。
  - `GET /api/gamelib/ping`：自检探针，返回通道状态、数据目录、游戏总数与库根列表。
  - `GET | HEAD /api/gamelib/icon?name=<hex>.png`：按严格的十六进制文件名白名单返回游戏图标，配合浏览器原生 `loading="lazy"` 与私有缓存。
- **AI 工具**：注册 `gamelib_search`、`gamelib_info`、`gamelib_open`，其中打开目录前强制校验 `insideAnyRoot` 白名单。

</details>

---

## 许可

MIT
