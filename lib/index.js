/**
 * dsh-gamelib — 让 Agent 直接查本地游戏库
 *
 * 只做三件事：搜 / 查 / 开。不动页面、不动 Python 服务。
 * 数据源就是 game-library-index 目录里的 index.csv（PowerShell 脚本扫出来的那份）。
 */
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, renameSync, unlinkSync, mkdirSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { tmpdir, homedir } from 'node:os'
import { join, dirname, resolve, relative, isAbsolute, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-gamelib'
export const inject = ['tools', 'webServer']

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG = dirname(HERE)

/**
 * PowerShell 规则脚本所在目录（随包分发）。
 *
 * 为什么脚本和数据要分开：
 * `build-index.ps1` 原来用 `$here = 脚本所在目录` 推导数据目录，于是「脚本在哪就
 * 往哪写 index.csv / icons / game-catalog.md」。打包分发时脚本进了插件包，
 * 再这么写就会往 node_modules 里塞运行时数据 —— pnpm 一跑全没，而且只读安装位置
 * 还会直接报错。所以脚本改成接受 `-Dir <数据目录>`，这里只负责告诉它脚本在哪。
 */
const SCRIPTS_DIR = join(HERE, 'scripts')

/** 随包分发的规则脚本；数据目录里没有时从这里复制过去。 */
const BUNDLED_SCRIPTS = ['game-meta.ps1', 'build-index.ps1', 'build-library-html.ps1', 'apply-labels.ps1']

/**
 * 用户数据目录的默认位置：`~/.dsh-gamelib`。
 *
 * 不用 profile 目录，是因为插件跑在 junction 后面时 `import.meta.url` 指向
 * `local-plugins/`，从那里反推 profile 路径只能是猜。家目录是唯一稳定、跨机器
 * 都成立的锚点，也不需要任何环境变量。要换位置就设 `DSH_GAMELIB_DIR`。
 */
function defaultKitDir() {
  try {
    return join(homedir(), '.dsh-gamelib')
  } catch (_noHome) {
    return join(PKG, 'data')
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch (_badJson) {
    return undefined
  }
}

/**
 * 解析数据目录。
 *
 * 顺序：`DSH_GAMELIB_DIR` 环境变量 → 包内 config.json 的 `kitDir` → `~/.dsh-gamelib`。
 *
 * 注意这里**不再兜底到某个绝对路径**：以前写死了开发机的
 * `D:\Users\某开发机\...\game-library-index`，别人装上就会指着不存在的目录，
 * 所有工具都返回「读不到 index.csv」，而报错信息里还带着原作者的用户名。
 */
function resolveKitDir() {
  const fromEnv = process.env.DSH_GAMELIB_DIR
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const local = join(PKG, 'config.json')
  if (existsSync(local)) {
    const cfg = readJson(local)
    if (cfg && typeof cfg.kitDir === 'string' && existsSync(cfg.kitDir)) return cfg.kitDir
  }
  return defaultKitDir()
}

const KIT_DIR = resolveKitDir()

/**
 * 首次运行时把数据目录和规则脚本准备好。
 *
 * 幂等：已经有的文件一律不覆盖（用户可能改过 config.json，或者手动更新过脚本）。
 *
 * @returns {{ created: boolean, copied: string[] }}
 */
function ensureKitDir() {
  const copied = []
  let created = false
  try {
    if (!existsSync(KIT_DIR)) {
      mkdirSync(KIT_DIR, { recursive: true })
      created = true
    }
    // 规则脚本：数据目录里没有就从包里复制（用户想改规则就改数据目录里那份）
    for (const file of BUNDLED_SCRIPTS) {
      const target = join(KIT_DIR, file)
      const source = join(SCRIPTS_DIR, file)
      if (existsSync(target) || !existsSync(source)) continue
      try {
        writeFileSync(target, readFileSync(source))
        copied.push(file)
      } catch (_copyFail) { /* 只读目录之类：让重建去报错，不在这里中断 */ }
    }
    // config.json 骨架：没有库根时写一个空列表，页面据此显示引导
    const cfgFile = join(KIT_DIR, 'config.json')
    if (!existsSync(cfgFile)) {
      writeFileSync(cfgFile, JSON.stringify({
        libraryRoots: [],
        note: '把游戏库根目录填进 libraryRoots，例如 ["D:\\\\Games", "E:\\\\Games"]。改完点重建。',
      }, null, 2), 'utf8')
      copied.push('config.json')
    }
  } catch (_ensureFail) {
    return { created: false, copied: [] }
  }
  return { created, copied }
}

/**
 * 允许打开的目录白名单。
 *
 * 顺序：环境变量 → 数据目录的 config.json → 包内 config.json。
 * 允许打开的判定必须基于「库根」，而不是「这条记录自己所在的目录」——
 * 后者恒真，等于没校验。
 *
 * 这里**没有兜底常量**：写死某台机器的游戏库路径，在别人机器上要么指向不存在的
 * 盘，要么更糟——正好命中别人的同名目录，于是「打开文件夹」打开了一个陌生位置。
 * 没配库根时就返回空数组，由调用方提示用户去配置。
 */
function loadRoots() {
  const fromEnv = process.env.DSH_GAMELIB_ROOTS
  if (fromEnv) {
    const list = fromEnv.split(';').map((s) => s.trim()).filter(Boolean)
    if (list.length) return list
  }
  for (const file of [join(KIT_DIR, 'config.json'), join(PKG, 'config.json')]) {
    if (!existsSync(file)) continue
    const cfg = readJson(file)
    if (cfg && Array.isArray(cfg.libraryRoots)) {
      const list = cfg.libraryRoots.filter((s) => typeof s === 'string' && s.trim())
      if (list.length) return list
    }
  }
  // 没配库根就返回空 —— 调用方据此提示「请先配置」，而不是拿一台机器的路径去猜。
  return []
}

/** ---- CSV ---- */
/** 手写 RFC4180 状态机：Export-Csv 会给每个字段加引号，字段内的引号写成两个。 */
function parseCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (ch !== '\r') {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

let cache = { file: '', stamp: '', rows: [] }

/**
 * 丢掉缓存，下次 loadRows() 一定重读磁盘。
 *
 * 只靠 mtime + size 判缓存有个盲区：同一秒内等长改写（比如把 "3D" 改成 "2D"）
 * 可能命中旧缓存。写盘之后主动调一次，比赌时间戳可靠。
 */
function invalidateCache() {
  cache = { file: '', stamp: '', rows: [] }
}

function loadRows() {
  const file = join(KIT_DIR, 'index.csv')
  if (!existsSync(file)) return []
  const info = statSync(file)
  const stamp = String(info.mtimeMs) + ':' + String(info.size)
  if (cache.file === file && cache.stamp === stamp) return cache.rows
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  const matrix = parseCsv(text)
  if (matrix.length < 2) {
    cache = { file, stamp, rows: [] }
    return []
  }
  const head = matrix[0]
  const rows = []
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i]
    if (cells.length !== head.length) continue
    const row = {}
    for (let k = 0; k < head.length; k += 1) row[head[k]] = cells[k]
    rows.push(row)
  }
  cache = { file, stamp, rows }
  return rows
}

/** ---- 行 → 对外形状 ---- */
/**
 * index.csv 里的布尔列不是 True/False，而是 `yes` 或者空（build-index.ps1 的写法）。
 * 所以按「非空且不是否定词」判断，顺手把 True/1/是的也认下来。
 */
function truthy(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  if (text === '') return false
  return !(text === 'false' || text === 'no' || text === '0' || text === '否' || text === 'n')
}

function sizeOf(row) {
  const gb = Number(row.SizeGB)
  return Number.isFinite(gb) ? gb : 0
}

function shape(row) {
  return {
    name: row.Game || '',
    displayName: row.DisplayName || '',
    alias: row.Alias || '',
    engine: row.Engine || '',
    genre: row.Genre || '',
    sizeGB: sizeOf(row),
    mainExe: row.MainExe || '',
    modded: truthy(row.Modded),
    translated: truthy(row.HasTrans),
    root: row.RootIndex ? '#' + row.RootIndex : '',
    path: row.Path || '',
  }
}

/**
 * 归一化成「小写 + 无空白」。
 *
 * 库里的名字大量带全角空格和连续空格（`[3D]IRRUMATIO ULTRA  汉化版`），
 * 不归一化的话「irrumatio ultra 汉化版」（一个空格）搜不到。
 */
function norm(value) {
  return String(value === undefined || value === null ? '' : value)
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
}

function haystack(row) {
  return [row.Game, row.DisplayName, row.Alias, row.Engine, row.MainExe, row.Path, row.Genre]
    .map((v) => norm(v))
    .join('\u0001')
}

function findOne(rows, wanted) {
  const needle = norm(wanted)
  if (!needle) return { error: 'name 不能为空' }

  // 一级：目录名 / 真名 / 灰名，任一完全相等就算精确命中
  const exact = rows.filter(
    (r) => norm(r.Game) === needle || norm(r.DisplayName) === needle || norm(r.Alias) === needle,
  )
  if (exact.length === 1) return { row: exact[0] }
  if (exact.length > 1) {
    const names = exact.slice(0, 8).map((r) => r.Game)
    return { error: '「' + wanted + '」同时命中 ' + exact.length + ' 条：' + names.join(' / ') }
  }

  // 二级：任意字段包含
  const hits = rows.filter((r) => haystack(r).includes(needle))
  if (hits.length === 0) return { error: '没找到匹配「' + wanted + '」的游戏' }
  if (hits.length === 1) return { row: hits[0] }
  const names = hits.slice(0, 8).map((r) => r.Game)
  return {
    error: '匹配到 ' + hits.length + ' 个，请说得更具体些：' + names.join(' / '),
  }
}

function isInside(child, parent) {
  const rel = relative(resolve(parent), resolve(child))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 目标路径是否落在任一库根之内（含库根本身）。 */
function insideAnyRoot(target) {
  const real = resolve(target)
  return loadRoots().some((root) => real === resolve(root) || isInside(real, root))
}

/** ---- 页面与 HTTP ---- */

const PAGE_FILE = join(HERE, 'page.html')
const LABEL_CSV = join(KIT_DIR, 'game-names.csv')
const LABEL_FIELDS = ['Key', 'Name', 'Alias', 'Genre']
const APPLY_SCRIPT = 'apply-labels.ps1'
const REBUILD_STEPS = [
  ['scan', '扫描游戏目录、汇总索引（约 1 分钟）', 'build-index.ps1'],
  ['write', '把新数据写入网页', 'build-library-html.ps1'],
]
const POWERSHELL = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)

/**
 * 本机合法 Host 的判定。
 *
 * 用 WHATWG `new URL()` 规范化，而不是手写正则 —— 它会把所有 IPv6 回环写法
 * （`[::1]`、`[0:0:0:0:0:0:0:1]`）统一成 `[::1]`，也顺带校验端口范围。
 * 手写正则漏掉展开式 IPv6 就会误伤本地脚本（curl 传长写法会被 403）。
 *
 * 明确拒绝 `0.0.0.0`：那是"监听所有网卡"的写法，不是可访问的回环地址。
 */
function trustedHost(host) {
  if (typeof host !== 'string' || host === '') return false
  // 拼成 URL 再取 hostname；先挡掉带路径/userinfo 的畸形值
  let u
  try {
    u = new URL('http://' + host)
  } catch {
    return false
  }
  if (u.pathname !== '/' || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '') return false
  const h = u.hostname.toLowerCase()
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]'
}

/**
 * 宽模式：允许本机**任意端口**。
 *
 * 默认关闭。打开后本机任何端口上的网页都能调这些接口 —— 包括不受信任的
 * 本地预览器、别的开发服务器。只在需要从临时页面手工自测时开：
 *
 *   set DSH_GAMELIB_TRUST_ANY_LOCAL_PORT=1
 */
const TRUST_ANY_LOCAL_PORT = process.env.DSH_GAMELIB_TRUST_ANY_LOCAL_PORT === '1'

/**
 * 该来源是否在白名单内。
 *
 * 分层判断：
 *
 * 1. `dsh-app://app` / `dsh-app://shell` —— DSH 桌面版的两个文档 origin。
 *
 * 2. **DSH 自己的端口**（动态读取，零配置）：
 *    - `currentOrigin()`   webserver 实际监听的 origin
 *    - `localOrigin()`     插件自己起的独立端口
 *    这两个值在运行期实时可得，重启换端口会自动同步，所以不需要任何手工白名单。
 *    这比"放行本机任意端口"收紧了一大截：本机其他服务的页面调不进来。
 *
 * 3. 开发模式（`DSH_GAMELIB_TRUST_ANY_LOCAL_PORT=1`）才放行本机任意端口。
 *
 * 用 `new URL()` 精确比对而不拼正则：`http://127.0.0.1.evil.com`、
 * `http://localhost.evil.com`、`http://127.0.0.1@evil.com` 这些构造在 URL
 * 解析后 hostname 都不等于回环名，自然被拒。
 *
 * 返回前要求 `u.origin === origin` **完全相等** —— 带路径、带末尾斜杠、
 * 带查询串的畸形值一律拒绝，而不是"规范化后放行"（后者等于放宽入口）。
 *
 * @param origin - 请求头里的 Origin。
 * @returns 可信时返回该 origin，否则空串。
 */
const APP_ORIGINS = new Set(['dsh-app://app', 'dsh-app://shell'])

function trustedOrigin(origin) {
  if (typeof origin !== 'string' || origin === '') return ''
  if (APP_ORIGINS.has(origin.toLowerCase())) return origin

  let u
  try {
    u = new URL(origin)
  } catch {
    return ''
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  const h = u.hostname.toLowerCase()
  if (!(h === '127.0.0.1' || h === 'localhost' || h === '[::1]')) return ''
  // 畸形值（带路径/斜杠/查询）直接拒。
  // 不做「规范化后放行」——那会把畸形值变成合法值，等于放宽入口。
  // 也不留「带尾斜杠」的兼容：如反重力指出，Fetch 规范里 Origin 序列化结果
  // 绝不会带尾斜杠，且我们回传的 ACAO 用的是不带斜杠的 u.origin，留这个后门
  // 只会放宽入口而不会真的救活任何客户端。
  if (u.origin !== origin) return ''

  if (TRUST_ANY_LOCAL_PORT) return u.origin

  // 只认 DSH 自己的端口。
  //
  // 注意时序：`localPort` 由 `startLocalServer()` 异步赋值，插件刚加载那一小段时间
  // 它是 0，`localOrigin()` 会返回空串。而侧栏面板（webview 打开的就是独立端口上的
  // 页面）随时可能发请求 —— 那时若白名单里只有 webserver 的端口，同源的
  // `Origin: http://127.0.0.1:8899` 会被误拒。
  //
  // 所以独立端口尚未就绪时，把候选端口也纳入判断。这里**不引用
  // LOCAL_PORT_CANDIDATES 常量** —— 它定义在文件后段，`const` 没有提升，
  // 在这里读会抛 TDZ 的 ReferenceError。候选值直接内联，两处必须保持一致。
  const LOCAL_PORTS = [8899, 8900, 8901, 8902, 8903]

  const allowed = []
  try {
    const ws = currentOrigin()
    if (ws) allowed.push(ws)
  } catch { /* webserver 还没绑定 */ }
  try {
    const lo = localOrigin()
    if (lo) allowed.push(lo)
  } catch { /* 独立端口还没起 */ }
  if (allowed.length < 2) {
    // 独立端口还没定 —— 把候选端口也算进来，避免启动瞬间误伤侧栏
    for (const port of LOCAL_PORTS) {
      allowed.push('http://127.0.0.1:' + port)
    }
  }

  for (const base of allowed) {
    try {
      if (new URL(base).origin === u.origin) return u.origin
    } catch { /* 忽略解析失败的候选 */ }
  }
  return ''
}

/**
 * 这个请求该回哪个 Access-Control-Allow-Origin。
 *
 * 四个路由共用，避免"有的查了 Host、有的没查"这种不一致。
 *
 * @param headers - 原生 req.headers 或 Request.headers。
 * @returns 可信来源；不该回 CORS 头时返回空串。
 */
function corsOriginFor(headers) {
  const get = typeof headers.get === 'function'
    ? (name) => headers.get(name)
    : (name) => {
        // Node 的 req.headers 键名全小写，但普通对象可能是混合大小写
        const v = headers[name]
        if (v !== undefined) return v
        const k = Object.keys(headers).find((key) => key.toLowerCase() === name)
        return k === undefined ? undefined : headers[k]
      }
  if (!trustedHost(get('host') || '')) return ''
  return trustedOrigin(get('origin') || '')
}

/**
 * 构造响应头。
 *
 * `Vary` 同时写 Origin 和 Host：本函数的行为依赖这两个头，只写 Origin 会让
 * 「Host 不同、Origin 相同」的响应被中间缓存混用。
 *
 * @param extra - 额外响应头。调用方若自带 Vary 会与本函数的合并，不会覆盖。
 * @param origin - 可信来源。
 */
function pageHeaders(extra, origin) {
  const base = {
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': origin || undefined,
  }
  if (origin) {
    base['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
    base['Access-Control-Allow-Headers'] = 'Content-Type'
  }
  // 合并调用方的 Vary，而不是让 extra 直接盖掉
  const extraVary = extra && extra.Vary
  base.Vary = extraVary ? 'Origin, Host, ' + extraVary : 'Origin, Host'
  const merged = { ...base, ...(extra || {}) }
  // 上面 spread 会让 extra.Vary 覆盖我们算好的值，所以补回来
  merged.Vary = extraVary ? 'Origin, Host, ' + extraVary : 'Origin, Host'
  if (!origin) delete merged['Access-Control-Allow-Origin']
  return merged
}

/**
 * JSON 响应。
 * @param status - HTTP 状态码。
 * @param payload - 会被 JSON.stringify 的值。
 * @param origin - 可信来源（corsOriginFor 的返回值）。
 */
function jsonResponse(status, payload, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: pageHeaders({ 'Content-Type': 'application/json; charset=utf-8' }, origin),
  })
}

/**
 * 纯文本 / HTML 响应。
 * @param status - HTTP 状态码。
 * @param body - 响应体。
 * @param contentType - MIME 类型，默认 text/plain。
 * @param origin - 可信来源。
 */
function textResponse(status, body, contentType, origin) {
  return new Response(body, {
    status,
    headers: pageHeaders({ 'Content-Type': (contentType || 'text/plain') + '; charset=utf-8' }, origin),
  })
}

/**
 * 跨站请求守卫。这是**真正的闸门**，写操作之前必须先过。
 *
 * 判断顺序很关键 —— 一开始我把 `Sec-Fetch-Site` 放在 Origin 之前，结果误伤了
 * 两类**合法**调用：
 *   - 桌面版 `dsh-app://app` 调本机独立端口：scheme 不同 → `cross-site`
 *   - 网页版 DSH 调插件的另一个端口：同 host 不同端口 → `same-site`
 * 两者的 Origin 都是白名单内的，不该拦。
 *
 * 正确顺序：
 * 1. **Host 必须是本机** —— 挡 DNS rebinding。攻击者把域名解析到 127.0.0.1，
 *    恶意页面就在 `http://evil.com:8899` 这个"同源"下 fetch，这时它连 CORS
 *    都不需要，Host 检查是唯一能拦住它的一层。
 *
 * 2. **有 Origin 就按 Origin 判**。浏览器强制生成 Origin 且页面 JS 无法伪造，
 *    所以 Origin 在白名单内即可信 —— 不管 `Sec-Fetch-Site` 是 cross-site 还是
 *    same-site。外网网页的 Origin 是它自己的域名，必然不在白名单。
 *
 * 3. **只有 Origin 缺失时才看 `Sec-Fetch-Site`**。跨站的 `<img>`/`<iframe>`/
 *    `<form>`/`<script>` 不带 Origin，但一定带 `Sec-Fetch-Site: cross-site`，
 *    而 curl / Node 脚本没有任何 Sec-Fetch-* 头，因此不会被误伤。
 *
 * 另外：`needPost` 为真时只接受 POST —— GET 能被 `<img>`/`<a>` 直接触发，
 * 而扫盘、打开文件夹、写改名表这些动作都不该由一次 GET 完成。
 *
 * @param req - 原生请求。
 * @param send - 本路由的响应函数。
 * @param needPost - 该端点是否强制 POST。
 * @returns 已拒绝时返回 true，调用方应立即 return。
 */
function rejectCrossSite(req, send, needPost) {
  // ▼ 临时诊断：记录真实浏览器发来的头，确认 dsh-app:// 是否变成 Origin: null
  // 只在 needPost 为假的那次调用（handler 顶部那次）打印 —— 写端点会在分支里
  // 再调一次 needPost=true 的守卫，不这么写一次请求会出两条重复日志。
  if (!needPost && process.env.DSH_GAMELIB_DEBUG_ORIGIN === '1') {
    console.log('[gamelib][origin-debug] ' + JSON.stringify({
      host: req.headers.host,
      origin: req.headers.origin,
      site: req.headers['sec-fetch-site'],
      mode: req.headers['sec-fetch-mode'],
      dest: req.headers['sec-fetch-dest'],
      method: req.method,
      url: req.url,
    }))
  }
  const host = req.headers.host
  const origin = req.headers.origin
  const site = req.headers['sec-fetch-site']
  const method = String(req.method || '').toUpperCase()

  // 1. Host
  if (!trustedHost(host)) {
    send(403, { ok: false, message: '拒绝：Host 不是本机回环地址（可能是 DNS rebinding）：' + String(host || '(空)') })
    return true
  }

  // 2. Origin 优先
  if (typeof origin === 'string' && origin !== '') {
    if (trustedOrigin(origin) === '') {
      send(403, { ok: false, message: '拒绝：来源不在白名单内：' + origin })
      return true
    }
    // Origin 可信就不再看 Sec-Fetch-Site（跨端口/跨 scheme 的合法调用靠这条放行）
  } else if (typeof site === 'string' && site !== '') {
    // 3. 没有 Origin 但有 Sec-Fetch-*：来自浏览器却不肯报来源 → 只接受同源
    if (site !== 'same-origin' && site !== 'none') {
      send(403, { ok: false, message: '拒绝：跨站请求且未携带可信 Origin（Sec-Fetch-Site=' + site + '）' })
      return true
    }
  }

  // 4. 方法限制
  if (needPost && method !== 'POST') {
    send(405, { ok: false, message: '这个端点只接受 POST（GET 可被 <img>/<a> 静默触发）' })
    return true
  }

  return false
}

/**
 * ToolDefinition.output.render() 的投影：把规范值变成模型看到的 ContentBlock。
 * 注意 output 必须是 `{ schema, render }` 两件套 —— 少了 render 会在 register()
 * 时直接抛 `must declare output { schema, render, presentationMeta? }`。
 */
function renderText(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

/** CSV 行 → 页面里的紧凑形状（单字母键是为了省体积）。 */
function toPageRow(row) {
  return {
    n: row.Game || '',
    e: row.Engine || '',
    g: row.SizeGB || '',
    x: row.MainExe || '',
    m: truthy(row.Modded) ? 1 : 0,
    t: truthy(row.HasTrans) ? 1 : 0,
    d: row.Drive || '',
    s: row.RootIndex || '',
    g2: row.Genre || '',
    dn: row.DisplayName || '',
    a: row.Alias || '',
    ic: row.Icon || '',
    p: row.Path || '',
  }
}

let pageCache = { stamp: '', html: '' }

/**
 * 首次运行时的引导页。
 *
 * 别人刚装上插件时，数据目录是空的、库根也没配 —— 这时候给他一张空白的游戏列表，
 * 只会让人以为「插件坏了」。这里直接把「为什么没数据」和「下一步做什么」写出来，
 * 顺带把数据目录的绝对路径显示出来（用户不用去猜它在哪）。
 *
 * @returns 引导页 HTML。
 */
function renderSetupPage() {
  const roots = loadRoots()
  const hasIndex = existsSync(join(KIT_DIR, 'index.csv'))
  const cfgFile = join(KIT_DIR, 'config.json')
  const step = roots.length > 0 && !hasIndex
    ? '库根已配置，但还没扫过盘 —— 点下面的「开始扫描」。'
    : roots.length === 0
      ? '还没配置游戏库目录。'
      : ''

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const rootLines = roots.length > 0
    ? roots.map((r) => '<li><code>' + esc(r) + '</code>' + (existsSync(r) ? '' : ' <span style="color:#e0736a">（不存在）</span>') + '</li>').join('')
    : '<li style="color:#888">（空）</li>'

  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>游戏库 · 初始化</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;padding:32px;background:#1a1a1c;color:#e6e6e8;font:14px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif}
  .wrap{max-width:760px;margin:0 auto}
  h1{font-size:20px;margin:0 0 6px}
  .sub{color:#8a8a90;margin:0 0 28px}
  .card{background:#232326;border:1px solid #2f2f33;border-radius:10px;padding:18px 20px;margin:0 0 16px}
  .card h2{font-size:15px;margin:0 0 10px;color:#cfcfd4}
  code{background:#1a1a1c;border:1px solid #2f2f33;border-radius:5px;padding:1px 6px;font-family:ui-monospace,Consolas,monospace;font-size:13px;color:#a78bfa}
  pre{background:#1a1a1c;border:1px solid #2f2f33;border-radius:8px;padding:12px 14px;overflow:auto;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.6;color:#c8c8ce}
  ul{margin:6px 0 0;padding-left:20px}
  li{margin:2px 0}
  .path{color:#7fc8ff;word-break:break-all}
  button{background:#a78bfa;color:#1a1a1c;border:0;border-radius:8px;padding:9px 18px;font-size:14px;font-weight:600;cursor:pointer}
  button:disabled{background:#3a3a3f;color:#777;cursor:default}
  .hint{color:#8a8a90;font-size:13px;margin-top:8px}
</style></head><body><div class="wrap">
<h1>游戏库 · 首次使用</h1>
<p class="sub">${esc(step)}</p>

<div class="card">
  <h2>数据目录</h2>
  <p class="path">${esc(KIT_DIR)}</p>
  <p class="hint">索引、图标、改名表都存这里。想换位置就设环境变量 <code>DSH_GAMELIB_DIR</code>。</p>
</div>

<div class="card">
  <h2>当前游戏库目录</h2>
  <ul>${rootLines}</ul>
  <p class="hint">改这个文件里的 <code>libraryRoots</code>：<span class="path">${esc(cfgFile)}</span></p>
  <pre>{
  "libraryRoots": [
    "D:\\\\Games",
    "E:\\\\SteamLibrary\\\\steamapps\\\\common"
  ]
}</pre>
  <p class="hint">Windows 路径里的反斜杠要写两个。改完刷新本页。</p>
</div>

<div class="card">
  <h2>下一步</h2>
  <p>1. 在上面那个 <code>config.json</code> 里填好游戏库目录<br>
     2. 点下面的按钮扫盘（第一次大约 1 分钟，之后是增量重建，只要几秒）</p>
  <button id="go"${roots.length === 0 ? ' disabled' : ''}>${roots.length === 0 ? '先配置库目录' : '开始扫描'}</button>
  <p class="hint" id="msg"></p>
</div>
</div>
<script>
document.getElementById('go').addEventListener('click', async function () {
  var btn = this, msg = document.getElementById('msg');
  btn.disabled = true;
  msg.textContent = '正在扫描…第一次会比较久，别关页面。';
  try {
    var r = await fetch('/gamelib/api/rebuild', { method: 'POST', cache: 'no-store' });
    var j = await r.json();
    if (!j.ok) { msg.textContent = '失败：' + (j.message || '未知错误'); btn.disabled = false; return; }
    msg.textContent = '已开始，正在轮询进度…';
    for (var i = 0; i < 240; i++) {
      await new Promise(function (s) { setTimeout(s, 1500); });
      var s2 = await (await fetch('/gamelib/api/rebuild/status', { cache: 'no-store' })).json();
      var st = s2.state || {};
      if (!st.running) {
        if (st.ok) { location.reload(); return; }
        msg.textContent = '失败：' + (st.message || '未知错误');
        btn.disabled = false;
        return;
      }
      msg.textContent = '第 ' + st.step + '/' + st.totalSteps + ' 步：' + (st.stepName || '') + '（' + (st.seconds || 0) + 's）';
    }
  } catch (e) {
    msg.textContent = '出错：' + e;
    btn.disabled = false;
  }
});
</script>
</body></html>`
}

/**
 * 读 page.html，把 `const DATA = [...]` 整行换成当前索引。
 *
 * 两个必须绕开的坑：
 * 1. `String.prototype.replace` 的第二参数是字符串时，`$&` / `$1` 会被当成替换元字符；
 *    数据里只要出现 `$&`，整行就会被换掉。所以传函数。
 * 2. 游戏名里若出现 `</script>`，HTML 解析器会提前闭合脚本块导致整页白屏；
 *    把 `<` 转成 `\u003c` 后 JSON.parse 仍还原成 `<`，语义不变而解析器不再误判。
 */
function renderPage() {
  // 一条都没有的时候给引导页，而不是一张空列表 —— 否则用户只会以为插件坏了。
  if (!existsSync(join(KIT_DIR, 'index.csv'))) return renderSetupPage()
  const st = statSync(PAGE_FILE)
  const stamp = String(st.mtimeMs) + ':' + String(st.size)
  if (pageCache.stamp !== stamp) {
    pageCache = { stamp, html: readFileSync(PAGE_FILE, 'utf8') }
  }
  const rows = loadRows()
  const line = 'const DATA = ' + JSON.stringify(rows.map(toPageRow)).replace(/</g, '\\u003c') + ';'
  const marker = /^const DATA = \[[\s\S]*?\];$/m
  if (!marker.test(pageCache.html)) {
    throw new Error('page.html 里找不到 `const DATA = [...]` 行')
  }
  return pageCache.html.replace(marker, () => line)
}

/**
 * 找脚本的真实位置。
 *
 * 顺序：绝对路径原样用 → 数据目录（用户自己的副本，可能改过规则）→ 包内（随包分发）。
 * 两处都不存在时返回数据目录那个路径，这样报错信息指向用户能放脚本的位置，
 * 而不是指向 node_modules 里一个他根本不该碰的地方。
 *
 * @param script - 脚本文件名或绝对路径。
 * @returns 用于交给 powershell -File 的绝对路径。
 */
function resolveScript(script) {
  if (isAbsolute(script)) return script
  const inData = join(KIT_DIR, script)
  if (existsSync(inData)) return inData
  const inPkg = join(SCRIPTS_DIR, script)
  if (existsSync(inPkg)) return inPkg
  return inData
}

/**
 * 跑一个 PowerShell 脚本。
 *
 * 随包分发的规则脚本会多收到一个 `-Dir <数据目录>`：它们的 `$here` 不再等于
 * 「脚本所在目录」，数据写到哪里由这个参数决定。临时生成的内联脚本（增量重建
 * 的 scan-targets）不吃这个参数 —— 它自己从 JSON 里读 kitDir。
 *
 * @param script - 脚本文件名或绝对路径。
 * @param timeoutMs - 超时毫秒数。
 * @returns `{ code, out, err }`。
 */
function runPs1(script, timeoutMs) {
  const file = resolveScript(script)
  const takesDataDir = !isAbsolute(script) || BUNDLED_SCRIPTS.includes(basename(script))
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]
  if (takesDataDir) args.push('-Dir', KIT_DIR)
  return new Promise((done) => {
    execFile(
      POWERSHELL,
      args,
      { cwd: KIT_DIR, timeout: timeoutMs || 900000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
        done({ code, out: String(stdout || ''), err: String(stderr || '') })
      },
    )
  })
}

/** 打开资源管理器并把窗口提到最前（提前台那段交给 PowerShell 的 P/Invoke）。 */
function openFolder(target) {
  return new Promise((done) => {
    execFile('explorer', [target], { windowsHide: false }, () => {
      execFile(
        POWERSHELL,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'open-folder.ps1'), target],
        { timeout: 20000, windowsHide: true },
        (error) => done(!error),
      )
    })
  })
}

/** ---- 人工标注（game-names.csv） ---- */

function parseLabelCsv(text) {
  const labels = new Map()
  // parseCsv() 返回的是「数组的数组」，必须自己拿第一行当表头建对象。
  // 之前这里直接读 row.Key —— 数组没有 .Key 属性，于是每一行都被 `if (!key) continue`
  // 跳过，labels 恒为空；接着 saveLabel() 往里塞一条再整体写回，
  // 就把整个 game-names.csv 抹成只剩一条。改动别人的数据之前必须这么小心。
  const matrix = parseCsv(text.replace(/^\uFEFF/, ''))
  if (matrix.length < 2) return labels
  const head = matrix[0]
  for (let i = 1; i < matrix.length; i += 1) {
    const cells = matrix[i]
    if (cells.length !== head.length) continue
    const row = {}
    for (let k = 0; k < head.length; k += 1) row[head[k]] = cells[k]
    const key = String(row.Key || '').trim()
    if (!key) continue
    labels.set(key, {
      Key: key,
      Name: String(row.Name || '').trim(),
      Alias: String(row.Alias || '').trim(),
      Genre: String(row.Genre || '').trim(),
    })
  }
  return labels
}

const INDEX_FIELDS = [
  'Game', 'Engine', 'SizeGB', 'MainExe', 'Exes', 'Aliases', 'Modded', 'HasTrans',
  'Path', 'Drive', 'RootIndex', 'Genre', 'DisplayName', 'Alias', 'Icon', 'IndexedAt',
]

function serializeCsv(fields, rows) {
  const esc = (value) => '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"'
  const lines = [fields.map(esc).join(',')]
  for (const row of rows) lines.push(fields.map((f) => esc(row[f])).join(','))
  return lines.join('\r\n') + '\r\n'
}

function serializeLabelCsv(labels) {
  return serializeCsv(LABEL_FIELDS, labels.values())
}

async function saveLabel(payload) {
  const game = String(payload.game || '').trim()
  if (!game) return { status: 400, body: { ok: false, message: '缺少 game（目录名）' } }
  const name = String(payload.name || '').trim()
  const alias = String(payload.alias || '').trim()
  const genre = String(payload.genre || '').trim()

  let labels = new Map()
  if (existsSync(LABEL_CSV)) {
    try {
      labels = parseLabelCsv(readFileSync(LABEL_CSV, 'utf8'))
    } catch (_badCsv) {
      labels = new Map()
    }
    // 安全阀：文件里明明有数据，却一条都没解析出来 —— 一定是解析逻辑坏了。
    // 这时候照着「空表 + 新增一条」写回去，等于把主人的改名表整个抹掉。
    // 宁可回 500 让人来看，也不能静默覆盖。
    let rawRows = 0
    try {
      rawRows = readFileSync(LABEL_CSV, 'utf8').split(/\r?\n/).filter((line) => line.trim()).length - 1
    } catch (_readFail) {
      rawRows = 0
    }
    if (rawRows > 0 && labels.size === 0) {
      return {
        status: 500,
        body: {
          ok: false,
          message: '解析 game-names.csv 失败（文件有 ' + rawRows + ' 行却读出 0 条），为防覆盖已中止，未写入任何内容',
        },
      }
    }
  }
  labels.set(game, { Key: game, Name: name, Alias: alias, Genre: genre })
  try {
    // utf-8-sig：主人双击用 Excel 打开时不乱码
    writeFileSync(LABEL_CSV, '\uFEFF' + serializeLabelCsv(labels), 'utf8')
  } catch (err) {
    return { status: 500, body: { ok: false, message: '写 game-names.csv 失败：' + err.message } }
  }
  const run = await runPs1(APPLY_SCRIPT, 300000)
  invalidateCache()
  pageCache = { stamp: '', html: '' }
  const ok = run.code === 0
  return {
    status: ok ? 200 : 500,
    body: {
      ok,
      message: ok ? '已保存并重建页面' : '已写进 game-names.csv，但重建页面失败',
      game, name, alias, genre,
      detail: ok ? '' : (run.err || run.out || '').trim().slice(-400),
    },
  }
}

/** ---- 重建 ---- */

const rebuildState = {
  running: false,
  step: 0,
  stepName: '',
  totalSteps: REBUILD_STEPS.length,
  startedAt: 0,
  seconds: 0,
  ok: false,
  message: '',
  rows: 0,
  detail: [],
}

function countIndexRows() {
  try {
    const text = readFileSync(join(KIT_DIR, 'index.csv'), 'utf8')
    return Math.max(0, text.split(/\r?\n/).filter((line) => line.trim()).length - 1)
  } catch (_noIndex) {
    return 0
  }
}

function snapshotRebuild() {
  const out = { ...rebuildState, detail: rebuildState.detail.slice() }
  if (out.running) out.seconds = Math.round((Date.now() - out.startedAt) / 100) / 10
  return out
}

function runRebuild() {
  if (rebuildState.running) return { started: false, message: '已经在重建中，请稍等' }
  rebuildState.running = true
  rebuildState.step = 0
  rebuildState.stepName = REBUILD_STEPS[0][1]
  rebuildState.startedAt = Date.now()
  rebuildState.seconds = 0
  rebuildState.ok = false
  rebuildState.message = ''
  rebuildState.rows = 0
  rebuildState.detail = []

  void (async () => {
    let ok = true
    let message = ''
    for (let i = 0; i < REBUILD_STEPS.length; i += 1) {
      const [, label, script] = REBUILD_STEPS[i]
      rebuildState.step = i + 1
      rebuildState.stepName = label
      const run = await runPs1(script)
      rebuildState.detail.push(script + ' exit=' + run.code)
      if (run.code !== 0) {
        ok = false
        message = script + ' 失败：' + (run.err || run.out || '').trim().slice(-300)
        break
      }
    }
    rebuildState.running = false
    rebuildState.ok = ok
    rebuildState.message = ok ? '重建完成' : message
    rebuildState.rows = countIndexRows()
    rebuildState.seconds = Math.round((Date.now() - rebuildState.startedAt) / 100) / 10
    invalidateCache()
    pageCache = { stamp: '', html: '' }
  })()

  return { started: true, message: '已开始重建' }
}

/** ---- 增量重建（L0 目录比对 / L1 只扫新增 / L2 目录+MainExe 变化检测） ---- */

const NOT_GAME_DIRS = new Set([
  'meta-inf', 'monster', 'save', 'translations', 'benti', 'bepinex',
  'managed', 'streamingassets', '_data', 'www', 'game', 'bin', 'data', 'lib',
])
// 目录指纹要跟 index.csv 放一起，不能放系统临时目录 ——
// Windows 清理临时文件（或换机）后这份指纹就没了，届时 314 条全被判为 dirty，
// 增量重建会静默退化成一次 60 秒的全量扫描，而且没人会知道为什么变慢。
const FAST_META_FILE = join(KIT_DIR, '.gamelib-fast-meta.json')

function toLocalDateStr(ms) {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseIndexedAtMs(indexedAt, indexCsvMtimeMs) {
  const raw = String(indexedAt || '').trim()
  if (!raw) return 0
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (m) {
    if (indexCsvMtimeMs > 0 && toLocalDateStr(indexCsvMtimeMs) === raw) return indexCsvMtimeMs
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime()
  }
  const t = Date.parse(raw)
  return Number.isFinite(t) ? t : 0
}

function findMainExeStat(gameDir, mainExeName, cachedExePath) {
  if (!mainExeName) return null
  const want = mainExeName.toLowerCase()
  const tryFile = (filePath) => {
    try {
      const st = statSync(filePath)
      return st.isFile() ? { path: filePath, stat: st } : null
    } catch {
      return null
    }
  }
  if (cachedExePath && basename(cachedExePath).toLowerCase() === want) {
    const hit = tryFile(cachedExePath)
    if (hit) return hit
  }
  const direct = tryFile(join(gameDir, mainExeName))
  if (direct) return direct

  // 某些引擎（如 Unreal）主程序在深层子目录，按层 BFS 最多探 5 层
  const queue = [{ dir: gameDir, depth: 0 }]
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isFile() && entry.name.toLowerCase() === want) {
        const hit = tryFile(full)
        if (hit) return hit
      } else if (depth < 5 && entry.isDirectory()) {
        queue.push({ dir: full, depth: depth + 1 })
      }
    }
  }
  return null
}

function isRowDirty(row, dirEntry, indexCsvMtimeMs, prevMeta) {
  const indexedAtMs = parseIndexedAtMs(row.IndexedAt, indexCsvMtimeMs)
  let dirStat
  try {
    dirStat = statSync(dirEntry.fullPath)
  } catch {
    return { dirty: true, dirMtimeMs: 0, exeInfo: null }
  }
  if (indexedAtMs <= 0) {
    return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo: null }
  }
  if (dirStat.mtimeMs > indexedAtMs) {
    return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo: null }
  }
  if (prevMeta && prevMeta.recordedAt >= indexedAtMs && dirStat.mtimeMs !== prevMeta.dirMtimeMs) {
    return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo: null }
  }

  // NTFS 原地覆盖文件或深层子目录改动不会改父目录 mtime，必须同步比对 MainExe 的 mtime + size
  const mainExe = String(row.MainExe || '').trim()
  if (!mainExe) {
    return { dirty: false, dirMtimeMs: dirStat.mtimeMs, exeInfo: null }
  }
  const exeInfo = findMainExeStat(dirEntry.fullPath, mainExe, prevMeta && prevMeta.exePath)
  if (!exeInfo) {
    return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo: null }
  }
  if (exeInfo.stat.mtimeMs > indexedAtMs) {
    return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo }
  }
  if (prevMeta && prevMeta.recordedAt >= indexedAtMs && prevMeta.mainExe === mainExe) {
    if (exeInfo.stat.mtimeMs !== prevMeta.mtimeMs || exeInfo.stat.size !== prevMeta.size) {
      return { dirty: true, dirMtimeMs: dirStat.mtimeMs, exeInfo }
    }
  }
  return { dirty: false, dirMtimeMs: dirStat.mtimeMs, exeInfo }
}

function loadFastMeta() {
  const data = readJson(FAST_META_FILE)
  if (data && typeof data === 'object' && data.entries && typeof data.entries === 'object') {
    return data.entries
  }
  return {}
}

function saveFastMeta(entries) {
  try {
    writeFileSync(FAST_META_FILE, JSON.stringify({ entries }), 'utf8')
  } catch {
    // 辅助快照写盘失败不影响主索引结果
  }
}

async function scanTargetsViaPs1(targets) {
  if (targets.length === 0) return []
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const inFile = join(tmpdir(), `dsh-gamelib-in-${stamp}.json`)
  const outFile = join(tmpdir(), `dsh-gamelib-out-${stamp}.json`)
  const ps1File = join(tmpdir(), `dsh-gamelib-scan-${stamp}.ps1`)

  const psScript = [
    `$ErrorActionPreference = 'Stop'`,
    `$inFile = '${inFile.replace(/'/g, "''")}'`,
    `$outFile = '${outFile.replace(/'/g, "''")}'`,
    String.raw`$cfg = [System.IO.File]::ReadAllText($inFile, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$here = $cfg.kitDir
# 判定规则（类型/别名/汉化/MOD）集中在 kit 目录的 game-meta.ps1，
# 和 build-index.ps1 共用同一份 —— 改规则只改那一个文件，增量重建不会跑偏。
. (Join-Path $here 'game-meta.ps1')
$MaxDepth = [int]$cfg.maxDepth
$iconDir = Join-Path $here 'icons'
if (-not (Test-Path -LiteralPath $iconDir)) { New-Item -ItemType Directory -Path $iconDir -Force | Out-Null }
$iconOk = $true
try { Add-Type -AssemblyName System.Drawing -ErrorAction Stop } catch { $iconOk = $false }

$engineLookup = @{}
$mapPath = Join-Path (Split-Path -Parent $here) 'game-engine-map.csv'
if (Test-Path -LiteralPath $mapPath) {
    foreach ($r in (Import-Csv -LiteralPath $mapPath -Encoding UTF8)) {
        $engineLookup[$r.Game] = $r.Engine
    }
}

$labelMap = @{}
$labelCsv = Join-Path $here 'game-names.csv'
if (Test-Path -LiteralPath $labelCsv) {
    foreach ($l in @(Import-Csv -LiteralPath $labelCsv -Encoding UTF8)) {
        $key = "$($l.Key)".Trim()
        if (-not $key) { continue }
        $labelMap[$key] = $l
        $m = [regex]::Match($key, '^(?i)(RJ\d+|VJ\d+)')
        if ($m.Success) { $labelMap[$m.Groups[1].Value.ToUpper()] = $l }
    }
}

$rows = New-Object System.Collections.Generic.List[object]
$junkExe = '(?i)^(unins\d*|uninstall|setup|install|vcredist|dxsetup|dxwebsetup|UnityCrashHandler\d*|UnityPlayer|crashreport|crashpad|notification_helper|7z|WinRAR|ffmpeg|curl|node|python|dotnet)\.exe$|(?i)(unins|CrashHandler|vcredist|dxsetup|vc_redist|ReiPatcher|AutoTranslator|XUnity|MelonLoader|Doorstop|BepInEx)'
$engineJunk = '(?i)^(created with|made with|built with|a gamemaker game|gamemaker|unity\b|unity[a-z]*$|unreal\b|unreal[a-z]*$|godot\b|rpg maker|rpg developer bakin|bakin|renpy|ren''py|wolf rpg|nw\.?js|electron|game$|application|product|default|mono|baselib|my game|untitled|test|player|[\uAC00-\uD7AF\u3130-\u318F])'
$mojibake = '[\uAC00-\uD7AF\u3130-\u318F\uE000-\uF8FF\u3200-\u33FF\u3400-\u4DBF]'

foreach ($t in @($cfg.targets)) {
    if (-not (Test-Path -LiteralPath $t.path)) { continue }
    $d = Get-Item -LiteralPath $t.path -Force
    $files = @(Get-ChildItem -LiteralPath $d.FullName -Recurse -Depth $MaxDepth -File -Force -ErrorAction SilentlyContinue)

    $sizeGB = 0
    try { $sizeGB = [math]::Round((($files | Measure-Object -Property Length -Sum).Sum) / 1GB, 2) } catch { $sizeGB = 0 }

    $allExes = @($files | Where-Object { $_.Extension -eq '.exe' })
    $exes = @($allExes | Where-Object { $_.Name -notmatch $junkExe } | Sort-Object Length -Descending)
    if ($exes.Count -eq 0) { $exes = @($allExes | Sort-Object Length -Descending) }
    $exeNames = ($exes | Select-Object -First 4 | ForEach-Object { $_.Name }) -join ';'
    $mainExe = if ($exes.Count -gt 0) { $exes[0].Name } else { '' }
    $mainExeFile = if ($exes.Count -gt 0) { $exes[0] } else { $null }

    $webEntry = $files | Where-Object { $_.Extension -eq '.html' -and $_.Length -gt 10MB } | Sort-Object Length -Descending | Select-Object -First 1
    $isWebGame = ($allExes.Count -eq 0 -and $null -ne $webEntry)
    if ($isWebGame) {
        $mainExe = $webEntry.Name
        $mainExeFile = $webEntry
    }

    if ($exes.Count -eq 0 -and $files.Count -lt 30) { continue }

    $rels = @($files | ForEach-Object { $_.FullName.Substring($d.FullName.Length).TrimStart('\','/') })
    $modded = Get-GameModded -RelativePaths $rels
    $hasTrans = Test-GameTranslated -Name $d.Name -RelativePaths $rels

    $engine = if ($engineLookup.ContainsKey($d.Name)) { $engineLookup[$d.Name] } else { 'unknown' }
    if ($isWebGame) { $engine = 'HTML/Web' }

    $genre = Get-GameGenre -Name $d.Name -Engine $engine -MainExe $mainExe -IsWebGame $isWebGame

    $displayName = ''
    $pn = ''
    $fd = ''
    $mainExeInfo = if ($exes.Count -gt 0) { $exes[0] } else { $null }
    if ($mainExeInfo) {
        try {
            $pn = "$($mainExeInfo.VersionInfo.ProductName)".Trim()
            if ($pn -and $pn -notmatch $engineJunk -and $pn -notmatch $mojibake) { $displayName = $pn }
        } catch { }
        if (-not $displayName) {
            try {
                $fd = "$($mainExeInfo.VersionInfo.FileDescription)".Trim()
                $fdBad = (-not $fd) -or ($fd -match $mojibake) -or ($fd -match $engineJunk) -or ($fd -match '(?i)(crash handler|crash report|gamemaker|rpg editor|wolf rpg|pixel game maker|mv player|(^|\.)player$|汉化工具|一键汉化|汉化包|thief|bakin|renpy|分享|汉化组|搬运|整理|赞助|资源|www\.|https?:)') -or ($fd.Length -lt 3) -or ($fd.Length -lt 6 -and $d.Name.Length -gt 10)
                if (-not $fdBad) { $displayName = $fd }
            } catch { }
        }
    }
    if (-not $displayName -and $mainExeInfo -and ($d.Name -match '^(?i)(RJ\d+|VJ\d+|\d{3,}|[a-z]{1,3}\d{2,})\b')) {
        $stem = [System.IO.Path]::GetFileNameWithoutExtension($mainExeInfo.Name)
        if ($stem -and $stem -notmatch '(?i)^(game|app|application|main|start|launcher|play|player|inject|nw|electron|baselib|unityplayer|unitycrashhandler\d*)$') { $displayName = $stem }
    }
    if (-not $displayName) {
        $displayName = $d.Name -replace '^\s*[\[【][^\]】]{1,12}[\]】]\s*', ''
        $displayName = $displayName -replace '(?i)\s*(DL|STEAM|Steam)?\s*官方(中文|繁体中文)?\s*[【\[][^】\]]*[】\]]\s*$', ''
        $displayName = $displayName -replace '(?i)\s*(汉化版|汉化|官方中文|中文版|简体中文|繁体中文|日文原版|生肉)\s*$', ''
        $displayName = $displayName -replace '(?i)\s+[vV]?\d+(\.\d+)+\s*([vV]er(?:sion)?)?\s*(Chs|CHS|chs|中文版?)?\s*$', ''
        $displayName = ($displayName -replace '\s{2,}', ' ').Trim()
    }
    if (-not $genre -and $displayName) {
        foreach ($k in 'SLG', 'RPG', 'ACT', 'ADV', 'AVG', 'SIM', 'PZL', 'STG', 'TAB', 'VR') {
            if ($displayName -match ('(?i)(^|[^A-Za-z])' + $k + '([^A-Za-z]|$)')) { $genre = $k; break }
        }
    }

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
        if (($c -replace '[\s_\-\.]','') -eq ($displayName -replace '[\s_\-\.]','')) { continue }
        if ($c -match '(?i)^(startup|launcher\d*|game\d*|new ?project.*|untitled.*|template.*)$') { continue }
        if ($c.Length -lt 4) { continue }
        $alias = $c
        break
    }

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

    $l = $labelMap[$d.Name.Trim()]
    if (-not $l) {
        $m = [regex]::Match($d.Name.Trim(), '^(?i)(RJ\d+|VJ\d+)')
        if ($m.Success) { $l = $labelMap[$m.Groups[1].Value.ToUpper()] }
    }
    if ($l) {
        if ("$($l.Name)".Trim()) { $displayName = "$($l.Name)".Trim() }
        if ("$($l.Alias)".Trim()) { $alias = "$($l.Alias)".Trim() }
        if ("$($l.Genre)".Trim()) { $genre = "$($l.Genre)".Trim() }
    }

    $rows.Add([pscustomobject]@{
        Game        = $d.Name
        Engine      = $engine
        SizeGB      = [string]$sizeGB
        MainExe     = $mainExe
        Exes        = $exeNames
        Aliases     = (Get-GameAliases -Name $d.Name)
        Modded      = $modded
        HasTrans    = $hasTrans
        Path        = $d.FullName
        Drive       = ([System.IO.Path]::GetPathRoot($d.FullName)).TrimEnd('\', '/')
        RootIndex   = [string]$t.rootIndex
        Genre       = $genre
        DisplayName = $displayName
        Alias       = $alias
        Icon        = $iconFile
        _exePath    = if ($mainExeFile) { $mainExeFile.FullName } else { '' }
    })
}

$enc = New-Object System.Text.UTF8Encoding($false)
# @($rows) 在 PS 5.1 上对 List[object] 会抛 ArgumentException「参数类型不匹配」，
# 必须先 ToArray() 再进 ConvertTo-Json；空 List 走这条路输出 [] 而不是 null。
$json = @{ items = $rows.ToArray() } | ConvertTo-Json -Depth 4 -Compress
[System.IO.File]::WriteAllText($outFile, $json, $enc)`,
  ].join('\r\n')

  try {
    writeFileSync(inFile, JSON.stringify({ kitDir: KIT_DIR, maxDepth: 5, targets }), 'utf8')
    writeFileSync(ps1File, '\uFEFF' + psScript, 'utf8')
    const run = await runPs1(ps1File)
    if (run.code !== 0) {
      throw new Error((run.err || run.out || '').trim().slice(-300) || `ps1 exit=${run.code}`)
    }
    const parsed = readJson(outFile)
    if (!parsed) return []
    return Array.isArray(parsed.items) ? parsed.items : parsed.items ? [parsed.items] : []
  } finally {
    for (const f of [inFile, outFile, ps1File]) {
      try { unlinkSync(f) } catch { /* ignore cleanup error */ }
    }
  }
}

async function runFastRebuild() {
  if (rebuildState.running) return { started: false, message: '已经在重建中，请稍等' }
  rebuildState.running = true
  rebuildState.step = 1
  rebuildState.totalSteps = 1
  rebuildState.stepName = '增量重建'
  rebuildState.startedAt = Date.now()
  rebuildState.seconds = 0
  rebuildState.ok = false
  rebuildState.message = ''
  rebuildState.rows = 0
  rebuildState.detail = []

  let added = 0
  let removed = 0
  let rescan = 0
  let unchanged = 0

  try {
    const indexFile = join(KIT_DIR, 'index.csv')
    const tmpFile = join(KIT_DIR, 'index.csv.tmp')
    let indexCsvMtimeMs = 0
    if (existsSync(indexFile)) {
      try { indexCsvMtimeMs = statSync(indexFile).mtimeMs } catch { indexCsvMtimeMs = 0 }
    }
    invalidateCache()
    const oldRows = loadRows()
    const prevMeta = loadFastMeta()
    const nextMeta = {}

    // L0：遍历所有库根的直接子目录，不存在的库根保留旧记录不移除
    const roots = loadRoots()
    const missingRoots = []
    const presentDirs = new Map()
    for (let ri = 0; ri < roots.length; ri += 1) {
      const rootPath = resolve(roots[ri])
      if (!existsSync(rootPath)) {
        missingRoots.push(rootPath)
        continue
      }
      let entries
      try {
        entries = readdirSync(rootPath, { withFileTypes: true })
      } catch {
        missingRoots.push(rootPath)
        continue
      }
      for (const entry of entries) {
        if (NOT_GAME_DIRS.has(entry.name.toLowerCase())) continue
        const fullPath = join(rootPath, entry.name)
        let isDir = entry.isDirectory()
        if (!isDir && entry.isSymbolicLink()) {
          try { isDir = statSync(fullPath).isDirectory() } catch { isDir = false }
        }
        if (!isDir) continue
        presentDirs.set(resolve(fullPath).toLowerCase(), {
          name: entry.name,
          fullPath,
          rootIndex: ri + 1,
        })
      }
    }

    const keptMissingRows = []
    const existingPresent = []
    const remainingDirs = new Map(presentDirs)

    for (const row of oldRows) {
      const rowPath = String(row.Path || '').trim()
      if (!rowPath) {
        removed += 1
        continue
      }
      const normPath = resolve(rowPath).toLowerCase()
      if (missingRoots.some((mr) => isInside(rowPath, mr))) {
        keptMissingRows.push(row)
        if (prevMeta[normPath]) nextMeta[normPath] = prevMeta[normPath]
        continue
      }
      const dirEntry = remainingDirs.get(normPath)
      if (!dirEntry) {
        removed += 1
        continue
      }
      remainingDirs.delete(normPath)
      existingPresent.push({ row, dirEntry, normPath })
    }

    const addedDirs = [...remainingDirs.values()]
    added = addedDirs.length

    // L2：检测已存在目录的 LastWriteTime 与 MainExe mtime+size
    const unchangedRows = []
    const rescanDirs = []
    const checkNowMs = Date.now()

    for (const { row, dirEntry, normPath } of existingPresent) {
      const check = isRowDirty(row, dirEntry, indexCsvMtimeMs, prevMeta[normPath])
      if (check.dirty) {
        rescanDirs.push(dirEntry)
      } else {
        unchangedRows.push(row)
        nextMeta[normPath] = {
          dirMtimeMs: check.dirMtimeMs,
          mainExe: String(row.MainExe || '').trim(),
          exePath: check.exeInfo ? check.exeInfo.path : '',
          mtimeMs: check.exeInfo ? check.exeInfo.stat.mtimeMs : 0,
          size: check.exeInfo ? check.exeInfo.stat.size : 0,
          recordedAt: checkNowMs,
        }
      }
    }

    rescan = rescanDirs.length
    unchanged = keptMissingRows.length + unchangedRows.length

    // L1：只扫描 added + dirty(rescan) 目录
    const toScan = [...addedDirs, ...rescanDirs]
    const scannedRaw = await scanTargetsViaPs1(toScan.map((d) => ({ path: d.fullPath, rootIndex: d.rootIndex })))
    const indexedIso = new Date().toISOString()
    const scanRecordedMs = Date.now()
    const scannedRows = []

    for (const item of scannedRaw) {
      const { _exePath, ...row } = item
      row.IndexedAt = indexedIso
      scannedRows.push(row)

      const normPath = resolve(row.Path).toLowerCase()
      let dirMtimeMs = 0
      try { dirMtimeMs = statSync(row.Path).mtimeMs } catch { dirMtimeMs = 0 }
      let exeMtimeMs = 0
      let exeSize = 0
      if (_exePath) {
        try {
          const st = statSync(_exePath)
          exeMtimeMs = st.mtimeMs
          exeSize = st.size
        } catch {
          exeMtimeMs = 0
          exeSize = 0
        }
      }
      nextMeta[normPath] = {
        dirMtimeMs,
        mainExe: String(row.MainExe || '').trim(),
        exePath: _exePath || '',
        mtimeMs: exeMtimeMs,
        size: exeSize,
        recordedAt: scanRecordedMs,
      }
    }

    const finalRows = [...keptMissingRows, ...unchangedRows, ...scannedRows]
    finalRows.sort((a, b) =>
      String(a.Game || '').localeCompare(String(b.Game || ''))
      || String(a.Path || '').localeCompare(String(b.Path || '')),
    )

    // 先写 index.csv.tmp 再原子 rename，沿用共享的 serializeCsv
    writeFileSync(tmpFile, '\uFEFF' + serializeCsv(INDEX_FIELDS, finalRows), 'utf8')
    renameSync(tmpFile, indexFile)
    saveFastMeta(nextMeta)
    invalidateCache()
    pageCache = { stamp: '', html: '' }

    if ((added > 0 || removed > 0 || rescan > 0) && finalRows.length > 0 && existsSync(join(KIT_DIR, 'build-library-html.ps1'))) {
      const htmlRun = await runPs1('build-library-html.ps1')
      rebuildState.detail.push('build-library-html.ps1 exit=' + htmlRun.code)
    }

    const seconds = Math.round((Date.now() - rebuildState.startedAt) / 100) / 10
    rebuildState.ok = true
    rebuildState.message = '增量重建完成'
    rebuildState.rows = finalRows.length
    rebuildState.seconds = seconds
    rebuildState.detail.unshift(`fast added=${added} removed=${removed} rescan=${rescan} unchanged=${unchanged}`)
    return { ok: true, mode: 'fast', added, removed, rescan, unchanged, seconds }
  } catch (err) {
    const seconds = Math.round((Date.now() - rebuildState.startedAt) / 100) / 10
    const message = String((err && err.message) || err)
    rebuildState.ok = false
    rebuildState.message = '增量重建失败：' + message
    rebuildState.seconds = seconds
    rebuildState.detail.push('fast error=' + message)
    return { ok: false, mode: 'fast', added, removed, rescan, unchanged, seconds, message }
  } finally {
    rebuildState.running = false
    rebuildState.totalSteps = REBUILD_STEPS.length
  }
}

/** ---- 路由定义 ---- */

/**
 * 真实 http origin，由 apply(ctx) 保存的 webServer 引用实时读出。
 *
 * 为什么需要它：桌面版（DSH NEXT）的主文档是 `dsh-app://app`，是 secure context。
 * 前端算不出真实端口（location.origin 只有 dsh-app://app），而侧栏 browser 又把
 * 「非 http/https」和「DSH 自己的 origin」全拒了（见 sidebar-browser/url.ts），
 * 所以桌面版唯一能打开本机页面的路是交给系统浏览器 —— 那边需要完整的
 * `http://127.0.0.1:<port>/gamelib/library.html`，端口只有 host 自己知道。
 *
 * 不在 apply 里一次性读取：webserver 的 getOrigin() 在监听绑定前会抛
 * `origin read before the listener bound a port`，而 apply 的时机早于端口就绪的可能性
 * 不能排除。每次请求现读，拿不到就返回空串（前端会据此安全放弃，不会打开死端口）。
 */
let webServerRef = null

function currentOrigin() {
  try {
    const value = webServerRef && typeof webServerRef.getOrigin === 'function' ? webServerRef.getOrigin() : ''
    return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : ''
  } catch (_originUnavailable) {
    return ''
  }
}

const PING_ROUTE = {
  kind: 'exact',
  path: '/gamelib/ping',
  resource: async (request) => {
    try {
      const host = request.headers.get('host') || ''
      if (!trustedHost(host)) {
        return jsonResponse(403, { ok: false, message: '拒绝：Host 不是本机回环地址：' + host })
      }
      const origin = corsOriginFor(request.headers)
      return jsonResponse(200, {
        ok: true,
        // 前端口只要这一项：拿到真实端口后交给侧栏 browser
        origin: currentOrigin(),
        // 独立端口的地址：侧栏 browser 必须用这个（换端口才绕得开宿主拦截）
        localOrigin: localOrigin(),
        kitDir: KIT_DIR,
        games: loadRows().length,
        roots: loadRoots(),
      }, origin)
    } catch (err) {
      return jsonResponse(500, { ok: false, message: String((err && err.message) || err) })
    }
  },
}

const PAGE_ROUTE = {
  kind: 'exact',
  path: '/gamelib/library.html',
  resource: async (request) => {
    try {
      const host = request.headers.get('host') || ''
      if (!trustedHost(host)) {
        return textResponse(403, '拒绝：Host 不是本机回环地址：' + host, 'text/plain')
      }
      const origin = corsOriginFor(request.headers)
      return textResponse(200, renderPage(), 'text/html', origin)
    } catch (err) {
      return textResponse(500, '页面渲染失败：' + String((err && err.message) || err))
    }
  },
}

const ICON_ROUTE = {
  kind: 'prefix',
  path: '/gamelib/icons',
  resource: async (request) => {
    try {
      const host = request.headers.get('host') || ''
      if (!trustedHost(host)) return textResponse(403, '拒绝：Host 不是本机回环地址')
      const origin = corsOriginFor(request.headers)
      const url = new URL(request.url)
      const raw = url.pathname.slice('/gamelib/icons/'.length)
      const name = decodeURIComponent(raw)
      // 只认「一串十六进制 + .png」，`../` 与绝对路径都过不了
      if (!/^[a-f0-9]{1,64}\.png$/i.test(name)) return textResponse(400, '非法的图标名', undefined, origin)
      const file = join(KIT_DIR, 'icons', name)
      if (!existsSync(file)) return textResponse(404, '没有这个图标', undefined, origin)
      return new Response(readFileSync(file), {
        status: 200,
        headers: pageHeaders({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' }, origin),
      })
    } catch (err) {
      return textResponse(500, '读图标失败：' + String((err && err.message) || err))
    }
  },
}

/** `/label` 是 POST，而 resource 只应答 GET/HEAD —— 这里必须用 handler。 */
const API_ROUTE = {
  kind: 'prefix',
  path: '/gamelib/api',
  handler: async (req, res) => {
    // CORS 头只在「Host 是本机 且 Origin 可信」时回。
    // 单独看 Origin 不够：DNS rebinding 时 Host 是攻击者域名，而 Origin 也可能
    // 被构造成 localhost 形状；那种请求已被 rejectCrossSite 拦掉，但它走的是
    // 同一个 send，所以 ACAO 也要把 Host 纳入判断，否则 403 响应里仍会带出
    // 一个本不该出现的 ACAO 头。
    const origin = corsOriginFor(req.headers)

    const send = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, {
        ...pageHeaders({ 'Content-Type': 'application/json; charset=utf-8' }, origin),
        'Content-Length': Buffer.byteLength(body),
      })
      res.end(body)
    }

    if (req.method === 'OPTIONS') {
      // 不在白名单就不给 CORS 头，预检自然失败，浏览器不会发真正的请求
      res.writeHead(204, pageHeaders(undefined, origin))
      res.end()
      return
    }

    // 第一道：Host / Sec-Fetch-Site / Origin。
    // 具体端点是不是要 POST，在各自分支里用 needPost=true 再判一次。
    if (rejectCrossSite(req, send)) return

    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const path = url.pathname

    try {
      if (path === '/gamelib/api/label') {
        if (rejectCrossSite(req, send, true)) return
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        let payload
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch (_badJson) {
          return send(400, { ok: false, message: '请求体不是合法 JSON' })
        }
        const result = await saveLabel(payload)
        return send(result.status, result.body)
      }

      if (path === '/gamelib/api/open') {
        // 写操作只收 POST：GET 能被 <img>/<a> 静默触发
        if (rejectCrossSite(req, send, true)) return
        // path 从 JSON body 读；兼容旧的 ?path= 查询串（POST 时也能带）
        let openPayload = {}
        try {
          const chunks = []
          for await (const chunk of req) chunks.push(chunk)
          if (chunks.length > 0) openPayload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch (_badJson) {
          return send(400, { ok: false, message: '请求体不是合法 JSON' })
        }
        const target = String(openPayload.path || url.searchParams.get('path') || '').trim()
        if (!target) return send(400, { ok: false, message: '缺少 path 参数' })
        if (!existsSync(target)) return send(400, { ok: false, message: '文件夹不在了（可能是移动硬盘没插）：' + target })
        if (!insideAnyRoot(target)) return send(400, { ok: false, message: '不在任何库根目录下：' + target })
        const raised = await openFolder(target)
        return send(200, {
          ok: true,
          message: raised ? '已打开' : '已打开（窗口已启动，没抓到前台，可能被别的窗口挡住）',
          path: target,
        })
      }

      if (path === '/gamelib/api/rebuild') {
        // 写操作只收 POST：GET 能被 <img>/<a> 静默触发
        if (rejectCrossSite(req, send, true)) return
        return send(200, { ok: true, ...runRebuild(), state: snapshotRebuild() })
      }

      if (path === '/gamelib/api/rebuild/fast') {
        // 写操作只收 POST：GET 能被 <img>/<a> 静默触发
        if (rejectCrossSite(req, send, true)) return
        const result = await runFastRebuild()
        if (result.started === false) return send(200, result)
        return send(result.ok ? 200 : 500, result)
      }

      if (path === '/gamelib/api/rebuild/status') {
        return send(200, { ok: true, state: snapshotRebuild() })
      }

      // 客户端诊断落点：侧栏 tab 注册、面板 seat 绑定这类动作在界面上是静默的，
      // 成功失败都看不出区别，client 端的 console 也不进 host 日志。
      // 让它们打到这里，写一行 log 就能在 desktop-next.log 里确认。
      if (path === '/gamelib/api/diag') {
        // 和其它写端点一样走守卫（含 405），反重力指出这里原来是手写判断，容易漏
        if (rejectCrossSite(req, send, true)) return
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        let payload = {}
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch (_badJson) {
          payload = { raw: Buffer.concat(chunks).toString('utf8').slice(0, 200) }
        }
        console.log('[gamelib][client-diag] ' + JSON.stringify(payload))
        return send(200, { ok: true })
      }

      return send(404, { ok: false, message: '未知端点：' + path })
    } catch (err) {
      return send(500, { ok: false, message: String((err && err.message) || err) })
    }
  },
}

/** ---- 独立端口（给侧栏 browser 用） ---- */

/**
 * 为什么要单独起一个 HTTP 服务，而不是让侧栏直接访问 webServer 的端口：
 *
 * DSH 桌面版的侧栏 browser 是个 Electron `<webview>`，它的会话装了
 * `webRequest.onBeforeRequest`（resources/app/lib/browser-guests-*.js:180-190）：
 *
 *   isApplicationHost(url) {
 *     return hostOrigins().some((value) => {
 *       const host = new URL(value)
 *       return url.port === host.port && (url.hostname === host.hostname || [
 *         'localhost', '127.0.0.1', '[::1]'
 *       ].includes(url.hostname))
 *     })
 *   }
 *
 * 命中就 `cancel: true` —— 也就是「端口与宿主相同 + 本机地址」一律拒。
 * 这是宿主防自我嵌套的硬限制，**与路径无关，改任何 URL 写法都没用**。
 *
 * 所以侧栏唯一能打开本机页面的办法是**换一个端口**：只要 url.port 与
 * DSH 的端口不同，就绕开这条判断。Python 时代的 8899 能work，正是这个原因。
 *
 * 这个服务跟着插件走：DSH 一启动就起，插件卸载（含热重载）时就关，
 * 不需要计划任务、也不会像 Python 那样被 Electron 退出顺带杀掉又没人拉起。
 */
const LOCAL_PORT_CANDIDATES = [8899, 8900, 8901, 8902, 8903]

let localServer = null
let localPort = 0

/** 按 kind/path 找出该处理这次请求的路由。 */
function matchRoute(pathname) {
  for (const route of [PING_ROUTE, PAGE_ROUTE, ICON_ROUTE, API_ROUTE]) {
    if (route.kind === 'exact') {
      if (route.path === pathname) return route
    } else if (pathname === route.path || pathname.startsWith(route.path + '/')) {
      return route
    }
  }
  return undefined
}

/**
 * 把 Node 的 req/res 转给已有的路由定义，避免两套实现走岔。
 *
 * `resource` 路由吃的是标准 `Request`/`Response`（只应答 GET/HEAD），
 * `handler` 路由吃的是原生 `req`/`res` —— 分别原样转过去。
 */
async function dispatchLocal(req, res) {
  let pathname = '/'
  try {
    pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
  } catch (_badUrl) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('bad url')
    return
  }

  const route = matchRoute(pathname)
  if (route === undefined) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found: ' + pathname)
    return
  }

  // handler 形式：直接把原生对象交出去，它自己写响应。
  if (typeof route.handler === 'function') {
    await route.handler(req, res)
    return
  }

  if (typeof route.resource !== 'function') {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('route has neither handler nor resource')
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('method not allowed')
    return
  }

  const request = new Request('http://127.0.0.1' + (req.url || '/'), {
    method: req.method,
    headers: req.headers,
  })
  const response = await route.resource(request)
  const headers = {}
  response.headers.forEach((value, key) => { headers[key] = value })
  const body = Buffer.from(await response.arrayBuffer())
  if (headers['content-length'] === undefined) headers['content-length'] = String(body.length)
  res.writeHead(response.status, headers)
  if (req.method === 'HEAD') res.end()
  else res.end(body)
}

/**
 * 起独立端口。8899 优先（主人的旧习惯、也方便记忆），被占用就依次往后试，
 * 全被占用时交给系统分配（port 0）。
 * @returns {Promise<number>} 实际监听的端口，失败为 0。
 */
function startLocalServer() {
  return new Promise((done) => {
    const attempt = (index) => {
      const server = createServer((req, res) => {
        dispatchLocal(req, res).catch((err) => {
          try {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('internal error: ' + String((err && err.message) || err))
          } catch (_alreadySent) { /* response already finished */ }
        })
      })

      const onError = () => {
        try { server.close() } catch (_closeFail) { /* never listened */ }
        const port = LOCAL_PORT_CANDIDATES[index]
        if (port === undefined) {
          // 全被占：让系统挑一个空闲端口，功能优先
          const fallback = createServer((req, res) => {
            dispatchLocal(req, res).catch(() => { try { res.writeHead(500); res.end() } catch (_e) { /* sent */ } })
          })
          fallback.once('error', () => done(0))
          fallback.listen(0, '127.0.0.1', () => {
            localServer = fallback
            localPort = fallback.address().port
            done(localPort)
          })
          return
        }
        attempt(index + 1)
      }

      server.once('error', onError)
      server.listen(LOCAL_PORT_CANDIDATES[index] ?? 0, '127.0.0.1', () => {
        server.removeListener('error', onError)
        localServer = server
        localPort = server.address().port
        done(localPort)
      })
    }
    attempt(0)
  })
}

/** 侧栏该打开的本机地址；独立端口还没起来时返回空串。 */
function localOrigin() {
  return localPort > 0 ? 'http://127.0.0.1:' + String(localPort) : ''
}

/** ---- 工具 ---- */
export function apply(ctx) {
  // 先把数据目录和规则脚本准备好。别人刚装上时 ~/.dsh-gamelib 还不存在，
  // 不先建目录，后面每次读写都会撞 ENOENT，而报错信息对用户毫无意义。
  const setup = ensureKitDir()
  if (setup.copied.length > 0) {
    console.log('[dsh-gamelib] 首次运行：已在 ' + KIT_DIR + ' 准备好 ' + setup.copied.join('、'))
  }
  // ctx.tools.register() 本身就是一个 cordis effect：它返回的 disposer 会被挂到当前插件的
  // fiber 上，插件卸载 / 热重载时自动注销。所以这里既不用手动收集，也不用监听 dispose 事件。

  // HTTP 路由同理：register() 也返回 disposer，同样由 fiber 自动回收。
  // 四个注册点：/gamelib/ping、/gamelib/library.html、/gamelib/icons/、/gamelib/api/

  // 只存引用，不在这里读 getOrigin()：端口可能还没绑定，此刻读会抛
  // `origin read before the listener bound a port`。currentOrigin() 每次请求现读。
  webServerRef = ctx.webServer

  // 独立端口的服务：侧栏 browser 只能打开「端口与 DSH 不同」的地址，
  // 所以这里自己起一份；插件卸载 / 热重载时随 effect 一起关掉。
  ctx.effect(() => {
    // 热重载竞态：startLocalServer() 是异步的（listen 要等回调）。若插件在它
    // resolve 之前就被卸载，cleanup 看到的 localServer 还是 null，服务器起来
    // 之后就没人关了 —— 每热重载一次泄漏一个 listener。disposed 标志把这条堵上。
    let disposed = false

    void startLocalServer().then((port) => {
      if (disposed) {
        // 起来得太晚：立刻自己拆掉，不留残留
        if (localServer !== null) {
          try { localServer.close() } catch (_closeFail) { /* already closed */ }
          localServer = null
          localPort = 0
        }
        return
      }
      if (port > 0) {
        console.log('[dsh-gamelib] 侧栏入口 http://127.0.0.1:' + String(port) + '/gamelib/library.html')
      } else {
        console.warn('[dsh-gamelib] 独立端口全部占用，侧栏入口不可用（/gamelib/* 仍可经 DSH 端口访问）')
      }
    })

    return () => {
      disposed = true
      if (localServer !== null) {
        try { localServer.close() } catch (_closeFail) { /* already closed */ }
        localServer = null
        localPort = 0
      }
    }
  }, 'gamelib: standalone http server')

  ctx.webServer.register(PING_ROUTE)
  ctx.webServer.register(PAGE_ROUTE)
  ctx.webServer.register(ICON_ROUTE)
  ctx.webServer.register(API_ROUTE)

  ctx.tools.register({
      name: 'gamelib_search',
      description:
        '在主人本地的 PC 游戏库里搜索游戏（库根由 game-library-index 扫描）。可按关键词、引擎、类型、体积区间、汉化、MOD 过滤，返回游戏名与所在路径。',
      // 注意：ctx.tools.register() 接的是 ToolDefinition，它的 parameters 必须是
      // 「标准 JSON Schema 对象」（dsh-llm/src/types.ts:527 注释写的就是 JSON Schema object），
      // 不是 defineTool() 那种 { 属性名: {...} } 的 DSL 映射。所以这里要显式写
      // type / properties / additionalProperties，否则模型收到的参数 schema 是残缺的。
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '关键词：匹配游戏名 / 真名 / 灰名 / 引擎 / 主程序 / 路径。留空表示不用关键词过滤',
          },
          engine: { type: 'string', description: '按引擎过滤（模糊匹配），如 Unity、Unreal、RPG、HTML' },
          genre: { type: 'string', description: '按类型标签过滤（模糊匹配），如 3D、RPG、SLG' },
          minGB: { type: 'number', description: '体积下限（GB）' },
          maxGB: { type: 'number', description: '体积上限（GB）' },
          translated: {
            type: 'boolean',
            description: 'true = 只看有汉化的；false = 只看没汉化的；不传 = 不限',
          },
          modded: { type: 'boolean', description: 'true = 只看改过 BepInEx 的；不传 = 不限' },
          limit: { type: 'integer', description: '最多返回多少条，默认 20，上限 100' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => renderText(value),
      },
      execute: async (args, exec) => {
        exec.signal.throwIfAborted()
        const rows = loadRows()
        // 关键词按空白拆开，逐词 AND：`3D 催眠` 要能命中 `[3D]催眠社畜`（两词分别出现，不连续）
        const qParts = String(args.query || '')
          .split(/[\s\u3000]+/)
          .filter(Boolean)
          .map((part) => norm(part))
        const engine = norm(args.engine)
        const genre = norm(args.genre)
        const minGB = typeof args.minGB === 'number' ? args.minGB : undefined
        const maxGB = typeof args.maxGB === 'number' ? args.maxGB : undefined
        const wantTrans = typeof args.translated === 'boolean' ? args.translated : undefined
        const wantMod = typeof args.modded === 'boolean' ? args.modded : undefined
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 100)

        const hits = []
        let totalSizeGB = 0
        let translatedCount = 0
        let moddedCount = 0
        for (const row of rows) {
          if (qParts.length > 0) {
            const hay = haystack(row)
            if (!qParts.every((part) => hay.includes(part))) continue
          }
          if (engine && !norm(row.Engine).includes(engine)) continue
          if (genre && !norm(row.Genre).includes(genre)) continue
          const gb = sizeOf(row)
          if (minGB !== undefined && !(gb >= minGB)) continue
          if (maxGB !== undefined && !(gb <= maxGB)) continue
          const trans = truthy(row.HasTrans)
          const mod = truthy(row.Modded)
          if (wantTrans !== undefined && trans !== wantTrans) continue
          if (wantMod !== undefined && mod !== wantMod) continue
          hits.push(row)
          totalSizeGB += gb
          if (trans) translatedCount += 1
          if (mod) moddedCount += 1
        }
        hits.sort((a, b) => String(a.Game || '').localeCompare(String(b.Game || '')))
        const picked = hits.slice(0, limit)
        return {
          kitDir: KIT_DIR,
          totalInLibrary: rows.length,
          matched: hits.length,
          returned: picked.length,
          totalSizeGB: Math.round(totalSizeGB * 10) / 10,
          translatedCount,
          moddedCount,
          items: picked.map(shape),
        }
      },
    })

  ctx.tools.register({
      name: 'gamelib_info',
      description:
        '查某个游戏的完整档案：安装路径、引擎、体积、主程序、真名、灰名（别名）、类型标签、是否汉化 / 改过 MOD。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '游戏名，支持模糊匹配（也会匹配真名和灰名）' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => renderText(value),
      },
      execute: async (args, exec) => {
        exec.signal.throwIfAborted()
        const rows = loadRows()
        if (rows.length === 0) {
          return { error: '索引为空或读不到 index.csv：' + join(KIT_DIR, 'index.csv') }
        }
        const found = findOne(rows, args.name)
        if (found.error) return { error: found.error }
        return shape(found.row)
      },
    })

  ctx.tools.register({
      name: 'gamelib_open',
      description: '用资源管理器打开某个游戏所在的文件夹（并把它激活到最前）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '游戏名，支持模糊匹配' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => renderText(value),
      },
      execute: async (args, exec) => {
        exec.signal.throwIfAborted()
        const rows = loadRows()
        const found = findOne(rows, args.name)
        if (found.error) return found.error
        const target = String(found.row.Path || '')
        if (!target) return '这条记录没有路径'
        if (!existsSync(target)) return '文件夹不在了（可能是移动硬盘没插）：' + target
        if (!insideAnyRoot(target)) {
          return '拒绝打开：该路径不在任何库根目录下：' + target
        }
        await new Promise((done) => {
          execFile('explorer', [target], { windowsHide: false }, () => done())
        })
        return '已打开：' + target
      },
    })

  // 不需要在这里做清理：register() 返回的 disposer 已经由 cordis 挂到本插件的 fiber 上，
  // 卸载 / 热重载时框架会自己调用。
}

/** 供将来的 /gamelib/api/ 路由复用：写盘之后调它，避免读到旧缓存。 */
export { invalidateCache, loadRows, loadRoots, findOne, shape, insideAnyRoot }
