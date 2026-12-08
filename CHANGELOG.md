# Changelog

All notable changes to **dsh-yache-pet** are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow SemVer.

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
