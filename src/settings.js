// dsh-yache-pet · Config schema
// 用 schemastery 声明设置页字段；默认值与 cordis.patch.yml 对齐。
// 生效路径：host 拿 config → GET /dsh-yache-pet/config 暴露 client 需要的子集 → client 启动时读取。
// 麦克风输入设备不进本 schema：deviceId 是浏览器 origin 级的事，host 枚举不到，存 client localStorage（键 yache-pet:mic-device）。
// 描述里标「阶段N 生效」的字段 = 已声明占位、代码尚未消费。

import Schema from '@deepseek-ai/schemastery'

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('总开关'),

  // 角色（定案：本插件只做鲸尾女仆这一只，素材是每动作数百帧的自有格式，不做导入任意角色）
  characterId: Schema.string().default('whaletail-maid').description('固定角色：鲸尾女仆（本插件不导入其他角色）'),

  // 人设（personaMode 决定用哪份，见 index.js 的 resolvePersona）：
  //   system = 读 DSH 全局人格文件 <DSH_HOME>/AGENT.md（即 <用户目录>\.dsh\AGENT.md），系统改了她跟着改；
  //   custom = 用下面 persona 框里填的那份（快照，不跟随系统）。
  // 两条都读不到内容时不注入人设，模型原样说话（用户定案：不做兜底人设）。
  personaMode: Schema.union(['system', 'custom']).default('system')
    .description('人设来源：system=用系统人设（~/.dsh/AGENT.md）/ custom=用下面自填的桌宠人设'),
  persona: Schema.string().default('').description('桌宠人设（personaMode=custom 时生效；填了就是快照，不随系统变）'),
  personaUserName: Schema.string().default('用户').description('她怎么称呼你'),
  // 回复怎么「说」出来：
  //   official = 气泡和念读都用会话原文（零额外 LLM，字跟音逐字）；
  //   speak    = 眼睛看原文、耳朵听人设话：交流框仍是 DSH 官方原文（我们一个字不碰），打字机气泡
  //              只写人设转述那段，念读照气泡这段逐字出（100 字原文转成 50 字人设话，
  //              就只按这 50 字念、字跟这 50 字的音走，绝不参考原文长度）。
  // 转述只走气泡/念读这条链，官方会话日志一个字不动 —— ：不能破坏官方会话日志（日志是唯一
  // 真相），所以「人设版直接进交流框」那一档要做成改写日志，砍掉；模型跟着会话当前选的走；
  // 转述最多等 8 秒，超时 / 拿不到模型一律回退原文，绝不哑。
  replyPersonaMode: Schema.union(['official', 'speak']).default('speak')
    // 标题从「回复念读风格」改成跟面板一致
    .description('气泡和念读用哪版文字：official=都用官方原文（字跟音逐字同步）/ speak=气泡和耳朵都走人设浓缩那段、逐字跟音（官方交流框照旧看原文）。不管「念回复正文」开没开，气泡上写什么由这里定'),
  // 汇报详细度：「气泡只写人设话」这档下，她思考后汇报的长度骨架。
  //   brief    = 只提炼汇报，不带建议（3 句 / 120 字，最快）；
  //   standard = 汇报 + 一行「建议：」（5 句 / 220 字，推荐）；
  //   expanded = 汇报 + 建议 + 一行「风险：」（8 句 / 350 字，最慢最全）。
  // 三档共用同一次 LLM 调用（汇报和建议一趟出，不分两次——分两次等于双倍延迟），只改提示词骨架和 maxTokens。
  // 见 index.js 的 PARAPHRASE_DETAIL / paraphraseReply。official 档下此项不起作用。
  speakBriefDetail: Schema.union(['brief', 'standard', 'expanded']).default('standard')
    .description('汇报详细度：brief=只汇报（3 句 120 字，最快）/ standard=汇报+一句建议（5 句 220 字，推荐）/ expanded=汇报+建议+风险（8 句 350 字）'),
  // 干活时气泡上那行活动提示：
  //   persona = 只说她人设口吻的短句（「我在翻你的文件…」），后面在干什么一律省略号，不露路径和命令；
  //   plain   = 仿官方聊天胶囊，类别标题 + 从工具参数里抠一段详情（旧行为）。
  // 两档都只在气泡上灰字显示、不念读；文案写死在服务端 ACTIVITY_KINDS，不为它花 LLM。
  activityStyle: Schema.union(['persona', 'plain']).default('persona')
    .description('活动提示风格：persona=她的人设短句 + 省略号（不露详情）/ plain=官方同款（类别：详情）'),

  // 桌宠窗口（已生效：client 启动时经 host /config 读取）
  petScale: Schema.number().default(0.4).description('桌宠缩放（0.15~1.5，1=原始 412×344）'),
  windowPosition: Schema.union(['bottom-right', 'bottom-left', 'top-right', 'top-left'])
    .default('bottom-right').description('桌宠位置：改这里她就跟着换角；同一个角下拖过的位置会被记住'),
  alwaysOnTop: Schema.boolean().default(true).description('置顶（Electron 独立窗阶段3 生效）'),

  // 她的名字：插件界面上所有「她自称」的文案都用这一个字段，不写死。
  // 装在别人机器上、用户 DSH 人设不叫「助手」时，改这里一处就全跟上（灰字占位 / 试听台词 /
  // 唤醒词默认值 / 关于页能力清单 / 主动搭话的身份句）。留空 = 回退「助手」。
  petName: Schema.string().default('助手').description('她的名字（跟着你 DSH 人设里的名字填；插件里所有「她自称」的文案都读这一项，留空=助手）'),

  // 醒（方案A 已生效：麦克风常驻听 → VAD 切段 → 复用 SenseVoice 转写 → 文字匹配唤醒词；零下载零新依赖）
  wakeWordEnabled: Schema.boolean().default(true).description('唤醒词（已生效：她平时安静干活，听到「唤醒词+话」才接话；念读和手动录音期间自动让位）'),
  wakeWord: Schema.string().default('助手').description('唤醒词（≤40 字，用户手填，不跟人设名字联动；留空=不听唤。必须在句首或停顿边界出现才算喊她，触发后 1.5 秒防重）'),
  // 变体默认留空（通用化）：谐音跟唤醒词走，写死一组谐音（小雅的「小呀/小压/小丫/小牙」）对别的唤醒词没用——留给用户按自己的唤醒词自填。
  wakeWordVariants: Schema.string().default('')
    .description('唤醒词变体（逗号分隔）：转写引擎常把唤醒词听成谐音（同音/近音的别字），把这些别名填进来，听到任何一个都算喊她；留空=只认主词'),
  wakeLang: Schema.union(['zh', 'en']).default('zh').description('唤醒词语言（现在按唤醒词文字自动判中英文，此项留作以后换 KWS 引擎时用）'),
  // 唤醒后会话方式：三个都是 .volatile() 保存即时生效。
  wakeMode: Schema.union(['once', 'chat']).default('once')
    .description('唤醒后模式：once=说完即关（现行为：喊醒说一句，转写完麦克风就关）/ chat=停止词才关（连续对话：麦克风一直开着，你一句她一句，说出停止词才关）')
    .volatile(),
  stopWords: Schema.string().default('')
    .description('对话停止词（整句逐字与词相同才关麦；多个词用逗号分隔；句子里顺带提及不会误停；留空=没有口令，只能闲置超时或手动点停收麦。仅「停止词才关」模式用）')
    .volatile(),
  chatIdleSec: Schema.number().default(30).min(0)
    .description('连续对话闲置超时（秒）：对话中这么久没听到你的声音就自动关麦，默认 30。填 0＝不计时，麦克风一直开着，只有说停止词（或手动点停）才关。仅「停止词才关」模式用')
    .volatile(),
  wakeVadLevel: Schema.number().default(0.004).min(0.001).max(0.1)
    .description('唤醒灵敏度（音量门槛）：声音 RMS 高于它才算「有人说话」并开始录。越小越灵敏（轻声也能叫醒），越大越迟钝（环境噪音不误触发）。默认 0.004，嫌误触发调大到 0.012')
    .volatile(),

  // 听（已生效：输入框麦克风 → host /transcribe → SenseVoice → 自动发进会话）
  micEnabled: Schema.boolean().default(true).description('输入框显示麦克风按钮（关掉=只用打字）'),
  sttEngine: Schema.string().default('sensevoice').description('转写引擎（借 DSH 自带 SenseVoice，本机离线跑）'),
  // 录音时长闸门（面板按秒填，client 换算毫秒；读不到退回默认 60/3/8 秒，见 client.js Mic.start）
  vadMaxSec: Schema.number().default(60).description('单次录音上限（秒）：录满自动停并发送，默认 60。官方转写端点硬顶 4MB／120 秒，填超过 120 也按 120 走（16k 单声道 WAV 约 32KB/秒，超了就整段白录）'),
  vadSilenceSec: Schema.number().default(3).description('说完自动发送（秒）：说过话后再安静这么久就自动停发送，默认 3；中间停顿多可调到 5'),
  vadNovoiceSec: Schema.number().default(8).description('没声自动停（秒）：开录后一直没出声这么久自动停（防误点），默认 8'),
  // 录音声纹样式：输入框录音时那条波形长啥样。
  // .volatile() = host 热更新字段：保存原地更新不重启插件；运行时读要 .get()（见 index.js waveStyleNow）。
  waveStyle: Schema.union(['official', 'mirror', 'smooth', 'ripple', 'spectrum', 'aurora']).default('official')
    .description('录音声纹样式（official=官方柱状 / mirror=镜像双向波 / smooth=平滑曲线波 / ripple=点阵涟漪 / spectrum=频谱能量墙 / aurora=极光粒子带；保存即时生效，无需重启）')
    .volatile(),

  // 说
  // 引擎数据目录写死 DSH 自己这边（%LOCALAPPDATA%\dsh-yache-pet）；模型可经 ttsEngineDir 指到 Hermes tts-lab 复用。
  ttsEngine: Schema.string().default('qwen3-tts').description('合成引擎（固定 qwen3-tts）'),
  ttsCloneEnabled: Schema.boolean().default(true).description('优先用克隆嗓子念（引擎没起来/合成失败自动回落系统嗓子）'),
  ttsVoice: Schema.string().default('').description('克隆音色（空=音色库默认；下拉在设置页语音卡里）'),
  ttsVoiceVariant: Schema.union(['base', 'customvoice', 'voicedesign']).default('base').description('模型变体（base=克隆嗓 / customvoice=内置音色 / voicedesign=文字造声）'),
  ttsVoiceModelSize: Schema.string().default('').description('变体模型尺寸（1.7b/0.6b；空=引擎自动优先 1.7b）'),
  ttsSpeaker: Schema.string().default('').description('CustomVoice 内置音色名（变体=customvoice 时用）'),
  ttsInstruct: Schema.string().default('').description('VoiceDesign 声音描述（变体=voicedesign 时用）'),
  ttsQuant: Schema.union(['auto', 'q4_k_m', 'q8_0']).default('auto').description('模型档位（auto=按空闲显存自动选：够 2.5G 用 q8_0，否则 q4_k_m）'),
  ttsDevice: Schema.union(['auto', 'cuda', 'cpu']).default('auto').description('算力（auto=有 N 卡且显存够走 GPU，否则 CPU）'),
  // 念读手感三项：以前写死在 index.js 里，用户碰不到；开成设置并写清推荐值，小白照推荐选就行。
  // 温度/常驻走引擎 env（QWEN3_TTS_TEMPERATURE / QWEN3_TTS_SESSION_TIMEOUT），保存后要等新引擎进程；语速在播放侧，标 volatile 即时生效免重启。
  ttsTemperature: Schema.number().default(0.3).min(0.05).max(1).description('念读稳定度（引擎采样温度 0.05~1，推荐 0.3：调小音色几乎不飘但语调偏平，调大更活泼但容易一句换一个嗓子）'),
  ttsResidentSec: Schema.number().default(300).min(0).max(3600).description('模型常驻秒数（念完一句后模型在显存里等多久再释放，推荐 300）：0＝即时退显存（每句念完当场释放，绝不跟本地大模型抢，代价是隔一会儿再念要先重载 3~6 秒），15/60＝快速归还，调大＝随叫随到但显存一直占着'),
  ttsSpeed: Schema.number().default(1).min(0.6).max(1.5).description('念读语速倍率（0.6~1.5，推荐 1.0=原速；变速不变音调，拖动即时生效无需重启）').volatile(),
  // 念读声纹：她念读时把录音那条声纹借来当她的嘴形，同一个控件三场景共用；
  // 标 volatile 即时生效免重启（同 waveStyle 路子）。
  speakWave: Schema.boolean().default(true).description('桌宠念读带声纹（她念读时，交流框那条声纹跟着她的嘴动；克隆嗓吃合成音频的真包络，回落系统嗓时走按字数的伪波。关掉＝只有录音时才出波）').volatile(),
  // 交流框正文晚点亮：
  // 显存不够时合成要 5~10 秒，正文早就出现在交流框、念读却还没出声，感官对不上 ⇒ 让正文压 N 秒再亮。
  // 实现走**纯显示层**：
  // client 用 exclusive 认领 assistant/live-chunk + assistant/message 两条事件（官方 conversation.md L250），
  // 到点靠重建翻牌；**会话日志一个字不动、零 token 代价**；0 秒＝完全不认领，交还官方渲染（兼回退开关）。
  // 代价（已如实报用户）：接管期间这条气泡由桌宠插件自己画，代码块/表格/复制按钮没有官方版好看。
  replyRevealDelaySec: Schema.number().default(0).min(0).max(30)
    .description('交流框正文晚几秒出现（0=立即出现、完全不接管；N=她答完后正文压 N 秒才亮出来，跟桌宠念读对齐。拖动即时生效不用重启。接管后这条气泡由桌宠绘制，代码块和表格样式比官方朴素）')
    .volatile(),
  ttsEngineDir: Schema.string().default('').description('模型目录（空=自动读引擎数据文件 tts_base_dir；也可指定本机现成的模型目录复用）'),
  ttsEngineSrc: Schema.string().default('').description('引擎脚本目录（空=自动 <插件目录>\\engine）'),
  silentMode: Schema.boolean().default(false).description('静默执行（总闸）：打开＝她整只安静——念读链路全哑、设置页/快捷面板/右键菜单里念读相关开关全变灰（数值保留、关掉恢复）；唤醒词不受影响'),
  ttsEnabled: Schema.boolean().default(true).description('启用念读（克隆和系统嗓子都关=只打字）'),

  // 三条输出通道（①③已生效；②主动搭话阶段2 接入后生效）
  speakReplies: Schema.boolean().default(true).description('① 念对话回复正文（出声）：关掉＝只打字不出声；气泡上写哪版文字仍由 replyPersonaMode 定'),
  speakProactive: Schema.boolean().default(true).description('② 主动搭话：气泡+念读（阶段2 生效）'),
  bubbleEnabled: Schema.boolean().default(true).description('③ 心里想：只打字机气泡（静音）'),
  bubbleTyping: Schema.boolean().default(true).description('气泡逐字打字效果'),

  // 打字机气泡字体（已生效：client 经 /config 读这些渲染气泡）
  bubbleFontFamily: Schema.string().default('').description('气泡字体（空=跟随系统；可填 CSS 字体名，如 Microsoft YaHei / KaiTi）'),
  bubbleFontSize: Schema.number().default(14).description('气泡字号（12~28）'),
  bubbleFontWeight: Schema.union(['400', '500', '700']).default('500').description('气泡字重（400常规/500中等/700加粗）'),
  bubbleFontColor: Schema.string().default('#222222').description('气泡正文字体颜色（hex，如 #222222 / #fbbf24）'),
    bubbleBgColor: Schema.string().default('#ffffff').description('打字机气泡框背景颜色（hex，如 #ffffff；尾巴同色）'),
    bubbleBgOpacity: Schema.number().min(0).max(100).default(94).description('打字机气泡框不透明度 %（0=全透只见字，100=实心）'),
  bubbleWidth: Schema.number().default(280).description('气泡宽度（px，160~520）'),
  bubbleHeight: Schema.number().default(240).description('气泡固定高度（px，100~600；文字在框内上滚，旧字自动消失）'),

  // 行为引擎（待机动作 + 主动搭话已接入；其余仍待阶段3）
  behaviorEngineEnabled: Schema.boolean().default(true).description('启用自主行为引擎（待机动作 + 主动搭话都吃这个总开关）'),
  interactionFlags: Schema.string()
    .default('drag,release,throw,bounce,head,body,tail,double')
    .description('鼠标互动开关（逗号分隔：drag拎起/release落下(慢慢放下那一下)/throw扔出(带下坠重力)/bounce屏幕碰撞(撞窗口四边反弹，会喊一声)/head摸头/body戳身/tail拽尾/double双击）'),
  activityLevel: Schema.union(['calm', 'normal', 'lively', 'off']).default('normal').description('待机活跃度：她隔多久自己做一个动作（安静45-90s/标准25-45s/活泼12-22s/off=彻底不做待机小动作，只保留呼吸帧）'),
  idleSpeakLines: Schema.boolean().default(true).description('做待机动作时同步念出她此刻的想法（台词写死在 assets/actions.json，按人设改词）'),
  desktopWindowEnabled: Schema.boolean()
    .default(false)
    .description('独立窗口模式：把助手搬出 DSH 窗口，能拖到整块屏幕任何位置、撞真实屏幕边框反弹（要本机有 Electron 运行时：~/.dsh/electron/electron.exe 或环境变量 DSH_YACHE_ELECTRON）'),
  quietHours: Schema.string().default('').description('勿扰时段，如 23:00-08:00（阶段3 生效）'),
  proactiveCooldownSec: Schema.number().default(120).description('主动搭话冷却（秒，阶段3 生效）'),
  proactiveIdleSec: Schema.number().default(180).description('她安静多久算「闲下来」该找你搭话（秒，读屏屏保用，30-1800）'),
  llmLinesEnabled: Schema.boolean().default(false).description('允许碎碎念（阶段3 生效）'),
  llmLineBudgetPerHour: Schema.number().default(6).description('碎碎念每小时预算（阶段3 生效）'),

  // ── 通用化规矩（v0.2.0）：语音链路的脑子可能是任何推理引擎（Strata/Ollama/llama.cpp/vLLM…）──
  // 输出预算保底是全引擎唯一通用的保证：有的引擎默认思考、把 maxTokens 烧光挤空正文
  // （本机 qwen4 实测十四试八空），而所有 OpenAI 兼容服务端都尊重 max_tokens。
  llmMaxTokens: Schema.number().min(128).max(32000).default(4096)
    .description('输出预算保底（128~32000，推荐 4096）：插件内每次 LLM 调用（转述/搭话/探测）的 token 预算下限，实际预算=它与各调用设计值的较大者。对面是「默认思考」的引擎时，靠这个保底正文才不会被挤空——对任何推理引擎都生效的一项'),
  // 「别思考」提示（reasoningEffort:off）不是全引擎通用：认不认取决于引擎。auto=按路线一次性探测决定。
  llmEffortHint: Schema.union(['auto', 'on', 'off']).default('auto')
    .description('别思考提示怎么发：auto=每条模型路线首次调用先做一次 64 token 探测，探出正文就发提示、探空/超时就不发（推荐，零配置）/ on=恒发（确定引擎认这个字段）/ off=恒不发（引擎对陌生字段报错时用）。三档都有上面的输出预算保底兜底，不会吐空'),

  // 余额（已接入：到点在主动搭话里播一次 DeepSeek 官方余额，缺钥匙/断网就安静跳过）
  balanceEnabled: Schema.boolean().default(false).description('余额播报总开关（读 DEEPSEEK_API_KEY 查 DeepSeek 官方余额，低于 2 元会提醒充值）'),
  balanceIntervalMin: Schema.number().min(0).default(360).description('余额播报间隔（分钟）：0=关，60/180/360/720/1440，默认每 6 小时'),

  // 其它（天气已接入：到点在主动搭话里播天气+关心话）
  weatherEnabled: Schema.boolean().default(true).description('天气反应总开关（只联网不读凭证）'),
  weatherCity: Schema.string().default('').description('天气城市：手填城市名（如「北京」），县城名也行；留空=不播报'),
  weatherIntervalMin: Schema.number().min(0).default(180).description('天气播报间隔（分钟）：0=关，60/120/180/240/360，默认每 3 小时'),
  includeSubagents: Schema.boolean().default(false).description('子代理会话：只影响交流框显示，桌宠打字机气泡与念读一律不收子代理的话'),

  // ── 桌面外观 · 对话界面美化──
  // ① 对话背景壁纸：只垫一张图、不引渲染引擎（差异化于壁纸引擎的 WebWallGL）
  deskWallpaperEnabled: Schema.boolean().default(false).description('对话背景壁纸总开关'),
  deskWallpaperImage: Schema.string().default('').description('壁纸图：存的是文件名（图本体在 ~/.dsh/yache-pet/images/，不进插件包）；兼容老配置的 data URI。支持 PNG/JPG/GIF/WebP'),
  deskWallpaperFit: Schema.string().default('cover').description('壁纸显示模式：cover=铺满裁切 / contain=完整显示留边 / original=原尺寸居中不放大'),
  deskWallpaperBlur: Schema.number().min(0).max(40).default(0).description('壁纸模糊 px'),
  deskWallpaperScrim: Schema.number().min(0).max(80).default(20).description('壁纸压暗 %（让聊天字更清楚）'),
  // ② 界面液态玻璃：对 DSH 对话/侧栏/输入框加毛玻璃（只挑几处关键面，非壁纸引擎 8 面）
  deskGlassEnabled: Schema.boolean().default(false).description('界面液态玻璃总开关'),
  deskGlassBlur: Schema.number().min(0).max(40).default(14).description('玻璃模糊 px'),
  deskGlassOpacity: Schema.number().min(0).max(100).default(55).description('玻璃不透明度 %（越低越透）'),
  deskGlassTint: Schema.string().default('#0a0d16').description('玻璃色调（十六进制）'),
  // ②.5 消息 3D 磨砂：四处关键面各自独立的透明深浅＋颜色，模糊/立体/描边共用；侧栏模糊单独独立（主人 m01205 定案）
  deskBubbleEnabled: Schema.boolean().default(false).description('消息 3D 磨砂总开关'),
  deskBubbleBlur: Schema.number().min(0).max(40).default(16).description('磨砂模糊 px（四处共用）'),
  deskBubbleDepth: Schema.number().min(0).max(30).default(14).description('磨砂立体深度（四处共用）'),
  deskBubbleBorder: Schema.number().min(0).max(3).default(1).description('磨砂高光描边 px（四处共用）'),
  deskBubbleComposerOpacity: Schema.number().min(0).max(100).default(18).description('输入框磨砂浓度 %（0=不磨砂）'),
  deskBubbleComposerTint: Schema.string().default('#ffffff').description('输入框磨砂颜色'),
  deskBubbleMeOpacity: Schema.number().min(0).max(100).default(25).description('用户气泡磨砂浓度 %'),
  deskBubbleMeTint: Schema.string().default('#ffffff').description('用户气泡磨砂颜色'),
  deskBubbleAiOpacity: Schema.number().min(0).max(100).default(12).description('助手气泡磨砂浓度 %'),
  deskBubbleAiTint: Schema.string().default('#ffffff').description('助手气泡磨砂颜色'),
  deskBubbleSideBlur: Schema.number().min(0).max(40).description('侧栏模糊 px（没动过就跟磨砂强度一致）'),
  deskBubbleSideOpacity: Schema.number().min(0).max(100).default(30).description('侧栏透明度 %'),
  deskBubbleSideTint: Schema.string().default('#ffffff').description('侧栏颜色'),
  deskBubbleNewOpacity: Schema.number().min(0).max(100).default(30).description('新会话按钮磨砂浓度 %（0=不磨砂）'),
  deskBubbleNewTint: Schema.string().default('#ffffff').description('新会话按钮磨砂颜色'),
  // ③ 会话头像：替换 DSH 对话里的头像（GIF 自动取静态首帧）
  deskAvatarEnabled: Schema.boolean().default(false).description('会话头像总开关'),
  deskAvatarMe: Schema.string().default('').description('用户头像：存文件名（图在 ~/.dsh/yache-pet/images/），兼容老配置的 data URI'),
  deskAvatarAssistant: Schema.string().default('').description('助手头像：存文件名（图在 ~/.dsh/yache-pet/images/），兼容老配置的 data URI'),
  deskAvatarSize: Schema.number().min(24).max(64).default(36).description('头像边长 px'),
  deskAvatarRadius: Schema.number().min(0).max(32).default(18).description('头像圆角 px（0=方 32=圆）'),
  deskAvatarFit: Schema.string().default('cover').description('头像裁剪模式：cover=裁满方框 / contain=整图完整塞进方框不变形'),
})
