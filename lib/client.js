window.__ModuleLoader__.load({
	id: "dsh-gamelib",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");

		/* ------------------------------------------------------------------ */
		/* 常量与官方通道工具                                                  */
		/* ------------------------------------------------------------------ */

		const RPC_CHANNEL = "/gamelib";
		const ICON_ENDPOINT = "/api/gamelib/icon";
		const TAB_ID = "dsh-gamelib/page";
		const TAB_KIND = "gamelib";
		const STYLE_ELEMENT_ID = "dsh-gamelib-panel-style";

		/** Plugin context and services captured in apply(). */
		let pluginCtx = null;
		let connectionSvc = null;
		let sidebarSvc = null;
		let sidebarTabsSvc = null;

		function connection() {
			if (connectionSvc !== null && connectionSvc !== undefined) return connectionSvc;
			try {
				return pluginCtx?.connection;
			} catch (_unresolved) {
				return undefined;
			}
		}

		function sidebar() {
			if (sidebarSvc !== null && sidebarSvc !== undefined) return sidebarSvc;
			try {
				return pluginCtx?.sidebarRight;
			} catch (_unresolved) {
				return undefined;
			}
		}

		/**
		 * 调用官方 `connection.rpc.call('/gamelib', endpoint, payload, signal)`。
		 * 主窗口同源请求在桌面版经 Electron `forwardWebRequest` 自动注入 Cookie 与 Origin，
		 * 在网页版直接携带浏览器 Cookie，双端均通过 `connection.admit(req)` 鉴权。
		 */
		async function rpcCall(endpoint, payload, signal) {
			const conn = connection();
			if (!conn || !conn.rpc || typeof conn.rpc.call !== "function") {
				throw new Error("connection.rpc 服务尚未就绪");
			}
			const res = await conn.rpc.call(
				RPC_CHANNEL,
				endpoint,
				payload === undefined ? {} : payload,
				signal
			);
			if (!res || res.ok !== true) {
				const msg = res && res.error && res.error.message ? res.error.message : "RPC 调用失败";
				throw new Error(msg);
			}
			return res.value;
		}

		/**
		 * 把客户端诊断事件送到 host 日志；诊断永远不拖累主流程。
		 */
		function reportDiag(payload) {
			try {
				const conn = connection();
				if (!conn || !conn.rpc || typeof conn.rpc.call !== "function") return;
				void conn.rpc.call(RPC_CHANNEL, "diag", payload).catch(() => {});
			} catch (_noRpc) { /* 诊断失败静默忽略 */ }
		}

		function iconUrl(filename) {
			return ICON_ENDPOINT + "?name=" + encodeURIComponent(String(filename || ""));
		}

		function splitGenre(s) {
			return String(s || "").split(/[,，、/\s]+/).filter((x) => !!x);
		}

		function copyText(text) {
			if (typeof navigator !== "undefined" && navigator.clipboard && typeof window !== "undefined" && window.isSecureContext) {
				return navigator.clipboard.writeText(text).then(() => true, () => false);
			}
			try {
				const ta = document.createElement("textarea");
				ta.value = text;
				ta.style.position = "fixed";
				ta.style.opacity = "0";
				document.body.appendChild(ta);
				ta.select();
				const ok = document.execCommand("copy");
				document.body.removeChild(ta);
				return Promise.resolve(ok);
			} catch (_err) {
				return Promise.resolve(false);
			}
		}

		function rowKeyOf(row) {
			return (row && (row.p || row.n)) || "";
		}

		function matchRow(row, filter, kw) {
			if (filter === "mod" && !row.m) return false;
			if (filter === "trans" && !row.t) return false;
			if (filter === "big" && parseFloat(row.g || 0) < 5) return false;
			if (filter.startsWith("root:")) {
				const wantedRoot = filter.slice("root:".length);
				if (String(row.s || "") !== wantedRoot) return false;
			}
			if (!kw) return true;
			const hay = (
				String(row.n || "") + " " +
				String(row.dn || "") + " " +
				String(row.a || "") + " " +
				String(row.g2 || "") + " " +
				String(row.e || "") + " " +
				String(row.x || "") + " " +
				String(row.p || "")
			).toLowerCase();
			return kw.split(/\s+/).every((w) => !w || hay.includes(w));
		}

		/* ------------------------------------------------------------------ */
		/* 胶囊按钮与白名单                                                    */
		/* ------------------------------------------------------------------ */

		async function openLibrary() {
			const svc = sidebar();
			if (svc !== undefined && typeof svc.openTab === "function") {
				try {
					svc.openTab(TAB_KIND, {});
					return;
				} catch (error) {
					console.warn("[dsh-gamelib] openTab('" + TAB_KIND + "') 失败", error);
				}
			} else {
				console.warn("[dsh-gamelib] sidebarRight.openTab 不可用，无法打开游戏库面板");
			}
		}

		const WHITELIST_KEY = "dsh-gamelib-sessions";
		const DEFAULT_SESSIONS = [];
		let whitelistCache;

		function sessions() {
			if (whitelistCache !== undefined) return whitelistCache;
			let list = DEFAULT_SESSIONS;
			try {
				const raw = window.localStorage.getItem(WHITELIST_KEY);
				if (raw !== null) {
					const parsed = JSON.parse(raw);
					if (Array.isArray(parsed)) list = parsed.map((value) => String(value));
				}
			} catch (_unavailable) { /* keep the default list */ }
			whitelistCache = list;
			return list;
		}

		function storeSessions(list) {
			whitelistCache = list;
			try {
				window.localStorage.setItem(WHITELIST_KEY, JSON.stringify(list));
			} catch (_unavailable) { /* in-memory copy still covers this session */ }
			return list.slice();
		}

		function bareSession(id) {
			const value = String(id);
			return value.startsWith("session-") ? value.slice("session-".length) : value;
		}

		function isAllowed(sessionId) {
			const list = sessions();
			if (list.length === 0) return true;
			if (sessionId === undefined || sessionId === null) return false;
			const wanted = bareSession(sessionId);
			return list.some((value) => bareSession(value) === wanted);
		}

		function exposeWhitelistApi() {
			try {
				window.__dshGamelib = {
					list: () => sessions().slice(),
					add: (id) => {
						const next = sessions().slice();
						if (!next.includes(String(id))) next.push(String(id));
						return storeSessions(next);
					},
					remove: (id) => storeSessions(sessions().filter((value) => value !== String(id))),
					reset: () => storeSessions(DEFAULT_SESSIONS.slice())
				};
			} catch (_noWindow) { /* nothing to hang the handle on */ }
		}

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
		let warnedNoSession = false;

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

		function GamelibButton(props) {
			const sessionId = props?.sessionId ?? props?.session?.id ?? props?.session?.sessionId;
			if (sessionId === undefined) {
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
		/* 作用域样式（全前缀 .dsh-gl-*，跟随宿主主题）                          */
		/* ------------------------------------------------------------------ */

		const PANEL_CSS = `
.dsh-gl-root {
  container-type: inline-size;
  box-sizing: border-box;
  height: 100%;
  overflow-y: auto;
  padding: 12px;
  font: 13px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  color: var(--dsw-alias-label-primary, inherit);
  --gl-panel: color-mix(in srgb, currentColor 4%, transparent);
  --gl-panel-hover: color-mix(in srgb, currentColor 7%, transparent);
  --gl-line: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  --gl-dim: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 62%, transparent));
  --gl-accent: #4f8ef7;
  --gl-purple: #a78bfa;
  --gl-green: #3ecf8e;
  --gl-amber: #f5a623;
  --gl-red: #e86a6a;
}
.dsh-gl-root *, .dsh-gl-root *::before, .dsh-gl-root *::after {
  box-sizing: border-box;
}
.dsh-gl-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}
.dsh-gl-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}
.dsh-gl-sub {
  font-size: 11.5px;
  color: var(--gl-dim);
  margin-bottom: 10px;
}
.dsh-gl-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-bottom: 10px;
}
.dsh-gl-stat {
  background: var(--gl-panel);
  border: 1px solid var(--gl-line);
  border-radius: 8px;
  padding: 8px 10px;
}
.dsh-gl-stat-k {
  font-size: 11px;
  color: var(--gl-dim);
}
.dsh-gl-stat-v {
  font-size: 17px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.dsh-gl-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.dsh-gl-search {
  width: 100%;
  padding: 8px 30px 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--gl-line);
  background: var(--gl-panel);
  color: inherit;
  font: inherit;
  font-size: 13px;
  outline: none;
}
.dsh-gl-search:focus {
  border-color: var(--gl-accent);
}
.dsh-gl-clear {
  position: absolute;
  right: 6px;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: var(--gl-dim);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.dsh-gl-clear:hover {
  color: inherit;
}
.dsh-gl-tools {
  display: flex;
  gap: 6px;
  margin: 8px 0 10px;
  flex-wrap: wrap;
  align-items: center;
}
.dsh-gl-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--gl-line);
  background: transparent;
  color: var(--gl-dim);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.dsh-gl-chip.on {
  background: var(--gl-accent);
  border-color: var(--gl-accent);
  color: #fff;
  font-weight: 600;
}
.dsh-gl-chip:hover:not(.on) {
  border-color: var(--gl-accent);
  color: inherit;
}
.dsh-gl-rb-group {
  margin-left: auto;
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.dsh-gl-rb {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px dashed var(--gl-line);
  background: transparent;
  color: var(--gl-dim);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-gl-rb:hover:not(:disabled) {
  border-color: var(--gl-accent);
  color: inherit;
}
.dsh-gl-rb:disabled {
  cursor: default;
  opacity: 0.72;
}
.dsh-gl-rb.busy {
  border-style: solid;
  border-color: var(--gl-accent);
  color: var(--gl-accent);
  opacity: 1;
}
.dsh-gl-rb.fail {
  border-style: solid;
  border-color: var(--gl-red);
  color: var(--gl-red);
  opacity: 1;
}
.dsh-gl-rb.confirm {
  border-style: solid;
  border-color: var(--gl-amber);
  color: var(--gl-amber);
}
.dsh-gl-count-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--gl-dim);
  margin-bottom: 8px;
}
.dsh-gl-mini-btn {
  padding: 1px 7px;
  font: inherit;
  font-size: 10.5px;
  line-height: 16px;
  border-radius: 5px;
  border: 1px solid var(--gl-line);
  background: transparent;
  color: var(--gl-dim);
  cursor: pointer;
}
.dsh-gl-mini-btn:hover:not(:disabled) {
  border-color: var(--gl-accent);
  color: inherit;
}
.dsh-gl-mini-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.dsh-gl-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dsh-gl-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 46px;
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 8px;
  align-items: center;
  background: var(--gl-panel);
  border: 1px solid var(--gl-line);
  border-radius: 6px;
  padding: 7px 10px;
  cursor: pointer;
  transition: border-color .15s, background .15s;
}
.dsh-gl-row:hover {
  border-color: var(--gl-accent);
  background: var(--gl-panel-hover);
}
.dsh-gl-row.open {
  border-color: var(--gl-accent);
  box-shadow: inset 0 0 0 1px var(--gl-accent);
}
.dsh-gl-ico {
  display: block;
  width: 24px;
  height: 24px;
  object-fit: contain;
  border-radius: 5px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  padding: 1px;
  flex-shrink: 0;
}
.dsh-gl-main {
  min-width: 0;
}
.dsh-gl-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-gl-alias {
  font-size: 11px;
  color: var(--gl-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 1px;
}
.dsh-gl-meta {
  display: flex;
  gap: 5px;
  align-items: center;
  flex-shrink: 0;
}
.dsh-gl-tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 11%, transparent);
  color: var(--gl-dim);
  white-space: nowrap;
}
.dsh-gl-tag.g { color: var(--gl-green); }
.dsh-gl-tag.a { color: var(--gl-amber); }
.dsh-gl-tag.p { color: #9d8cff; background: rgba(157, 140, 255, .16); font-weight: 600; }
.dsh-gl-tag.g2 { color: #7fc8ff; background: rgba(127, 200, 255, .14); }
.dsh-gl-gb {
  font-size: 11.5px;
  color: var(--gl-dim);
  font-variant-numeric: tabular-nums;
  min-width: 40px;
  text-align: right;
}
.dsh-gl-empty {
  text-align: center;
  color: var(--gl-dim);
  padding: 36px 8px;
  font-size: 12.5px;
}
.dsh-gl-detail {
  padding: 10px 12px;
  border-radius: 8px;
  margin: -1px 0 3px;
  background: var(--gl-panel);
  border: 1px solid var(--gl-accent);
  font-size: 12px;
}
.dsh-gl-detail-title {
  font-weight: 650;
  word-break: break-word;
}
.dsh-gl-exe {
  color: var(--gl-dim);
  margin-top: 2px;
  font-size: 11.5px;
}
.dsh-gl-path {
  color: var(--gl-dim);
  word-break: break-all;
  margin-top: 6px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11px;
}
.dsh-gl-actions {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 8px;
  flex-wrap: wrap;
}
.dsh-gl-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--gl-line);
  background: var(--gl-panel);
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.dsh-gl-btn:hover:not(:disabled) {
  border-color: var(--gl-accent);
}
.dsh-gl-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.dsh-gl-btn-primary {
  background: var(--gl-purple);
  border-color: var(--gl-purple);
  color: #16161a;
  font-weight: 600;
}
.dsh-gl-msg {
  font-size: 11px;
  color: var(--gl-dim);
}
.dsh-gl-msg.ok { color: var(--gl-green); }
.dsh-gl-msg.err { color: var(--gl-red); }
.dsh-gl-taglist {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 3px 14px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--gl-line);
  font-size: 11px;
}
.dsh-gl-tr {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 22px;
}
.dsh-gl-tk {
  flex: 0 0 auto;
  color: var(--gl-dim);
}
.dsh-gl-tv {
  word-break: break-all;
  flex: 1 1 auto;
}
.dsh-gl-gtv {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.dsh-gl-gchip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10.5px;
  padding: 1px 2px 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.dsh-gl-gchip-del {
  border: 0;
  background: transparent;
  color: var(--gl-dim);
  cursor: pointer;
  padding: 0 3px;
  font-size: 12px;
  line-height: 1;
}
.dsh-gl-gchip-del:hover {
  color: var(--gl-red);
}
.dsh-gl-tin, .dsh-gl-gin {
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--gl-accent);
  background: var(--gl-panel);
  color: inherit;
  font: inherit;
  font-size: 11px;
  outline: none;
}
.dsh-gl-tin {
  flex: 1 1 auto;
  min-width: 80px;
}
.dsh-gl-gin {
  width: 96px;
  font-size: 10.5px;
}
.dsh-gl-card {
  background: var(--gl-panel);
  border: 1px solid var(--gl-line);
  border-radius: 10px;
  padding: 14px 16px;
  margin-bottom: 12px;
}
.dsh-gl-card h2 {
  font-size: 13.5px;
  margin: 0 0 8px;
}
.dsh-gl-pre {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--gl-line);
  background: color-mix(in srgb, currentColor 3%, transparent);
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11.5px;
  overflow-x: auto;
}
.dsh-gl-code {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 11.5px;
  color: var(--gl-purple);
  word-break: break-all;
}
@container (max-width: 460px) {
  .dsh-gl-tag.eng { display: none; }
}
@container (max-width: 390px) {
  .dsh-gl-tag.p { display: none; }
  .dsh-gl-stats { grid-template-columns: repeat(2, 1fr); }
}
@container (max-width: 320px) {
  .dsh-gl-tag.g2 { display: none; }
}
`;

		function ensurePanelStyles() {
			if (typeof document === "undefined") return;
			if (document.getElementById(STYLE_ELEMENT_ID)) return;
			const style = document.createElement("style");
			style.id = STYLE_ELEMENT_ID;
			style.textContent = PANEL_CSS;
			document.head.appendChild(style);
		}

		/* ------------------------------------------------------------------ */
		/* 侧栏 React 子组件                                                    */
		/* ------------------------------------------------------------------ */

		function SetupView(props) {
			const data = props.data;
			const rebuildState = props.rebuildState;
			const onRebuild = props.onRebuild;
			const onRefresh = props.onRefresh;
			const [copied, setCopied] = react.useState("");

			const roots = Array.isArray(data?.roots) ? data.roots : [];
			const kitDir = data?.kitDir || "";
			const configFile = kitDir ? kitDir + "\\config.json" : "config.json";
			const running = Boolean(rebuildState && rebuildState.running);
			const stepText = running
				? "第 " + String(rebuildState.step || 0) + "/" + String(rebuildState.totalSteps || 2) + " 步：" + String(rebuildState.stepName || "扫描中") + "（" + String(Math.round(rebuildState.seconds || 0)) + "s）"
				: rebuildState && !rebuildState.ok && rebuildState.message
					? "失败：" + rebuildState.message
					: "";

			const subtitle = roots.length > 0 && !data?.hasIndex
				? "库根已配置，但还没扫过盘 —— 点下面的「开始扫描」。"
				: "还没配置游戏库目录。";

			return react.createElement(
				"div",
				{ className: "dsh-gl-root" },
				react.createElement("div", { className: "dsh-gl-head" },
					react.createElement("h1", { className: "dsh-gl-title" }, "游戏库 · 首次使用"),
					react.createElement("button", { type: "button", className: "dsh-gl-mini-btn", onClick: onRefresh }, "↻ 刷新")
				),
				react.createElement("div", { className: "dsh-gl-sub" }, subtitle),
				react.createElement(
					"div",
					{ className: "dsh-gl-card" },
					react.createElement("h2", null, "数据目录"),
					react.createElement("div", { className: "dsh-gl-code" }, kitDir || "（未知）"),
					react.createElement("div", { className: "dsh-gl-actions" },
						react.createElement("button", {
							type: "button",
							className: "dsh-gl-btn",
							onClick: () => {
								copyText(configFile).then((ok) => setCopied(ok ? "✓ 已复制 config.json 路径" : "✗ 复制失败"));
							}
						}, "📋 复制配置文件路径"),
						copied ? react.createElement("span", { className: "dsh-gl-msg ok" }, copied) : null
					)
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-card" },
					react.createElement("h2", null, "当前游戏库目录"),
					roots.length > 0
						? react.createElement("ul", { style: { paddingLeft: "18px", margin: "4px 0" } },
							roots.map((r, i) => react.createElement("li", { key: r + ":" + i, className: "dsh-gl-code" }, r)))
						: react.createElement("div", { className: "dsh-gl-msg" }, "（空）"),
					react.createElement("div", { className: "dsh-gl-sub", style: { marginTop: "8px", marginBottom: "4px" } },
						"在 ", react.createElement("span", { className: "dsh-gl-code" }, configFile), " 里填入 libraryRoots："
					),
					react.createElement("pre", { className: "dsh-gl-pre" },
						'{\n  "libraryRoots": [\n    "D:\\\\Games",\n    "E:\\\\SteamLibrary\\\\steamapps\\\\common"\n  ]\n}'
					)
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-card" },
					react.createElement("h2", null, "开始扫描"),
					react.createElement("div", { className: "dsh-gl-actions" },
						react.createElement("button", {
							type: "button",
							className: "dsh-gl-btn dsh-gl-btn-primary",
							disabled: roots.length === 0 || running,
							onClick: () => onRebuild("full")
						}, running ? "扫描中…" : roots.length === 0 ? "先配置库目录" : "开始全量扫描"),
						stepText ? react.createElement("span", { className: "dsh-gl-msg" + (rebuildState && !rebuildState.ok && !running ? " err" : "") }, stepText) : null
					)
				)
			);
		}

		function StatsHeader(props) {
			return react.createElement(
				react.Fragment,
				null,
				react.createElement(
					"div",
					{ className: "dsh-gl-head" },
					react.createElement("h1", { className: "dsh-gl-title" }, "游戏库索引"),
					react.createElement("button", {
						type: "button",
						className: "dsh-gl-mini-btn",
						title: "重新拉取游戏列表",
						onClick: props.onRefresh
					}, "↻ 刷新")
				),
				react.createElement("div", { className: "dsh-gl-sub" },
					"共 " + String(props.total) + " 个游戏 · 点任意行展开详情，可打开文件夹或改标签"
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-stats" },
					react.createElement("div", { className: "dsh-gl-stat" },
						react.createElement("div", { className: "dsh-gl-stat-k" }, "游戏"),
						react.createElement("div", { className: "dsh-gl-stat-v" }, String(props.total))
					),
					react.createElement("div", { className: "dsh-gl-stat" },
						react.createElement("div", { className: "dsh-gl-stat-k" }, "总容量"),
						react.createElement("div", { className: "dsh-gl-stat-v" }, props.totalGB.toFixed(1) + " GB")
					),
					react.createElement("div", { className: "dsh-gl-stat" },
						react.createElement("div", { className: "dsh-gl-stat-k" }, "汉化"),
						react.createElement("div", { className: "dsh-gl-stat-v" }, String(props.translated))
					)
				)
			);
		}

		function FilterToolbar(props) {
			const [confirmFull, setConfirmFull] = react.useState(false);
			const confirmTimerRef = react.useRef(null);

			react.useEffect(() => {
				return () => {
					if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
				};
			}, []);

			const roots = Array.isArray(props.roots) ? props.roots : [];
			const chips = [
				{ id: "all", label: "全部" },
				{ id: "mod", label: "已改 BepInEx" },
				{ id: "trans", label: "有汉化" },
				{ id: "big", label: "大于 5GB" }
			];
			roots.forEach((rootPath, idx) => {
				const num = String(idx + 1);
				chips.push({
					id: "root:" + num,
					label: "#" + num,
					title: "库根 #" + num + "：" + rootPath
				});
			});

			const rb = props.rebuildState;
			const busy = Boolean(props.rebuilding || (rb && rb.running));
			const failed = Boolean(!busy && rb && rb.ok === false && rb.message);
			let fastLabel = "🔄 增量刷新";
			let fastClass = "dsh-gl-rb";
			let fastTitle = "对比目录变更，通常几秒完成";
			if (busy) {
				fastClass += " busy";
				fastLabel = "🔄 " + String((rb && rb.stepName) || "重建中") + (rb && rb.seconds ? " · " + Math.round(rb.seconds) + "s" : "");
			} else if (props.rebuildNotice) {
				fastLabel = props.rebuildNotice;
			} else if (failed) {
				fastClass += " fail";
				fastLabel = "✗ 重建失败";
				fastTitle = String(rb.message || "");
			}

			const handleFullClick = () => {
				if (busy) return;
				if (!confirmFull) {
					setConfirmFull(true);
					if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
					confirmTimerRef.current = setTimeout(() => setConfirmFull(false), 3200);
					return;
				}
				setConfirmFull(false);
				if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
				props.onRebuild("full");
			};

			return react.createElement(
				react.Fragment,
				null,
				react.createElement(
					"div",
					{ className: "dsh-gl-search-wrap" },
					react.createElement("input", {
						type: "text",
						className: "dsh-gl-search",
						value: props.query,
						placeholder: "搜索名字 / 真名 / 别名 / 类型 / 引擎…",
						autoComplete: "off",
						onChange: (e) => props.onQueryChange(e.target.value)
					}),
					props.query ? react.createElement("button", {
						type: "button",
						className: "dsh-gl-clear",
						title: "清空搜索",
						onClick: () => props.onQueryChange("")
					}, "×") : null
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-tools" },
					chips.map((c) => react.createElement(
						"button",
						{
							key: c.id,
							type: "button",
							className: "dsh-gl-chip" + (props.filter === c.id ? " on" : ""),
							title: c.title,
							onClick: () => props.onFilterChange(c.id)
						},
						c.label
					)),
					react.createElement(
						"div",
						{ className: "dsh-gl-rb-group" },
						react.createElement("button", {
							type: "button",
							className: fastClass,
							disabled: busy,
							title: fastTitle,
							onClick: () => props.onRebuild("fast")
						}, fastLabel),
						react.createElement("button", {
							type: "button",
							className: "dsh-gl-rb" + (confirmFull ? " confirm" : ""),
							disabled: busy,
							title: "全量重新扫描所有库根目录（约 1 分钟）",
							onClick: handleFullClick
						}, confirmFull ? "确认全量?" : "全量")
					)
				)
			);
		}

		function GameIconImg(props) {
			const [broken, setBroken] = react.useState(false);
			react.useEffect(() => {
				setBroken(false);
			}, [props.name]);

			if (!props.name || broken) {
				return react.createElement("span", { className: "dsh-gl-ico" });
			}
			return react.createElement("img", {
				className: "dsh-gl-ico",
				src: iconUrl(props.name),
				alt: "",
				loading: "lazy",
				onError: () => setBroken(true)
			});
		}

		function GameRow(props) {
			const r = props.row;
			const ali = (r.a && r.a !== r.n) ? r.a : ((r.dn && r.dn !== r.n) ? r.dn : "");
			const genres = splitGenre(r.g2);

			return react.createElement(
				"div",
				{
					className: "dsh-gl-row" + (props.isOpen ? " open" : ""),
					onClick: () => props.onToggle(r)
				},
				react.createElement(GameIconImg, { name: r.ic }),
				react.createElement(
					"div",
					{ className: "dsh-gl-main" },
					react.createElement("div", { className: "dsh-gl-name" }, r.n),
					ali ? react.createElement("div", { className: "dsh-gl-alias" }, ali) : null
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-meta" },
					r.s ? react.createElement("span", { className: "dsh-gl-tag p" }, "#" + r.s) : null,
					genres.map((g) => react.createElement("span", { key: g, className: "dsh-gl-tag g2" }, g)),
					r.m ? react.createElement("span", { className: "dsh-gl-tag g" }, "改") : null,
					r.t ? react.createElement("span", { className: "dsh-gl-tag a" }, "汉") : null,
					react.createElement("span", { className: "dsh-gl-tag eng" }, r.e || ""),
					react.createElement("span", { className: "dsh-gl-gb" }, r.g || "")
				)
			);
		}

		function GameDetail(props) {
			const r = props.row;
			const [editingField, setEditingField] = react.useState(null); // "name" | "alias" | null
			const [editValue, setEditValue] = react.useState("");
			const [addingGenre, setAddingGenre] = react.useState(false);
			const [genreInput, setGenreInput] = react.useState("");
			const [opening, setOpening] = react.useState(false);
			const [msg, setMsg] = react.useState({ text: "", cls: "" });
			const genreTimerRef = react.useRef(null);
			const detailRef = react.useRef(null);

			react.useEffect(() => {
				if (detailRef.current && typeof detailRef.current.scrollIntoView === "function") {
					detailRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
				}
				return () => {
					if (genreTimerRef.current) clearTimeout(genreTimerRef.current);
				};
			}, []);

			const saveLabelRemote = async (nextDn, nextAlias, nextGenre, successMsg, refreshAfter) => {
				setMsg({ text: "正在保存…", cls: "" });
				try {
					await rpcCall("label", {
						game: r.n,
						name: nextDn,
						alias: nextAlias,
						genre: nextGenre
					});
					props.onPatchRow(r, { dn: nextDn, a: nextAlias, g2: nextGenre });
					setMsg({ text: successMsg, cls: "ok" });
					if (refreshAfter) props.onBackgroundRefresh();
				} catch (err) {
					setMsg({ text: "✗ " + String((err && err.message) || err), cls: "err" });
				}
			};

			const scheduleGenreSave = (nextGenre) => {
				props.onPatchRow(r, { g2: nextGenre });
				setMsg({ text: "正在保存…", cls: "" });
				if (genreTimerRef.current) clearTimeout(genreTimerRef.current);
				genreTimerRef.current = setTimeout(() => {
					void saveLabelRemote(r.dn || "", r.a || "", nextGenre, "✓ 类型已保存", false);
				}, 600);
			};

			const removeGenre = (val) => {
				const next = splitGenre(r.g2).filter((x) => x !== val).join(",");
				scheduleGenreSave(next);
			};

			const commitGenreAdd = () => {
				const v = genreInput.trim().toUpperCase().replace(/[,，、/\s]+$/, "");
				setAddingGenre(false);
				setGenreInput("");
				if (!v) return;
				const list = splitGenre(r.g2);
				if (!list.includes(v)) list.push(v);
				scheduleGenreSave(list.join(","));
			};

			const startEditField = (field) => {
				setEditingField(field);
				setEditValue(field === "name" ? (r.dn || "") : (r.a || ""));
			};

			const commitFieldEdit = (save) => {
				const field = editingField;
				if (!field) return;
				const val = editValue.trim();
				setEditingField(null);
				if (!save) return;
				const nextDn = field === "name" ? val : (r.dn || "");
				const nextAlias = field === "alias" ? val : (r.a || "");
				void saveLabelRemote(nextDn, nextAlias, r.g2 || "", "✓ 已保存", true);
			};

			const handleOpen = async () => {
				if (opening) return;
				setOpening(true);
				setMsg({ text: "正在打开…", cls: "" });
				try {
					await rpcCall("open", { path: r.p });
					setMsg({ text: "✓ 已在资源管理器打开", cls: "ok" });
				} catch (err) {
					setMsg({ text: "✗ " + String((err && err.message) || err), cls: "err" });
				} finally {
					setOpening(false);
				}
			};

			const handleCopy = () => {
				copyText(r.p).then((ok) => {
					setMsg({ text: ok ? "✓ 路径已复制" : "✗ 复制失败", cls: ok ? "ok" : "err" });
				});
			};

			const genres = splitGenre(r.g2);

			return react.createElement(
				"div",
				{ ref: detailRef, className: "dsh-gl-detail", onClick: (e) => e.stopPropagation() },
				react.createElement("div", { className: "dsh-gl-detail-title" }, r.n),
				r.x ? react.createElement("div", { className: "dsh-gl-exe" }, "主程序：" + r.x) : null,
				react.createElement("div", { className: "dsh-gl-path" }, r.p),
				react.createElement(
					"div",
					{ className: "dsh-gl-taglist" },
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "盘位"),
						react.createElement("span", { className: "dsh-gl-tv" }, "#" + (r.s || "?"))
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "引擎"),
						react.createElement("span", { className: "dsh-gl-tv" }, r.e || "—")
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "类型"),
						react.createElement(
							"span",
							{ className: "dsh-gl-tv dsh-gl-gtv" },
							genres.map((g) => react.createElement(
								"span",
								{ key: g, className: "dsh-gl-gchip" },
								g,
								react.createElement("button", {
									type: "button",
									className: "dsh-gl-gchip-del",
									title: "删掉这个类型",
									onClick: () => removeGenre(g)
								}, "×")
							)),
							addingGenre
								? react.createElement("input", {
									type: "text",
									className: "dsh-gl-gin",
									autoFocus: true,
									spellCheck: false,
									placeholder: "回车添加",
									value: genreInput,
									onChange: (e) => setGenreInput(e.target.value),
									onBlur: commitGenreAdd,
									onKeyDown: (e) => {
										e.stopPropagation();
										if (e.key === "Enter") { e.preventDefault(); commitGenreAdd(); }
										else if (e.key === "Escape") { e.preventDefault(); setAddingGenre(false); setGenreInput(""); }
									}
								})
								: react.createElement("button", {
									type: "button",
									className: "dsh-gl-mini-btn",
									title: "增加类型",
									onClick: () => { setAddingGenre(true); setGenreInput(""); }
								}, "+")
						)
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "大小"),
						react.createElement("span", { className: "dsh-gl-tv" }, String(r.g || "0") + " GB")
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "真名"),
						editingField === "name"
							? react.createElement("input", {
								type: "text",
								className: "dsh-gl-tin",
								autoFocus: true,
								spellCheck: false,
								value: editValue,
								onChange: (e) => setEditValue(e.target.value),
								onBlur: () => commitFieldEdit(false),
								onKeyDown: (e) => {
									e.stopPropagation();
									if (e.key === "Enter") { e.preventDefault(); commitFieldEdit(true); }
									else if (e.key === "Escape") { e.preventDefault(); commitFieldEdit(false); }
								}
							})
							: react.createElement(
								react.Fragment,
								null,
								react.createElement("span", { className: "dsh-gl-tv" }, r.dn || "—"),
								react.createElement("button", {
									type: "button",
									className: "dsh-gl-mini-btn",
									onClick: () => startEditField("name")
								}, "改")
							)
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "灰名"),
						editingField === "alias"
							? react.createElement("input", {
								type: "text",
								className: "dsh-gl-tin",
								autoFocus: true,
								spellCheck: false,
								value: editValue,
								onChange: (e) => setEditValue(e.target.value),
								onBlur: () => commitFieldEdit(false),
								onKeyDown: (e) => {
									e.stopPropagation();
									if (e.key === "Enter") { e.preventDefault(); commitFieldEdit(true); }
									else if (e.key === "Escape") { e.preventDefault(); commitFieldEdit(false); }
								}
							})
							: react.createElement(
								react.Fragment,
								null,
								react.createElement("span", { className: "dsh-gl-tv" }, r.a || "—"),
								react.createElement("button", {
									type: "button",
									className: "dsh-gl-mini-btn",
									onClick: () => startEditField("alias")
								}, "改")
							)
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "汉化"),
						react.createElement("span", { className: "dsh-gl-tv" }, r.t ? "有" : "无")
					),
					react.createElement("div", { className: "dsh-gl-tr" },
						react.createElement("span", { className: "dsh-gl-tk" }, "MOD"),
						react.createElement("span", { className: "dsh-gl-tv" }, r.m ? "有" : "无")
					)
				),
				react.createElement(
					"div",
					{ className: "dsh-gl-actions" },
					react.createElement("button", {
						type: "button",
						className: "dsh-gl-btn",
						disabled: opening,
						onClick: handleOpen
					}, opening ? "正在打开…" : "📂 打开文件夹"),
					react.createElement("button", {
						type: "button",
						className: "dsh-gl-btn",
						onClick: handleCopy
					}, "📋 复制路径"),
					msg.text ? react.createElement("span", { className: "dsh-gl-msg" + (msg.cls ? " " + msg.cls : "") }, msg.text) : null
				)
			);
		}

		/* ------------------------------------------------------------------ */
		/* 主侧栏面板                                                          */
		/* ------------------------------------------------------------------ */

		function GamelibPanel() {
			const [data, setData] = react.useState(null);
			const [loading, setLoading] = react.useState(true);
			const [error, setError] = react.useState("");
			const [query, setQuery] = react.useState("");
			const [filter, setFilter] = react.useState("all");
			const [openKey, setOpenKey] = react.useState("");
			const [rebuildState, setRebuildState] = react.useState(null);
			const [rebuilding, setRebuilding] = react.useState(false);
			const [rebuildNotice, setRebuildNotice] = react.useState("");

			const pollTimerRef = react.useRef(null);
			const noticeTimerRef = react.useRef(null);
			const mountedRef = react.useRef(true);

			const stopPoll = react.useCallback(() => {
				if (pollTimerRef.current) {
					clearTimeout(pollTimerRef.current);
					pollTimerRef.current = null;
				}
			}, []);

			const flashNotice = react.useCallback((text) => {
				setRebuildNotice(text);
				if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
				noticeTimerRef.current = setTimeout(() => {
					if (mountedRef.current) setRebuildNotice("");
				}, 2600);
			}, []);

			const loadLibrary = react.useCallback(async (signal, silent) => {
				if (!silent) {
					setLoading(true);
					setError("");
				}
				try {
					const payload = await rpcCall("list", {}, signal);
					if (!mountedRef.current) return;
					setData(payload);
					if (payload && payload.rebuildState) {
						setRebuildState(payload.rebuildState);
					}
					setError("");
				} catch (err) {
					if (err && err.name === "AbortError") return;
					if (!mountedRef.current) return;
					if (!silent) setError(String((err && err.message) || err));
				} finally {
					if (mountedRef.current && !silent) setLoading(false);
				}
			}, []);

			const pollRebuild = react.useCallback(() => {
				stopPoll();
				const tick = async () => {
					try {
						const res = await rpcCall("rebuildStatus", {});
						if (!mountedRef.current) return;
						const st = res && res.state ? res.state : null;
						setRebuildState(st);
						if (st && st.running) {
							pollTimerRef.current = setTimeout(tick, 900);
							return;
						}
						setRebuilding(false);
						if (st && st.ok) {
							flashNotice("✓ 已收录 " + String(st.rows || 0) + " 个");
							await loadLibrary(undefined, true);
						}
					} catch (err) {
						if (!mountedRef.current) return;
						setRebuilding(false);
						setRebuildState({ ok: false, running: false, message: String((err && err.message) || err) });
					}
				};
				pollTimerRef.current = setTimeout(tick, 900);
			}, [stopPoll, flashNotice, loadLibrary]);

			react.useEffect(() => {
				mountedRef.current = true;
				ensurePanelStyles();
				const ac = new AbortController();
				void loadLibrary(ac.signal, false).then(() => {
					// 如果刚打开时发现服务端正在重建，接上轮询
				});
				return () => {
					mountedRef.current = false;
					ac.abort();
					stopPoll();
					if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
				};
			}, [loadLibrary, stopPoll]);

			react.useEffect(() => {
				if (rebuildState && rebuildState.running && !pollTimerRef.current) {
					pollRebuild();
				}
			}, [rebuildState, pollRebuild]);

			const handleRebuild = react.useCallback(async (mode) => {
				if (rebuilding || (rebuildState && rebuildState.running)) return;
				setRebuilding(true);
				setRebuildNotice("");
				try {
					const res = await rpcCall("rebuild", { mode });
					if (!mountedRef.current) return;
					const st = res && res.state ? res.state : null;
					if (st) setRebuildState(st);
					if (st && st.running) {
						pollRebuild();
						return;
					}
					setRebuilding(false);
					if (res && res.started === false) {
						flashNotice(res.message || "已经在重建中");
						pollRebuild();
						return;
					}
					if (mode === "fast") {
						const added = Number(res?.added || 0);
						const removed = Number(res?.removed || 0);
						const rescan = Number(res?.rescan || 0);
						flashNotice("✓ 增量 +" + added + " / -" + removed + " / 更新" + rescan);
						await loadLibrary(undefined, true);
					}
				} catch (err) {
					if (!mountedRef.current) return;
					setRebuilding(false);
					setRebuildState({ ok: false, running: false, message: String((err && err.message) || err) });
				}
			}, [rebuilding, rebuildState, pollRebuild, flashNotice, loadLibrary]);

			const handlePatchRow = react.useCallback((targetRow, patch) => {
				const targetKey = rowKeyOf(targetRow);
				setData((prev) => {
					if (!prev || !Array.isArray(prev.games)) return prev;
					return {
						...prev,
						games: prev.games.map((item) => (rowKeyOf(item) === targetKey ? { ...item, ...patch } : item))
					};
				});
			}, []);

			const deferredQuery = typeof react.useDeferredValue === "function" ? react.useDeferredValue(query) : query;
			const normalizedKw = String(deferredQuery || "").trim().toLowerCase();

			const games = Array.isArray(data?.games) ? data.games : [];
			const totalGB = react.useMemo(
				() => games.reduce((sum, r) => sum + parseFloat(r.g || 0), 0),
				[games]
			);
			const translatedCount = react.useMemo(
				() => games.filter((r) => r.t).length,
				[games]
			);
			const filtered = react.useMemo(
				() => games.filter((r) => matchRow(r, filter, normalizedKw)),
				[games, filter, normalizedKw]
			);

			if (loading && !data) {
				return react.createElement("div", { className: "dsh-gl-root" },
					react.createElement("div", { className: "dsh-gl-empty" }, "正在通过官方通道读取游戏库…")
				);
			}
			if (error && !data) {
				return react.createElement("div", { className: "dsh-gl-root" },
					react.createElement("div", { className: "dsh-gl-card" },
						react.createElement("h2", null, "游戏库面板加载失败"),
						react.createElement("div", { className: "dsh-gl-msg err" }, error),
						react.createElement("div", { className: "dsh-gl-actions" },
							react.createElement("button", {
								type: "button",
								className: "dsh-gl-btn",
								onClick: () => void loadLibrary(undefined, false)
							}, "重试")
						)
					)
				);
			}

			const roots = Array.isArray(data?.roots) ? data.roots : [];
			if (!data?.hasIndex || roots.length === 0) {
				return react.createElement(SetupView, {
					data,
					rebuildState,
					onRebuild: handleRebuild,
					onRefresh: () => void loadLibrary(undefined, false)
				});
			}

			return react.createElement(
				"div",
				{ className: "dsh-gl-root" },
				react.createElement(StatsHeader, {
					total: games.length,
					totalGB,
					translated: translatedCount,
					onRefresh: () => void loadLibrary(undefined, false)
				}),
				react.createElement(FilterToolbar, {
					query,
					onQueryChange: setQuery,
					filter,
					onFilterChange: setFilter,
					roots,
					rebuildState,
					rebuilding,
					rebuildNotice,
					onRebuild: handleRebuild
				}),
				react.createElement("div", { className: "dsh-gl-count-bar" },
					react.createElement("span", null, "命中 " + String(filtered.length) + " 个"),
					openKey ? react.createElement("button", {
						type: "button",
						className: "dsh-gl-mini-btn",
						onClick: () => setOpenKey("")
					}, "收起详情") : null
				),
				filtered.length === 0
					? react.createElement("div", { className: "dsh-gl-empty" }, "没有匹配的游戏")
					: react.createElement(
						"div",
						{ className: "dsh-gl-list" },
						filtered.map((row) => {
							const k = rowKeyOf(row);
							const isOpen = openKey === k;
							return react.createElement(
								react.Fragment,
								{ key: k },
								react.createElement(GameRow, {
									row,
									isOpen,
									onToggle: (r) => {
										const nextKey = rowKeyOf(r);
										setOpenKey((cur) => (cur === nextKey ? "" : nextKey));
									}
								}),
								isOpen ? react.createElement(GameDetail, {
									row,
									onPatchRow: handlePatchRow,
									onBackgroundRefresh: () => void loadLibrary(undefined, true)
								}) : null
							);
						})
					)
			);
		}

		/* ------------------------------------------------------------------ */
		/* 侧栏图标、标题与插件注册                                             */
		/* ------------------------------------------------------------------ */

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
				react.createElement("rect", {
					x: 1.8, y: 7.4, width: 20.4, height: 10.2, rx: 4.4,
					stroke: accent, strokeWidth: 1.6
				}),
				react.createElement("path", {
					d: "M7.6 10.9v3.4M5.9 12.6h3.4",
					stroke: accent, strokeWidth: 1.6, strokeLinecap: "round"
				}),
				react.createElement("circle", { cx: 15.9, cy: 11.9, r: 1.05, fill: accent }),
				react.createElement("circle", { cx: 18.3, cy: 14.2, r: 1.05, fill: accent })
			);
		}

		function GamelibTabTitle() {
			return react.createElement("span", null, "游戏库");
		}

		const inject = ["slots", "sidebarRight", "connection"];

		function apply(ctx) {
			pluginCtx = ctx;
			connectionSvc = ctx.connection;
			sidebarSvc = ctx.sidebarRight;
			exposeWhitelistApi();

			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "gamelib-button",
				order: 30,
				inject: (sessionId) => ({ sessionId })
			}, GamelibButton));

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
				scope.effect(() => tabs.register({
					id: TAB_ID,
					kind: TAB_KIND,
					multiple: false,
					keepMounted: true,
					priority: "extension",
					title: () => "游戏库",
					guide: [{
						id: "gamelib",
						order: 5,
						title: () => "游戏库",
						description: () => "浏览本地 PC 游戏库",
						icon: GamelibIcon
					}]
				}), "gamelib: sidebar tab type");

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
				console.log("[dsh-gamelib] 侧栏 tab 已注册 kind=" + TAB_KIND + " id=" + TAB_ID);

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
