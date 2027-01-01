# Changelog

All notable changes to **dsh-yache-pet** are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow SemVer.

## [0.3.1] — 2027-01-02

### Changed
- **README 首页说明翻新**（readme-only，无代码改动）：引言补「念读语言跟随会话（八语）」；新增「念读语言」段——八语跟随 DSH 会话语言、「回复念读语言」闸门、克隆嗓语言匹配防串嗓。npm/GitHub 主页介绍同步翻新。

## [0.3.0] — 2027-01-02

### Added
- **回复念读语言闸门 `ttsReplyLang`**（`src/index.js`）：念读链路全走一道闸——显式选择优先，`auto` 回落界面语言（DSH 官方 locale 服务）；转述/搭话/唤醒应答/打断 prompt 的目标语言＋引擎语言标全由它定。设置页 TTS 卡、快捷面板、独立小窗语言菜单新增「回复念读语言」选择器（auto＋八语共 9 项）。
- **八语 i18n**（`i18n/*.json` ×8、`src/index.js`、`src/client.js`、`runtime/desktop/pet.js`）：新增 `i18n/` 字典目录（扁平 key→字符串）＋ host `GET /i18n?lang=` ＋ client/小窗 `t()` 通道；语言源＝DSH 官方 locale 服务（`ctx.get('locale')`，服务缺失回落 `navigator.language`）；启动时 POST `/locale` 推给 host 落盘 `locale-lang.txt`，小窗冷启动跟着走；设置页/快捷面板/气泡/小窗菜单全部 UI 文案 keyed，缺键回落 zh 再回落键名本身。
- **人设语言对齐**（`src/index.js`）：转述/搭话前拿「回复念读语言」跟人设文本语言比对——不同就把人设预翻译成念读语言、按「正文指纹＋目标语言」缓存（`persona-lang-cache.json`，120s 超时，启发式先挡再问模型）；修「闸门见了 en、prompt 下了英文令、862 字英文答复照样被中文人设正文拽回中文」。只救念读注入的两处，官方注入段不碰。
- **LLM 语言规则 `LANG_RULES`**（`src/index.js`）：general＝「回复语言跟随主人当前输入的语言」、paraphrase＝「转述输出语言必须跟随被转述原文的语言」，八语文案按闸门语言注入；`LANG_NAMES` 显式点名目标语言，防混合语言原文被中文语境锚定。
- **念读行首标签本地化 `PARA_LABELS`**（`src/index.js`）：💡 建议/⚠️ 风险 等按闸门八语本地化（zh/ja 全角冒号、其余半角）；只有标签是进输出的 token，规矩文本本身保持中文——模型读规矩、按目标语言吐标签。
- **独立小窗语言菜单**（`runtime/desktop/pet.js`）：语音菜单新增 `voice.lang` 菜单（与设置页同款 9 项），`/config.lang` 跟 host 落盘语言；小窗 5 秒轮询热切 UI 文案。
- **SenseVoice 语言标 `lang_hint`**（`engine/dsh_worker.py`）：host 传语言、worker 优先采（假名→ja、CJK→zh、其余 en）；`<|ja|>` 等 token 真实（模型 lang_tokens 验证）。
- **WinError 206 DLL 预加载**（`engine/dsh_worker.py`）：`ctypes.CDLL` 时按绝对路径预加载同目录全部依赖 DLL（`LOAD_WITH_ALTERED_SEARCH_PATH`）——Windows 按「函数所在目录→System32→PATH」搜 DLL，别处同名 DLL（如引擎目录里的旧 `ggml.dll`）会劫持出 206；`_is_gpu_failure` 排除 206（CPU 侧 DLL 搜索顺序问题，不假升 GPU 分支）。

### Fixed
- **转述语言锚定**（`src/index.js`）：「跟随原文语言」这种相对规则在原文混合语言时会被中文人设墙锚定——非 zh 分支直接点名目标语言。
- **人设语言拽翻**（`src/index.js`）：念读语言钉死 en/ja、prompt 下了语言令，中文人设正文把输出拽回去——人设语言对齐预翻译兜住。
- **win32 DLL 搜索顺序**（`engine/dsh_worker.py`）：`faster_qwen3_tts` 自带 `SDL3.dll`/`ggml.dll` 被别处同名 DLL 劫持 WinError 206——预加载修。

### Changed
- **搭话台词规矩八语统一**（`src/index.js`）：旧「不许出现英文单词」统一为「只用『{目标语言}』说：代码串、公式、网址、路径、命令名、英文文件名、反引号一律不进台词——克隆嗓一遇就串嗓；正常的词和简短的英文口头短句（OK、sure 这种）可以保留」。
- **设置页 schema 描述双语**（`src/settings.js`）：每行 description 追加英译（`中文 / English`）；`wakeLang` 描述改「自动判中英日」。
- **README / docs/DETAIL / package.json description**：新增「念读与转写语言」说明＋克隆嗓语言 bullet——念读用什么语言就用什么语言的克隆嗓最自然，不然不能保证念读声不串嗓。

## [0.2.5] — 2026-12-30 (pre-release, not yet published)

### Fixed
- **修复 DSH 0.4.0-rc.2 更新后桌面外观紫磨砂层**（`src/client.js`）：rc.2 在 AppFrame 与会话滚动区之间新插会话根层 `an3WzG_root[data-phase]`、CSS 写死 `background: var(--dsw-alias-bg-base)`；插件已把 body 变量打透成 transparent，但 JS 兜底只清「往上第一个不透明祖先」就 break → 真根层漏网，deskGlassTint 深靛紫 #08042a@50% 隔层糊出紫磨砂。两处最小改动：① 打透段补哈希无关 `[data-phase]{background:transparent !important;}`；② JS 兜底去 break、改清全部不透明祖先层——以后再插层免疫。插件零回归。

## [0.2.4] — 2026-12-27 (pre-release, not yet published)

### Fixed
- **修复人设那块跟 DSH 系统内置人设表的对接事宜**（`src/index.js`）：新增 `yache:persona` 官方系统提示段——人设改走 DSH 官方系统提示通道、由插件每轮自行注入：AGENT.md 非空时每轮注入全局人格（设置页保存下轮即生效、免重启；空则官方自动撤段）。剥注释/判空/花括号压缩/截断保护均为插件自行实现。
- **关掉静默开关后正文气泡立即恢复全文展开**（`src/client.js`）：样式 effect 的依赖数组补上 `silentMode`，收起 CSS 与点击监听当场清干净，不再残留到下一轮。

### Added
- **静默执行总闸 `silentMode`**（`src/index.js`、`src/client.js`、`src/settings.js`、`runtime/desktop/pet.js`、`runtime/desktop/pet.html`）：注册官方系统提示段 `yache:silent-mode`（order 300；关＝回空串、官方撤段）。打开＝她整只安静：念读链路全哑（client / 独立小窗双端 sayOn 总闸），设置页、快捷面板、右键菜单里念读相关开关与档位全变灰（数值保留、关掉恢复），助手正文气泡收成细灰条（🤫 执行记录·点击展开）；唤醒词和打字不受影响。

### Changed
- **DSH 0.4 兼容**（`package.json`）：`@deepseek-ai/dsh-llm` peer 区间加宽为 `^0.2.0-rc.1 || ^0.3.0-rc.1 || ^0.4.0-rc.1`——0.4.0-rc.1 桌面端提供 dsh-llm 0.4.0-rc.1，旧区间会按 incompatible-version 拒载；其根入口照旧导出 `createUserMessage` / `BlockAssembler`，源码零改动。

## [0.2.3] — 2026-12-26 (pre-release, not yet published)

### Added
- **One-click Electron runtime download from the settings page** (`src/index.js`, `src/client.js`): the standalone mini window needs an Electron runtime; previously you either reused the copy bundled with DSH desktop or pointed the environment variable `DSH_YACHE_ELECTRON` at one — a rough edge for newcomers. A new "Electron runtime" row sits under "Standalone window mode": when the runtime is missing it shows a **⬇ Download** button that pulls Electron 43.3.0 (npmmirror CN mirror first, GitHub fallback; resumable, byte-pinned), extracts and verifies in place, and the mini window opens right away. The row is a state machine — detecting… / not installed / downloading xx% / ready ✓ / failed (with reason) — with a live percentage and a retry button.
- **Download progress on the desktop status route** (`src/index.js`): `GET /desktop` now exposes `dl:{phase,completedBytes,totalBytes,error}`, and a new `POST /desktop?op=download` starts or resumes the download (idempotent: answers ready when the runtime already exists).

### Fixed
- **Download state no longer freezes after a first failure** (`src/index.js`): the status object was a `const` reassigned per phase, so after the first failure the row stayed stuck in the failed state forever. It is now a mutable binding with re-entrance protection: failures retry and retries resume from the byte offset.

### Changed
- **The standalone-window-mode row description points at the download button** (`src/client.js`): the description no longer lists environment-variable paths; it tells the user a missing runtime can be downloaded from the row below — shorter copy, shorter path.
## [0.2.2] — 2026-12-24 (pre-release, not yet published)

### Added
- **Voice-options quick panel in the chat input bar** (`src/client.js`): a small slider button next to the microphone opens a popover with two switches — wake word and read-aloud replies — plus a 「语音设置 ›」 entry. Same config path as the right-click menu and the settings page (single-field `PUT /settings`); the in-window pet and the standalone-window pet pick the change up on their next `/config` poll. The button hides itself while the microphone row is expanded.
- **Three polyphonic reading corrections** (`engine/dsh_worker.py`): 重打 / 重汉化 / 重说 now read as chóng (second tone), per the owner's 12-21 corrections.

### Fixed
- **Echo / garbage send gate on both follow-up send paths** (`runtime/desktop/pet.js`, `src/client.js`): a transcribed follow-up that is pure kana garbage (SenseVoice hallucinating Japanese kana on quiet or noise segments) or that mirrors the pet's own just-spoken text is dropped instead of being sent into the conversation; the wake-handoff segment likewise ignores echo tails. Read-aloud gain is normalized so synthesized replies are neither too quiet nor too loud.
- **Kana garbage on wake commands** (`src/index.js`): a wake hit whose command holds fewer than four Han characters (e.g. 「まま。ま妈。まあまあ。」) is treated as a wake-only shout — the microphone re-opens for the next attempt instead of pushing the garbage into the chat box.

### Changed
- **GPU pack re-pin** (`src/index.js`): the cuda-pack-v1 asset sha256 / byte count now match the current release artifact.
- **Package line-endings normalized to LF**: every text file in the release zip is now LF; v0.2.1 had shipped 44 files with CRLF working-tree endings. Packaging now stages from git blob bytes so package ≡ repository.

## [0.2.1] — 2026-12-19 (pre-release, not yet published)

### Fixed
- **Hardcoded wake-word variants no longer baked in** (`src/settings.js`): the `wakeWordVariants` setting used to ship a fixed homophone list that only made sense for one particular wake word. It now defaults to empty, and each user fills in the homophones for their own wake word; the settings description is made generic.
- **Continuous voice conversation no longer closes the microphone early** (`runtime/desktop/pet.js`, `src/client.js`): the follow-up listening loop used to give up after three consecutive empty transcriptions, cutting a live conversation short whenever the transcriber sliced a silence or a noise burst. Empty segments now just re-open the microphone and keep listening; it closes only on the stop word or the idle timer.

### Added
- **Optional homophone wake-word matching** (`package.json`, `src/index.js`, `src/client.js`): a new optional dependency `pinyin-pro` (^3.29.5) lets the wake detector recognise the wake word by its pronunciation even when the transcriber writes it with a different character. The voice settings page gains a 「语音拼图库」 row with a one-click download button; the library is fetched on demand into a local `node_modules` and picked up without a restart. As an `optionalDependency`, installs that skip it are unaffected — wake-word matching simply falls back to literal / variant matching.

### Changed
- **The wake-word input placeholder is no longer hardcoded** (`src/client.js`): the wake-word field on the voice settings page used to echo the pet name as a placeholder; it is now blank, so no single persona name is baked into the generic plugin.

## [0.2.0] — 2026-12-14 (pre-release, not yet published)

### Added
- **Two new behaviour-engine settings make the plugin's model calls engine-agnostic** (`src/settings.js`, `src/index.js`, `src/client.js`, `cordis.patch.yml`): every in-plugin LLM call (paraphrase / proactive chatter / hint probe) now follows two user-configurable rules, so the plugin does not depend on which inference engine sits on the other side (Ollama / llama.cpp / vLLM / Strata…):
  - **Output budget floor** (`llmMaxTokens`, default 4096, range 128–32000; settings row 「说话额度下限」): the per-call token-budget floor — the actual budget is the larger of this floor and each call's designed value (300 / 700 / 1000). Even an engine that defaults to thinking and burns the whole budget into reasoning blocks can no longer squeeze the visible answer empty.
  - **Don't-overthink hint, three levels** (`llmEffortHint`: `auto` / `on` / `off`, default `auto`; settings row 「别思考提示」): whether to send `reasoningEffort: 'off'` at all. In `auto` the plugin runs a one-time 64-token probe on the first call of each model route — if the probe returns visible text the hint is sent, if it comes back empty the hint is dropped and the budget floor alone guarantees a non-empty answer. `on` / `off` force the hint on / off for engines that honour or reject the field.
- **Settings-UI rows for both new settings** (`src/client.js`), plain-language labels, saved through the existing settings route.
- **docs/DETAIL.md**: new 「通用化规矩（v0.2.0）」 section documenting the two rules.

### Changed
- The paraphrase (`paraphraseReply`) and proactive-chatter (`proactiveLine`) LLM calls no longer hard-pin `reasoningEffort: 'off'`; both now resolve the hint through the `auto` probe above and apply the budget floor. On the known local engines behaviour is unchanged — the probe answers the same way the pin did, and the default floor (4096) sits at or above every designed budget, so the effective budget can only grow, never shrink.

## [0.1.9] — 2026-12-14 (pre-release, not yet published)

### Fixed
- **The composer voice control no longer breaks the page's plugin sync** (`src/client.js`): DSH 0.3.0's official voice-input plugin (`@deepseek-ai/dsh-experimental-client-ui-voice-input`) and this plugin's pet microphone both target the single `conversation.input.activity` composer slot. With both registering at the default priority 0, the official plugin's registration was rejected — `single slot "conversation.input.activity" already has a registration at priority 0 … register at a different priority to shadow it` — and the page reported 本页面的插件未能完成同步. The pet microphone now registers at `priority: -1`, the lowest priority, so it shadows the official occupant deterministically instead of colliding with it: the page syncs cleanly again and the pet's voice control stays the visible composer control — the occupant selected for this release.
- **The pet reads its persona-rewritten report aloud again instead of reciting the raw answer** (`src/index.js`): the paraphrase and proactive-chatter LLM calls now pin `reasoningEffort: 'off'`. When the session's reasoning effort was `high`, the model spent the reply's entire token budget on the reasoning block and squeezed the visible answer empty — the plugin's text extractor returned nothing, so the pet fell back to reading the raw answer verbatim. Both calls are short summary/report tasks rather than deep reasoning, so the thinking level is now fixed off and no longer drifts with the session setting.

## [0.1.8] — 2026-12-13 (pre-release, not yet published)

### Security
- **Admission is now enforced by the host's native route auth, not a plugin-side gate** (`src/index.js`): the v0.1.7 fence called `connection.requestRejection` through the service context, but under DSH 0.3.0 the connection service is not injected at request level, so that gate could not run reliably there. The plugin's HTTP routes now declare `auth: 'required'` and the host's WebServer authenticates every request itself (anonymous → 401, foreign origin without a session cookie → 403, host auth service unavailable → 503), passing the verified peer to the handler. The manual gate is removed and admission is unified onto this single host-native path — the fail-closed behaviour requested in polang233/dsh-plugin-index#1061 is now enforced by the host and cannot drift from its auth state.

### Changed
- **DSH 0.3.0 compatibility** (`package.json`): the `@deepseek-ai/dsh-llm` peer-dependency range now also accepts `^0.3.0-rc.1` (previously `^0.2.0-rc.1` only), so the plugin installs on DSH 0.3.0-rc.1 without a peer warning. No runtime code change from this.

## [0.1.7] — 2026-12-13 (pre-release, not yet published)

### Security
- **Admission fence is now fail-closed** (`src/index.js`): the per-request host-auth gate called `connection.requestRejection` through an optional chain, so a host build where the connection service (or that method) is unavailable yielded `undefined` — indistinguishable from "checked and allowed" — and every plugin request slipped through unauthenticated: settings read/write, voice-component install (STT / TTS setup jobs) and all other routes included. The gate now verifies the method exists before calling it and answers **503** when the host's auth service is unavailable; only a real "checked, allow" (`undefined` returned by an invoked `requestRejection`) passes. When the service is present, behaviour is unchanged (401 anonymous, 403 foreign origin). Requested in polang233/dsh-plugin-index#1061.

## [0.1.6] — 2026-12-12 (pre-release, not yet published)

### Fixed
- **Voice engine GPU→CPU fallback now trips only on genuine GPU failures** (`engine/dsh_worker.py`): the “GPU failed → drop this process to CPU for its lifetime so it doesn’t oscillate” ladder previously fired on *any* exception once the model had loaded on a non-CPU backend — a one-off file lock or model glitch pinned the whole pet to CPU forever even though the GPU was perfectly fine. It now descends only for memory / backend-availability errors (out-of-memory, CUDA, `no ggml backend`, `backend_init failed`, matched via `_GPU_FAIL_MARKERS` / `_is_gpu_failure`); transient non-GPU errors are raised straight through. A first-load GPU failure (before any backend has been recorded) also enters the ladder now instead of being raised. Byte-for-byte the same fix as the Hermes-side worker.
- **Importing the TTS worker no longer prints a `SyntaxWarning`**: the module docstring held Windows paths (`\models`, `.venv`, `\qwentts_cpp`) whose `\m` / `\.` / `\q` are not valid escape sequences, so Python warned on every import; the docstring is now a raw string. No behavior change.

## [0.1.5] — 2026-12-11 (pre-release, not yet published)

### Fixed
- **Sidebar frost box no longer slices through the “New session” button**: the frosted panel's top edge is now measured at runtime from the button's real position (button top − 12 px, converted into the panel's own coordinate space — the earlier code mixed viewport and relative coordinates, which pushed the edge right across the button) and all four corners are rounded, matching the official framed look.
- **Resize / collapse no longer wipes the look**: DSH re-renders (dragging the sidebar width, collapsing, expanding, switching sessions) *rebuilds* the sidebar DOM, so every one-shot style pass and its ResizeObserver ended up observing detached nodes — frosting, button colors and box edges vanished after a resize. The whole styling pass is now an idempotent re-apply that self-heals on a 800 ms poll, re-finding the box and button by geometry each round; no hard-coded width guard survives (the old `< 340 px` cap mis-picked the frost layer once the sidebar was dragged wider, painting an inner layer and leaving an outer one — the “double frame” artifact).
- **Stray background-image layer behind the frost box removed**: the passthrough sweep only cleared `background-color`, so the official `background-image` layer behind the panel kept showing square corners behind the rounded frost; both are now cleared, and stale inline frost from earlier passes is wiped before repaint.
- **Collapsed sidebar keeps the new-session button reachable**: when the sidebar is collapsed DSH squashes the column to 0 px wide and clips the button away; it is now floated (fixed) into the top bar right next to the collapse toggle — clicking it still creates a session, and it glides back into the sidebar on expand. No DOM was moved (moving React-owned nodes blanked the sidebar in earlier attempts).

### Changed
- **Chat avatars now float outside the message bubbles, symmetrically**: the injected avatars used to be the first flex item inside each row, which put the assistant avatar *inside* the bubble. Both sides now hover outside — yours top-right, the assistant's top-left — on the same horizontal line, with the gutter beside the bubbles (≈ 84 px) always large enough for the 24–64 px size slider.

## [0.1.4] — 2026-12-10 (pre-release, not yet published)

### Fixed
- **Polyphonic Chinese characters now read correctly**: the 196-entry polyphone table was ported into `engine/dsh_worker.py` and wired into the normalization chain, so 重新 reads *cháoxīn*-style (chóng), 银行→háng, 重量→zhòng, 更新→gēng, 处理→chǔ and the rest land on the right tone instead of the default reading.
- **Spoken time / grouped numbers / units**: `9:05` used to come out as “九:05” because the time regex required a word boundary that CJK text never provides — now bounded by digits instead, zero-padded to 九点零五分 (and `21:47:09` → 二十一点四十七分零九秒). Thousands separators are consumed as one number (`37,652万元` → 三万七千六百五十二万元), unit suffixes (km / kg / m / ml / l, case-insensitive) read as units, and `3.7%` becomes 百分之3.7 before digit expansion.
- **Market updates no longer delete downloaded dependencies**: the official plugin manager updates a bundle by removing it first and installing the new version afterwards, and that removal fires the plugin's dispose hook while the config still lists no entry — the old code deleted the engine runtime right there, so every update threw away the embedded Python environment, the ~1.5 GB CUDA acceleration pack and the engine venv, forcing a re-download from the settings page. Removal is now confirmed by a delayed re-check (every 10 s, up to 30 minutes) that only deletes when the plugin is absent from the config list, no `pnpm` run is in flight (`.plugin-manager/run.json`) and the package directory is gone; a pending marker plus a clean-up on next start keep slow, offline or rolled-back updates from wiping anything. The profile directory behind that re-check is now derived from the package location (`<profile>/node_modules/<package>`) whenever the host did not export `DSH_PROFILE_DIR`, so a genuine uninstall is still detected rather than waiting out the 30-minute timeout and silently leaving the ~1.6 GB download behind.

### Added
- **Admission fence on all plugin HTTP routes**: every request under the plugin's route prefix now passes the host's per-request check — anonymous requests get 401, foreign-origin requests without a session cookie get 403 (same wiring as the official open-in-app route). The standalone mini window warms a session cookie via a launch-token URL, then loads its page from the plugin's own `/page` route (same origin as its API); if the cookie can't be obtained it falls back to `loadFile`, degrading gracefully instead of crashing.

### Fixed
- **Standalone mini window boots again**: after the fence landed, the window's `file://` page could no longer reach the API (its `Origin: null` fetches were rejected wholesale) and the relative `pet.js` reference 404'd against the route table, leaving a transparent blank window. The window is now served from the `/page` route, which also serves `pet.js`, keeping page and API same-origin.
- **Unified desktop-pet sizing**: the settings-page 桌宠外观 slider and the right-click size menu now write the same source of truth (`petScale` in global settings) instead of the menu saving a hidden local archive that permanently overrode the slider. The standalone window re-syncs within ~5 s through its existing config poll (reusing the `yacheWin.scale` IPC), so dragging the slider resizes both the in-window pet and the mini window live.

## [0.1.2] — 2026-12-09 (pre-release, not yet published)

### Added
- **Independent sidebar frost controls**: the left sidebar now has its own three settings — sidebar blur / sidebar opacity / sidebar color — instead of being overridden by the unified window-glass slider. Unset sidebar blur inherits the shared frost strength, so existing setups keep looking identical.

### Changed
- Renamed the desktop-appearance row "侧栏磨砂" to "侧栏透明度": the row is an opacity slider, and the new name says what it does (it now pairs with sidebar blur / sidebar color, mirroring the glass trio).
- Glass row description updated to point at the sidebar's three independent controls.
## [0.1.1] — 2026-12-09 (pre-release, not yet published)

### Changed
- **Unified DSH-window appearance**: the window's top menu bar now shares the pet area's frosted-glass styling — the backdrop band is anchored to the real header element, so the tab row no longer exposes raw wallpaper.
- **Renamed "LLM ad-lib lines" (LLM 现编台词) to "Murmurs" (碎碎念)** on every surface: in-window pet right-click menu, standalone-window pet right-click menu, behavior-engine settings row, and settings schema descriptions.

### Fixed
- Top band could miss the header on cold start (header mounts after the one-shot scan); the band builder now retries up to 15 times (400 ms apart) until the header exists, and removes itself if styling fails.
## [0.1.0] — 2026-12-07 (pre-release, not yet published)

First public-ready release: a local voice desktop pet ("Yache") for DeepSeek Harness.

### Added
- **Full local voice loop**: wake word → SenseVoice transcription (DSH built-in, no extra model) → current session agent → cloned-voice TTS (Qwen3-TTS via `engine/dsh_worker.py`, zero-disk PCM streaming).
- **Wake word fully user-defined**: free-text wake word (no link to the persona name), optional homophone variants, blur/Enter commit, blank = wake off. SenseVoice transcription word matching — no separate KWS runtime.
- **Desktop pet**: 45 frame-art action directories (10,202 webp frames) reused from [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT), 46 action labels, weighted idle, click zones.
- **Behavior engine**: motivation variables (boredom / energy / mood / affection) evolve over time; she acts and speaks on her own — typewriter bubble (silent) or bubble + spoken line.
- **Three output channels + guards**: bubble, speech, session text; do-not-disturb windows, rate limits, LLM ad-lib lines off by default with an hourly budget.
- **Standalone Electron mini window** (`runtime/desktop/`): drag, fling with screen bounce, position persistence; runs beside the web page.
- **Two-level right-click menus** (four modules) in both web page and mini window, sharing the same settings store as the settings page.
- **Settings page**: six cards (pet look / desktop look / voice with four sub-tabs / behavior engine / extensions / about), 100-key whitelist, mutual-exclusion and conditional hiding.
- **Extensions**: weather broadcast (city + interval), DeepSeek balance broadcast (reads `DEEPSEEK_API_KEY`, off by default, low-balance reminder), sub-agent message guard.
- **One-click install wizard**: embedded Python + pip bootstrap, Qwen3-TTS GGUF model download (huggingface.co with hf-mirror fallback), optional CUDA accelerator pack (GitHub release + CN proxies), progress + resume + SHA/byte pinning.
- `DSH_YACHE_DEBUG=1` debug-log master switch: release builds write zero log files by default.

### Notes
- Requires Windows + DeepSeek Harness desktop; GPU acceleration optional (NVIDIA, CUDA 12).
- Wake word no longer falls back to the persona name; blank wake word means she stays silent-until-typed.
