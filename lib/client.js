window.__ModuleLoader__.load({
	id: "dsh-gamelib",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");

		/** 插件托管页面的路径（host 面就是 dsh-gamelib 的四条 /gamelib/* 路由）。 */
		const LIBRARY_PATH = "/gamelib/library.html";

		/**
		 * 拿到「侧栏能打开的本机地址」。
		 *
		 * 必须用 `/gamelib/ping` 返回的 `localOrigin`，也就是 dsh-gamelib
		 * 自己起的那个独立端口（8899 起）。原因：
		 *
		 * DSH 桌面版侧栏 browser 是 Electron `<webview>`，它的会话装了
		 * `webRequest.onBeforeRequest`（browser-guests-*.js:180-190）：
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
		 * 命中就 `cancel: true`。**只看端口，和路径无关** —— 所以 DSH 自己那个
		 * 端口上的页面在侧栏里永远打不开，换任何 URL 写法都没用。
		 * 换成 8899 这种不同的端口就绕开了，Python 时代能work正是这个原因。
		 *
		 * 浏览器版（location.origin 本身是 http）没有这层限制，直接用自身 origin。
		 *
		 * @returns 形如 `http://127.0.0.1:8899`，拿不到时返回空串。
		 */
		async function resolveHttpOrigin() {
			// 桌面版：问 host 要独立端口。这一步必须排在 location 判断之前 ——
			// 主文档是 dsh-app://app，它的 origin 拿去给侧栏会被拦。
			try {
				const res = await fetch("/gamelib/ping", { cache: "no-store" });
				if (res.ok) {
					const data = await res.json();
					if (data && typeof data.localOrigin === "string" && /^https?:\/\//i.test(data.localOrigin)) {
						return data.localOrigin;
					}
				}
			} catch (_noHost) { /* 浏览器版可能没有这个协议处理器 */ }
			// 浏览器版：自身 origin 就是真的 http，端口天然与 DSH 无关
			try {
				const loc = typeof location !== "undefined" ? location : undefined;
				const current = loc !== undefined && loc.origin ? loc.origin : "";
				if (/^https?:/i.test(current)) return current;
			} catch (_noLocation) { /* fall through */ }
			return "";
		}

		/**
		 * 桌面版是否还算「必须交给系统浏览器」。
		 *
		 * 只有在**拿不到独立端口**时才成立：那时地址只能是 DSH 自己的端口，
		 * 侧栏一定会拦。拿到独立端口后侧栏能正常打开，不需要这条降级。
		 *
		 * 注意：不要用「location.origin 不是 http」来判断。侧栏 browser 是独立的
		 * Electron guest，不是 iframe，不受 secure-context 混合内容限制 ——
		 * 早先按 iframe 去推断，才误以为桌面版只能走系统浏览器。
		 *
		 * @param url - 已经解析好的地址。
		 * @returns 拿不到地址、或地址与 DSH 同端口时为 true。
		 */
		function needsSystemBrowser(url) {
			if (!url) return true;
			try {
				const loc = typeof location !== "undefined" ? location : undefined;
				const current = loc !== undefined && loc.origin ? loc.origin : "";
				if (!/^https?:/i.test(current)) return false;
				return new URL(url).origin === new URL(current).origin;
			} catch (_noUrl) {
				return false;
			}
		}

		/**
		 * 每次打开都带新的查询串。
		 *
		 * 页面本身无状态，稳定地址没有收益；反过来，webview 会按同一地址回放上一份
		 * 文档 —— 那正是磁盘上的文件已经重建、屏幕上却还挂着旧版本的来由。
		 * 每次换地址，强制真读当前文件。
		 *
		 * @returns 完整地址，拿不到 origin 时返回空串。
		 */
		async function libraryUrl() {
			const origin = await resolveHttpOrigin();
			if (!origin) return "";
			return origin + LIBRARY_PATH + "?v=" + Date.now();
		}

		/**
		 * 把客户端的一次性诊断送到 host 日志。
		 *
		 * 为什么需要它：侧栏 tab 注册、面板 seat 绑定这些都是**静默**的 ——
		 * 成功了界面上多一个卡片，失败了什么都不发生，两边都看不出区别。
		 * client 端的 console.log 也不会进 desktop-next.log（只有未捕获异常会）。
		 * 所以凡是「注册成功与否必须知道」的地方，都往 host 打一条。
		 *
		 * 地址走 `dsh-app://app/gamelib/api/diag`：该协议的 forwardWebRequest
		 * 分支会把它转给真正的 http host。失败一律静默，诊断不能拖累功能。
		 *
		 * @param payload - 要记录的字段。
		 */
		function reportDiag(payload) {
			try {
				void fetch("/gamelib/api/diag", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload)
				}).catch(() => {});
			} catch (_noFetch) { /* 诊断永远不该影响主流程 */ }
		}

		/** Plugin context captured in apply(); the click handler resolves services lazily. */
		let pluginCtx = null;

		/**
		 * 侧栏服务，由 `ctx.inject(...)` 回调在服务就绪时填进来。
		 *
		 * 为什么不用 `ctx.get()`：客户端 Context 的服务是走 inject 解析的，
		 * `get()` 在客户端拿不到这些服务（返回 undefined 而不是抛错），于是
		 * apply 里那句 `if (tabs === undefined) return` 永远命中 —— 面板从来没
		 * 注册成功过，点击只能退回系统浏览器。
		 *
		 * 也为什么不写进模块级 `inject` 数组：那样服务缺失会让整个插件不加载，
		 * 连胶囊和三个工具都一起没了。`ctx.inject(deps, cb)` 是延迟注入：
		 * 服务就绪才跑回调，缺失就安静不跑，代价只落在面板本身。
		 */
		let sidebarSvc;
		let sidebarTabsSvc;

		/**
		 * 侧栏控制器。
		 *
		 * `sidebarRight` 走模块级 inject（硬注入）：宿主自己的 `dsh-client-ui-chat`
		 * 也是这么写的（apply.ts:80-83 `'sidebarRight'` 就在 inject 数组里），
		 * 说明它是 DSH 的基础服务，缺失时侧栏本身也没了。
		 *
		 * `sidebarRightTabs` 不硬注入：chat 那边同样只靠 `ctx.get()` 取它
		 * （`ctx.get('sidebarRightTabs')?.get('browser')`），我们也照办 ——
		 * 它只在注册面板时用得到，拿不到就少一个面板，不该拖垮整个插件。
		 */
		function sidebar() {
			if (sidebarSvc !== undefined) return sidebarSvc;
			try {
				return pluginCtx?.sidebarRight;
			} catch (_unresolved) {
				return undefined;
			}
		}
		/**
		 * Whether the right column is currently showing its panel.
		 *
		 * `focus()` only sets the active tab inside an on-screen surface and never
		 * expands the column (see service.ts `focus`), so focusing while the
		 * column is collapsed looks like nothing happened. Unknown reads as
		 * collapsed, which routes the click through `openTab` — that path expands.
		 *
		 * @returns `true` while the panel is expanded.
		 */
		function isExpanded() {
			try {
				return sidebar()?.isExpanded?.() === true;
			} catch (_noApi) {
				return false;
			}
		}

		/**
		 * 打开游戏库。
		 *
		 * **首选自己的 `gamelib` 面板**（和侧栏「开始页」那张卡片走同一条路）。
		 *
		 * 为什么不再用宿主的 `browser` 类型：那是带地址栏的 webview，看起来就像开了
		 * 个浏览器；而 guide 卡片打开的是我们自己的 GamelibPanel（iframe srcdoc），
		 * 两者观感不一致。既然面板已经能正常注册，就统一走它，端口那套只留作兜底。
		 *
		 * 三层回退，保证「点了总能看到东西」：
		 *   1. `gamelib` 面板（首选，无地址栏）
		 *   2. `browser` 标签（独立端口，带地址栏但至少是侧栏）
		 *   3. 系统浏览器（最后兜底）
		 */
		async function openLibrary() {
			const svc = sidebar();
			const canOpen = svc !== undefined && typeof svc.openTab === "function";

			// 1. 自己的面板
			if (canOpen) {
				try {
					svc.openTab(TAB_KIND, {});
					return;
				} catch (error) {
					console.warn("[dsh-gamelib-button] openTab('" + TAB_KIND + "') 失败，尝试 browser 标签", error);
				}
			}

			// 2. 侧栏 browser（需要独立端口；端口与 DSH 不同才不会被 isApplicationHost 拦）
			const url = await libraryUrl();
			if (url && !needsSystemBrowser(url) && canOpen) {
				try {
					svc.openTab("browser", { params: { url } });
					return;
				} catch (error) {
					console.warn("[dsh-gamelib-button] openTab('browser') 也失败，改用系统浏览器", error);
				}
			}

			// 3. 系统浏览器
			if (!url) {
				console.warn("[dsh-gamelib-button] 拿不到本机地址，游戏库打不开（/gamelib/ping 没返回 localOrigin？）");
				return;
			}
			try {
				window.open(url, "_blank", "noopener,noreferrer");
			} catch (error) {
				console.warn("[dsh-gamelib-button] window.open failed", error);
			}
		}

		/**
		 * Sessions allowed to show the pill. **An empty list means every session.**
		 *
		 * 原来这里写死的是开发时那一个会话（c896e791-…，当天凌晨 0:36 的旧会话），
		 * 于是 isAllowed() 在任何新会话里都恒为 false，胶囊永远 return null —— 看起来像
		 * 「插件没加载」，其实是白名单把自己锁死了。
		 * 现在默认放开：真要限制就在 devtools 里往 localStorage 的
		 * dsh-gamelib-sessions 写一个非空数组（__dshGamelib.add(...)）。
		 */
		const WHITELIST_KEY = "dsh-gamelib-sessions";

		/** 空数组 = 所有会话都显示胶囊。 */
		const DEFAULT_SESSIONS = [];

		let whitelistCache;

		/** Session ids the pill is visible in. */
		function sessions() {
			if (whitelistCache !== undefined) return whitelistCache;
			let list = DEFAULT_SESSIONS;
			try {
				const raw = window.localStorage.getItem(WHITELIST_KEY);
				if (raw !== null) {
					const parsed = JSON.parse(raw);
					if (Array.isArray(parsed)) list = parsed.map(value => String(value));
				}
			} catch (_unavailable) { /* keep the default list */ }
			whitelistCache = list;
			return list;
		}

		/** Replace the list, then let the next render read it back. */
		function storeSessions(list) {
			whitelistCache = list;
			try {
				window.localStorage.setItem(WHITELIST_KEY, JSON.stringify(list));
			} catch (_unavailable) { /* the in-memory copy still covers this session */ }
			return list.slice();
		}

		/**
		 * Session ids may arrive either bare (`c896e…`) or with the on-disk
		 * `session-` prefix, so both sides are compared without it.
		 */
		function bareSession(id) {
			const value = String(id);
			return value.startsWith("session-") ? value.slice("session-".length) : value;
		}

		/** True while the pill belongs in this session. */
		function isAllowed(sessionId) {
			const list = sessions();
			// 空名单 = 不限会话：所有 session 都显示（默认行为）
			if (list.length === 0) return true;
			if (sessionId === undefined || sessionId === null) return false;
			const wanted = bareSession(sessionId);
			return list.some(value => bareSession(value) === wanted);
		}

		/** Devtools handle for editing the list without a rebuild. */
		function exposeWhitelistApi() {
			try {
				window.__dshGamelib = {
					list: () => sessions().slice(),
					add: id => {
						const next = sessions().slice();
						if (!next.includes(String(id))) next.push(String(id));
						return storeSessions(next);
					},
					remove: id => storeSessions(sessions().filter(value => value !== String(id))),
					reset: () => storeSessions(DEFAULT_SESSIONS.slice())
				};
			} catch (_noWindow) { /* nothing to hang the handle on */ }
		}

		/**
		 * The dock is a full-column flex column, so a row here starts at the
		 * column edge rather than at the input card. Borrow the conversation's
		 * own geometry variables so the pill lines up with the card's left edge
		 * at every viewport — the same cap the hero input card uses.
		 */
		const ROW_STYLE = {
			display: "flex",
			alignItems: "center",
			justifyContent: "flex-start",
			boxSizing: "border-box",
			alignSelf: "center",
			width: "min(var(--dsh-composer-card-max-width, 100%), 100%)",
			padding: "0"
		};

		const BUTTON_STYLE = {
			display: "inline-flex",
			alignItems: "center",
			alignSelf: "flex-start",
			gap: "4px",
			height: "20px",
			padding: "0 7px",
			margin: "0",
			font: "inherit",
			fontSize: "11px",
			lineHeight: "1",
			color: "inherit",
			cursor: "pointer",
			background: "color-mix(in srgb, currentColor 7%, transparent)",
			border: "1px solid color-mix(in srgb, currentColor 18%, transparent)",
			borderRadius: "999px",
			opacity: "0.85",
			whiteSpace: "nowrap",
			flex: "0 0 auto"
		};

		const ICON_STYLE = { fontSize: "11px", lineHeight: "1" };

		/** Set once the "no sessionId" warning has been emitted. */
		let warnedNoSession = false;

		/** The pill's markup, independent of which session shows it. */
		function Pill() {
			return react.createElement(
				"div",
				{ style: ROW_STYLE },
				react.createElement(
					"button",
					{
						type: "button",
						"data-dsh-gamelib-button": "",
						title: "在侧边栏打开游戏库索引",
						onClick: openLibrary,
						style: BUTTON_STYLE
					},
					react.createElement("span", { style: ICON_STYLE }, "\uD83C\uDFAE"),
					"游戏库"
				)
			);
		}

		/**
		 * Dock entry. The slot declares `scope: 'session'`, so the runtime hands
		 * over the owning session id — sessions outside the whitelist render
		 * nothing at all.
		 */
		function GamelibButton(props) {
			const sessionId = props?.sessionId ?? props?.session?.id ?? props?.session?.sessionId;
			if (sessionId === undefined) {
				// The runtime exposed no session at all, so the whitelist cannot be
				// applied. Keep the pill and say so once instead of silently
				// disappearing from every session.
				if (!warnedNoSession) {
					warnedNoSession = true;
					console.warn("[dsh-gamelib-button] no sessionId in dock props, whitelist skipped");
				}
				return react.createElement(Pill);
			}
			if (!isAllowed(sessionId)) return null;
			return react.createElement(Pill);
		}

		/* ------------------------------------------------------------------ */
		/* 侧栏面板                                                            */
		/* ------------------------------------------------------------------ */

		/**
		 * 侧栏面板的 tab 类型标识。
		 *
		 * 为什么不用侧栏自带的 `browser`（iframe / webview）：
		 * DSH 的 browser 会话在 `browser-guests` 里装了 `webRequest.onBeforeRequest`，
		 * 凡是「端口与宿主相同、且 hostname 属于 127.0.0.1 / localhost / [::1]」的请求
		 * 一律 cancel —— 也就是**明确禁止侧栏访问 DSH 自己的端口**（防自我嵌套）。
		 * 所以 `http://127.0.0.1:<port>/gamelib/*` 在侧栏 browser 里永远打不开，
		 * 换任何端口都一样。这条是宿主的硬限制，不是配置问题。
		 *
		 * 所以这里注册自己的 tab 类型：面板在主文档（`dsh-app://app`）里渲染，
		 * 用 iframe 的 `srcdoc` 承载现有页面 —— 不走网络导航，绕开上面那条拦截；
		 * 页面里的 fetch/图标改成 `dsh-app://app/gamelib/*`，该协议的 privileges 里
		 * `supportFetchAPI` 与 `corsEnabled` 都为 true，且 `protocol.handle("dsh-app")`
		 * 会把非静态路径 `forwardWebRequest` 转给真正的 http host。
		 */
		const TAB_ID = "dsh-gamelib/page";
		const TAB_KIND = "gamelib";

		/** 把页面里的相对 API / 图标前缀换掉：srcdoc 没有自己的 origin，相对路径会解析到 about:srcdoc。 */
		function absolutePage(raw, origin) {
			return String(raw)
				.replace(/const API = '\/gamelib\/api';/g, "const API = '" + origin + "/gamelib/api';")
				.replace(/const ICON_BASE = '\/gamelib\/icons\/';/g, "const ICON_BASE = '" + origin + "/gamelib/icons/';");
		}

		/** 侧栏面板正文：读一次页面 HTML，塞进 srcdoc。 */
		function GamelibPanel() {
			const [html, setHtml] = react.useState("");
			const [error, setError] = react.useState("");

			react.useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const res = await fetch(LIBRARY_PATH, { cache: "no-store" });
						if (!res.ok) throw new Error("HTTP " + res.status);
						let origin = "";
						try {
							origin = typeof location !== "undefined" && location.origin ? location.origin : "";
						} catch (_noLocation) { origin = ""; }
						// 兜底到桌面版的固定协议名；浏览器版 origin 本身就是 http(s)。
						if (!/^[A-Za-z][\w+.-]*:\/\//.test(origin)) origin = "dsh-app://app";
						const next = absolutePage(await res.text(), origin);
						if (alive) setHtml(next);
					} catch (err) {
						if (alive) setError(String((err && err.message) || err));
					}
				})();
				return () => { alive = false; };
			}, []);

			const filler = { padding: "16px", font: "13px/1.6 system-ui, sans-serif" };
			if (error) return react.createElement("div", { style: filler }, "游戏库面板加载失败：" + error);
			if (!html) return react.createElement("div", { style: filler }, "正在读取游戏库…");
			return react.createElement("iframe", {
				srcDoc: html,
				title: "游戏库",
				style: { width: "100%", height: "100%", border: "0", display: "block" },
				sandbox: "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox",
			});
		}

		/**
		 * 「游戏库」的卡片图标：一个游戏手柄轮廓。
		 *
		 * 为什么用内联 SVG 而不是图片或 emoji：
		 * `SidebarRightGuideEntry.icon` 的契约是 `ComponentType<IconProps>`，
		 * `IconProps` 只有 `size` / `className` 两个字段（见
		 * dsh-client-ui-primitives/src/icons/props.ts），也就是说宿主只负责给尺寸，
		 * 图形本身必须是组件画出来的。内联 SVG 顺便还能跟着 `size` 缩放、
		 * 在深色主题下不发虚。
		 *
		 * 配色用了和「文件」卡片（黄色文件夹）、「Git」卡片（绿色菱形）同样的做法：
		 * 线条 + 实心点缀的固定色，这样在浅色卡片上一直有辨识度。
		 *
		 * @param props - `{ size?, className? }`。
		 * @returns 手柄图标。
		 */
		function GamelibIcon(props) {
			const size = props !== null && props !== undefined && typeof props.size === "number" ? props.size : 18;
			const accent = "#a78bfa";
			return react.createElement(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					xmlns: "http://www.w3.org/2000/svg",
					className: props !== null && props !== undefined ? props.className : undefined,
					"aria-hidden": "true",
					focusable: "false"
				},
				// 手柄外壳
				react.createElement("rect", {
					x: 1.8, y: 7.4, width: 20.4, height: 10.2, rx: 4.4,
					stroke: accent, strokeWidth: 1.6
				}),
				// 左侧十字方向键
				react.createElement("path", {
					d: "M7.6 10.9v3.4M5.9 12.6h3.4",
					stroke: accent, strokeWidth: 1.6, strokeLinecap: "round"
				}),
				// 右侧两个按键
				react.createElement("circle", { cx: 15.9, cy: 11.9, r: 1.05, fill: accent }),
				react.createElement("circle", { cx: 18.3, cy: 14.2, r: 1.05, fill: accent })
			);
		}

		/** 面板的标签标题。 */
		function GamelibTabTitle() {
			return react.createElement("span", null, "游戏库");
		}

		const inject = ["slots", "sidebarRight"];

		function apply(ctx) {
			pluginCtx = ctx;
			exposeWhitelistApi();

			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "gamelib-button",
				order: 30,
				// The slot runtime passes the session id first; forward it so the
				// component can filter itself against the whitelist.
				inject: sessionId => ({ sessionId })
			}, GamelibButton));

			// `sidebarRightTabs` 必须等它真正 provide 之后再注册。
			//
			// 宿主 `dsh-better-sidebar/src/client/native/index.ts:305-309` 明确写了这个
			// 时序：native seat 先声明 `sidebar.right.pane.tab` 这个 slot，
			// **之后**才 provide `sidebarRightTabs` 服务。所以 apply() 刚跑的时候
			// 这个服务还不存在 —— 直接写 `ctx.sidebarRightTabs` 会抛
			// "cannot get property ... without inject"，写进模块级 inject 也一样，
			// 因为服务还没注册，cordis 认为这个属性不可访问。
			//
			// 而且那段注释还提醒：`sidebarRightTabs.register` 抛出的错误会被 cordis
			// 吞掉，症状只是「少一个 guide」，界面上完全看不出问题。
			//
			// 所以正确写法就是宿主自己的写法：
			//   ctx.inject(deps, injected => { const t = injected.get('xxx') })
			// —— 用 `.get()` 而不是属性访问，回调只在服务就绪后跑。
			sidebarSvc = ctx.sidebarRight;
			try {
				ctx.inject(["sidebarRightTabs"], (injected) => {
					sidebarTabsSvc = injected.get("sidebarRightTabs");
					if (sidebarTabsSvc === undefined) {
						reportDiag({ event: "panel-skip", reason: "injected.get returned undefined" });
						return;
					}
					registerPanel(injected, sidebarTabsSvc);
				});
			} catch (error) {
				reportDiag({
					event: "panel-inject-failed",
					message: String((error && error.message) || error)
				});
			}
		}

		/**
		 * 注册「游戏库」这个侧栏 tab 类型：类型定义 + 正文 seat + 标题 seat +
		 * guide 入口（侧栏「添加标签」/开始页里那张卡片）。
		 *
		 * @param scope - 注入了 sidebarRightTabs 的 ctx（必须有 effect / slots）。
		 * @param tabs - 已经解析出来的 tab 注册表。
		 */
		function registerPanel(scope, tabs) {
			if (tabs === undefined || typeof tabs.register !== "function") {
				reportDiag({
					event: "panel-skip",
					reason: tabs === undefined ? "sidebarRightTabs undefined" : "register is not a function",
					registerType: typeof tabs?.register
				});
				return;
			}
			try {
				// 注意：这里必须用 scope，不能用 ctx —— registerPanel 已经从 apply
				// 里拆出来独立成函数，`ctx` 是 apply(ctx) 的形参，在这个作用域里
				// 根本不存在。之前写成 ctx.effect 直接 ReferenceError，注册一次都
				// 没跑过，而错误只在 client 端静默吞掉，界面上完全看不出来。
				scope.effect(() => tabs.register({
					id: TAB_ID,
					kind: TAB_KIND,
					multiple: false,
					keepMounted: true,
					priority: "extension",
					title: () => "游戏库",
					guide: [{
						id: "gamelib",
						// order 要小：开始页的卡片超出容量会折叠进「⋯ 更多」，
						// 排在 40 位基本等于看不见。5 能保证它出现在第一屏。
						order: 5,
						title: () => "游戏库",
						description: () => "浏览本地 PC 游戏库",
						icon: GamelibIcon
					}]
				}), "gamelib: sidebar tab type");
				// 注册是静默的，失败时界面上完全看不出来。这里把注册后的真实状态
				// 打给 host：guide() 里有没有我们这条，比「注册函数没抛错」有说服力。
				let guideIds = [];
				let guideError = "";
				try {
					const list = typeof tabs.guide === "function" ? tabs.guide() : [];
					guideIds = Array.isArray(list)
						? list.map((entry) => String(entry.providerId) + "#" + String(entry.id)).slice(0, 40)
						: ["<guide() 返回值不是数组>"];
				} catch (err) {
					guideError = String((err && err.message) || err);
				}
				reportDiag({
					event: "sidebar-tab-registered",
					kind: TAB_KIND,
					id: TAB_ID,
					guideCount: guideIds.length,
					guideIds,
					guideError
				});
				// 这行是给「注册到底有没有跑」留的现场证据：面板注册是静默的，
				// 失败时界面上完全看不出来，只能靠日志确认。
				console.log("[dsh-gamelib-button] 侧栏 tab 已注册 kind=" + TAB_KIND + " id=" + TAB_ID);

				scope.effect(() => scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register(
					{ name: "sidebar.right.pane.tab", key: TAB_ID },
					GamelibPanel
				)), "gamelib: sidebar panel body");

				scope.effect(() => scope.slots.inject("sidebar.right.pane.tab.title", () => scope.slots.register(
					{ name: "sidebar.right.pane.tab.title", key: TAB_ID },
					GamelibTabTitle
				)), "gamelib: sidebar panel title");
			} catch (error) {
				reportDiag({
					event: "panel-register-failed",
					message: String((error && error.message) || error),
					stack: String((error && error.stack) || "").split("\n").slice(0, 3).join(" | ")
				});
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
