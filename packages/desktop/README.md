# @earendil-works/pi-desktop

Electron 桌面端：main 进程持有 pi 会话，renderer 只通过 IPC 契约渲染与下发命令。

## 进程布局

- `src/main/`：Electron 主进程。
  - `index.ts`：装配设置、主题、会话中枢、窗口与菜单，注册 IPC。
  - `session-host.ts`：会话中枢。打开过的会话各保留一个活 `AgentSession`，切走不打断运行；
    事件在这里合并（一帧一次的整体快照，含尚未提交的流式消息）后推给 renderer。
  - `session-files.ts` / `file-search.ts`：会话文件的列出、改名、删除，以及 `@` 引用用的项目文件搜索。
  - `transcript.ts`：消息到 transcript 契约的纯映射（思考块、工具卡片、diff、用量、错误）。
  - `settings.ts`：`userData/settings.json` 的读写（逐字段校验、去抖、原子替换），窗口几何也在里面。
  - `window.ts` / `menu.ts`：无边框窗口、几何恢复、外部链接收口；应用菜单只发动作 id。
  - `notifications.ts` / `notify-policy.ts`：右下角通知（系统 toast 与自绘卡片两种形态）与“该不该响”的判断
    （后者是纯函数，单测直接调）；`taskbar.ts`：任务栏徽标（Windows 叠图 / macOS dock 数字）。
- `src/preload/`：`contextBridge` 暴露 `window.piDesktop`（通知窗口另一份，暴露 `window.piNotice`），只做透传。
- `src/renderer/`：React UI。`App.tsx` 负责主题注入、快捷键与菜单动作分发；
  `store.ts` 折叠事件；`components/` 按区域拆成 sidebar / transcript / composer / settings；
  `styles/` 是从参考实现移植的设计系统（token、重新着色、组件样式）；
  `notification/` 是独立页面：右下角那张卡片自己的入口、组件与样式（跟主界面共用 token）。
- `src/shared/contract.ts`：main 与 renderer 之间全部数据形状、命令与事件。
  通知窗口那三个通道名在 `notice-ipc.ts`：preload 有两个入口，沙箱里的 preload 只能是单文件，
  两份入口不能共享运行时模块，否则 rollup 会把公共部分提到 `preload/chunks/`，沙箱加载不到。

## 功能

- **窗口**：无框 + 自绘标题栏。Windows 与 Linux 上最小化/最大化/关闭由界面自己画（和标题栏
  同层，所以对话框遮罩、hover、主题色都盖得到；系统绘制的 WCO 画在网页之上，盖不到），macOS 保留原生红绿灯；
  窗口位置/尺寸/最大化恢复，系统深色/浅色跟随，字号缩放与密度可调。
- **桌面通知**：模型这一轮跑完、或 `ask_user` 在等你回答时，响一声并弹出屏幕工作区右下角的一张通知。
  提示音是 pi-notify 的那个 chime（`src/renderer/assets/notify.wav`，主窗口渲染进程里放），
  系统那声提示音关掉（`silent: true`），不会响两遍。
  出场方式两种（设置 → `Notification style`）：默认的 **系统 toast**（Windows / macOS 原生通知，
  横幅消失后仍留在通知中心，翻得回来；版式照 ChatGPT 桌面端——正文不放大图标，标题栏那颗小图标
  来自 AUMID 注册项（`src/main/identity.ts`：白底黑线 π + 名字 `Pi Desktop`，每次启动自愈成 userData
  里的稳定副本，`npm run notification-icon` 重生成），
  或 **自绘卡片**（无边框透明窗口：不抢焦点、
  不进任务栏、始终置顶、主题跟着主窗口走，最多叠三张、每张 6.5 秒退场）。系统不支持 toast 时一律回退到卡片。
  两种形态内容一样：「Finished / Waiting for you + 会话名 + 最后一条消息或第一道题的摘要」，
  点一下都把主窗口叫到前台并切到那条会话。
  Esc 打断的那一轮不响——你自己叫停的，不必再告诉你（与 pi-notify 的 `aborted` 判断一致）。
  设置里三个开关：`Desktop notifications`（总开关）、`Only when away`（只在不在前台时提示，默认关——
  即默认每次跑完都响一次，与 pi-notify 的 `idle` 行为一致）、`Notification style`。
- **任务栏徽标**：弹过通知、你还没回来看的会话数，画在任务栏按钮右下角：
  Windows 走 `setOverlayIcon` 画黑牌白字（1–9，多了写 `9+`，图在 `resources/taskbar/`，
  `npm run badges` 重生成），macOS 走 `app.dock.setBadge`。口径是“弹过通知且当时没在看”
  （窗口不在前台，或弹的是别的会话），回窗口后摸掉当前那一条，别的会话的留着。
- **侧栏**：项目切换与最近项目、会话搜索、按今天/昨天/过去 7 天/更早分组、置顶、右键改名/删除、
  workspace 行右键新建会话，或把它移出列表（只移列表：会话文件留在磁盘，重新 Add workspace 加回来就都在；
  移走的是当前目录时，当前会话接到列表里下一个目录上，列表空了就回到未选择状态）、
  拖拽调宽、折叠；后台会话跑出新回答而用户还没切回去时画一个未读圆点（会话行，被折叠藏起来时上提到分组行或 workspace 行），切过去即清掉。
- **对话区**：用户气泡、助手 Markdown（GFM、表格、shiki 代码高亮与复制）、每个 step 的思考与
  工具调用折成一行活动链（默认收起，标题只报数量——几个工具、几段思考，结束后再加耗时；
  整轮跑着时标题下面多一行，预览当前这一步——思考带正文最新一段、工具带调用摘要，文字走扫光，
  中途的正文出来也不退回摘要），模型输出的正文按原顺序紧跟在那段过程后面、
  工具行展开参数/结果、edit/write 的行内 diff、`todo` 工具的任务卡片（标题行带完成度 `2/5`，
  展开是清单：完成打勾并划掉、进行中转圈加进行时标签、待办空心，有依赖的标出 `blocked by #n`，
  被拒绝的那次把原因写在清单上面）、每轮用量胶囊、
  轮末一张「已编辑 N files」卡片（文件数与总增减行；点标题或某一行在右侧栏打开逐行 diff，
  同一文件反复改只算一次净变化），
  运行中贴在对话尾部的一行状态（“Working for 12s”这类与步骤无关的通用文案，每八秒换一句，
  秒表是这一轮的总时长）、
  右侧用户消息定位条（悬浮预览、单击或拖动跳转）、贴底跟随与回到底部按钮。
  已提交但模型还没取走的插话在尾部画成一条虚线气泡（标 Queued，可整批撤回，文字退回输入框草稿），
  模型在下一个 step 边界取走后由正式气泡接手。
- **输入区**：自增高输入框、中文输入法安全的 Enter、草稿按会话保存、`/` 命令面板、
  `@` 文件引用补全、附件（回形针选文件、任意文件拖拽、图片粘贴）、模型选择（搜索 + 可用性）、
  思考等级、上下文占用与费用。输入框下沿是当前 workspace 的 chip：点开就是换一个目录，换的时候正在看的那一页
  也跟着换成那个目录里最近的一条会话（没有就新开一条空会话）——chip 上写着哪个目录，模型就在哪个目录里干活。
  附件图片作为图片内容直传，其余文件只把路径告诉模型，
  由 agent 自己的文件工具去读；附件上限 8 个，单张图片 10 MB。
  运行中 Enter 变成排队（steer），Stop 中止当前运行；下一轮才会发出的消息排在输入框上方一条窄条里。
  输入框上方还有一条 `todo` 状态条：`Todos 2/5` 加正在做（或下一条待办）的主题，
  展开是同一套清单；它取会话里最后一次 todo 调用的快照，所以随时是“现在”的样子，清空后整条自动收起。
- **沉浸模式**：按会话开关（输入框工具栏最右一颗按钮、命令面板一项、`Ctrl/⌘+Shift+M`）。
  打开后主栏换成 HTML 舞台：会话还没有页面时先给一张入口页（一句话说明 + 三个可点的例子），
  之后模型每轮的最后一步调用 `render_html` 交一份自包含 HTML，舞台把它放进沙箱 iframe 渲染。
  舞台自己固定两块：帧上方是这一轮的用户消息（带附件缩略图，点开可看原图），
  下方一条输入框是这一模式的唯一输入口（Enter 发出，运行中变成排队，Shift+Enter 换行）；
  所以页面只画内容，不必也不该回显消息或自己画输入框。
  页面里的 `window.pi.submit("...")` 仍会把一句话回传成用户消息，`window.pi.openExternal(url)` 只放行 http(s)。
  顶部细栏能翻这一轮/上一轮、切预览与源码、全屏、退出沉浸；运行中保留上一版，只盖一条 `Working…`。
  关掉开关就回到对话区，那一轮的产物显示成卡片，点开全屏预览。
  观感：每份文档（页面与入口页同一套）都由宿主注入 `--pi-bg`/`--pi-surface`/`--pi-fg`/`--pi-accent`
  等变量和一层基础排版，模型照着变量画就和界面同一套灰阶与字体，深浅色各一套；
  边界：帧 `sandbox="allow-scripts allow-forms"`（没有 `allow-same-origin`、弹窗、下载、顶层导航），
  文档响应头另带一份断网的 CSP（`connect-src 'none'`，禁外链），所以页面只能用内联样式与内联 SVG；
  模型没调工具但正文里只有一个 ```html 围栏块时兜底成产物（卡片上标 `from text`），两样都没有就照常显示正文。
  产物正文存在会话消息里（`toolResult.details`），单份上限 512 KB，重开会话原样回放，删会话一起清掉。
- **命令面板**（⌘K / Ctrl+K）：动作 + 会话搜索，键盘可操作。
- **MCP**：`/mcp` 弹一个模态（窗口上方居中，Esc 关闭）：上面是搜索框，按名字过滤；下面跟着当前 workspace 的
  MCP 清单，等宽一行一条，名字前一个状态点、最右侧一个开关。状态点与 pi 自己的 `/mcp` 管理器同源：绿 =
  连上了，红 = 连失败（悬停看一行原因），黄 = 要登录，灰 = 在连、断开了或已停用。状态来自 MCP 扩展在
  会话事件总线上推的全量快照（`builtin:mcp:servers`），连上、掉了、开了、关了都会重推一份，不轮询。
  桌面会话和 CLI 一样装 pi 的内置扩展（`builtInExtensions`：MCP、codemode、tool_search、llama.cpp），
  所以 MCP 服务器真的会连、工具会注册；`/mcp` 改的就是它们读的那份配置。
  开关控制启用。清单来自 `~/.pi/agent/mcp.json` 与项目的 `.pi/mcp.json`（项目里同名条目覆盖全局）。
  开关只写进项目的 `.pi/mcp.json`（`{ "mcpServers": { "<name>": { "enabled": false } } }`），
  全局那份还是手改。改动只落到还没开始聊的会话上：它们就地重载扩展、MCP 重读配置；正在跑的、
  已有历史记录的会话保持原样，新开的会话才用新配置。
- **ask_user**：`@eko24ive/pi-ask` 的提问在桌面端画成贴在输入框上方的作答卡片（单选/多选、自填、整次备注；
  多题用圆点或 Back/Next 切题，提交在右下角）；它不是模态弹窗：没有遮罩、不抓焦点，点卡片外面也关不掉，
  只有 X（有草稿时先确认）或 pi-ask 自己结束这次提问才收起，X 走显式 cancel 让那一轮立刻拿到结果。
  提问按会话归属，但只渲染当前会话那一张：切到别的会话时卡片让位（草稿留在缓存里，切回来接着答），
  那份会话只在侧栏行尾画一个空心点。会话以 `mode: rpc` 绑定扩展、宿主自带事件总线（每会话一条），
  走 pi-ask 的 started/submit 契约。包名换过一次（上游 `@eko24ive/pi-ask`，分叉 `@fenlyin/pi-ask`），
  两个前缀的通道都订：装的是哪一份都问得出来，回话用发起这次提问的那个前缀。
- **设置页**：外观（主题/字号/密度/显示项）、当前 agent 状态、会话信息，改动即时生效。
- **Issues**：标题栏一颗图标、命令面板一项，`Ctrl/⌘+Shift+I` 随时开关（Esc 收起）。
  issue 区是主栏里的独立面：左边列表（Active / Review / Closed 三档）、右边标题、正文、评论与动作；
  动作只在这里，对话区只在线程会话顶部留一条指回去的窄条。

  正文存原文、按 markdown 渲染（GFM：标题、列表、表格、代码块），点 `Edit` 才回到源码编辑。
  图片写 `![alt](docs/shot.png)`（相对路径按 issue 所属 workspace 解析）或 https 链接，由 main 读成
  data URL 再交给界面（渲染进程的 CSP 只放 data:），读不出来的原因写在图原来的位置上。
  编辑态与新建表单都有 `Preview` 按钮，弹窗里渲染当前（未保存）的正文。

  也可以直接把图片粘进正文：图按文件头认出格式后存到 `userData/issues/images/`（不进仓库、不上传，
  单张 10 MB 内），正文里只插一行指向文件的 markdown 链接，渲染时照样显示。

  队列就是列表行前的复选框：勾上入队、取消出队，列表顶部一颗全选框按当前这一档批量勾/取消，
  右键行出菜单（选中、打开线程、入队/出队、删除）。详情页不放入队按钮。

  推进方式：点头部 `Run queue` 后，main 的 runner 按设置里的并行条数（1–5，默认 3，`设置 → Issues`）
  同时跑多条，
  给每条 issue 建（或复用）一个专属会话，把编号、标题、正文和上次运行后用户补的评论发进去。
  并行度按设置实时生效：跑完一条就从前面的队列补一条。该会话比别人多四个工具：
  `issue_read` / `issue_comment` / `issue_finish` / `issue_block`。交卷只到 review，关闭只能人来点：
  模型自评“完成”不算数。卡住时 issue 退回 open 并写清缺什么，队列接着跑下一条；一轮报错就退回
  queued 且不再开新的（已在跑的那几条让它跑完），不空转重试。应用退出时还在跑的 issue 下次启动
  自动回到队列。

  issue 存在 `userData/issues.json`（与 `settings.json` 同目录，去抖 + 原子替换），不进仓库；
  线程会话就是普通会话，侧栏照常显示，标题写成 `#12 标题`。

## 运行

```sh
npm install --ignore-scripts
node node_modules/electron/install.js
npm run desktop:dev                     # 仓库根，开发模式
npm run desktop:build                   # 产物在 packages/desktop/out/
npm run desktop:dist                    # 打 Windows 安装包，产物在 packages/desktop/release/
npm run check:desktop                   # 只跑本包的 tsc
npm --prefix packages/desktop run test  # 纯映射与状态折叠的单元测试
```

`desktop:dist` 走 electron-builder（配置在 `electron-builder.yml`）：向导式安装到用户目录，
装完在开始菜单和桌面各留一个 `pi Desktop` 快捷方式，exe 名为 `pi-desktop.exe`。
看打包结果不必装：`npm --prefix packages/desktop run dist:dir` 出 `release/win-unpacked/`，直接跑里面的 exe。

桌面端没法像 CLI 那样从 npm `bin` 启动：`out/main/index.js` 是 Electron 主进程入口，
必须由 electron 可执行文件带着 app 目录启动（`electron <app 目录>`）；用 node 跑只能拿到 `electron`
模块导出的二进制路径，`app`、`BrowserWindow` 都不存在。

pi SDK 是运行时依赖，main 侧保持 `external`；类型检查通过根 `tsconfig.json` 的 paths 读 pi 源码。

Linux 上 Electron 的 SUID sandbox 需要 root 属主的 `chrome-sandbox`（4755），否则用
`ELECTRON_DISABLE_SANDBOX=1 npm run desktop:dev`。

## 已知边界

- 只做单窗口单项目，没有插件管理；MCP 只有启用开关，登录、重连与工具暴露层级仍在 CLI 的 `/mcp` 里。
  其余（语音、computer-use、远程主机、定时任务与工作树面板）也没有。
- 没有自动更新；安装包没配图标与代码签名，用 Electron 默认图标，Windows 会提示未知发布者。
- 助手消息里的原始 HTML 一律丢弃（`skipHtml`）：对话区的 markdown 永不执行模型写的 HTML，
  会执行的是沉浸模式里那份走 `pi-artifact` 协议、带独立 CSP 的沙箱文档。
- 沉浸模式的产物帧与主界面同进程（自定义 scheme 的 iframe 在 Chromium 里基本不做站点隔离）：
  页面里写 `while(true){}` 会连主界面一起冻住，刷新窗口才恢复。彻底的做法是换成 `WebContentsView`，
  这次没做。
- 「已编辑文件」只统计 `edit`/`write` 调用：bash 等 shell 命令改的文件不在清单里（没有快照可比）。
  `write` 带的是新文，旧文按空算，所以覆盖写只报新增行；单次改文件的前后文本截到 24k 字符，
  截过的文件在卡片上标 `partial`。
- 大目录的 `@` 搜索在 main 同步遍历（上限 2 万文件，5 秒缓存）。
- 桌面通知只在应用运行时有效：Windows 上关窗口就是退出，没有常驻进程留在后台接通知（已弹的系统 toast
  仍然留在通知中心）。透明窗口靠桌面合成器，Linux 上没有合成器时卡片的圆角与阴影会丢掉（内容还在）。
- 任务栏徽标在 Linux 上没有对应接口，不画；系统 toast 在没装安装包/开发模式下可能显示成 “Electron”
  或不显示（Windows 要快捷方式与 AUMID 对得上，装过就正常）。

## 许可证

本目录以 LGPL-3.0 发布（见 `LICENSE-LGPL-3.0`）；移植来源与边界见 `NOTICE.md`。pi 本体仍是 MIT。
