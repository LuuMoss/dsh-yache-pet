# 助手 · 语音链路桌宠（dsh-yache-pet）

![封面：大肥鱼介绍雅澈语音桌宠](docs/screenshots/cover.png)

> 检查更新：DSH 设置 → 插件「雅澈语音桌宠」→ 关于 → 检查更新。

> 常驻桌面的语音链路桌宠：唤醒词 + 本地 SenseVoice 听 + Qwen3-TTS 克隆嘴，
> 接当前 DSH 会话当大脑、念读语言跟随会话（中英日德法西葡俄八语）；带自主行为引擎（无聊、撒娇、抱怨）与可复用的大肥鱼美术/动作层。

这是 `yache-local-voice`（Hermes 端语音链路插件）的 **DSH 版**。核心语音链路**全本地**，
余额等联网功能做成可选开关——本地用户自动空转，联网用户照常可用。

## 它是什么

```
你说话 ──▶ 唤醒词(SenseVoice 转写判词) ──▶ 听(SenseVoice STT) ──▶ 转写自动进框 ──▶ DSH 会话大脑
                                                                          │
你看到的回复正文 ◀── 打字机气泡 ◀── 念正文(Qwen3-TTS 克隆) ◀──────────────┘
```

桌宠是**当前 DSH 会话的语音前端**：语音和文字是同一份记录——转写进框就是 agent 看到的消息，
框里的回复就是桌宠念出来的那段。

**唤醒与转写语言**：唤醒词和 STT 转写支持**中、英、日**文（SenseVoice 自动判语种，无需配置）。
注意：唤醒词判词按 ASCII 词边界匹配，**日文唤醒词需含汉字**——纯假名写法的唤醒词认不出，
写成「雅澈、きて」这样带汉字的形式即可；英文唤醒词避开词尾重音音符（adiós / café 类写法不中，ola 不带音符就中）。

**念读语言**：桌宠念读语言**跟随当前 DSH 会话语言**（中、英、日、德、法、西、葡、俄八语），也可用「回复念读语言」闸门强制指定语种（auto＝跟随会话）。念读用什么语言，就用**该语言的克隆嗓**最自然——用该国语言参考录音按克隆语音模型生成对应语言的克隆音色，不然念读声容易串嗓（音色随语言漂掉）。

## 三条输出通道

| 场景 | 出口 | 出声 |
|---|---|---|
| ① 对话回复 | 念回复正文 | 是 |
| ② 主动搭话 | 打字机气泡 + 同步念读 | 是 |
| ③ 心里想（自言自语） | 只打字机气泡 | 否（静音） |

护栏（勿扰时段 / 限频 / 不打断干活）只卡「出声」那两条。

## 安装

要求：**Windows** + 已安装 **DeepSeek Harness（DSH）桌面端**。纯 CPU 就能出声（N 卡可选装 GPU 加速包提速）。

> **给 TTS 留显存**：要用 Qwen3-TTS 念读的话，最好给显存预留 **2G** 空余——显存太紧时克隆嗓引擎起不来或合成失败，
> 桌宠可能回退 CPU 合成、念读出来的就是**系统嗓**（浏览器占位嗓），不再是那副克隆嗓。设置页有「空闲显存」显示与推荐值（Q8_0 高质量档要 2.5G+ 空闲显存）。

1. **完全退出 DSH 桌面端**，在终端执行（从 GitHub 直装，真拷贝，和市场里装的一模一样；连美术约 168 MiB，首次装要等几分钟）：
   ```powershell
   dsh plugin --profile desktop add github:LuuMoss/dsh-yache-pet
   ```
   装进当前 profile（包被放进 `~\.dsh\profiles\desktop\node_modules\` 并登记，插件数据目录落在 `~\.dsh\yache-pet\`）
   - 进度卡在 `downloaded 0` 干等：这 168 MiB 的下载不显示在进度条里，等 3~10 分钟属正常。开了代理仍不动是因为 Node 不读系统代理，先在终端临时挂上再装（端口换成你自己代理软件的，Clash 常见 7890）：
     ```powershell
     $env:HTTPS_PROXY = "http://127.0.0.1:7890"
     dsh plugin --profile desktop add github:LuuMoss/dsh-yache-pet
     ```
   - GitHub 连不上时：到 [Releases](releases) 下载 `dsh-yache-pet-v0.1.0.zip` 整层解压，再 add 那个解压目录，例如：
     ```powershell
     dsh plugin --profile desktop add "$env:USERPROFILE\Downloads\dsh-yache-pet"
     ```
     ⚠️ 目录方式是**链接安装**：装完解压文件夹不能删除或移动（换位置=先 `dsh plugin --profile desktop remove dsh-yache-pet` 再 add 新位置）
     - 之前已经用目录方式装过、想断掉链接改直装？**完全退出 DSH** 后依次执行：
       ```powershell
       dsh plugin --profile desktop remove dsh-yache-pet
       dsh plugin --profile desktop add github:LuuMoss/dsh-yache-pet
       ```
       音色、设置、已下载的运行时和模型都在数据目录 `~\.dsh\yache-pet\`，不会丢；重启启用后，原来的解压文件夹就可以删了
2. 重启 DSH，设置 → 插件里启用「雅澈语音桌宠」
3. 设置 → 插件 → 雅澈语音桌宠 → **语音**卡里的「引擎」一键安装：
   - **Python 环境**（自带 embed，约 13 MB + 依赖，全程进度条，无需自己装 python/pip）
   - **TTS/STT 模型**（按需下载，带进度条）
   - **GPU 加速包**（可选，N 卡提速；CPU 模式不需要，随时可装可卸）
4. 设好**唤醒词**（默认「助手」，可改成任何两三个字，留空=不听唤），说唤醒词就能开始对话

> 装过 Hermes 端 `yache-local-voice` 的用户可「一键导入 Hermes 音色/引擎」，复用现成 venv+模型，零下载。

## 使用

- **唤醒开麦**：说「雅澈」（或你设的词）她应答后进入 8 秒连续对话窗，说完停顿自动送出
- **不用嘴也行**：桌宠可拖拽/抛掷、点她打字、右键菜单调状态；网页端与小窗端二选一
- **听和说全本地**：转写文本会作为消息进入当前 DSH 会话（可见、可改、可撤回）；回复正文由本地 Qwen3-TTS 念出
- **她会主动**：行为引擎随时间演化无聊/精力/心情/好感，闲下来会主动搭话，有勿扰时段与限频护栏
- **余额播报（可选）**：填了 DeepSeek API Key 才生效，没填自动安静跳过

<details>
<summary>开发者：从源码跑</summary>

```bash
npm install   # cosmokit / schemastery
# 再用 plugin_manager 安装本目录（target = 本目录绝对路径）
```

</details>

## 目录结构

```
dsh-yache-pet/
├── package.json          # bundle 清单：dsh.bundle.patch + dsh.client
├── cordis.patch.yml      # 注入 row + 全部配置开关
├── icon.svg              # 插件图标
├── locale/{zh,en}.json   # 显示元数据（meta.title/description/detail）
├── docs/
│   └── DETAIL.md         # 插件详情页正文
├── prompts/
│   └── 助手人设-LangGPT.md # LangGPT 结构化格式的助手人设提示词
├── src/
│   ├── index.js          # host：注册服务 / 会话事件→TTS / 行为引擎 tick
│   ├── client.js         # client：麦克风 / 自动发送 / 桌宠渲染 + 气泡
│   └── settings.js       # Config schema（音色 / 唤醒词 / 音量 / 余额…）
├── runtime/desktop/      # 独立小窗：Electron 主进程 + pet.js 渲染端
├── engine/               # dsh_worker.py：TTS/STT 引擎 worker（CPU 包内置）
└── assets/
    ├── README.md         # 美术/动作层来源（大肥鱼，MIT）
    └── pet/              # 帧美术 46 动作 + actions.json（见 assets/README.md）
```

## 设置页长什么样

| 桌宠外观 | 桌面外观 |
|---|---|
| ![桌宠外观](docs/screenshots/settings-pet-appearance.png) | ![桌面外观](docs/screenshots/settings-desktop-appearance.png) |
| **唤醒词** | **语音克隆** |
| ![唤醒词](docs/screenshots/settings-wake-word.png) | ![语音克隆](docs/screenshots/settings-voice-clone.png) |
| **STT 语音转写** | **TTS 语音合成** |
| ![STT](docs/screenshots/settings-stt.png) | ![TTS](docs/screenshots/settings-tts.png) |
| **行为引擎** | **扩展功能** |
| ![行为引擎](docs/screenshots/settings-behavior.png) | ![扩展功能](docs/screenshots/settings-extensions.png) |

## 文档

- 插件详情：[docs/DETAIL.md](docs/DETAIL.md)
- 美术授权：[ASSET_LICENSE.md](ASSET_LICENSE.md)

## 许可

代码 MIT。帧美术与动作清单复用自社区「大肥鱼」桌宠（MIT，随包），详见 [ASSET_LICENSE.md](ASSET_LICENSE.md)。
