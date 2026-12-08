# 美术与动作层（assets）

桌宠的**帧美术**与**动作清单**。复用姿势已定：**A · fork 进本包**（已落地）。

## 实际布局（姿势 A，已拷入）

```
assets/pet/<action>/*.webp   ← 24 个动作目录，每目录 241 帧，共 5372 帧 webp（约 84 MB）
assets/actions.json          ← 24 动作标签 + 加权待机分类 + 点击分区 + 睡眠块
assets/pet-manifest.json     ← 帧清单（SHA256 / 帧范围 / 画布 412×344）
assets/bubble-default.json   ← 默认气泡样式（打字机气泡可直接复用）
assets/bubble-presets.json   ← 气泡预设
assets/sounds/               ← 点击/交互音效（wav）
assets/dsh-pet-LICENSE.txt   ← 上游美术授权（MIT，随包保留）
```

来源链：`zhing99-hash/dsh-dafeiyu-jinrong` 包内素材 → 上游 `PC2005-cloud/dsh-pet`（正统「大肥鱼」，MIT）。详见 `ASSET_LICENSE.md`。

## 动作标签（来自 actions.json）

```
idle / waiting / thinking / working / working_search / working_command
success / error / dragging / dragging_release / head_pat / poke / tail
eat_token / idle_stretch / idle_yawn / idle_hum / idle_mirror / idle_fan
play_cube / play_gift / click_happy / click_shy / click_angry
```

加权待机分类：micro(w40) / play(w30) / response(w30)——就是行为引擎要的「加权选行为」，可直接复用。

## 姿势 B（备选，未采用）

不内置美术，运行时依赖已安装的 `dsh-dafeiyu-jinrong` / `dsh-pet`，通过它的本地 HTTP 协议（`companion-api.js` + `protocol.js`）从旁驱动状态与动作。当时本目录只留 `actions.json` 引用，美术不进包。
