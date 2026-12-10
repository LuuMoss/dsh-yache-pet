# Changelog

All notable changes to **dsh-yache-pet** are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow SemVer.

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
