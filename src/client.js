// dsh-yache-pet · client 半边（桌宠 + 麦克风/声纹 + 唤醒耳 + 克隆嗓）
// 注入 shell.overlay：一个可拖动的 canvas 桌宠，播 assets/pet/idle 的 webp 帧序列；
// 轮询 host 的 /state 取回复事件 → 头顶打字机气泡 + 念读（优先 POST /tts/speak 克隆嗓，失败回落浏览器 speechSynthesis）。
// 左键拖拽移动；右键弹精简菜单（静音 / 唤醒切换 / 设置 / 退出 当下可用）。
window.__ModuleLoader__.load({
  id: 'dsh-yache-pet',
  factory(require) {
    const React = require('react')
    const { useRef, useEffect, useLayoutEffect, useState, useMemo } = React
    const h = React.createElement
    const PREFIX = '/dsh-yache-pet'
    const W = 412
    const H = 344
    // 原生「选择文件夹」对话框（apply 里绑 ctx.uiWorkspace.pickDirectory，返回绝对路径或 null）。
    // 下载目录不让用户手输路径——选错路径会引发莫名 bug，只读显示选好的目录。
    let _pickDir = null

    function clamp(v, lo, hi) {
      return Math.max(lo, Math.min(hi, v))
    }

    // 壁纸/头像的图值 → 能显示的 URL。新配置存文件名（host 落在 ~/.dsh/yache-pet/images/），
    // 老配置可能还是 data URI 整张图，两种都吃；迁移发生在打开设置面板时（host 的 GET /settings 里做）。
    function imgSrc(v) {
      const s = String(v || '')
      if (!s) return ''
      return s.startsWith('data:') || s.startsWith('http') || s.startsWith(PREFIX) ? s : PREFIX + '/image/' + s
    }
    // ImgPick 定义在设置面板作用域之外，够不着 setStatus，提示口由 SettingsSection 挂载时注进来。
    let imgStatus = () => {}

    // 勿扰时段判定（照 host 的 inQuietHours，index.js:225 同一条规矩）：支持跨零点，格式不认就当没勿扰。
    // client 这边只用它决定「待机动作要不要顺嘴念一句」，动作本身照做。
    function inQuietHours(spec) {
      const m = /^(\d{1,2}):(\d{2})\s*[-—~至]\s*(\d{1,2}):(\d{2})$/.exec(String(spec || '').trim())
      if (!m) return false
      const a = Number(m[1]) * 60 + Number(m[2])
      const b = Number(m[3]) * 60 + Number(m[4])
      const d = new Date()
      const cur = d.getHours() * 60 + d.getMinutes()
      if (a === b) return false
      return a > b ? cur >= a || cur < b : cur >= a && cur < b
    }

    // —— 设置透传：host GET /config → 模块级 CFG → 组件 useConfig 订阅（保存成功后 loadCfg() 即时刷新，无需重启）——
    const CFG = {
      petScale: 0.4,
      windowPosition: 'bottom-right',
      micEnabled: true,
      wakeWordEnabled: true,
      wakeWord: '助手',
      speakReplies: true,
      speakProactive: true,
      silentMode: false,
      bubbleEnabled: true,
      bubbleTyping: true,
      ttsEnabled: true,
      ttsCloneEnabled: true,
      ttsQuant: 'auto',
      ttsDevice: 'auto',
      ttsTemperature: 0.3,
      ttsResidentSec: 300,
      ttsSpeed: 1,
      speakWave: true,
      // 交流框正文晚点亮秒数：0=官方原样、完全不接管
      replyRevealDelaySec: 0,
      bubbleFontFamily: '',
      bubbleFontSize: 14,
      bubbleFontWeight: '500',
      bubbleFontColor: '#222222',
  bubbleBgColor: '#ffffff',
  bubbleBgOpacity: 94,
      bubbleWidth: 280,
      bubbleHeight: 240,
      // 待机动作调度：总开关 / 频率档 / 做动作时要不要把想法念出来。
      behaviorEngineEnabled: true,
      activityLevel: 'normal',
      idleSpeakLines: true,
      // 鼠标互动：勾了哪几项由设置里的 interactionFlags 说，client 按落点分区执行。
      interactionFlags: 'drag,release,throw,bounce,head,body,tail,double',
      // 独立窗口模式：开着时网页这边只留声音，形象交给独立小窗。
      desktopWindowEnabled: false,
      // 右键菜单快捷开关要读这几项的当前值打勾；默认值对齐 settings.js schema（GET /config 拉到后覆盖）。
      weatherEnabled: true,
      balanceEnabled: false,
      includeSubagents: false,
      llmLinesEnabled: false,
      activityStyle: 'persona',
      // 桌面外观三模块：对话背景壁纸 / 界面液态玻璃 / 会话头像。
      deskWallpaperEnabled: false,
      deskWallpaperImage: '',
      deskWallpaperFit: 'cover',
      deskWallpaperBlur: 0,
      deskWallpaperScrim: 20,
      deskGlassEnabled: false,
      deskGlassBlur: 14,
      deskGlassOpacity: 55,
      deskGlassTint: '#0a0d16',
      // 消息 3D 磨砂：输入框/用户气泡/助手气泡/侧栏四处各自独立透明＋颜色
      deskBubbleEnabled: false,
      deskBubbleBlur: 16,
      deskBubbleDepth: 14,
      deskBubbleBorder: 1,
      deskBubbleComposerOpacity: 18,
      deskBubbleComposerTint: '#ffffff',
      deskBubbleMeOpacity: 25,
      deskBubbleMeTint: '#ffffff',
      deskBubbleAiOpacity: 12,
      deskBubbleAiTint: '#ffffff',
      deskBubbleSideOpacity: 30,
      deskBubbleSideTint: '#ffffff',
      deskBubbleNewOpacity: 30,
      deskBubbleNewTint: '#ffffff',
      deskAvatarEnabled: false,
      deskAvatarMe: '',
      deskAvatarAssistant: '',
      deskAvatarSize: 36,
      deskAvatarRadius: 18,
      deskAvatarFit: 'cover',
    }
    // 设置弹窗开关信号（模块级）：桌宠右键菜单「设置…」→ openSettings() → SettingsModal 弹出。
    // 独立于 Pet 的 overlay 组件——Pet 隐藏（visible=false）时设置照样能开。
    let settingsOpen = false
    const settingsListeners = new Set()
    const openSettings = () => {
      settingsOpen = true
      for (const cb of settingsListeners) cb(true)
    }
    const closeSettings = () => {
      settingsOpen = false
      for (const cb of settingsListeners) cb(false)
    }

    // 手动录音占用信号（模块级）：输入框麦克风在录音/转写期间，唤醒耳让位（同一句话别双份转写）。
    let micBusy = false
    const micBusyListeners = new Set()
    function setMicBusy(v) {
      if (micBusy === v) return
      micBusy = v
      for (const cb of micBusyListeners) cb(v)
    }

    // 输入框活动槽展开信号（模块级）：Mic 摊开整行（念读/录音/转写）期间语音选项快捷面板让位。
    // 用模块级信号+订阅门组件，注册进槽位的渲染函数自身零 hooks——不跟宿主组件的 hooks 顺序纠缠。
    let slotActive = false
    const slotActiveListeners = new Set()
    function setSlotActive(v) {
      if (slotActive === v) return
      slotActive = v
      for (const cb of slotActiveListeners) cb(v)
    }

    // 主动搭话去重水位：桌宠自己搭的那句跨重挂/刷新只念一次。
    let lastSeenProactiveSeq = 0
    // 念读占用信号：念读开始置真、
    // 收尾（播完 / 播失败回落 / 用户插话 / 系统嗓 onend）置假。搭话进来时先查这个，
    // 顺带捎给服务端记 speakingAt，让那边的主动搭话心跳也避让同一段时间。
    // 名字刻意用 speakBusy：Pet 组件里那颗 React state 就叫 speaking，
    // 同名会被组件遮蔽、信号永远置不上去。
    let speakBusy = false
    // 看门狗：speakBusy 一旦因为哪条路没收尾而卡成真，主动搭话和待机动作会被永久锁死。
    // 所以给每次占用挂时间戳，超过 SPEAK_MAX_MS 就当她已经念完了——宁多一次搭话，也不能让她变哑又不动。
    const SPEAK_MAX_MS = 180000
    let speakBusyAt = 0
    // 防回声加固：
    // 念读期间唤醒耳已整段作废，但**她念完那一刻房间余音还在**，立刻张耳就会把自己那句话录成用户的话。
    // 所以念完再加 900ms 回声尾窗：尾窗内不张新耳（只是延后张耳，不是吞用户的话）。
    let speakEndAt = 0
    const ECHO_TAIL_MS = 900
    const echoTail = () => Date.now() - speakEndAt < ECHO_TAIL_MS
    const setSpeakBusy = (v) => {
      speakBusy = !!v
      if (v) speakBusyAt = Date.now()
      else speakEndAt = Date.now()
    }
    const isSpeakBusy = () => speakBusy && Date.now() - speakBusyAt < SPEAK_MAX_MS

    // 模块级念读闸门：Pet 念读 openGate/closeGate 同步开关时刻，
    // 输入框那颗麦的 VAD 在 now < until 期间冻结静音/闲置计时——连续对话时她念回答不会把自己当你的话接（克隆/系统嗓共用一条闸）。
    const ttsGate = { until: 0 }

    // 念读声纹共用：她念读时，输入框那条声纹改吃「她自己的振幅」，
    // 于是录音、念读、以后的主动搭话共用同一个控件（控件本来就常驻 conversation.input.activity 槽）。
    // 克隆嗓：把合成好的 WAV 解码成 100ms 一档的 RMS 包络，按 a.currentTime 查表 → 吃语速变速也对得上；
    // 回落系统嗓（speechSynthesis 没有 PCM）：按字数进度走伪波。
    const speakWave = { el: null, env: null, pseudoStart: 0, pseudoSpan: 0, pseudoUntil: 0, voiceOn: false }
    // 她现在有没有出声（Mic 决定要不要把整行摊开显示波形）。
    const speakWaveLive = () => {
      if (speakWave.pseudoUntil && Date.now() < speakWave.pseudoUntil) return true
      const a = speakWave.el
      return !!a && !a.ended && !!speakWave.env
    }
    // 她当前的振幅（喂给 amplitudeRef）；没有她的音频时返回 0，让 Mic 回落到麦克风 RMS。
    const speakWaveAmp = () => {
      const now = Date.now()
      if (speakWave.pseudoUntil && now < speakWave.pseudoUntil) {
        const p = Math.max(0, Math.min(1, (now - speakWave.pseudoStart) / Math.max(1, speakWave.pseudoSpan)))
        const body = Math.sin(p * Math.PI) // 两头淡入淡出，别硬起硬停
        const jitter = 0.55 + 0.45 * Math.abs(Math.sin(now / 90) * Math.sin(now / 37))
        return 0.012 + 0.05 * body * jitter
      }
      const a = speakWave.el
      if (a && speakWave.env && !a.ended) {
        const i = Math.max(0, Math.min(speakWave.env.length - 1, Math.floor(a.currentTime * 10)))
        return speakWave.env[i] || 0
      }
      return 0
    }
    // 独立小窗念读的振幅：小窗 POST /speak-amp 报到服务端，
    // 这边 poll /state 顺带捎回 remoteAmp / remoteSpeaking → 输入框这条波也照它动（正文回复、
    // 主动搭话、语音转写从此共用同一条波、同一个地方、同一套「录音声纹样式」）。
    const remoteWave = { amp: 0, until: 0 }
    const remoteWaveLive = () => Date.now() < remoteWave.until
    const clearSpeakWave = () => {
      speakWave.el = null
      speakWave.env = null
      speakWave.pseudoUntil = 0
      speakWave.voiceOn = false
    }
    // Pet 挂上来的打断把手（用户在她念读时插话，Mic 要当场停她）；没挂上时是空函数。
    let speakInterrupt = () => {}
    // Pet 挂上来的气泡把手（Mic 命中停止词时要桌宠弹打字机气泡）；Pet 没挂上时为 null。
    let petBubbleOnly = null
    // 合成好的 WAV 抽一条 100ms 一档的 RMS 包络（解码在后台做，包络晚点到也没关系）。
    const buildSpeakEnv = async (blob) => {
      let ac = null
      try {
        ac = new AudioContext()
        const buf = await ac.decodeAudioData(await blob.arrayBuffer())
        const ch = buf.getChannelData(0)
        const step = Math.max(1, Math.floor(buf.sampleRate / 10))
        const n = Math.max(1, Math.ceil(ch.length / step))
        const env = new Float32Array(n)
        let peak = 0
        for (let i = 0; i < n; i++) {
          const s0 = i * step
          const s1 = Math.min(ch.length, s0 + step)
          let sum = 0
          for (let j = s0; j < s1; j++) sum += ch[j] * ch[j]
          env[i] = Math.sqrt(sum / Math.max(1, s1 - s0))
          if (env[i] > peak) peak = env[i]
        }
        // 太响就整体压回录音 RMS 的量级（不然波形直接顶满），偏轻不动它。
        const g = peak > 0.14 ? 0.14 / peak : 1
        if (g !== 1) for (let i = 0; i < n; i++) env[i] *= g
        speakWave.env = env
      } catch {}
      try {
        ac?.close()
      } catch {}
    }

    // 整句停止词判定：剥全部标点空白转小写后整句与某个词一模一人才停；
    // 句子里顺带提及停止词（如「停止对话是什么意思」）不会误停。
    const matchStopWord = (text, list) => {
      const norm = (s) => String(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
      const a = norm(text)
      return !!a && String(list || '').split(/[,，、;；\n]+/).map(norm).some((w) => w && w === a)
    }

    // 发送路文字闸（同独立小窗 runtime\desktop\pet.js 同款）：
    // 她自己的回声和垃圾段不能当成「用户的话」进会话：
    // ① 假名垃圾段（STT 把轻声听成日文假名）直接丢；
    // ② 跟她最近念过的话（应答语/回复正文/台词）高度重叠的段当自己的回声丢。
    const recentSpoken = []
    const rememberSpoken = (t) => {
      const s = String(t || '').replace(/\s+/g, '')
      if (!s) return
      recentSpoken.push({ s, at: Date.now() })
      while (recentSpoken.length > 8) recentSpoken.shift()
    }
    const sendGateEcho = (t) => {
      const s = String(t || '').replace(/\s+/g, '')
      if (!s) return true
      const kana = (s.match(/[぀-ヿ]/g) || []).length
      const hanzi = (s.match(/[一-鿿]/g) || []).length
      if (kana > 0 && hanzi < 4) return true // 假名垃圾：轻声被听成日文
      if (hanzi === 0 && !/[A-Za-z0-9]/.test(s)) return true // 纯标点/符号垃圾
      for (const r of recentSpoken) {
        if (Date.now() - r.at > 120000) continue
        if (s.includes(r.s) || r.s.includes(s)) return true
        const chars = new Set(s)
        let inter = 0
        for (const c of chars) if (r.s.includes(c)) inter++
        if (inter / chars.size > 0.85) return true
      }
      return false
    }

    // 唤醒→输入框交接信号（模块级，单向：唤醒耳 → 输入框麦克风）：
    // 唤醒耳命中「只喊词没带话」后广播一声，输入框那颗麦收到就开录，用户接着说的话走声纹态录进输入框发送。
    //  定案：唤醒后输入框要进「声纹录音监听态」，不能只应一声就完事。
    const wakeToListeners = new Set()
    function emitWakeToInput() {
      for (const cb of wakeToListeners) cb()
    }

    // DSH 主题跟随：boot 脚本把暗色状态写在 <body data-ds-dark-theme>（dsh-client-ui-theme 的机制），
    // 这里订阅它 + 兜底系统 prefers-color-scheme。右键设置弹窗用它决定卡片底色/字色（跟系统走，不再强制白底）。
    function useDsDark() {
      const read = () =>
        document.body.hasAttribute('data-ds-dark-theme') ||
        (!document.body.hasAttribute('data-ds-light-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches)
      const [dark, setDark] = useState(read)
      useEffect(() => {
        const sync = () => setDark(read())
        const mo = new MutationObserver(sync)
        mo.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'data-ds-light-theme'] })
        const mq = window.matchMedia('(prefers-color-scheme: dark)')
        mq.addEventListener('change', sync)
        sync()
        return () => {
          mo.disconnect()
          mq.removeEventListener('change', sync)
        }
      }, [])
      return dark
    }

    // 念读净化：剥掉 emoji/装饰符号（❤️✨⭐✓⏳ 这类），浏览器占位嗓不会把它们按名字念出来；
    // 只影响送进 speechSynthesis 的文本，气泡显示不受影响。
    const stripEmoji = (s) =>
      String(s)
        .replace(/[\u{1F300}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}\u{20E3}]/gu, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()

    // 念读净化：把 Markdown 符号洗掉，只留能顺嘴念的文字。
    // 标题/列表/引用前缀、粗斜体星号下划线、行内代码反引号去掉、代码围栏整块丢掉（
    // dsh-ui 卡片 JSON 念 700+ 字撑爆合成时间窗）、链接只留文字、图片留 alt、HTML 标签剥掉
    // （span 彩色标签别念成 span style color）、表格竖线转停顿、分隔线都去掉。
    // 只影响送进念读的文本，气泡显示与会话原文一个字不动。
    const stripMarkdown = (s) =>
      String(s)
        .replace(/```[^\n]*\n?[\s\S]*?```/g, '')
        .replace(/`([^`]*)`/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>\n]+>/g, '')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s{0,3}>+\s?/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*\d+[.)]\s+/gm, '')
        .replace(/^\s*\|?[\s:|-]*-{2,}[\s:|-]*\|?\s*$/gm, '')
        .replace(/\s*\|\s*/g, ' ， ')
        .replace(/^\s*[-=]{3,}\s*$/gm, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/\*([^*\n]+)\*/g, '$1')
        .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?;:，。！？；：]|$)/g, '$1$2')
        .replace(/~~([^~]+)~~/g, '$1')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()

    // 最后弹过的 reply seq（模块级=跨组件重挂存活）：防止重挂回放把同一条 reply 反复重打。
    let lastSeenReplySeq = 0
    const cfgListeners = new Set()
    let cfgLoaded = false
    // 内容真变了才广播（cfgSnap 指纹比对）：5 秒巡检开了以后无脑广播会让订阅组件白重绘。
    let cfgSnap = ''
    // 小窗「⚙️ 设置…」开门信号：初值取页面打开时刻——之前积压的旧时间戳不算数，只在点过之后弹。
    let settingsAtSeen = Date.now()
    async function loadCfg() {
      try {
        const r = await fetch(PREFIX + '/config', { cache: 'no-store' })
        if (r.ok) {
          const j = await r.json()
          Object.assign(CFG, j)
          // 5 秒巡检见 /settings-open 的时间戳变新 → 弹设置窗（本窗口就是 DSH 主窗，不用再唤窗）。
          if (j.settingsAt > settingsAtSeen) openSettings()
          settingsAtSeen = Math.max(settingsAtSeen, j.settingsAt || 0)
        }
      } catch {}
      cfgLoaded = true
      const snap = JSON.stringify(CFG)
      if (snap === cfgSnap) return
      cfgSnap = snap
      for (const cb of cfgListeners) cb({ ...CFG })
    }
    void loadCfg()
    // 5 秒巡检（与小窗 pet.js 的 /config 轮询同周期同路）：开关从**另一边**改时网页才跟得上——
    // 小窗菜单里关掉「独立桌面窗口」，host 收窗重启插件，这边不轮询 CFG 就永远停在 true，网页那只再也不出（m00659 反馈的互斥反向盲区）。
    setInterval(() => void loadCfg(), 5000)
    // —— i18n 八语（主人 m01747 定案方案 B）——
    // 字典从 host GET /i18n?lang= 拉（扁平 key→字符串），t() 缺键回落 zh 再回落键名本身。
    // 语言源 = DSH 官方 locale 服务（ctx.locale.getLocale().active，主人在 DSH 设置里选的那个）；
    // 服务缺失才回落浏览器 navigator.language（m02943 事故：只认浏览器 → DSH 设了英文面板还是中文）。
    // 启动时 POST /locale 推给 host 落盘，独立小窗 pet.js 读 /config.lang 跟着走。
    const I18N_LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
    const I18N = { zh: {} }
    let LANG = 'zh'
    function t(key, vars) {
      const s = (I18N[LANG] && I18N[LANG][key]) ?? I18N.zh[key] ?? key
      return vars ? String(s).replace(/\{(\w+)\}/g, (m2, k) => (k in vars ? String(vars[k]) : m2)) : String(s)
    }
    // apply(ctx) 时捕获；官方 locale 服务是 optional（ctx.get('locale') 要判空）。
    let PLUGIN_CTX = null
    function officialLang() {
      try {
        const loc = PLUGIN_CTX && PLUGIN_CTX.get && PLUGIN_CTX.get('locale')
        const snap = loc && loc.getLocale && loc.getLocale()
        const base = String((snap && snap.active) || '').toLowerCase().split('-')[0]
        return I18N_LANGS.includes(base) ? base : null
      } catch { return null }
    }
    function navLang() {
      const base = String(navigator.language || 'zh').toLowerCase().split('-')[0]
      return I18N_LANGS.includes(base) ? base : 'zh'
    }
    async function loadI18n(explicit) {
      try {
        const lang = explicit || officialLang() || navLang()
        const r = await fetch(PREFIX + '/i18n?lang=' + lang, { cache: 'no-store' })
        if (r.ok) I18N[lang] = await r.json()
        const rz = await fetch(PREFIX + '/i18n?lang=zh', { cache: 'no-store' })
        if (rz.ok) I18N.zh = await rz.json()
        LANG = lang
        // 推给 host 落盘（小窗冷启动读 /config.lang）；推失败不拦路，下次启动再推。
        fetch(PREFIX + '/locale', { method: 'POST', body: JSON.stringify({ lang }), cache: 'no-store' }).catch(() => {})
        // 字典迟到（首帧已用 zh 键画过）→ 借 cfg 广播通道让订阅组件重画一次。
        for (const cb of cfgListeners) cb({ ...CFG })
      } catch {}
    }
    void loadI18n()
    // 乐观本地更新：右键菜单改完一个字段先当场写进 CFG 并广播（Pet/useConfig 立刻重渲染），
    // 再异步 PUT 落盘。desktopWindowEnabled 这类非 volatile 字段 host 会重启插件，
    // 期间 GET /config 可能失败；不乐观更新的话网页这只「独立窗口」开关切过去后不会马上收（互斥失效）。
    function cfgSet(patch) {
      Object.assign(CFG, patch)
      for (const cb of cfgListeners) cb({ ...CFG })
    }
    function useConfig() {
      const [cfg, setCfg] = useState(CFG)
      useEffect(() => {
        const cb = (c) => setCfg(c)
        cfgListeners.add(cb)
        if (cfgLoaded) setCfg({ ...CFG })
        return () => {
          cfgListeners.delete(cb)
        }
      }, [])
      return cfg
    }

    // ===== 交流框正文晚点亮（ 提的实验、 定「参数别写死、放 TTS 卡滑块」、
    // 定「单位用秒」、 选定「纯显示层接管」那条路）=====
    // 硬件条件不允许 TTS 常驻显存 ⇒ 念读要比正文晚 5~10 秒，正文太早出现在交流框就跟念读脱节。
    // 做法：用 exclusive **认领**助手消息的显示（官方 conversation.md L250：认领后同 target 的
    // 官方 Definition 不再建 Context），到点由**气泡自己那颗表**翻出正文（revealAt + setTimeout 重渲染，
    // 见 RevealReplyView；// 实测后改的路——dispose→register 踢官方重放翻不出来）。**会话日志一个字不动**（这是它比
    // 「官方日志遮蔽-补写」那条路的决定优势：不动会话唯一真相、零 token 代价、不动 provider 前缀缓存）。
    // 代价（已如实报用户）：接管期间这条气泡由本插件绘制，代码块/表格样式比官方朴素。
    // **0 秒 = 完全不认领 = 官方原样渲染**，兼作回退开关。
    const REVEAL_KIND = 'yache-reveal-reply'
    // 她的名字：交流框自绘气泡的灰字占位等「她自称」文案一律读设置 petName，
    // 不写死「助手」——别人机器上 DSH 人设不叫助手时，设置页改一处就全跟上；取不到回退「助手」。
    const PET_NAME_FALLBACK = '助手'
    const petName = (o) => {
      const n = o && String(o.petName || '').trim()
      return n || PET_NAME_FALLBACK
    }
    const revealDue = new Map()   // 节点 id → 该亮出来的时刻（ms）
    const revealFired = new Set() // 已经翻出来的 id：重放时不再重新计时
    let revealDispose = null
    let revealTimer = null
    const revealDelayMs = () => {
      const n = Number(CFG.replyRevealDelaySec)
      return Math.max(0, Math.min(30, Number.isFinite(n) ? n : 0)) * 1000
    }
    // durable 事件和流式帧都带 turn/step（官方 session.md L89-97 + agent.ts 发帧处），按 step 归一个节点
    const revealKey = (d) => 'a' + Number(d.turn) + '-' + Number(d.step)
    // 只有 2 秒内的事件算「正在发生」；刷新/切会话时重放的历史消息直接可见，不再重新压 N 秒
    // （event.time 两种形态都出现过：epoch 毫秒数 / ISO 字符串，两种都要认，否则历史会被误判成刚发生）
    const eventMs = (ev) => {
      const t = ev && ev.time
      if (typeof t === 'number' && Number.isFinite(t)) return t
      if (typeof t === 'string') { const p = Date.parse(t); if (Number.isFinite(p)) return p }
      return null
    }
    const freshEvent = (ev) => {
      const t = eventMs(ev)
      return t === null ? true : Date.now() - t < 2000
    }
    function revealArm(key, at) {
      revealDue.set(key, at)
      revealSchedule()
    }
    // 定时器只留一颗：到点把已过点的都翻出来，没到点的按最早那颗续命
    function revealSchedule() {
      let soonest = Infinity
      for (const at of revealDue.values()) if (at < soonest) soonest = at
      if (revealTimer) { clearTimeout(revealTimer); revealTimer = null }
      if (!Number.isFinite(soonest)) return
      revealTimer = setTimeout(revealFire, Math.max(60, soonest - Date.now()))
    }
    // 到点：只记账，不再靠 dispose→register 去踢官方重放。
    // 实测（设 2 秒后气泡一直卡在灰字占位、她念读完正文也不出；/：改回
    // 0 秒把认领交还官方，那些看不见的气泡立刻全显）——这一踢翻不出正文：官方 scheduleRebuild 只对
    // **当时已绑定的 session** 重放（dsh-client-ui-conversation client.js：rebuild 遍历 this.bindings.values），
    // 我们的节点又已经 materialize（conversation.zh.md L256：发布过就得一直返回同一 key），踢空就等于没踢。
    // ⇒ 翻正文这件事改由气泡自己那颗表决定（见 RevealReplyView 的 revealAt），不赌官方任何重建时机。
    function revealFire() {
      revealTimer = null
      const now = Date.now()
      for (const k of Array.from(revealDue.keys())) {
        if (revealDue.get(k) <= now) { revealDue.delete(k); revealFired.add(k) }
      }
      revealSchedule()
    }
    function revealEnable() {
      if (revealDispose || !revealCtx || !revealCtx.uiConversation) return
      try { revealDispose = revealCtx.uiConversation.events.register(revealDefinition) } catch { revealDispose = null }
    }
    function revealDisable() {
      if (revealTimer) { clearTimeout(revealTimer); revealTimer = null }
      revealDue.clear()
      revealFired.clear()
      if (revealDispose) { const d = revealDispose; revealDispose = null; d() }
    }
    // 滑块一动就当场生效（volatile 字段，保存后 loadCfg 会推给 cfgListeners）
    cfgListeners.add(() => { if (revealDelayMs() > 0) revealEnable(); else revealDisable() })
    const revealDefinition = {
      kind: REVEAL_KIND,
      target: 'chat',
      match: (event) => {
        const d = event.data
        if (!d || !Number.isFinite(Number(d.turn)) || !Number.isFinite(Number(d.step))) return null
        // 子代理会话的消息：一律不进桌宠打字机气泡（服务端已挡住）。这个开关只管交流框这边认不认领它——
        // 关掉就把显示交回官方，打开才由我们延时点亮。事件上认不出 origin 时按「不是子代理」走，绝不误伤主会话。
        const evOrigin = String(event.sessionOrigin || event.origin || (event.session && event.session.header && event.session.header.origin) || '')
        if (evOrigin === 'subagent' && CFG.includeSubagents !== true) return null
        if (event.type === 'assistant/live-chunk') {
          // 流式逐字那一路也必须认领，否则官方气泡会先把字打出来、到点又被我们盖掉（跳变）。
          // 第一眼就看到她开始答 ⇒ 先挂个等待占位的计时（正文真正压秒是从「答完」起算，见下面落盘分支）。
          const key = revealKey(d)
          if (freshEvent(event) && !revealFired.has(key) && !revealDue.has(key)) revealArm(key, Date.now() + revealDelayMs())
          return { id: key, role: 'start', exclusive: true }
        }
        if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
          const key = revealKey(d)
          // 正文出现的时刻以「她答完」为准：落盘这一刻重新计时 N 秒
          if (freshEvent(event) && !revealFired.has(key)) revealArm(key, Date.now() + revealDelayMs())
          return { id: key, role: 'start', exclusive: true }
        }
        return null
      },
      // 两条事件都带全文所需信息（流式帧累计 text，落盘帧直接取 content 里的 text 段），
      // 所以 start 直接从本次事件建态：后到的落盘帧会盖掉流式的半成品，重放也不缺字。
      start: (_context, match) => revealFold(null, match.event),
      update: (context, match) => revealFold(context.state, match.event),
      buildViewNode: (context) => {
        const st = context.state
        if (st === undefined) return null
        const id = context.id
        // revealAt = 该亮正文的时刻。due 还在 ⇒ 用它（并就地结掉过期那颗）；due 已被 revealFire
        // 清掉（或整页刷新后重新重放）⇒ 取 now，气泡当场就亮。
        // 关键改动：**不再把 text 洗成空串**，正文照原样发布，
        // 「还没到点」只作为时刻 revealAt + pending 标记交给气泡自己那颗表决定。
        // 官方不会在我们到点时重跑 buildViewNode：conversation.zh.md L300「数据未变化的既有 keyed
        // Node value 不被替换」，正文落盘之后没有任何新事件再来重算它 ⇒ 洗成空串就是永久灰字。
        const due = revealDue.get(id)
        const waiting = due !== undefined && Date.now() < due
        const revealAt = waiting ? due : Date.now()
        if (due !== undefined && !waiting) { revealDue.delete(id); revealFired.add(id) }
        // visibility 一律 visible：等待窗内也有真实内容（气泡渲染那行灰字占位），不存在空行，
        // 也就再也不用 hidden/visible 来回翻（少一条依赖官方刷新时机的路径）。
        const location = (context.start && context.start.location) || (context.matches[0] && context.matches[0].location) || { kind: 'unresolved' }
        return {
          key: context.key,
          kind: REVEAL_KIND,
          id,
          target: 'chat',
          anchorSeq: st.seq,
          location,
          // **groupTree:'turn'**：
          // 官方 DEPTH={exchange:0,input:1,turn:2,process:3}，`isAtOrOutside(node,pos)` 只认
          // `node.groupTree!==undefined && DEPTH[node.groupTree]<=DEPTH[pos]`；**不声明 groupTree
          // 就被当成 process 层**（conversation.zh.md L266「并入相邻步骤组的普通过程内容」）⇒
          // 我们这颗气泡被卷进「已完成，用时 X 分 Y 秒」那个整轮折叠里，轮次一收起就再也看不见，
          // 正文其实早就发布成功了。声明成 `turn` = 留在折叠之外的独立行（L264：轮次通知那一类），
          // 交流框里就能看到她这一行。官方位置表（conversation.zh.md L262-266）：`exchange`=开启
          // 交互段的输入、`input`=轮次内其他输入、`turn`=留在整轮折叠之外的独立行（错误、已完成
          // 轮次页脚，源码 @398000 就是这么声明的）、`process`=整轮折叠仍会隐藏的行（源码 @404208
          // 官方 model-retry 用 `{groupTree:'process'}`）；**完全不声明 = 并入相邻步骤组**——
          // 这正是我们这几轮被吞掉的原因。
          groupTree: 'turn',
          visibility: 'visible',
          data: { text: st.text, revealAt, pending: waiting, settled: st.settled === true, interrupted: st.interrupted === true, time: st.time, petName: petName(st) },
        }
      },
    }
    function revealFold(state, event) {
      const base = { text: '', seq: 0, time: '', settled: false, interrupted: false }
      const prev = state || base
      if (event.type === 'assistant/live-chunk') {
        const c = event.data.chunk
        if (c && c.type === 'text-delta' && typeof c.text === 'string' && c.text) {
          return { ...prev, text: prev.text + c.text, seq: event.seq, time: event.time || prev.time }
        }
        return prev
      }
      if (event.type === 'assistant/message') {
        const msg = event.data.message || {}
        const blocks = Array.isArray(msg.content) ? msg.content : []
        let out = ''
        for (const b of blocks) {
          if (b && b.type === 'text' && typeof b.text === 'string') out += b.text
        }
        return {
          text: out || prev.text,
          seq: event.seq,
          time: event.time || prev.time,
          settled: true,
          interrupted: event.data.interrupted === true,
        }
      }
      return prev
    }
    // 自绘气泡：只吃 markdown 的一个小子集（代码围栏 / 行内 code / 加粗 / 链接），
    // 官方那套（表格、mermaid、复制按钮）外壳模块白名单里没有 dsh-client-ui-chat，require 不到。
    function revealInline(text, keyBase) {
      const out = []
      const re = /`([^`]+)`|\*\*([^*\n]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
      let last = 0
      let k = 0
      let m
      while ((m = re.exec(text))) {
        if (m.index > last) out.push(text.slice(last, m.index))
        if (m[1] !== undefined) out.push(h('code', { key: keyBase + '-c' + k++, style: { padding: '1px 5px', borderRadius: 4, background: 'color-mix(in srgb, currentColor 10%, transparent)', fontFamily: 'var(--dsw-font-markdown-code-font-family, var(--ds-font-family-code, ui-monospace, Consolas, monospace))', fontSize: 'var(--dsw-font-markdown-code-font-size, calc(var(--dsh-content-font-size, 14px) - 2px))' } }, m[1]))
        else if (m[2] !== undefined) out.push(h('strong', { key: keyBase + '-b' + k++ }, m[2]))
        else out.push(h('a', { key: keyBase + '-a' + k++, href: m[4], target: '_blank', rel: 'noreferrer' }, m[3]))
        last = re.lastIndex
      }
      if (last < text.length) out.push(text.slice(last))
      return out
    }
    function revealMarkdown(text) {
      const nodes = []
      const parts = String(text == null ? '' : text).split('```')
      for (let i = 0; i < parts.length; i++) {
        if (i % 2 === 1) {
          let src = parts[i]
          let lang = ''
          const br = src.indexOf('\n')
          if (br >= 0 && src.slice(0, br).trim().length <= 16) { lang = src.slice(0, br).trim(); src = src.slice(br + 1) }
          nodes.push(h('pre', { key: 'f' + i, style: { margin: '8px 0', padding: '10px 12px', borderRadius: 8, overflowX: 'auto', whiteSpace: 'pre', font: 'var(--dsw-font-markdown-code-block, var(--dsh-code-font-size, 11px) / calc(19px + var(--dsh-code-font-delta, 0px)) var(--ds-font-family-code, ui-monospace, Consolas, monospace))', background: 'color-mix(in srgb, currentColor 7%, transparent)' } }, src.replace(/\n$/, '')))
          if (lang) nodes[nodes.length - 1] = h('div', { key: 'fw' + i }, h('div', { style: { fontSize: 10, opacity: 0.55, marginBottom: 2 } }, lang), nodes[nodes.length - 1])
          continue
        }
        for (const line of parts[i].split('\n')) {
          if (!line.trim()) { nodes.push(h('div', { key: 'e' + nodes.length, style: { height: 6 } })); continue }
          nodes.push(h('div', { key: 'l' + nodes.length, style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'var(--dsw-font-markdown-base-font-family, inherit)', fontSize: 'var(--dsw-font-markdown-base-font-size, var(--dsh-content-font-size, 14px))', lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))' } }, ...revealInline(line.replace(/^\s{0,3}[-*+]\s/, '• '), 'l' + nodes.length)))
        }
      }
      return nodes
    }
    function RevealReplyView(props) {
      const node = props.node
      const name = petName(props.st) || petName(node && node.data)
      // 这颗 tick 只为「到点自己重渲染」而存在：等待窗结束时 setTimeout 拨一下，正文当场亮出来。
      const [, setTick] = useState(0)
      // 等待窗内：气泡自己挂一颗表，到 revealAt 当场翻出正文（正文已在 node.data.text 里，只是先不亮）。
      // 不依赖官方在任何时刻重跑 buildViewNode，也不依赖它重放整窗——这条路径只有我们自己的 setTimeout。
      const d = useMemo(() => ({ ...(node && node.data) }), [node])
      const waiting = d.pending === true && Number.isFinite(d.revealAt) && Date.now() < d.revealAt
      useEffect(() => {
        if (!waiting) return
        const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, d.revealAt - Date.now()) + 40)
        return () => clearTimeout(t)
      }, [waiting, d.revealAt])
      // 等待窗内：灰字占位（否则那几秒交流框看起来像卡住了）。字号跟官方「低一档正文」token 走，
      // 用户改 DSH 正文字号/字体时这行也一起变，不再钉死 12px。
      if (waiting) {
        return h('div', {
          style: {
            opacity: 0.6,
            padding: '2px 0',
            fontFamily: 'var(--dsw-font-markdown-small-font-family, inherit)',
            fontSize: 'var(--dsh-content-font-size-secondary, 13px)',
            lineHeight: 'calc(20px + var(--dsh-content-font-delta-secondary, 0px))',
          },
        }, t('reveal.placeholder', { name }))
      }
      if (!d.text) return null
      return h(
        'div',
        {
          style: {
            maxWidth: 'min(720px, 100%)',
            padding: '2px 0',
            color: 'var(--dsh-alias-label-primary, inherit)',
            // 跟随用户 DSH 系统设置的字体与字号（官方把设置投影成 body 上的内联变量：
            // --dsh-content-font-size 正文字号、--dsh-font-family-<role> 字体清单；正文 token
            // --dsw-font-markdown-base 就是官方 markdown 正文用的那一个）。
            fontFamily: 'var(--dsw-font-markdown-base-font-family, inherit)',
            fontSize: 'var(--dsw-font-markdown-base-font-size, var(--dsh-content-font-size, 14px))',
            lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
          },
        },
        ...revealMarkdown(d.text),
        d.interrupted === true ? h('div', { style: { opacity: 0.6, marginTop: 4, fontSize: 'var(--dsw-font-markdown-small-font-size, 12px)', lineHeight: '20px' } }, t('reveal.interrupted')) : null,
      )
    }
    function mountReveal(ctx) {
      revealCtx = ctx
      if (revealDelayMs() > 0) revealEnable()
    }
    function startPos(wp, petW, petH) {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800
      const m = 28
      switch (wp) {
        case 'bottom-left':
          return { left: m, top: vh - petH - m }
        case 'top-right':
          return { left: vw - petW - m, top: m }
        case 'top-left':
          return { left: m, top: m }
        default:
          return { left: vw - petW - m, top: vh - petH - m }
      }
    }
    // 拖过的位置存 localStorage：组件被宿主重挂（会话切换/布局刷新）后从存档恢复，不再弹回默认角。
    // 存档里带上「当时用的四角值」wp：设置里的四角一改就跟存档不一致 → 按新四角重摆；
    // 同一个四角下拖过的位置才继续记住。独立小窗（runtime/desktop/main.cjs）走同一条规则。
    const POS_KEY = 'yache-pet:pos'
    function loadPos(fallback, wp) {
      try {
        const s = JSON.parse(localStorage.getItem(POS_KEY) || '')
        if (s && Number.isFinite(s.left) && Number.isFinite(s.top) && (!wp || s.wp === wp)) {
          return {
            left: clamp(s.left, 0, Math.max(0, window.innerWidth - fallback.w)),
            top: clamp(s.top, 0, Math.max(0, window.innerHeight - fallback.h)),
          }
        }
      } catch {}
      return fallback
    }
    function savePos(p, wp) {
      try {
        localStorage.setItem(POS_KEY, JSON.stringify(wp ? { ...p, wp } : p))
      } catch {}
    }
    // 大小只有一条真值：全局配置 petScale（设置页滑块与右键菜单「大小」都写它），不再另存 localStorage 存档。
    const SIZES = [
      ['xs', 0.25],
      ['sm', 0.4],
      ['md', 0.6],
      ['lg', 0.9],
    ]
    // 对话模式两档：与设置页、与小窗那只同一个 wakeMode 字段。
    const MODES = [
      ['once', 'menu.mode.once'],
      ['chat', 'menu.mode.chat'],
    ]

    // AudioBuffer（已重采样到 16k）→ 单声道 16bit PCM WAV 字节（SenseVoice 要 WAV bytes）。
    function encodeWav(audioBuffer) {
      const ch = audioBuffer.getChannelData(0)
      const n = ch.length
      const sampleRate = audioBuffer.sampleRate
      const bytes = 44 + n * 2
      const buf = new ArrayBuffer(bytes)
      const dv = new DataView(buf)
      const wstr = (o, s) => {
        for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i))
      }
      wstr(0, 'RIFF')
      dv.setUint32(4, bytes - 8, true)
      wstr(8, 'WAVE')
      wstr(12, 'fmt ')
      dv.setUint32(16, 16, true)
      dv.setUint16(20, 1, true) // PCM
      dv.setUint16(22, 1, true) // mono
      dv.setUint32(24, sampleRate, true)
      dv.setUint32(28, sampleRate * 2, true)
      dv.setUint16(32, 2, true)
      dv.setUint16(34, 16, true)
      wstr(36, 'data')
      dv.setUint32(40, n * 2, true)
      let o = 44
      for (let i = 0; i < n; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]))
        dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
        o += 2
      }
      return new Uint8Array(buf)
    }

    // 送检前峰值归一化：唤醒耳/输入框麦/体检的录音常常太轻（实测峰值只有 ~0.016），
    // SenseVoice 在轻声音上会幻觉日文假名或空字符串。编码前把峰值抬到 0.3——
    // 只提不压（够响或纯静音的段不动），增益封顶 10 倍免得纯底噪一起放大。
    function normalizeGain(audioBuffer) {
      let peak = 0
      for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
        const d = audioBuffer.getChannelData(c)
        for (let i = 0; i < d.length; i++) {
          const a = Math.abs(d[i])
          if (a > peak) peak = a
        }
      }
      if (peak <= 1e-4) return
      const g = 0.3 / peak
      if (g <= 1) return
      const capped = Math.min(10, g)
      for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
        const d = audioBuffer.getChannelData(c)
        for (let i = 0; i < d.length; i++) d[i] *= capped
      }
    }

    // 注意：Menu 是被 Pet 直接调用的普通函数（不是 React 组件），内部**不能用 hooks**——
    // 菜单开合会让 hook 数量变化，React 直接崩。当前展开的子菜单状态由 Pet 持有，
    // 经 props.sub / onSub 传入（sub 是点开的模块名或选项组名，点一级模块会覆盖上一级）。
    //
    // 三级树（主人 m00164 定案：按设置模块做一级，别再临时堆）：
    //   一级 4 模块 + 设置 + 退出 → 二级是该模块的快捷开关/子项 → 部分二级再挂三级选项。
    //   一级：🎨桌宠设置 / 🎤语音 / 🎈行为 / 🔧扩展功能 ｜ ⚙️设置… ｜ 退出
    //   所有布尔开关走 props.onToggle(key)（PUT /settings 单字段 + loadCfg）；
    //   多档选择走 props.onPick(key, value)；静音是本地 state 走 onMute；大小走 onScale；动作走 onAct。
    const MENU_PANEL = {
      position: 'fixed',
      background: 'rgba(255,255,255,0.97)',
      border: '1px solid rgba(0,0,0,0.10)',
      borderRadius: 10,
      boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
      padding: '6px 0',
      minWidth: 150,
      zIndex: 10001,
    }
    function Menu(props) {
      // checked=true 的项行首打 ✓（当前所在档/已开的开关），跟设置页下拉一个语义。
      const item = (label, onClick, checked) =>
        h(
          'div',
          {
            key: label,
            style: { padding: '7px 16px', fontSize: 13, cursor: 'pointer', color: '#222', whiteSpace: 'nowrap' },
            onClick: onClick,
            onMouseEnter: (e) => (e.currentTarget.style.background = 'rgba(0,0,0,0.06)'),
            onMouseLeave: (e) => (e.currentTarget.style.background = 'transparent'),
          },
          (checked ? '✓ ' : '\u3000') + label,
        )
      const divider = () => h('div', { style: { height: 1, background: 'rgba(0,0,0,0.08)', margin: '4px 0' } })
      // 灰行：没配在线模型 API 钥匙时余额类项不可点（m00720）。灰色、无手型、无 hover、不挂 onClick。
      const dis = (label) =>
        h(
          'div',
          { style: { padding: '7px 16px', fontSize: 13, cursor: 'default', color: '#999', whiteSpace: 'nowrap' } },
          '\u3000' + label,
        )
      const sub = props.sub || ''
      // 布尔快捷开关：行首 ✓=开、无勾=关，点击整行切反值（onToggle 里 PUT+刷新，菜单留开便于连点）。
      const tog = (label, key) => item(label, () => props.onToggle(key), CFG[key] !== false)
      // 再往下一级的入口：sub 命中该项（或其子组）时整行高亮勾选。
      const drill = (id, label) =>
        item(label + ' ▶', () => props.onSub(sub === id || sub.indexOf(id + '.') === 0 ? null : id), sub === id)
      const clampTop = (y) => Math.max(8, Math.min(y, window.innerHeight - 320))

      // —— 一级：4 模块 + 设置 + 退出 ——
      const mod = (id, label) =>
        item(label + ' ▶', () => props.onSub(sub === id || sub.indexOf(id + '.') === 0 ? null : id), sub === id || sub.indexOf(id + '.') === 0)

      // —— 二级内容：按当前展开的模块现拼 ——
      let second = null
      if (sub === 'pet' || sub.indexOf('pet.') === 0) {
        second = [
          drill('pet.size', t('menu.pet.size')),
          drill('pet.activity', t('menu.pet.activity')),
          tog(t('menu.pet.bubble'), 'bubbleEnabled'),
          tog(t('menu.pet.window'), 'desktopWindowEnabled'),
        ]
      } else if (sub === 'voice' || sub.indexOf('voice.') === 0) {
        second = [
          item(props.muted ? t('menu.voice.unmute') : t('menu.voice.mute'), props.onMute, false),
          tog(t('menu.voice.wake'), 'wakeWordEnabled'),
          item(t('menu.voice.silent'), () => props.onToggle('silentMode'), CFG.silentMode === true),
          CFG.silentMode === true ? dis(t('menu.voice.speak-silenced')) : tog(t('menu.voice.speak'), 'speakReplies'),
          drill('voice.mode', t('menu.voice.mode')),
        ]
      } else if (sub === 'behavior' || sub.indexOf('behavior.') === 0) {
        second = [
          tog(t('menu.behavior.engine'), 'behaviorEngineEnabled'),
          drill('behavior.level', t('menu.behavior.level')),
          tog(t('menu.behavior.proactive'), 'speakProactive'),
          tog(t('menu.behavior.llm-lines'), 'llmLinesEnabled'),
        ]
        if (props.actions && props.actions.length) second.push(drill('behavior.act', t('menu.behavior.act')))
      } else if (sub === 'more' || sub.indexOf('more.') === 0) {
        // 余额类两项认在线模型钥匙（m00720）：本机从没配过钥匙 → 灰行不能点，避免点了没反应。
        const noKey = CFG.hasDeepseekKey === false
        const checkBalance = () => {
          fetch(PREFIX + '/balance', { cache: 'no-store' }).catch(() => {})
          props.onClose()
        }
        second = [
          tog(t('menu.more.weather'), 'weatherEnabled'),
          noKey ? dis(t('menu.more.balance-nokey')) : tog(t('menu.more.balance'), 'balanceEnabled'),
          noKey ? dis(t('menu.more.check-nokey')) : item(t('menu.more.check'), checkBalance, false),
          tog(t('menu.more.subagents'), 'includeSubagents'),
        ]
      }

      // —— 三级：多档选项清单（命中当前档的那行打勾）——
      const OPTIONS = {
        'pet.size': () => SIZES.map(([k, s]) => item(t('menu.size.' + k), () => props.onScale(s), props.scale === s)),
        'pet.activity': () => [
          item(t('menu.opt.activity-persona'), () => props.onPick('activityStyle', 'persona'), String(CFG.activityStyle || 'persona') !== 'plain'),
          item(t('menu.opt.activity-plain'), () => props.onPick('activityStyle', 'plain'), String(CFG.activityStyle || '') === 'plain'),
        ],
        'voice.mode': () =>
          MODES.map(([k, label]) => item(t(label), () => props.onPick('wakeMode', k), String(CFG.wakeMode || 'once') === k)),
        'behavior.level': () =>
          [
            ['calm', 'menu.level-option.calm'],
            ['normal', 'menu.level-option.normal'],
            ['lively', 'menu.level-option.lively'],
            ['off', 'menu.level-option.off'],
          ].map(([k, label]) => item(t(label), () => props.onPick('activityLevel', k), String(CFG.activityLevel || 'normal') === k)),
        'behavior.act': () => (props.actions || []).map((a) => item(t('actions.menu.' + a.id), () => props.onAct(a.id), false)),
      }
      const third = OPTIONS[sub] ? OPTIONS[sub]() : null

      return h(
        'div',
        { style: { position: 'fixed', inset: 0, zIndex: 10000, pointerEvents: 'auto' }, onClick: props.onClose },
        // 一级：贴右键落点。
        h(
          'div',
          { style: Object.assign({}, MENU_PANEL, { left: props.x, top: clampTop(props.y) }), onClick: (e) => e.stopPropagation() },
          mod('pet', t('menu.level.pet')),
          mod('voice', t('menu.level.voice')),
          mod('behavior', t('menu.level.behavior')),
          mod('more', t('menu.level.more')),
          divider(),
          item(t('menu.settings'), () => {
            openSettings()
            props.onClose()
          }, false),
          divider(),
          item(t('menu.quit'), props.onQuit, false),
        ),
        // 二级：贴一级右侧，顶边跟一级对齐（macOS 子菜单样式，省得逐行算 y）。
        second
          ? h(
              'div',
              {
                style: Object.assign({}, MENU_PANEL, {
                  left: Math.min(props.x + 158, Math.max(8, window.innerWidth - 190)),
                  top: clampTop(props.y),
                }),
                onClick: (e) => e.stopPropagation(),
              },
              second,
            )
          : null,
        // 三级：贴二级右侧，同样顶对齐；18 项动作放不下所以带滚动。
        third
          ? h(
              'div',
              {
                style: Object.assign({}, MENU_PANEL, {
                  minWidth: 140,
                  maxHeight: 300,
                  overflowY: 'auto',
                  left: Math.min(props.x + 320, Math.max(8, window.innerWidth - 170)),
                  top: clampTop(props.y),
                }),
                onClick: (e) => e.stopPropagation(),
              },
              third,
            )
          : null,
      )
    }

    // 声纹波形（照搬官方 Waveform.tsx）：80 根线、50ms 一帧把振幅历史往左推，静音时是点状基线。
    // 振幅来源经 amplitudeRef.current() 现取（我们这边 = VAD 那套 AnalyserNode 的 RMS）。
    function Waveform(props) {
      const svgRef = useRef(null)
      useEffect(() => {
        const bars = Array.from(svgRef.current.querySelectorAll('line'))
          .reverse()
          .map((element) => ({ element, level: 0 }))
        let frame = 0
        let previous = -Infinity
        const draw = (now) => {
          if (now - previous >= 50) {
            previous = now
            let next = 0
            try {
              next = (props.amplitudeRef.current ? props.amplitudeRef.current() : 0) || 0
            } catch {}
            for (const bar of bars) {
              const previousLevel = bar.level
              bar.level = next
              next = previousLevel
              const height = 1 + Math.min(1, bar.level * 5) * 17
              bar.element.setAttribute('y1', String(20 - height))
              bar.element.setAttribute('y2', String(20 + height))
            }
          }
          frame = requestAnimationFrame(draw)
        }
        frame = requestAnimationFrame(draw)
        return () => cancelAnimationFrame(frame)
      }, [])
      return h(
        'svg',
        {
          ref: svgRef,
          viewBox: '0 0 640 40',
          preserveAspectRatio: 'none',
          'aria-label': t('mic.aria-waveform'),
          style: { display: 'block', flex: 1, width: 0, height: 24, minWidth: 24, color: 'inherit' },
        },
        Array.from({ length: 80 }, (_, i) =>
          h('line', {
            key: i,
            x1: i * 8 + 4,
            x2: i * 8 + 4,
            y1: 19,
            y2: 21,
            stroke: 'currentColor',
            strokeWidth: 3,
            strokeLinecap: 'round',
            opacity: 0.25 + i / 120,
          }),
        ),
      )
    }

    // 科幻声纹：mirror=镜像双向波 / smooth=平滑曲线波 / ripple=点阵涟漪 / spectrum=频谱能量墙 / aurora=极光粒子带。
    // 同一套 rAF + amplitudeRef 管道，按 style 切画法；amber #fbbf24 主、cyan #22d3ee 配（跟用户视觉偏好）。
    function WaveCanvas(props) {
      const cvRef = useRef(null)
      const style = props.style || 'official'
      useEffect(() => {
        const cv = cvRef.current
        if (!cv) return
        const ctx = cv.getContext('2d')
        if (!ctx) return
        const AMP = props.amplitudeRef
        const AMBER = '#fbbf24'
        const CYAN = '#22d3ee'
        const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
        const N = 120
        const hist = new Array(N).fill(0)
        const peaks = new Array(N).fill(0)
        const parts = Array.from({ length: 46 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.6 + 0.4, s: Math.random() * 0.4 + 0.08 }))
        let raf = 0
        let prev = -Infinity
        // AGC 自动增益：麦克风裸 RMS 说话才 0.05~0.2，
        // 画布总高 24px，位移只剩亚像素 → 看着就是直线/什么都没有。
        // 跟踪峰值慢攻慢放做归一化，轻声也铺满画布、吼声才顶满；再和官方柱状同款 ×5 取保底。
        let peak = 0.02
        const amp = () => {
          let r = 0
          try { r = Math.max(0, (AMP && AMP.current ? AMP.current() : 0) || 0) } catch { return 0 }
          // 慢攻击：吼的那几帧基线追不上 → a 顶满才有爆炸感；说完每帧 ×0.9965 慢慢回落。
          if (r > peak) peak += (r - peak) * 0.012
          else peak = Math.max(peak * 0.9965, 0.02)
          return Math.min(1, Math.max(r * 5, r / peak))
        }
        const draw = (now) => {
          raf = requestAnimationFrame(draw)
          const w = cv.clientWidth || 0
          const h = cv.clientHeight || 0
          if (w < 2 || h < 2) return
          const W = Math.round(w * dpr), H = Math.round(h * dpr)
          if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, w, h)
          const a = amp()
          if (now - prev >= 50) { prev = now; hist.push(a); hist.shift() }
          const t = now / 1000
          const mid = h / 2
          if (style === 'mirror') {
            const grad = ctx.createLinearGradient(0, 0, 0, h)
            grad.addColorStop(0, 'rgba(251,191,36,0.95)')
            grad.addColorStop(1, 'rgba(251,191,36,0.22)')
            ctx.save(); ctx.shadowColor = AMBER; ctx.shadowBlur = 9
            ctx.fillStyle = grad
            ctx.beginPath()
            for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * w, y = mid - hist[i] * mid * 0.82; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y) }
            for (let i = N - 1; i >= 0; i--) { const x = (i / (N - 1)) * w, y = mid + hist[i] * mid * 0.82; ctx.lineTo(x, y) }
            ctx.closePath(); ctx.fill()
            ctx.strokeStyle = AMBER; ctx.lineWidth = 1.4; ctx.shadowBlur = 12
            ctx.beginPath()
            for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * w, y = mid - hist[i] * mid * 0.82; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y) }
            ctx.stroke(); ctx.restore()
          } else if (style === 'spectrum') {
            const bw = w / N
            ctx.save(); ctx.shadowColor = CYAN; ctx.shadowBlur = 6
            for (let i = 0; i < N; i++) {
              const band = hist[i] * (0.35 + 0.65 * Math.abs(Math.sin(i * 1.3 + t * 3.2)))
              peaks[i] = Math.max(band, peaks[i] - 0.013)
              const bh = Math.max(1, band * h * 0.95)
              const g = ctx.createLinearGradient(0, h, 0, 0); g.addColorStop(0, CYAN); g.addColorStop(1, AMBER)
              ctx.fillStyle = g; ctx.fillRect(i * bw + bw * 0.22, h - bh, bw * 0.56, bh)
              const pk = Math.max(0, peaks[i] * h * 0.95)
              ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(i * bw + bw * 0.22, h - pk - 1, bw * 0.56, 1)
            }
            ctx.restore()
          } else if (style === 'smooth') {
            // 平滑曲线波：二次贝塞尔把振幅历史串成一条上下对称的流动曲线
            const step = w / (N - 1)
            const top = [], bot = []
            for (let i = 0; i < N; i++) {
              const x = i * step
              const y = hist[i] * mid * 0.82
              top.push([x, mid - y]); bot.push([x, mid + y])
            }
            const smooth = (pts) => {
              ctx.moveTo(pts[0][0], pts[0][1])
              for (let i = 1; i < pts.length - 1; i++) {
                const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2
                ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my)
              }
              ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1])
            }
            ctx.save(); ctx.shadowColor = AMBER; ctx.shadowBlur = 8
            const grad = ctx.createLinearGradient(0, 0, 0, h)
            grad.addColorStop(0, 'rgba(34,211,238,0.5)')
            grad.addColorStop(0.5, 'rgba(251,191,36,0.32)')
            grad.addColorStop(1, 'rgba(34,211,238,0.5)')
            ctx.fillStyle = grad
            ctx.beginPath(); smooth(top)
            for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1])
            ctx.closePath(); ctx.fill()
            ctx.strokeStyle = AMBER; ctx.lineWidth = 1.6; ctx.shadowBlur = 12
            ctx.beginPath(); smooth(top); ctx.stroke()
            ctx.strokeStyle = CYAN; ctx.beginPath(); smooth(bot); ctx.stroke()
            ctx.restore()
          } else if (style === 'ripple') {
            // 点阵涟漪：点阵按到中心的距离做同心行波，振幅调制每个点的亮度与半径
            const cols = 40, rows = 7
            const gx = w / cols, gy = h / rows
            const cx = w / 2
            for (let r = 0; r < rows; r++) {
              for (let c = 0; c < cols; c++) {
                const x = gx * (c + 0.5), y = gy * (r + 0.5)
                const d = Math.sqrt((x - cx) * (x - cx) + (y - mid) * (y - mid))
                const env = hist[Math.min(N - 1, Math.floor((c / cols) * N))]
                const wave = 0.5 + 0.5 * Math.sin(d * 0.35 - t * 6)
                const v = env * wave
                const rad = Math.max(0.5, v * Math.min(gx, gy) * 2.1)
                ctx.fillStyle = 'rgba(251,191,36,' + (0.14 + v * 0.72).toFixed(2) + ')'
                ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill()
              }
            }
          } else {
            // aurora：半透明丝带 + 漂浮光点
            ctx.save(); ctx.globalCompositeOperation = 'lighter'
            for (let band = 0; band < 3; band++) {
              const g = ctx.createLinearGradient(0, 0, w, 0)
              const col = band === 1 ? '251,191,36' : '34,211,238'
              g.addColorStop(0, 'rgba(' + col + ',0)')
              g.addColorStop(0.5, 'rgba(' + col + ',' + (band === 1 ? '0.62' : '0.42') + ')')
              g.addColorStop(1, 'rgba(' + col + ',0)')
              ctx.fillStyle = g; ctx.shadowColor = band === 1 ? AMBER : CYAN; ctx.shadowBlur = 14
              const base = h * (0.4 + band * 0.1)
              const th = 7 + a * 17
              ctx.beginPath()
              for (let x = 0; x <= w; x += 6) {
                const p = x / w
                const env = hist[Math.min(N - 1, Math.floor(p * N))]
                const y = base + Math.sin(p * 6 + t * (1 + band * 0.35) + band * 2) * h * 0.28 * (0.2 + env * 0.9)
                x ? ctx.lineTo(x, y) : ctx.moveTo(x, y)
              }
              for (let x = w; x >= 0; x -= 6) {
                const p = x / w
                const env = hist[Math.min(N - 1, Math.floor(p * N))]
                const y = base + th + Math.sin(p * 6 + t * (1 + band * 0.35) + band * 2) * h * 0.28 * (0.2 + env * 0.9)
                ctx.lineTo(x, y)
              }
              ctx.closePath(); ctx.fill()
            }
            ctx.restore()
            ctx.save(); ctx.fillStyle = '#fff'
            for (const p of parts) {
              p.x = (p.x + p.s * 0.01 * (0.15 + a * 2.2)) % 1
              p.y = (p.y + (Math.random() - 0.5) * 0.006 * a + 1) % 1
              ctx.globalAlpha = 0.2 + a * 0.8
              ctx.beginPath(); ctx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2); ctx.fill()
            }
            ctx.restore()
          }
        }
        raf = requestAnimationFrame(draw)
        return () => cancelAnimationFrame(raf)
      }, [style])
      return h('canvas', { ref: cvRef, 'aria-label': t('mic.aria-wave'), style: { display: 'block', flex: 1, width: 0, height: 24, minWidth: 24 } })
    }
    // 声纹路由：official 走官方 SVG 柱状，其余走 canvas 科幻款。
    function SoundWave(props) {
      const s = props.style || 'official'
      return s === 'official' ? h(Waveform, { amplitudeRef: props.amplitudeRef }) : h(WaveCanvas, { amplitudeRef: props.amplitudeRef, style: s })
    }

    // —— 语音克隆面板——
    // 真组件（有自己的 useState）：必须经 h() 挂载、不能在子页签切换里裸调——
    // hook 数量随 expanded/sub 变化会炸 React #300（SettingsModal 踩过的同款坑）。
    // 面板 UI 组件（Row/Card/...）是 SettingsSection 的闭包，经 ui prop 传进来。
    // 模型变体三类的中文描述。
    const VARIANT_DESC = { base: t('settings.variant.base'), customvoice: t('settings.variant.customvoice'), voicedesign: t('settings.variant.voicedesign') }
    function ClonePanel(props) {
      const { Card, Row, Switch, Sel, Txt, Area, MiniBtn } = props.ui
      const st = props.st
      const set = props.set
      const [status, setStatus] = useState(null)
      const [eng, setEng] = useState(null)
      const [job, setJob] = useState(null)
      const [busy, setBusy] = useState('')
      const [note, setNote] = useState('')
      const [form, setForm] = useState({ name: '', refAudio: '', refText: '' })
      const [pick, setPick] = useState('1.7b-base|q8_0')
      const [drives, setDrives] = useState([])
      const [modelDir, setModelDir] = useState('')
      const [loadDir, setLoadDir] = useState('')
      const [loadNote, setLoadNote] = useState('')
      // 模型变体 + 三音色：装载后扫出的变体、当前选中变体、CustomVoice 内置音色名单。
      const [variants, setVariants] = useState([])
      const [variant, setVariant] = useState((st.ttsVoiceVariant || 'base') + '|' + (st.ttsVoiceModelSize || '1.7b'))
      const [speakers, setSpeakers] = useState([])
      const [spkNote, setSpkNote] = useState('')
      const audioRef = useRef(null)
      // VoiceDesign 造的嗓每次试听都是随机重造的一个：
      // designWavRef 攒住最近一次试听到的那段 wav（唯一实体），designName 是存成永久音色时起的名字。
      const designWavRef = useRef(null)
      const [designName, setDesignName] = useState('')
      const [designDir, setDesignDir] = useState('')
      const load = () => {
        fetch(PREFIX + '/tts/status', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : Promise.reject()))
          .then(setStatus)
          .catch(() => setStatus(null))
      }
      const loadEng = () => {
        fetch(PREFIX + '/tts-setup/engines', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : Promise.reject()))
          .then(setEng)
          .catch(() => setEng(null))
      }
      const loadDrives = () => {
        fetch(PREFIX + '/tts-setup/drives', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : Promise.reject()))
          .then((d) => setDrives((d && d.drives) || []))
          .catch(() => setDrives([]))
      }
      useEffect(() => {
        load()
        loadEng()
        loadDrives()
        // 下载跑在后端（job 是插件进程里的状态），前端切走再回来只是本地 state 丢了。
        // 进来先无条件捞一次 /tts-setup/job：还在跑就把进度接上，running 一真，1.5 秒一轮的轮询自己就续上了。
        fetch(PREFIX + '/tts-setup/job', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : Promise.reject()))
          .then((j) => {
            if (j && !j.idle && !j.doneAt) setJob(j)
          })
          .catch(() => {})
      }, [])
      // 安装任务进度：有活干时每 1.5s 轮一次 /tts-setup/job，干完自动刷新体检。
      // 注意：后端 job.done 是「已下字节数」（数字），不是布尔；完成信号是 job.doneAt（时间戳）。
      const running = !!job && !job.doneAt && !job.error
      useEffect(() => {
        if (!running) return
        const t = setInterval(() => {
          fetch(PREFIX + '/tts-setup/job', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : Promise.reject()))
            .then((j) => {
              if (j && j.idle) {
                setJob(null)
                load()
                loadEng()
                return
              }
              setJob(j)
              if (j && j.doneAt) {
                load()
                loadEng()
              }
            })
            .catch(() => {})
        }, 1500)
        return () => clearInterval(t)
      }, [running])
      const startJob = (kind, extra) => {
        setNote('')
        post('/tts-setup/start', Object.assign({ kind }, extra || {}))
          .then((r) => r.json())
          .then((d) => setJob({ kind: d.kind || kind, label: d.label || kind, phase: t('settings.clone.job-phase-preparing'), pct: 0 }))
          .catch((e) => setNote(t('settings.clone.note-start-failed', { error: e?.message || e })))
      }
      const cancelJob = () => {
        post('/tts-setup/cancel', {})
          .then(() => setNote(t('settings.clone.note-cancel-requested')))
          .catch(() => setNote(t('settings.clone.note-cancel-failed')))
      }
      // 读取模型目录并装载：扫选定目录里的 .gguf 认档位，校验过就把引擎指过去。
      const loadModel = (dirArg) => {
        const dir = String(dirArg || loadDir || '').trim()
        if (!dir) return
        setLoadNote('')
        post('/tts-setup/load-model', { dir })
          .then((r) => r.json())
          .then((d) => {
            if (d && d.ok) {
              // 只在目录真变了才写配置——否则 configEditor.edit 会重启插件，自动恢复时会无限重启。
              if (d.base && d.base !== String(st.ttsEngineDir || '').trim()) set('ttsEngineDir', d.base)
              setVariants(d.tiers || [])
              setLoadNote(t('settings.clone.note-loaded', { tiers: (d.tiers || []).map((x) => x.label).join(' / ') || t('settings.clone.row-model'), dir: d.base }))
              load()
              loadEng()
            } else setLoadNote(t('settings.clone.note-load-failed', { error: (d && d.error) || t('settings.clone.note-load-failed-unknown') }))
          })
          .catch((e) => setLoadNote(t('settings.clone.note-load-failed', { error: e?.message || e })))
      }
      // 进面板自动恢复上次装载的模型目录。
      const restoredRef = useRef(false)
      useEffect(() => {
        if (restoredRef.current) return
        const saved = String(st.ttsEngineDir || '').trim()
        if (!saved) return
        restoredRef.current = true
        setLoadDir(saved)
        loadModel(saved)
      }, [st.ttsEngineDir])
      // CustomVoice 内置音色名单：载对应尺寸的 CustomVoice 模型读。
      const loadSpeakers = (size) => {
        setSpkNote(t('settings.clone.note-reading-speakers'))
        post('/tts-setup/speakers', { size: size || '' })
          .then((r) => r.json())
          .then((d) => {
            if (d && d.ok) {
              setSpeakers(d.speakers || [])
              setSpkNote('')
            } else setSpkNote('✕ ' + ((d && d.error) || t('settings.clone.note-read-speakers-failed')))
          })
          .catch((e) => setSpkNote('✕ ' + (e?.message || e)))
      }
      // 卸载 GPU 加速包：删 cudaDir 三件套，引擎下次念自动回落 CPU 四件套。
      const uninstallGpu = () => {
        setNote('')
        post('/tts-setup/gpu-uninstall', {})
          .then((r) => r.json())
          .then((d) => { setNote(d && d.ok ? t('settings.clone.note-gpu-uninstalled') : t('settings.clone.note-gpu-uninstall-failed', { error: (d && d.error) || t('settings.clone.note-load-failed-unknown') })); load(); loadEng() })
          .catch((e) => setNote(t('settings.clone.note-gpu-uninstall-failed', { error: e?.message || e })))
      }
      const playWav = (blob) => {
        try {
          if (audioRef.current) audioRef.current.pause()
        } catch {}
        const a = new Audio(URL.createObjectURL(blob))
        audioRef.current = a
        a.play().catch(() => setNote(t('settings.clone.note-no-audio')))
      }
      const post = (path, body) =>
        fetch(PREFIX + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then((r) => (r.ok ? Promise.resolve(r) : r.json().then((j) => Promise.reject(new Error((j && j.error) || 'HTTP ' + r.status)))))
      const preview = () => {
        setBusy(t('settings.clone.busy-preview'))
        setNote('')
        // base 且没选已存嗓 = 试听还没保存的草稿克隆 → 把表单里的草稿 refAudio/refText 递给引擎（
        // 否则引擎收到 kind=clone 又没 voice 又没 ref_audio 的空 spec，去翻空 registry.json 报「音色库读不动」）。
        const vt = String(st.ttsVoiceVariant || 'base').split('|')[0]
        const draft = vt === 'base' && !st.ttsVoice
        post('/tts/preview', {
          text: t('settings.clone.preview-text', { name: petName(st) }),
          variant: st.ttsVoiceVariant || 'base',
          model_size: st.ttsVoiceModelSize || '',
          voice: st.ttsVoice || '',
          speaker: st.ttsSpeaker || '',
          instruct: st.ttsInstruct || '',
          refAudio: draft ? (form.refAudio || '') : '',
          refText: draft ? (form.refText || '') : '',
        })
          .then((r) => r.blob())
          .then((b) => {
            setBusy('')
            playWav(b)
            // VoiceDesign 造的嗓每次都是随机的一个：攒住这段 wav，存永久音色时用。
            if (vt === 'voicedesign') { designWavRef.current = b; setNote(t('settings.clone.note-design-random')) }
            load() // 试听成功 → host 已写验证签名，刷新让上面 TTS 灯点亮
          })
          .catch((e) => {
            setBusy('')
            setNote(t('settings.clone.note-preview-failed', { error: e?.message || e }))
          })
      }
      const refTextAuto = (pathArg) => {
        const p = String(pathArg || form.refAudio || '').trim()
        if (!p) {
          setNote(t('settings.clone.note-pick-audio-first'))
          return
        }
        setBusy(t('settings.clone.busy-recognize'))
        setNote('')
        post('/tts/ref-text', { path: p })
          .then((r) => r.json())
          .then((d) => {
            setBusy('')
            setForm((f) => ({ ...f, refText: d.text || '' }))
            setNote(d.text ? t('settings.clone.note-ref-text-ok') : t('settings.clone.note-no-voice'))
          })
          .catch((e) => {
            setBusy('')
            setNote(t('settings.clone.note-recognize-failed', { error: e?.message || e }))
          })
      }
      // 选参考音频样本：DSH 客户端只给了 pickDirectory（没有选单文件返路径的 API）。
      // Electron 44 已移除 File.path（f.path=undefined→只剩裸文件名→host 找不到），改用 DSH preload 暴露的
      // window.__DSH_HOST_PATHS__.pathFor(file)（= webUtils.getPathForFile，返绝对路径，preload-app.cjs:2098）。
      const pickAudioFile = () => new Promise((resolve) => {
        const inp = document.createElement('input')
        inp.type = 'file'
        inp.accept = '.wav,.mp3,.flac,.ogg,.m4a,audio/*'
        inp.onchange = () => { const f = inp.files && inp.files[0]; if (!f) return resolve(null); let p = ''; try { p = (window.__DSH_HOST_PATHS__ && window.__DSH_HOST_PATHS__.pathFor(f)) || f.path || f.name } catch { p = f.name } resolve(p || null) }
        inp.oncancel = () => resolve(null)
        inp.click()
      })
      const saveClone = () => {
        setBusy(t('settings.clone.busy-verify'))
        setNote('')
        post('/tts/clone', form)
          .then((r) => r.json())
          .then((d) => {
            setBusy('')
            setNote(t('settings.clone.note-saved-voice', { name: d.name }))
            set('ttsVoice', d.name)
            load()
          })
          .catch((e) => {
            setBusy('')
            setNote(t('settings.clone.note-save-failed', { error: e?.message || e }))
          })
      }
      // VoiceDesign→永久音色用的本地常量：与 host index.js 的 TTS_NAME_MAX=40 / TTS_PREVIEW_TEXT 对齐。
      const TTS_NAME_MAX_CL = 40
      // 台词里的名字跟着设置 petName 走，与 host index.js 的 TTS_PREVIEW_TEXT 对齐。
      const TTS_PREVIEW_TEXT_CL = t('settings.clone.preview-text', { name: petName(st) })
      const blobToB64 = (blob) => new Promise((res2, rej2) => {
        const fr = new FileReader()
        fr.onload = () => res2(String(fr.result).split(',')[1] || '')
        fr.onerror = () => rej2(fr.error || new Error(t('settings.clone.err-read-audio')))
        fr.readAsDataURL(blob)
      })
      // 把刚试听到的 VoiceDesign 嗓存成永久音色（照 Hermes design→clone：导出这段 wav → 自动识别台词 →
      // 复用 tts/clone 当克隆参考音频登记 → 设默认并切到 base 嗓，从此每次念都用这个固定嗓，不再随机重造）。
      const designKeep = async () => {
        const name = String(designName || '').trim()
        if (!name) { setNote(t('settings.clone.note-design-name-required')); return }
        if (name.length > TTS_NAME_MAX_CL || /[<>:"/\\|?*]/.test(name)) { setNote(t('settings.clone.note-design-name-invalid')); return }
        if (!designWavRef.current) { setNote(t('settings.clone.note-design-preview-first')); return }
        if (!String(st.ttsInstruct || '').trim()) { setNote(t('settings.clone.note-design-instruct-required')); return }
        setBusy(t('settings.clone.busy-design-export'))
        setNote('')
        try {
          const b64 = await blobToB64(designWavRef.current)
          const d1 = await post('/tts/design/export', { wavB64: b64 }).then((r) => r.json())
          setBusy(t('settings.clone.busy-design-recognize'))
          const d2 = await post('/tts/ref-text', { path: d1.path }).then((r) => r.json())
          const refText = String((d2 && d2.text) || '').trim() || TTS_PREVIEW_TEXT_CL
          setBusy(t('settings.clone.busy-design-verify'))
          const d3 = await post('/tts/clone', { name, refAudio: d1.path, refText, description: t('settings.clone.design-desc-prefix', { text: String(st.ttsInstruct || '').trim() }) }).then((r) => r.json())
          setBusy('')
          set('ttsVoiceVariant', 'base')
          setVariant('base|' + (st.ttsVoiceModelSize || '1.7b'))
          set('ttsVoice', d3.name)
          setNote(t('settings.clone.note-design-saved', { name: d3.name }))
          setDesignName('')
          designWavRef.current = null
          load()
        } catch (e) {
          setBusy('')
          setNote(t('settings.clone.note-design-save-failed', { error: e?.message || e }))
        }
      }
      // 另存为参考音：把刚试听到的这段设计嗓 wav 落成电脑里的一个 .wav 文件。
      // DSH 客户端只有原生 pickDirectory（没有「另存为单文件」对话框，client.js:581），所以选目录 → host
      // 的 tts/design/export（index.js:1815 已支持 path 参数、自动补 .wav、校验文件夹）写 <名字>.wav。
      const designExportRef = async () => {
        if (!designWavRef.current) { setNote(t('settings.clone.note-export-ref-first')); return }
        let dir = String(designDir || '').trim()
        if (!dir) {
          if (!_pickDir) { setNote(t('settings.clone.note-no-dir-picker')); return }
          try { dir = String(await _pickDir() || '').trim() } catch { return }
          if (!dir) return
          setDesignDir(dir)
        }
        let base = String(designName || '').trim().replace(/[<>:"/\\|?*]/g, '').replace(/[. ]+$/, '')
        if (!base) base = 'design-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        setBusy(t('settings.clone.busy-export-ref'))
        setNote('')
        try {
          const b64 = await blobToB64(designWavRef.current)
          const sep = /[\\/]$/.test(dir) ? '' : '\\'
          const dest = dir + sep + base + '.wav'
          const d = await post('/tts/design/export', { wavB64: b64, path: dest }).then((r) => r.json())
          setBusy('')
          if (!d || d.ok === false) { setNote(t('settings.clone.note-export-failed', { error: (d && d.error) || t('settings.clone.note-load-failed-unknown') })); return }
          setNote(t('settings.clone.note-exported', { path: d.path || dest }))
        } catch (e) {
          setBusy('')
          setNote(t('settings.clone.note-export-ref-failed', { error: e?.message || e }))
        }
      }
      const del = () => {
        const name = st.ttsVoice || (status && status.defaultVoice) || ''
        if (!name) return
        setBusy(t('settings.clone.busy-delete'))
        post('/tts/voice-delete', { name })
          .then(() => {
            setBusy('')
            setNote(t('settings.clone.note-deleted', { name }))
            if (st.ttsVoice === name) set('ttsVoice', '')
            load()
          })
          .catch(() => {
            setBusy('')
            setNote(t('settings.clone.note-delete-failed'))
          })
      }
      const s = status
      const voices = (s && s.voices) || []
      const curVoice = st.ttsVoice || (s && s.defaultVoice) || ''
      const engDesc = s
        ? s.engineOk
          ? t('settings.clone.eng.engine-prefix') + (s.running ? t('settings.clone.eng.running') : t('settings.clone.eng.standby')) + ' · python=' + (s.pyMode === 'embed' ? t('settings.clone.eng.python-embed') : t('settings.clone.eng.python-venv')) + t('settings.clone.eng.model-files-suffix', { n: s.modelFiles }) + (s.cudaPack ? t('settings.clone.eng.cuda-installed') : t('settings.clone.eng.no-cuda'))
          : t('settings.clone.eng.not-ready', { reason: s.missing || t('settings.clone.eng.not-ready-unknown') })
        : t('settings.clone.eng.status-unknown')
      const catalog = (eng && eng.catalog) || []
      const needPy = !eng || !eng.embed || !eng.pipOk
      const needModel = !eng || !eng.localModels
      const mbOf = (m) => (m && m.mb ? t('settings.clone.mb-of', { mb: m.mb }) : '')
      const jobPct = job && typeof job.pct === 'number' ? Math.max(0, Math.min(100, Math.round(job.pct))) : 0
      const jobSpeed = job && job.speed ? ' · ' + (job.speed / 1048576).toFixed(1) + ' MB/s' : ''
      // 模型变体 + 量化拆两个下拉：pick 仍是 combo|quant，两个 Sel 各改一半
      const pickCombo = pick.split('|')[0] || ''
      const pickQuant = pick.split('|')[1] || ''
      const variantOpts = (() => { const seen = new Set(); const out = []; for (const m of catalog) { if (!seen.has(m.combo)) { seen.add(m.combo); out.push({ value: m.combo, label: String(m.label).split(' · ')[0].trim() }) } } return out })()
      const quantOpts = catalog.filter((m) => m.combo === pickCombo).map((m) => ({ value: m.quant, label: String(m.quant).toUpperCase() + mbOf(m) }))
      return Card({
        icon: '🧬',
        title: t('settings.clone.title'),
        badge: s ? (s.engineOk ? t('settings.clone.badge-ready') : t('settings.clone.badge-missing')) : t('settings.clone.badge-checking'),
        children: [
          Row({ label: t('settings.clone.row-clone-priority'), desc: t('settings.clone.row-clone-priority-desc'), children: Switch({ value: st.ttsCloneEnabled !== false, onChange: (v) => set('ttsCloneEnabled', v) }) }),
          Row({ label: t('settings.clone.row-engine-status'), desc: engDesc, children: MiniBtn({ text: t('settings.clone.btn-recheck'), onClick: () => { load(); loadEng() } }) }),
          // 安装/装载向导：常驻显示。
          // 缺什么装什么，全程本机下载（python.org / huggingface.co / GitHub release），断点续传可取消。
          eng
            ? Card({
                icon: '📦',
                title: t('settings.clone.card-install'),
                badge: running ? t('settings.clone.badge-downloading') : (eng && eng.pipOk ? t('settings.clone.badge-deps-ok') : t('settings.clone.badge-deps-pending')) + ' · ' + (eng && eng.localModels ? t('settings.clone.badge-model-loaded') : t('settings.clone.badge-model-pending')),
                children: [
                  Row({
                    label: t('settings.clone.row-python'),
                    desc: eng.embed && eng.pipOk ? t('settings.clone.python-ok') : t('settings.clone.python-missing'),
                    children: eng.embed && eng.pipOk ? null : MiniBtn({ text: eng.embed && !eng.pipOk ? t('settings.clone.btn-fix-deps') : t('settings.clone.btn-install-python'), disabled: running, onClick: () => startJob('python') }),
                  }),
                  Row({
                    label: t('settings.clone.note-loaded-tiers-fallback'),
                    desc: (needModel ? t('settings.clone.model-download-desc') + (drives.length ? drives.map((d) => t('settings.clone.model-disk-free', { root: d.root, n: (d.free / 1073741824).toFixed(0) })).join(' · ') : t('settings.clone.model-reading')) : t('settings.clone.model-local', { n: eng.localModels })) + t('settings.clone.model-tail'),
                    children: Sel({ value: pickCombo, options: variantOpts.length ? variantOpts : [{ value: pickCombo, label: pickCombo }], onChange: (v) => { const fq = (catalog.find((m) => m.combo === v) || {}).quant || 'q8_0'; setPick(v + '|' + fq) } }),
                  }),
                  Row({
                    label: t('settings.clone.row-quant'),
                    desc: t('settings.clone.quant-desc'),
                    children: Sel({ value: pickQuant, options: quantOpts.length ? quantOpts : [{ value: pickQuant, label: pickQuant }], onChange: (v) => setPick(pickCombo + '|' + v) }),
                  }),
                  Row({
                    label: t('settings.clone.row-download-dir'),
                    desc: t('settings.clone.download-dir-desc'),
                    children: [
                      MiniBtn({ text: t('settings.clone.btn-pick-dir'), disabled: running, onClick: async () => { if (!_pickDir) return; try { const p = await _pickDir(); if (p) setModelDir(p) } catch {} } }),
                      h('span', { title: modelDir.trim() || '', style: { maxWidth: 260, fontSize: 12, opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '6px 8px', border: '1px solid rgba(127,127,127,.25)', borderRadius: 6 } }, modelDir.trim() || t('settings.clone.dir-unset-default')),
                      MiniBtn({ text: t('settings.clone.btn-download'), disabled: running || !eng.embed || !eng.pipOk, onClick: () => { const [combo, quant] = pick.split('|'); const parent = modelDir.trim().replace(/[\\/]+$/, ''); const base = parent ? parent + '\\qwen3-tts-1.7b' : ''; if (base) set('ttsEngineDir', base); startJob('model', { combo, quant, dir: base }) } }),
                    ],
                  }),
                  Row({
                    label: t('settings.clone.row-gpu'),
                    desc: eng.cudaPack ? t('settings.clone.gpu-installed') : t('settings.clone.gpu-desc'),
                    children: [
                      MiniBtn({ text: eng.cudaPack ? t('settings.clone.btn-uninstall') : t('settings.clone.btn-download'), disabled: running, onClick: () => (eng.cudaPack ? uninstallGpu() : startJob('gpu')) }),
                      // 手动拷完 dll 后不用关页面重开，点一下立刻重认
                      MiniBtn({ text: t('settings.clone.btn-recheck-gpu'), disabled: running, onClick: () => { load(); loadEng() } }),
                    ],
                  }),
                  Row({
                    label: t('settings.clone.row-load-model'),
                    desc: t('settings.clone.load-model-desc'),
                    children: [
                      MiniBtn({ text: t('settings.clone.btn-pick-dir'), disabled: running, onClick: async () => { if (!_pickDir) return; try { const p = await _pickDir(); if (p) setLoadDir(p) } catch {} } }),
                      h('span', { title: loadDir.trim() || '', style: { maxWidth: 240, fontSize: 12, opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '6px 8px', border: '1px solid rgba(127,127,127,.25)', borderRadius: 6 } }, loadDir.trim() || t('settings.clone.dir-unset')),
                      MiniBtn({ text: t('settings.clone.btn-load-model'), disabled: running || !loadDir.trim(), onClick: loadModel }),
                    ],
                  }),
                  loadNote ? h('div', { style: { fontSize: 12, opacity: 0.8, padding: '2px 2px 4px', whiteSpace: 'pre-wrap' } }, loadNote) : null,
                  running
                    ? [
                        h('div', { key: 'p', style: { height: 8, borderRadius: 4, background: 'rgba(128,128,128,0.18)', overflow: 'hidden', margin: '6px 0' }, children: h('div', { style: { height: '100%', width: jobPct + '%', background: ACCENT, transition: 'width .4s' } }) }),
                        h('div', { key: 't', style: { fontSize: 12, opacity: 0.75 } }, (job.label || '') + ' · ' + (job.phase || '') + ' ' + jobPct + '%' + jobSpeed),
                        Row({ label: ' ', desc: (job.log && job.log.length ? job.log[job.log.length - 1] : '') || '…', children: MiniBtn({ text: t('mic.btn-cancel'), onClick: cancelJob }) }),
                      ]
                    : null,
                  job && job.doneAt && !job.error && !job.cancelled ? h('div', { key: 'ok', style: { fontSize: 12, color: '#2e7d32', padding: '4px 2px' } }, t('settings.clone.job-done', { label: job.label || t('settings.clone.job-label-fallback') })) : null,
                  job && job.cancelled ? h('div', { key: 'cx', style: { fontSize: 12, color: '#a07a1f', padding: '4px 2px' } }, t('settings.clone.job-cancelled', { label: job.label || t('settings.clone.job-label-fallback') })) : null,
                  job && job.error ? h('div', { key: 'er', style: { fontSize: 12, color: '#c62828', padding: '4px 2px', whiteSpace: 'pre-wrap' } }, t('settings.clone.job-failed', { error: job.error })) : null,
                ],
              })
            : null,
          Row({ label: t('settings.clone.row-variant'), desc: variants.length ? t('settings.clone.variant-desc-picked') : t('settings.clone.variant-desc-load-first'), children: variants.length ? Sel({ value: variant, options: (() => { const seen = new Set(); const out = []; for (const t of variants) { const vt = String(t.combo).split('-')[1] || ''; if (vt === 'voicedesign' && String(t.size).toLowerCase() === '0.6b') continue; const key = vt + '|' + String(t.size); if (seen.has(key)) continue; seen.add(key); out.push({ value: key, label: (VARIANT_DESC[vt] || vt) + ' · ' + String(t.size).toUpperCase() }) } return out })(), onChange: (v) => { setVariant(v); const [vt, sz] = v.split('|'); set('ttsVoiceVariant', vt); set('ttsVoiceModelSize', sz) } }) : null }),
          String(variant).split('|')[0] === 'base' ? Row({ label: t('settings.clone.row-pick-voice'), desc: voices.length ? t('settings.clone.pick-voice-desc-has') : t('settings.clone.pick-voice-desc-empty'), children: Sel({ value: st.ttsVoice || '', options: [{ value: '', label: voices.length ? t('settings.clone.voice-default-option', { name: (s && s.defaultVoice) || '无' }) : t('settings.clone.voice-none-option') }].concat(voices.map((v) => ({ value: v, label: v }))), onChange: (v) => set('ttsVoice', v) }) }) : null,
          String(variant).split('|')[0] === 'customvoice' ? Row({ label: t('settings.clone.row-speaker'), desc: speakers.length ? t('settings.clone.speaker-desc-has') : t('settings.clone.speaker-desc-empty'), children: [Sel({ value: st.ttsSpeaker || '', options: (() => { const opts = [{ value: '', label: speakers.length ? t('settings.clone.speaker-option-one') : t('settings.clone.speaker-option-read-first') }]; const seen = new Set(['']); const saved = String(st.ttsSpeaker || '').trim(); if (saved && !speakers.includes(saved)) { opts.push({ value: saved, label: t('settings.clone.speaker-option-saved', { name: saved }) }); seen.add(saved) } for (const v of speakers) { if (seen.has(v)) continue; seen.add(v); opts.push({ value: v, label: v }) } return opts })(), onChange: (v) => set('ttsSpeaker', v) }), MiniBtn({ text: t('settings.clone.btn-read-speakers'), disabled: !!busy, onClick: () => loadSpeakers((st.ttsVoiceModelSize || '').trim()) })] }) : null,
          String(variant).split('|')[0] === 'voicedesign' ? Row({ label: t('settings.clone.row-instruct'), desc: t('settings.clone.instruct-desc'), children: Area({ value: st.ttsInstruct || '', rows: 2, w: 430, placeholder: t('settings.clone.instruct-placeholder'), onChange: (v) => set('ttsInstruct', v) }) }) : null,
          spkNote ? h('div', { style: { fontSize: 12, opacity: 0.7, padding: '2px 2px 4px' } }, spkNote) : null,
          String(variant).split('|')[0] === 'base' ? Row({ label: t('settings.clone.row-ref-audio'), desc: t('settings.clone.ref-audio-desc'), children: [Txt({ value: form.refAudio, w: 300, onChange: (v) => setForm((f) => ({ ...f, refAudio: v })) }), MiniBtn({ text: t('settings.clone.btn-pick-audio'), disabled: !!busy, onClick: async () => { const p = await pickAudioFile(); if (p) { setForm((f) => ({ ...f, refAudio: p })); refTextAuto(p) } } })] }) : null,
          String(variant).split('|')[0] === 'base' ? Row({ label: t('settings.clone.row-ref-text'), desc: t('settings.clone.ref-text-desc'), children: MiniBtn({ text: busy === t('settings.clone.busy-recognize') ? busy : t('settings.clone.btn-auto-recognize'), disabled: !!busy || !form.refAudio, onClick: () => refTextAuto() }) }) : null,
          String(variant).split('|')[0] === 'base' ? Area({ value: form.refText, rows: 3, w: 430, placeholder: t('settings.clone.ref-text-placeholder'), onChange: (v) => setForm((f) => ({ ...f, refText: v })) }) : null,
          String(variant).split('|')[0] === 'base' ? Row({ label: t('settings.clone.row-new-name'), desc: t('settings.clone.new-name-desc'), children: Txt({ value: form.name, w: 140, onChange: (v) => setForm((f) => ({ ...f, name: v })) }) }) : null,
          Row({ label: t('settings.clone.row-preview'), desc: t('settings.clone.preview-desc') + (String(variant).split('|')[0] === 'voicedesign' ? t('settings.clone.preview-desc-design') : ''), children: MiniBtn({ text: busy === t('settings.clone.busy-preview') ? busy : t('settings.clone.btn-preview'), disabled: !!busy || !(s && s.engineOk), onClick: preview }) }),
          String(variant).split('|')[0] === 'voicedesign' ? Row({ label: t('settings.clone.row-design-keep'), desc: t('settings.clone.design-keep-desc'), children: [Txt({ value: designName, w: 140, placeholder: t('settings.clone.design-name-placeholder'), onChange: (v) => setDesignName(v) }), MiniBtn({ text: busy || t('settings.clone.btn-design-keep'), disabled: !!busy || !(s && s.engineOk) || !designName.trim(), onClick: designKeep })] }) : null,
          String(variant).split('|')[0] === 'voicedesign' ? Row({ label: t('settings.clone.row-design-export'), desc: t('settings.clone.design-export-desc'), children: [Txt({ value: designDir, w: 250, placeholder: t('settings.clone.design-dir-placeholder'), onChange: (v) => setDesignDir(v) }), MiniBtn({ text: t('settings.clone.btn-pick-dir'), disabled: !!busy, onClick: async () => { if (!_pickDir) return; try { const p = await _pickDir(); if (p) setDesignDir(p) } catch {} } }), MiniBtn({ text: busy || t('settings.clone.btn-design-export'), disabled: !!busy || !designWavRef.current, onClick: designExportRef })] }) : null,
          String(variant).split('|')[0] === 'customvoice' ? Row({ label: t('settings.clone.row-save-speaker'), desc: t('settings.clone.save-speaker-desc'), children: MiniBtn({ text: t('settings.clone.btn-save-speaker'), disabled: !!busy || !(s && s.engineOk), onClick: () => { setNote(t('settings.clone.note-speaker-saved')); load() } }) }) : null,
          String(variant).split('|')[0] === 'base' ? Row({
            label: t('settings.clone.row-save-clone'),
            desc: t('settings.clone.save-clone-desc'),
            children: [
              MiniBtn({ text: busy || t('settings.clone.btn-save'), disabled: !!busy || !(s && s.engineOk) || !form.name || !form.refAudio || !form.refText, onClick: saveClone }),
              MiniBtn({ text: t('settings.clone.btn-delete-current'), disabled: !!busy || !curVoice, title: t('settings.clone.btn-delete-current-title', { name: curVoice }), onClick: del }),
            ],
          }) : null,
          note ? h('div', { style: { fontSize: 12, opacity: 0.7, padding: '8px 2px 2px' } }, note) : null,
          Row({ label: t('settings.clone.row-data-dir'), desc: t('settings.clone.data-dir-desc') }),
          Row({ label: t('settings.clone.row-engine-src'), desc: t('settings.clone.engine-src-desc'), children: Txt({ value: st.ttsEngineSrc || '', w: 240, placeholder: t('settings.clone.engine-src-placeholder'), onChange: (v) => set('ttsEngineSrc', v) }) }),
        ],
      })
    }

    // 输入框槽位的麦克风（搬官方 VoiceInput 的思路）：设备可选 + 状态可见 + 录音时整行换成声纹。
    // 点麦克风 → 宿主把输入框替换成 [取消] [声纹波形/状态] [设备] [停止] 那一行（onActiveChange 驱动，Escape 也能取消）；
    // 停止 → 16k WAV → POST /transcribe?session=<当前会话> → 自动发进会话；失败在行里给原因 + 重试钮。
    const DEVICE_KEY = 'yache-pet:mic-device'
    const VIRTUAL_RE = /cable|virtual|vb-?audio|voicehub|multi-output|output|模拟|srt/i
    // 静音闸门（VAD）共用灵敏度阈值：
    const VAD_LEVEL = 0.012 // 输入框麦克风的「有声」门槛（RMS 高于算有声）
    // 唤醒耳门槛走设置项 wakeVadLevel（volatile，保存即生效）：唤醒要接轻声短词，默认比输入框灵敏一倍。
    const wakeVadLevel = () => Number(CFG.wakeVadLevel) || 0.004
    // 输入框麦克风（手动录音 / 唤醒交接）的三个时长阈值已挪进 STT语音转写设置面板（按秒填、面板可覆盖），见 Mic.start 里 vSilence/vNovoice/vMax。
    // 下面 VAD_SILENCE_MS/VAD_MAX_MS 仍是【唤醒耳常驻切段】的写死经验值——唤醒切段逻辑不进面板（改了会动唤醒判定），VAD_NOVOICE_MS 保留备查。
    const VAD_SILENCE_MS = 3000 // 唤醒耳：说过话后静音多久自动收段
    const VAD_NOVOICE_MS = 8000 // 历史默认（输入框已改面板可调，此处留作备查）
    const VAD_MAX_MS = 60000 // 唤醒耳：单次切段上限
    const WAKE_IDLE_MS = 30000 // 唤醒耳：这么久没听到人声 → 收耳重开（轨道保持小 + 设备热插拔自动重连）

    function Mic(props) {
      const sessionId = props.sessionId
      const cfg = useConfig()
      const [recording, setRecording] = useState(false)
      const [busy, setBusy] = useState(false)
      const [status, setStatus] = useState('')
      // 这次录音是不是唤醒耳交接过来的：true=唤醒触发（说完自动停，停止钮换成耳朵图标）；false=手动点麦。
      const [wakeMode, setWakeMode] = useState(false)
      const [devices, setDevices] = useState([])
      const [deviceId, setDeviceId] = useState(() => {
        try {
          return localStorage.getItem(DEVICE_KEY) || ''
        } catch {
          return ''
        }
      })
      const recordingRef = useRef(false)
      recordingRef.current = recording
      const deviceIdRef = useRef(deviceId)
      deviceIdRef.current = deviceId
      const recRef = useRef(null)
      const chunksRef = useRef([])
      const streamRef = useRef(null)
      const errTimer = useRef(0)
      // 静音闸门状态：VAD 轮询定时器 / 分析用 AudioContext / 是否说过话 / 最后一次有声时刻 / 开录时刻
      const vadTimerRef = useRef(0)
      const vadCtxRef = useRef(null)
      const voicedRef = useRef(false)
      const lastVoiceRef = useRef(0)
      const startedAtRef = useRef(0)
      // 连续对话：chatRef=本次录音是不是连续对话段；keepChatRef=这段转写成功、收尾后要重开麦克风继续听。
      const chatRef = useRef(false)
      const keepChatRef = useRef(false)
      // 连续模式连续空转写计数（环境噪音段切出来没词）：连吃两次就收麦回唤醒耳，别被风扇空调喂成开合死循环。
      const chatEmptyRef = useRef(0)
      // 唤醒段标记：这段是唤醒交接后开的麦录的（含续听自动重开），
      // 转写走 ?wake=1 交服务端剥词；续话段不带标记，走停止词探测路。
      const wakeSegRef = useRef(false)
      // 声纹波形：analyser 跟 VAD 那套共用（start 里一起建）；discardRef = 取消这次录音（不转写）。
      const analyserRef = useRef(null)
      const discardRef = useRef(false)
      // 她念读期间「用户盖过她」连续计时的起点（0=没在计）；每段开录清零。见 VAD 里的插话判定。
      const barSinceRef = useRef(0)

      // 她正在念读吗。200ms 轮询就够——波形由 amplitudeRef 每帧现取，
      // 这里只决定「要不要把输入框那一行摊开」，所以只在布尔变化时 setState，不产生多余重渲染。
      const [speaking, setSpeaking] = useState(false)
      // 200ms 定时器是长命闭包，吃 useConfig 的现值要挂个 ref（Pet 那个 cfgRef 不在本作用域）。
      const micCfgRef = useRef(cfg)
      micCfgRef.current = cfg
      useEffect(() => {
        const tick = async () => {
          // 独立小窗在念正文时本地没有她的音频，200ms 来取一次她报上来的振幅（
          // 正文回复、主动搭话、语音转写从此共用输入框这一条波、同一套「录音声纹样式」）。
          if (micCfgRef.current && micCfgRef.current.speakWave !== false) {
            try {
              const r = await fetch(PREFIX + '/speak-amp', { cache: 'no-store' })
              if (r.ok) {
                const d = await r.json()
                remoteWave.amp = Number(d.amp) || 0
                if (d.live) remoteWave.until = Date.now() + 1400
              }
            } catch {}
          }
          const on = speakWaveLive() || remoteWaveLive()
          setSpeaking((v) => (v === on ? v : on))
        }
        const t = setInterval(tick, 200)
        return () => clearInterval(t)
      }, [])

      // 波形帧用的瞬时振幅（RMS）：VAD 轮询是 100ms 一档，波形要 50ms 一帧，所以现取。
      const amplitude = () => {
        // 她念读时先吃她自己的振幅；
        // 克隆嗓吃解码包络、系统嗓吃按字数的伪波，都在 speakWaveAmp() 里。没有她的音频才回落麦克风 RMS。
        if (cfg && cfg.speakWave !== false) {
          const w = speakWaveAmp()
          if (w > 0) return w
          // 本地没音频（正文回复由独立小窗在念）就吃小窗递过来的振幅。
          if (remoteWaveLive()) return remoteWave.amp
        }
        const a = analyserRef.current
        if (!a) return 0
        try {
          a.an.getFloatTimeDomainData(a.data)
          let sum = 0
          for (let i = 0; i < a.data.length; i++) sum += a.data[i] * a.data[i]
          return Math.sqrt(sum / a.data.length)
        } catch {
          return 0
        }
      }
      const amplitudeRef = useRef(amplitude)
      amplitudeRef.current = amplitude

      const flash = (msg, ms) => {
        setStatus(msg)
        clearTimeout(errTimer.current)
        if (msg) errTimer.current = setTimeout(() => setStatus(''), ms || 4000)
      }
      const saveDevice = (id) => {
        setDeviceId(id)
        try {
          localStorage.setItem(DEVICE_KEY, id)
        } catch {}
      }
      const pickDevice = (list) => {
        const saved = deviceIdRef.current
        if (saved && list.some((d) => d.deviceId === saved)) return saved
        const real = list.find((d) => !VIRTUAL_RE.test(d.label || ''))
        return real ? real.deviceId : list.length ? list[0].deviceId : ''
      }
      const refreshDevices = async (unlocked) => {
        try {
          const all = await navigator.mediaDevices.enumerateDevices()
          const inputs = all.filter((d) => d.kind === 'audioinput')
          if (inputs.length && inputs.every((d) => d.label)) {
            setDevices(inputs)
            if (!deviceIdRef.current) {
              const auto = pickDevice(inputs)
              if (auto) saveDevice(auto)
            }
          } else if (!unlocked) {
            // 设备标签被隐私遮着：先用已存设备要一次授权（失败也无妨），再列一次。
            try {
              const s = await navigator.mediaDevices.getUserMedia({
                audio: deviceIdRef.current ? { deviceId: { exact: deviceIdRef.current } } : true,
              })
              s.getTracks().forEach((t) => t.stop())
            } catch {}
            await refreshDevices(true)
          }
        } catch {}
      }

      const onRecStop = async () => {
        setRecording(false)
        setWakeMode(false)
        clearInterval(vadTimerRef.current)
        try {
          vadCtxRef.current?.close()
        } catch {}
        vadCtxRef.current = null
        try {
          streamRef.current?.getTracks().forEach((t) => t.stop())
        } catch {}
        analyserRef.current = null
        if (discardRef.current) {
          discardRef.current = false
          chatRef.current = false
          keepChatRef.current = false
          chunksRef.current = []
          setStatus('')
          return
        }
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' })
        chunksRef.current = []
        // 连续对话段（chat）与单次段（once/手动点麦）分两条收尾；chatRef 用完即清，别让下一段继承。
        const chat = chatRef.current
        chatRef.current = false
        const wakeSeg = wakeSegRef.current
        wakeSegRef.current = false
        if (blob.size < 2000) {
          if (chat) return // 连续模式下这段压根没声音（多半是闲置到点关的静音段）：静默收麦回唤醒耳，不弹窗
          flash(t('mic.flash-no-audio'), 5000)
          return
        }
        setBusy(true)
        setStatus(t('mic.status-transcribing'))
        try {
          const ab = await blob.arrayBuffer()
          const ac = new AudioContext({ sampleRate: 16000 })
          const decoded = await ac.decodeAudioData(ab)
          normalizeGain(decoded)
          const wav = encodeWav(decoded)
          ac.close()
          // 单次段：转写即发（现行为不变）。chat 续话段先 ?raw=1 探测停止词；chat 唤醒段走 ?wake=1
          // 交服务端剥词（SenseVoice 常把唤醒词转成谐音（同音/近音的别字），客户端字面剥不干净——见 index.js matchWake）。
        const q =
          (sessionId ? '?session=' + encodeURIComponent(sessionId) : '') +
          (chat ? (sessionId ? '&' : '?') + (wakeSeg ? 'wake=1' : 'raw=1') : '')
          const r = await fetch(PREFIX + '/transcribe' + q, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: wav,
          })
          const d = await r.json().catch(() => ({}))
          if (!r.ok) {
            flash(t('mic.flash-transcribe-failed', { error: d.error || 'HTTP ' + r.status }), 6000)
            // 连续模式下一次转写失败不收麦：静默重开继续听（「没说停止词就一直监听一直对话」；
            // 小窗 runtime\desktop\pet.js 同款同改）
            if (chat) {
              chatEmptyRef.current = 0
              keepChatRef.current = true
            }
          } else if (chat && wakeSeg) {
            // 唤醒段服务端已处理（剥词发送 / 只喊词回应答提示）：客户端只管续听。
            // 发送失败只提示，**不收麦**
            if (d.followError) flash(t('mic.flash-follow-failed', { error: d.followError }), 6000)
            chatEmptyRef.current = 0
            keepChatRef.current = true
          } // 唤醒段：剥词发送与服务端应答都在 host 做，这里只续听
          else if (!d.text) {
            if (!chat) flash(t('mic.flash-empty'), 5000)
            else {
              // 空转写一律只续听不收麦：麦克风只在停止词（或闲置闸 chatIdleSec）时关。
              // 旧版连吃 3 段空就收麦，但续话耳开了回声消除＋降噪，等回答的空档里
              // 环境噪声常被切成空段——对话中途被误关。chatEmptyRef 仅作记录。
              chatEmptyRef.current += 1
              keepChatRef.current = true // 环境噪音切出空段：静默重开继续听
            }
          } // 连续模式空转写=没词，处理见上
          else if (chat && matchStopWord(d.text, CFG.stopWords)) {
            flash(t('mic.flash-chat-ended'), 2000)
            if (cfg.bubbleEnabled && petBubbleOnly) petBubbleOnly(t('bubble.wake-stop-end')) // 停止词：不发不续，麦克风就此关上 + 桌宠气泡应一声
          }
          else if (chat) {
            chatEmptyRef.current = 0
            // 她自己的回声或假名垃圾（STT 听轻声）：不发进会话，只续听
            if (sendGateEcho(d.text)) {
              keepChatRef.current = true
            } else {
              // 不是停止词 → 走 /follow 发进会话，然后自动重开麦克风继续听（你一句她一句）。
              let f = {}
              try {
                const fr = await fetch(PREFIX + '/follow' + (sessionId ? '?session=' + encodeURIComponent(sessionId) : ''), {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ text: d.text }),
                })
                f = await fr.json().catch(() => ({}))
              } catch (e) {
                f = { followError: String(e?.message || e) }
              }
              if (f.followError) flash(t('mic.flash-follow-failed', { error: f.followError }), 6000)
              else {
                keepChatRef.current = true
                flash(t('mic.flash-sent'), 1500)
              }
            }
          } else if (d.followError) flash(t('mic.flash-follow-failed', { error: d.followError }), 6000)
          else flash(t('mic.flash-sent'), 1500)
        } catch (e) {
          flash(t('mic.flash-error', { error: e?.message || e }), 6000)
        } finally {
          setBusy(false)
          // 连续对话续听：等 300ms 让上一段轨道彻底散架再开下一段（getUserMedia 紧接着重开会偶发拿不到设备）。
          // cont=true：这是「你一句我一句」的续话段，不是唤醒交接段——所以不打 wake 标记，
          // 这段于是走 ?raw=1：先探测停止词，不是停止词才经 /follow 发出（停止词那句不会当提问进会话）。
          if (keepChatRef.current) {
            keepChatRef.current = false
            setTimeout(() => void startRef.current(false, true), 300)
          }
        }
      }
      const start = async (wake, cont) => {
        if (recordingRef.current || busy) return
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
              echoCancellation: true, // 她念应答语/念读时，麦克风不再把自己的声音录回去
              noiseSuppression: true,
            },
          })
          streamRef.current = stream
          const mr = new MediaRecorder(stream)
          chunksRef.current = []
          discardRef.current = false
          mr.ondataavailable = (e) => {
            if (e.data.size) chunksRef.current.push(e.data)
          }
          mr.onstop = onRecStop
          mr.start()
          recRef.current = mr
          // —— 静音闸门（时长阈值现从设置读，面板按「秒」填、这里换算毫秒；读不到退回默认 3/8/60 秒）——
          //    说过话后安静 vSilence → 自动停并发送；一直没声音超 vNovoice、或录满 vMax → 也自动停。
          const sec = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n * 1000 : d * 1000 }
          const vSilence = sec(cfg?.vadSilenceSec, 3)
          const vNovoice = sec(cfg?.vadNovoiceSec, 8)
          // 长句切段上限**硬夹 120 秒**：官方转写端点写死 `content-length > maxAudioBytes` 直接 413
          // 「Invalid speech audio size」（maxAudioBytes 默认 4MB、maxDurationSeconds 默认 120 秒），
          // 16k 单声道 16bit WAV 是 32000 字节/秒 → 4MB ≈ 131 秒。设置里 vadMaxSec 填到 600 秒官方吃不下，
          // 整段白录。
          const vMax = Math.min(sec(cfg?.vadMaxSec, 60), 120000)
          // 连续对话：唤醒交接(wake=true)与续话重开(cont=true)都算连续；手动点麦两个都不传，永远单次。
          // 断句比单次快（vChatCut：用户设的 vadSilenceSec 否则 1.5s，一句停顿就切给停止词探测）；静音收麦只认下面 vChatIdle 一条闸。
          const chat = (!!wake || !!cont) && String(CFG.wakeMode || 'once') === 'chat'
          chatRef.current = chat
          // 唤醒段标记：只有真交接段（wake=true）打这个标记，服务端才对它做唤醒词剥离并直发；
          // 续话段（cont=true）不打 → 走 ?raw=1 先探测停止词（2026-12-01 修：以前续听也传 wake=true，
          // 停止词探测永远走不到，用户那句「结束对话」被当提问发了出去，麦克风反而不关）。
          wakeSegRef.current = !!wake
          keepChatRef.current = false
          chatEmptyRef.current = 0
          const vChatCut = cfg?.vadSilenceSec ? sec(cfg.vadSilenceSec, 1.5) : 1500
          // 填 0＝不计时：闲置闸整个关掉，只有说停止词或手动点停才收麦。
          const vChatIdle = Number(cfg?.chatIdleSec) === 0 ? Infinity : sec(cfg?.chatIdleSec, 30)
          try {
            const ac = new AudioContext()
            const an = ac.createAnalyser()
            an.fftSize = 1024
            ac.createMediaStreamSource(stream).connect(an)
            const data = new Float32Array(an.fftSize)
            analyserRef.current = { an, data }
            voicedRef.current = false
            barSinceRef.current = 0
            lastVoiceRef.current = Date.now()
            startedAtRef.current = Date.now()
            vadCtxRef.current = ac
            clearInterval(vadTimerRef.current)
            vadTimerRef.current = setInterval(() => {
              if (!recordingRef.current) return
              // 她正在念回答（念读闸开）：只冻结「断句/闲置/超时」的停机判定，录音照常——用户抢话打断她也能被录进去；
              // 念读结束闸门一关，静音/闲置计时从当下重新累积，不会把她的回声切进你的句子里。
              const gated = Date.now() < ttsGate.until
              an.getFloatTimeDomainData(data)
              let sum = 0
              for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
              const rms = Math.sqrt(sum / data.length)
              const now = Date.now()
              if (rms > VAD_LEVEL) {
                if (gated) {
                  // 她念读期间录进来的声音**默认不算用户说话**（ 定案 C：她的话绝不进转写，
                  // 否则「她念 → 被录 → 转写 → 又触发她念」就是死循环）。只有明显盖过她嗓门、且连续
                  // 300ms 以上，才判成用户在插话：当场打断她，这段从此走正常转写路。
                  // 地板取 VAD_LEVEL 的 2.2 倍：她的回声经 AEC 之后基本在 VAD 线以下；包络还没解码
                  // 出来的头几十毫秒 speakWaveAmp()=0，靠这个地板也不会把她自己的起音误判成插话。
                  const bar = Math.max(VAD_LEVEL * 2.2, speakWaveAmp() * 1.5 + 0.006)
                  if (rms > bar) {
                    if (!barSinceRef.current) barSinceRef.current = now
                    else if (now - barSinceRef.current >= 300) {
                      barSinceRef.current = 0
                      speakInterrupt()
                      voicedRef.current = true
                      lastVoiceRef.current = now
                    }
                  } else {
                    barSinceRef.current = 0
                  }
                } else {
                  voicedRef.current = true
                  lastVoiceRef.current = now
                }
              } else if (!gated && voicedRef.current && now - lastVoiceRef.current > (chat ? vChatCut : vSilence)) {
                try {
                  recRef.current?.stop()
                } catch {}
                return
              }
              if (gated) {
                // 她念读期间不算闲置：静音计时推到当下，念完才从零累积（否则我念得比「对话闲置超时」久，
                // 闸门一关就会被判成早就闲置而当场收麦——连续对话又得重喊唤醒，等于白修）。
                lastVoiceRef.current = now
                return
              }
              const elapsed = now - startedAtRef.current
              if (chat) {
                // 连续模式的静音闸只留一条：从这段开麦（或最后一次出声）起闲置够 vChatIdle 就作废收麦回唤醒耳。
                // 不再吃「没声自动停 vNovoice」——那是单次录音的防误点闸；2026-12-01 修：它套在续话段上，
                // 用户说完一句、安静等我回话十几秒就被判成「交接后没等到话」而收麦，「停止词才关」根本撑不住。
                // 录满 vMax 仍是长句切段：一个字没录到作废，录到了照发照续。
                if (now - lastVoiceRef.current > vChatIdle) {
                  discardRef.current = true
                  try {
                    recRef.current?.stop()
                  } catch {}
                } else if (elapsed > vMax) {
                  if (!voicedRef.current) discardRef.current = true // 一个字都没录到：空段别发也别续
                  try {
                    recRef.current?.stop()
                  } catch {}
                }
              } else if (elapsed > vMax || (!voicedRef.current && elapsed > vNovoice)) {
                // 跟连续段同一条规则：整段没听到用户的话就作废——她念读期间录进来的
                // 只有她自己的回声，绝不能当用户的话送进转写，否则「她念→被录→转写→又触发她念」是死循环。
                if (!voicedRef.current) discardRef.current = true
                try {
                  recRef.current?.stop()
                } catch {}
              }
            }, 100)
          } catch {}
          setStatus(t('mic.status-recording'))
          setWakeMode(chat) // 连续态看 chat（续话段 wake=false 也算连续），别把声纹态打回单次样式
          setRecording(true)
        } catch (e) {
          if (e && e.name === 'OverconstrainedError') {
            saveDevice('')
            void refreshDevices(true) // 重新自动挑一个真实麦克风
            flash(t('mic.flash-device-lost'), 5000)
          } else {
            flash(t('mic.flash-mic-open-failed', { error: e?.message || e }), 6000)
          }
        }
      }
      const onClick = () => {
        if (recordingRef.current) {
          // 连续对话中手动点停 = 用户要收尾：这段正常发送但不再自动重开麦克风。
          chatRef.current = false
          keepChatRef.current = false
          try {
            recRef.current?.stop()
          } catch {}
        } else {
          void start()
        }
      }
      // 取消：录音中 = 丢掉这轨不转写；反馈/转写态 = 只收起这一行。
      const cancel = () => {
        if (recordingRef.current) {
          // Escape/取消 = 这段作废；连续对话里也算用户中断，别自动重开。
          chatRef.current = false
          keepChatRef.current = false
          discardRef.current = true
          try {
            recRef.current?.stop()
          } catch {}
        } else {
          setStatus('')
        }
      }
      // 官方 VoiceInput 的 expanded：非 idle 就把整行摊开（onActiveChange 让宿主把输入框换成这一行）。
      // 她念读时也摊开显示波形；面板那个开关关掉就回到「只有录音时才摊开」。
      const waveOn = speaking && !!(cfg && cfg.speakWave !== false)
      const expanded = recording || busy || !!status || waveOn
      useLayoutEffect(() => {
        try {
          props.onActiveChange?.(expanded)
        } catch {}
        return () => {
          try {
            props.onActiveChange?.(false)
          } catch {}
        }
      }, [expanded])
      // Escape 取消录音/收起这一行（官方同款）。
      useEffect(() => {
        if (!expanded) return
        const onKey = (e) => {
          if (e.key === 'Escape') cancel()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [expanded])
      // 录音/转写期间广播占用信号：唤醒耳收到就收耳让位（见 Pet 的唤醒耳）。
      useEffect(() => {
        setMicBusy(recording || busy)
      }, [recording, busy])
      // 唤醒交接：唤醒耳命中只喊词后广播过来，延迟 250ms（等唤醒耳把麦克风轨彻底释放）再开录，
      // 输入框随即进声纹波形监听态；start 自带 recording/busy 去重，重复广播不会叠录。
      const startRef = useRef(start)
      startRef.current = start
      useEffect(() => {
        const onWake = () => {
          setTimeout(() => void startRef.current(true), 250)
        }
        wakeToListeners.add(onWake)
        return () => wakeToListeners.delete(onWake)
      }, [])
      useEffect(() => {
        refreshDevices(false)
        const onChange = () => refreshDevices(true)
        try {
          navigator.mediaDevices?.addEventListener?.('devicechange', onChange)
        } catch {}
        return () => {
          clearTimeout(errTimer.current)
          clearInterval(vadTimerRef.current)
          setMicBusy(false)
          try {
            vadCtxRef.current?.close()
          } catch {}
          analyserRef.current = null
          try {
            navigator.mediaDevices?.removeEventListener?.('devicechange', onChange)
          } catch {}
          try {
            streamRef.current?.getTracks().forEach((t) => t.stop())
          } catch {}
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      const micIcon = h(
        'svg',
        { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('rect', { x: 9, y: 2, width: 6, height: 12, rx: 3 }),
        h('path', { d: 'M5 10a7 7 0 0 0 14 0' }),
        h('line', { x1: 12, y1: 17, x2: 12, y2: 21 }),
        h('line', { x1: 8, y1: 21, x2: 16, y2: 21 }),
      )
      const stopIcon = h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor' }, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }))
      // 唤醒耳朵图标（lucide ear 同款描边）：唤醒触发的录音里取代停止■，表示「她在听、说完自动发」。
      const earIcon = h(
        'svg',
        { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0' }),
        h('path', { d: 'M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 0 4 0' }),
      )

      const onDeviceChange = (e) => {
        saveDevice(e.currentTarget.value)
        if (recordingRef.current) {
          // 录音中换设备：先停掉当前这轨（走一遍转写收尾），再点麦克风就是新设备。
          try {
            recRef.current?.stop()
          } catch {}
        }
      }
      const selStyle = {
        height: 24,
        maxWidth: 190,
        fontSize: 12,
        borderRadius: 6,
        border: '1px solid rgba(0,0,0,0.15)',
        background: 'rgba(255,255,255,0.9)',
        color: '#222',
      }
      // 圆形小钮（官方 captureRow 同款）：左取消 ×、右停止 ■ / 重试麦克风。
      const roundBtn = (title, onClick, child, color) =>
        h(
          'button',
          {
            type: 'button',
            title,
            onClick,
            onMouseDown: (e) => e.preventDefault(),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 32,
              height: 32,
              padding: 0,
              borderRadius: '50%',
              cursor: 'pointer',
              border: 'none',
              background: 'transparent',
              color: color || 'inherit',
              flexShrink: 0,
            },
          },
          child,
        )
      if (!cfg.micEnabled) return null
      // 空闲态：输入框里只留一颗麦克风。
      if (!expanded) {
        return h(
          'button',
          {
            type: 'button',
            title: t('mic.title-click'),
            onMouseDown: (e) => e.preventDefault(),
            onClick,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              padding: 0,
              borderRadius: 8,
              cursor: 'pointer',
              border: 'none',
              background: 'transparent',
              color: 'inherit',
            },
          },
          micIcon,
        )
      }
      // 展开态（官方同款）：宿主把输入框换成这一行 = [取消] [声纹波形 / 状态文字] [设备] [停止 / 重试]。
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            width: '100%',
            minWidth: 0,
            minHeight: 34,
            color: recording || waveOn ? '#fbbf24' : 'inherit',
          },
        },
        roundBtn(t('mic.btn-cancel'), cancel, h('span', { style: { fontSize: 14, lineHeight: 1 } }, '✕')),
        // 录音中、或她正在念读都显示波形。
        recording || waveOn
          ? h(SoundWave, { amplitudeRef, style: cfg && cfg.waveStyle ? cfg.waveStyle : 'official' })
          : h(
              'span',
              {
                style: {
                  flex: 1,
                  minWidth: 0,
                  fontSize: 12,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  color: busy ? '#888' : status.startsWith('已') ? '#1a9e5c' : '#c88a10',
                },
              },
              status,
            ),
        !busy && devices.length
          ? h(
              'select',
              { value: deviceId, onChange: onDeviceChange, title: t('mic.title-input-device'), style: selStyle },
              devices.map((d) => h('option', { key: d.deviceId, value: d.deviceId, style: { background: '#232733', color: '#e8eaed' } }, d.label || t('mic.device-fallback'))),
            )
          : null,
        recording
          ? wakeMode
            ? roundBtn(t('mic.title-ear-listening'), onClick, earIcon, '#1a9e5c')
            : roundBtn(t('mic.btn-stop-send'), onClick, stopIcon, '#fbbf24')
          : busy
            ? null
            : roundBtn(t('mic.btn-record-again'), () => void start(), micIcon),
      )
    }

    // —— 语音选项快捷面板（移植 Hermes portal-voice-options-menu）——
    // 麦克风旁一颗小钮，点开浮层：唤醒词 / 念读回复 两个开关 + 语音设置入口。
    // 与右键菜单「语音」、设置页同源同路（PUT /settings 单字段 + cfgSet + loadCfg），
    // 窗口内桌宠与独立小窗桌宠下一次 /config 轮询自动同步——不新增同步通道。
    function VoiceQuick() {
      const cfg = useConfig()
      const [open, setOpen] = useState(false)
      const toggle = (key) => {
        const next = CFG[key] === false
        cfgSet({ [key]: next })
        fetch(PREFIX + '/settings', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ [key]: next }),
        })
          .then(() => void loadCfg())
          .catch(() => {})
      }
      // on 由调用方算好传进来（默开键 !==false、默关键 ===true），dis=灰显不能点（静默执行打开时念读回复行用）
      const row = (label, key, on, hintOn, hintOff, dis) => {
        return h(
          'div',
          { style: { padding: '7px 12px', display: 'flex', flexDirection: 'column', gap: 2, opacity: dis ? 0.45 : 1, pointerEvents: dis ? 'none' : 'auto' } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 } },
            h('span', { style: { fontSize: 13 } }, label),
            Switch({ value: on, onChange: () => toggle(key), disabled: dis }),
          ),
          h('span', { style: { fontSize: 11, color: '#8a8f9c' } }, on ? hintOn : hintOff),
        )
      }
      const sliderIcon = h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' },
        h('line', { x1: 4, y1: 7, x2: 20, y2: 7 }),
        h('circle', { cx: 14, cy: 7, r: 2.4 }),
        h('line', { x1: 4, y1: 12, x2: 20, y2: 12 }),
        h('circle', { cx: 9, cy: 12, r: 2.4 }),
        h('line', { x1: 4, y1: 17, x2: 20, y2: 17 }),
        h('circle', { cx: 15, cy: 17, r: 2.4 }),
      )
      return h(
        'span',
        { style: { position: 'relative', display: 'inline-flex' } },
        h(
          'button',
          {
            type: 'button',
            title: t('settings.quick.title'),
            onMouseDown: (e) => e.preventDefault(),
            onClick: () => setOpen((v) => !v),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 28,
              height: 28,
              padding: 0,
              borderRadius: 8,
              cursor: 'pointer',
              border: 'none',
              background: 'transparent',
              color: open ? '#fbbf24' : 'inherit',
            },
          },
          sliderIcon,
        ),
        open ? h('span', { style: { position: 'fixed', inset: 0, zIndex: 9998 }, onClick: () => setOpen(false) }) : null,
        open
          ? h(
              'div',
              {
                style: {
                  position: 'absolute',
                  right: 0,
                  bottom: 34,
                  zIndex: 9999,
                  minWidth: 268,
                  background: '#1b1e27',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: 10,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                  padding: '4px 0',
                  color: '#e8eaed',
                },
                onClick: (e) => e.stopPropagation(),
              },
              row(t('menu.voice.wake'), 'wakeWordEnabled', cfg.wakeWordEnabled !== false, t('settings.quick.wake-hint-on', { wake: String(cfg.wakeWord || t('settings.about.alt')) }), t('settings.quick.wake-hint-off')),
              h('div', { style: { height: 1, background: 'rgba(255,255,255,0.1)', margin: '4px 12px' } }),
              row(t('menu.voice.silent'), 'silentMode', cfg.silentMode === true, t('settings.quick.silent-hint-on'), t('settings.quick.silent-hint-off')),
              h('div', { style: { height: 1, background: 'rgba(255,255,255,0.1)', margin: '4px 12px' } }),
              row(t('menu.voice.speak'), 'speakReplies', cfg.speakReplies !== false, t('settings.quick.speak-hint-on'), t('settings.quick.speak-hint-off'), !!cfg.silentMode),
              h('div', { style: { height: 1, background: 'rgba(255,255,255,0.1)', margin: '4px 12px' } }),
              // 回复念读语言（m03781 主人：快捷面板里也该有这个选项）：与设置页 L4375 同源同路
              // （PUT /settings 单字段 + cfgSet + loadCfg），静默执行打开时跟念读回复行一起灰。
              h(
                'div',
                { style: { padding: '7px 12px', display: 'flex', flexDirection: 'column', gap: 2, opacity: cfg.silentMode ? 0.45 : 1, pointerEvents: cfg.silentMode ? 'none' : 'auto' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 } },
                  h('span', { style: { fontSize: 13, whiteSpace: 'nowrap', flexShrink: 0 } }, t('settings.tts.row-reply-lang')),
                  Sel({
                    value: String(cfg.ttsReplyLang || 'auto'),
                    disabled: !!cfg.silentMode,
                    options: [
                      { value: 'auto', label: t('settings.tts.lang-auto') },
                      { value: 'zh', label: '中文' },
                      { value: 'en', label: 'English' },
                      { value: 'ja', label: '日本語' },
                      { value: 'es', label: 'Español' },
                      { value: 'fr', label: 'Français' },
                      { value: 'de', label: 'Deutsch' },
                      { value: 'ru', label: 'Русский' },
                      { value: 'pt', label: 'Português' },
                    ],
                    onChange: (v) => {
                      cfgSet({ ttsReplyLang: v })
                      fetch(PREFIX + '/settings', {
                        method: 'PUT',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ ttsReplyLang: v }),
                      })
                        .then(() => void loadCfg())
                        .catch(() => {})
                    },
                  }),
                ),
                h('span', { style: { fontSize: 11, color: '#8a8f9c' } }, t('settings.tts.row-reply-lang-desc')),
              ),
              h('div', { style: { height: 1, background: 'rgba(255,255,255,0.1)', margin: '4px 12px' } }),
              h(
                'div',
                {
                  style: { padding: '7px 12px', fontSize: 12, cursor: 'pointer', color: '#a5b4fc' },
                  onClick: () => {
                    setOpen(false)
                    openSettings()
                  },
                },
                t('settings.quick.open-settings'),
              ),
            )
          : null,
      )
    }

    // 门组件：订阅展开信号，摊开期间藏起自己、空闲恢复。单独成组件＝hooks 落在自己身上。
    function VoiceQuickGate() {
      const [active, setActive] = useState(slotActive)
      useEffect(() => {
        slotActiveListeners.add(setActive)
        return () => slotActiveListeners.delete(setActive)
      }, [])
      return active ? null : h(VoiceQuick)
    }

    // 挂载层一刀切：独立窗口模式与网页桌宠二选一——
    // 选了独立窗口，下面这一整只 PetInner 根本不挂载，所有 effect（事件轮询、念读、唤醒耳、
    // 待机动作调度、声纹、鼠标互动）一个都不跑；物理上不可能出声，不靠零散判断去拦。
    // 挂 PetInner 时小窗那边由插件的 desktopWindowEnabled effect 自动收窗（op=stop 同效）。
    function Pet() {
      const cfg = useConfig()
      if (cfg.desktopWindowEnabled) return null
      return h(PetInner)
    }
    function PetInner() {
      const canvasRef = useRef(null)
      const cfg = useConfig()
      const cfgRef = useRef(cfg)
      cfgRef.current = cfg
      const [scale, setScale] = useState(() => clamp(Number(CFG.petScale) || 0.4, 0.15, 1.5))
      const petW = Math.round(W * scale)
      const petH = Math.round(H * scale)
      const [bubble, setBubble] = useState('')
      // 活动标题（「正在运行命令…」）：host 的 tool/call 事件喂进来，正文或回合结束就清掉。
      const [activity, setActivity] = useState('')
      // 气泡框定高（设置里的「气泡高」）：文字超出自动贴底滚动，旧文字往上移出框自然消失，框不再长高。
      const bubbleRef = useRef(null)
      useEffect(() => {
        const el = bubbleRef.current
        if (el) el.scrollTop = el.scrollHeight
      }, [bubble, activity])
      const [visible, setVisible] = useState(true)
      const [muted, setMuted] = useState(false)
      const [menu, setMenu] = useState(null) // {x,y} | null
      const [menuSub, setMenuSub] = useState(null) // 菜单二级面板：null | 'size'（状态必须在 Pet，Menu 里不能用 hooks）
      const [pos, setPos] = useState(() => {
        const sp = startPos(CFG.windowPosition, Math.round(W * 0.4), Math.round(H * 0.4))
        return loadPos({ ...sp, w: Math.round(W * 0.4), h: Math.round(H * 0.4) }, CFG.windowPosition)
      })
      const mutedRef = useRef(false)
      mutedRef.current = muted
      const draggedRef = useRef(false)
      // 跟随设置里的「初始位置」：存档里没有四角标记、或四角跟设置不一致（= 主人又改了四角）就按新四角重摆；
      // 同一个四角下拖过的位置照旧记住（拖完 savePos 会带上当时的四角）。独立小窗同一套判断。
      useEffect(() => {
        let s = null
        try {
          s = JSON.parse(localStorage.getItem(POS_KEY) || '')
        } catch {}
        const sp = startPos(cfg.windowPosition, petW, petH)
        if (!s || !Number.isFinite(s.left) || s.wp !== cfg.windowPosition) {
          draggedRef.current = false
          setPos(sp)
        }
      }, [cfg.windowPosition, petW, petH])
      // 大小唯一真值＝全局配置 petScale：设置页滑块与右键菜单「大小」都写它，这里恒跟随。
      useEffect(() => {
        setScale(clamp(Number(cfg.petScale) || 0.4, 0.15, 1.5))
      }, [cfg.petScale])

      // —— 帧序列渲染器——
      // clip.label = 当前在播的动作，clip.until = 到点自动回落 idle（until=0 表示一直循环）。
      // 动作帧按需懒加载并缓存：一次只取这轮要播的那段（长度按 actions.json 的 durationsSec 算），
      // 不把整段 241 帧全塞内存；idle 常驻满序列，呼吸照样无缝。
      const clipRef = useRef({ label: 'idle', until: 0 })
      const frameCache = useRef(new Map()) // label -> Image[]
      const metaRef = useRef({}) // GET /actions 回来的 durationsSec / thoughtLines / categories…
      const playRef = useRef(null) // 调度器调这个发动作，渲染器挂载后填上
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas) return
        const g = canvas.getContext('2d')
        const fps = 12
        const TALK_FPS = 7 // 念读口型慢放档：口型帧比语速快，talking 档按此慢放
        let raf = 0
        let stopped = false
        const clip = clipRef.current
        clip.label = 'idle'
        clip.until = 0
        let idx = 0
        let last = 0

        const load = async (label, loop) => {
          const hit = frameCache.current.get(label)
          if (hit && hit.length) return hit
          const r = await fetch(PREFIX + '/frames/' + label)
          if (!r.ok) return null
          const d = await r.json()
          const all = (d.frames || []).filter((f) => typeof f === 'string')
          if (!all.length) return null
          let picks = all
          // loop=1 用于「被拎着」这种不知何时结束的动效：整段循环，不按 durationsSec 截。
          if (label !== 'idle' && !loop) {
            // 只取这轮要播的帧数，且在原片全长上均匀取样——播完的是整个动作，不是掐头的一截。
            const secs = Number(metaRef.current.durationsSec && metaRef.current.durationsSec[label]) || 4
            const want = Math.min(all.length, Math.max(6, Math.round(secs * fps)))
            if (want < all.length) {
              picks = []
              for (let i = 0; i < want; i++) picks.push(all[Math.round((i * (all.length - 1)) / Math.max(1, want - 1))])
            }
          }
          const imgs = picks.map((f) => {
            const im = new Image()
            im.src = PREFIX + '/frames/' + label + '/' + f
            return im
          })
          frameCache.current.set(label, imgs)
          return imgs
        }

        // 发动作：帧到位才切，切不过去就不切（宁可继续呼吸，也不播一半断片）。
        //  要「起手那一瞬就念」——所以念读由调度器等 play 返回真之后再点，动作和话同时起。
        const play = async (label, loop) => {
          if (!label || label === 'idle') return false
          const imgs = await load(label, loop).catch(() => null)
          if (stopped || !imgs || !imgs.length) return false
          idx = 0
          clip.label = label
          // loop：clip.until=0 表示一直循环（如被拎着），停它靠调用方显式切回别的动作。
          if (loop) {
            clip.until = 0
          } else {
            const secs = Number(metaRef.current.durationsSec && metaRef.current.durationsSec[label]) || 4
            clip.until = Date.now() + Math.round(secs * 1000)
          }
          return true
        }
        playRef.current = play

        const tick = (t) => {
          if (stopped) return
          if (clip.label !== 'idle' && clip.until && Date.now() > clip.until) {
            clip.label = 'idle'
            clip.until = 0
            idx = 0
          }
          const imgs = frameCache.current.get(clip.label)
          const stepMs = clip.label === 'talking' ? 1000 / TALK_FPS : 1000 / fps
          if (imgs && imgs.length && t - last > stepMs) {
            last = t
            const im = imgs[idx % imgs.length]
            if (im && im.complete && im.naturalWidth) {
              g.clearRect(0, 0, W, H)
              g.drawImage(im, 0, 0, W, H)
            }
            idx++
          }
          raf = requestAnimationFrame(tick)
        }
        void load('idle')
        raf = requestAnimationFrame(tick)
        return () => {
          stopped = true
          playRef.current = null
          cancelAnimationFrame(raf)
        }
      }, [])

      // —— 念读口型：她出声念回复/搭话时把动作切到 talking 循环口型，念完自动回 idle ——
      // 与 /state 轮询互不抢：念读期 status 稳定不变→轮询不动 clip；这里只在「正在出声」时接管，
      // 出声一停就把 talking 交还 idle，让 /state 的状态档继续管。判据用 speakWave.voiceOn——音频真正开始响
      // （克隆嗓 audio 'playing'／系统嗓 utterance onstart）才置真，对齐真出声、不在合成真空期空张嘴。
      useEffect(() => {
        let dead = false
        const id = setInterval(() => {
          if (dead) return
          const speaking = speakWave.voiceOn || remoteWaveLive()
          const clip = clipRef.current
          const play = playRef.current
          if (speaking) {
            if (clip.label !== 'talking' && play) void play('talking', true)
          } else if (clip.label === 'talking') {
            clip.label = 'idle'
            clip.until = 0
          }
        }, 150)
        return () => { dead = true; clearInterval(id) }
      }, [])

      // —— 打字机 + 占位念（受静音约束）——
      // 打字跟着念读走：speechSynthesis 的 boundary 事件（charIndex=念到哪个字）驱动出字；
      // 个别系统嗓不发 boundary → 起念 800ms 还没动静就退定速爬字（reveal 单调递增，两者叠加也不打架）。
      // 熄灭：念完（onend/onerror）1.2s 后气泡自动消失；没念（静音/开关关）打字打完 8s 后消失。
      const typeTimer = useRef(0)
      const hideTimer = useRef(0)
      const typeRafRef = useRef(0)
      // 唤醒耳的全部运行状态（模块级信号 micBusy 之外，念读闸门 gate 也挂在这，speak 和唤醒耳 effect 共用）。
      const wakeRef = useRef({
        armed: false,
        arming: false,
        stream: null,
        mr: null,
        timer: 0,
        actx: null,
        sending: false,
        gate: false,
        micBusy: false,
        cooldownUntil: 0,
        retryAt: 0,
        discard: false,
        voiced: false,
        lastVoice: 0,
        startedAt: 0,
        chunks: [],
      })
      // —— 念读——
      // 克隆路：POST /tts/speak → host 拉 Qwen3-TTS 引擎合成 → WAV → Audio 播。
      // 克隆没有 boundary 事件 → 打字走 typewrite 里的 800ms 定速爬字兜底，熄灭由音频 onended 管。
      // 念读闸门（wake_gate）照旧：她说话期间唤醒耳收耳，防自唤醒；克隆路合成+播放可能很久，保险丝放宽。
      const audioRef = useRef(null)
      const openGate = (text, perChar, capMs) => {
        wakeRef.current.gate = true
        const ttl = Math.min(capMs, 20000 + String(text || '').length * perChar)
        ttsGate.until = Date.now() + ttl // 连续对话的麦也在这段收耳（模块级闸，见顶部 ttsGate）
        setTimeout(() => {
          if (wakeRef.current.gate) wakeRef.current.gate = false
        }, ttl)
      }
      const closeGate = () => {
        wakeRef.current.gate = false
        ttsGate.until = 0
        // 冷却清零：她每轮念完这一刻起，带唤醒词的接话立刻能触发——
        // 原 8 秒冷却是从触发时刻算的，正好把「她答完你紧接着再喊」吞掉。
        wakeRef.current.cooldownUntil = 0
      }
      const speakSys = (text, onEnd) => {
        let ended = false // 用户插话时我主动 done()，引擎随后又回调 onend/onerror → 只收尾一次
        try {
          if (!window.speechSynthesis) return null
          const u = new SpeechSynthesisUtterance(text)
          u.lang = 'zh-CN'
          // 系统嗓这条路也吃同一个语速设置（utterance 自带 rate，0.1~2）
          u.rate = Math.min(2, Math.max(0.1, Number(cfgRef.current.ttsSpeed) || 1))
          const done = (...a) => {
            if (ended) return
            ended = true
            speakWave.voiceOn = false
            setSpeakBusy(false)
            closeGate()
            if (onEnd) onEnd(...a)
          }
          openGate(text, 300, 90000)
          setSpeakBusy(true)
          // 系统嗓子没有 PCM 可解码，按字数估一段时长走伪波。
          speakWave.el = null
          speakWave.env = null
          speakWave.pseudoStart = Date.now()
          speakWave.pseudoSpan = Math.max(1200, (String(text || '').length * 220) / (u.rate || 1))
          speakWave.pseudoUntil = speakWave.pseudoStart + speakWave.pseudoSpan
          // 用户在她念时插话（Mic 的 VAD 判定通过）就调这个当场停她；u.onend 随即收尾。
          speakInterrupt = () => {
            try {
              window.speechSynthesis?.cancel()
            } catch {}
            clearSpeakWave()
            done()
          }
          u.onstart = () => { speakWave.voiceOn = true }
          u.onend = done
          u.onerror = done
          window.speechSynthesis.speak(u)
          return u
        } catch {
          setSpeakBusy(false) // 系统嗓也没起来：坑交出去，别把搭话和待机动作锁死
          return null
        }
      }
      const speak = (text, onEnd, onAudio, channel) => {
        // 通道分开管：主动搭话吃「念主动搭话」，回话吃「念回复正文」；
        // 念读起不来时 typewrite 会退成定速打字，所以只关念读仍会在气泡里把话打完。
        const sayOn = !cfgRef.current.silentMode && (channel === 'proactive' ? cfgRef.current.speakProactive : cfgRef.current.speakReplies)
        if (mutedRef.current || !sayOn || !cfgRef.current.ttsEnabled) return null
        const t = stripMarkdown(stripEmoji(text))
        if (!t) return null
        rememberSpoken(t) // 记进回声账本：发送路闸门靠它认「她自己的话被录回去」
        // 主动搭话也走克隆嗓：我试过让她搭话用浏览器系统嗓，省是省了，
        // 但桌宠整个味道就没了——音色是她的脸，绝不能换。所以搭话照走 GPU 克隆，
        // 代价用 release=1 兜：她那句一念完当场退显存，不占着我的 Q8 常驻撞 OOM。
        if (cfgRef.current.ttsCloneEnabled) {
          openGate(t, 800, 300000)
          // 占坑要趁早：一决定开口就占，别等音频到手才占——
          // 克隆合成首枪最长 60 秒，这段真空期里待机动作和主动搭话曾会插进来，两条语音轨叠一起。
          setSpeakBusy(true)
          let dead = false
          // 非对称超时：首枪 60s——重载模型撞 strata 抢显存
          // 是偶发卡死的根因，首枪宽限等它装完；60s 没出声重试一次（30s），再失败才回落系统嗓子。总上限不变。
          const CLONE_FIRST_MS = 60000
          const CLONE_RETRY_MS = 30000
          const playBlob = (b) => {
            if (dead || mutedRef.current) {
              // 这枪作废了也得落闸：坑是开口前就占下的，不清会把搭话和待机动作一直锁着。
              setSpeakBusy(false)
              closeGate()
              return
            }
            const a = new Audio(URL.createObjectURL(b))
            audioRef.current = a
            // 口型对齐真出声：音频真正开始播的那一刻才置 voiceOn，别在 TTS 合成真空期就先张嘴。
            a.addEventListener('playing', () => { speakWave.voiceOn = true }, { once: true })
            // 念读声纹：这段音频解码成包络后喂给输入框那条共用的波。
            // 解码在后台做，晚几十毫秒到没关系（她的起音本来就淡入，不会因此少一段）。
            speakWave.el = a
            speakWave.env = null
            speakWave.pseudoUntil = 0
            void buildSpeakEnv(b)
            // 用户在她念时插话（Mic 的 VAD 判定通过）就调这个当场停她：停播 + 落闸 + 让气泡把剩下的字补完。
            speakInterrupt = () => {
              if (dead) return
              dead = true
              clearSpeakWave()
              try {
                a.pause()
              } catch {}
              setSpeakBusy(false) // 用户插话把她掐了：坑当场交出来，别把搭话和待机动作一起锁死
              closeGate()
              if (onEnd) onEnd()
            }
            // 念读语速：引擎 binding 没有 rate/speed 参数（只有 language/temperature/
            // do_sample/top_p/max_new_tokens/repetition_penalty），所以变速只能在做完的 WAV 播放侧做。
            // preservesPitch 保音调不变，只改快慢；打字机同步取的是 currentTime/duration 比例，变速后照样对得上。
            const sp = Math.min(1.5, Math.max(0.6, Number(cfgRef.current.ttsSpeed) || 1))
            if (sp !== 1) {
              a.playbackRate = sp
              a.preservesPitch = true
              a.webkitPreservesPitch = true // 老 webkit 前缀，认一个算一个
            }
            if (onAudio) onAudio(a) // 把音频交给打字机：字跟着播放进度走
            setSpeakBusy(true)
            a.onended = () => {
              clearSpeakWave() // 念完了，波形交还给麦克风
              setSpeakBusy(false)
              closeGate()
              if (onEnd) onEnd()
            }
            // 播不出来（编码/权限怪）就当引擎没起来，回落系统嗓子，闸门不断。
            a.onerror = () => {
              clearSpeakWave()
              setSpeakBusy(false)
              closeGate()
              speakSys(t, onEnd)
            }
            a.play().catch(() => {
              clearSpeakWave()
              setSpeakBusy(false)
              closeGate()
              speakSys(t, onEnd)
            })
          }
          const fallback = () => {
            if (dead) return
            clearSpeakWave()
            closeGate()
            // 克隆废了转系统嗓：speakSys 成功会自己占坑；它也没起来（浏览器不支持/抛异常返回 null）
            // 就把坑交出去，否则 speakBusy 永远真，搭话和待机动作全被锁死。
            if (!speakSys(t, onEnd)) setSpeakBusy(false)
          }
          const attempt = (retry) => {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), retry ? CLONE_FIRST_MS : CLONE_RETRY_MS)
            fetch(PREFIX + '/tts/speak', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              // 主动搭话那一次带 release=1：她念完当场退显存，不等 300 秒常驻。
              body: JSON.stringify({ text: t, release: channel === 'proactive' ? 1 : 0 }),
              signal: ctrl.signal,
            })
              .then((r) => {
                if (!r.ok) throw new Error('tts ' + r.status)
                return r.blob()
              })
              .then((b) => {
                clearTimeout(timer)
                playBlob(b)
              })
              .catch(() => {
                clearTimeout(timer)
                if (dead) return
                if (retry) attempt(false) // 卡了/超时：重试一次克隆，第二句常能成
                else fallback()
              })
          }
          attempt(true)
          return { clone: true } // 真值：typewrite 走「有念读」分支（爬字兜底 + onEnd 管熄灭）
        }
        return speakSys(t, onEnd)
      }
      // 气泡文本和念读文本允许分开：
      // spoken 省略 = 照气泡文本念（都用官方原文那档 + 唤醒应答）；spoken = 念这段（气泡打 text、出字逐字跟 spoken 的音）。
      const hideBubble = (ms) => {
        clearTimeout(hideTimer.current)
        hideTimer.current = setTimeout(() => setBubble(''), ms)
      }
      // 只做打字机、不出声。
      // actHoldUntil 期间上面那条 ⏳ 活动文案让位，别把台词盖掉。
      let actHoldUntil = 0
      let actLineAt = 0 // 上次给状态档配台词的时间：档位不变也要隔 12 秒换一句
      let actLineMemo = ''
      const actHold = () => Date.now() < actHoldUntil
      // 状态档（thinking/working/success/error）配套台词：actions.json 的 thoughtLines 里随机一句，不重复上一句
      // （台词按行号取字典键 actions.thought.<label>.<n>，与 pickLine/speakFor 同一条路）。
      const pickActLine = (label) => {
        const arr = (((metaRef.current || {}).thoughtLines || {})[label] || [])
          .map((s, i) => ({ s, i }))
          .filter((o) => typeof o.s === 'string' && o.s.trim())
          .map((o) => t('actions.thought.' + label + '.' + (o.i + 1)))
        if (!arr.length) return ''
        const fresh = arr.filter((s) => s !== actLineMemo)
        actLineMemo = (fresh.length ? fresh : arr)[Math.floor(Math.random() * (fresh.length || arr.length))]
        return actLineMemo
      }
      const bubbleOnly = (text) => {
        clearInterval(typeTimer.current)
        clearTimeout(hideTimer.current)
        const t = String(text || '')
        let n = 0
        actHoldUntil = Date.now() + t.length * 45 + 6500
        setBubble('')
        typeTimer.current = setInterval(() => {
          if (n < t.length) {
            n++
            setBubble(t.slice(0, n))
          } else {
            clearInterval(typeTimer.current)
            hideBubble(6000)
          }
        }, 45)
      }
      petBubbleOnly = bubbleOnly // 挂气泡把手给 Mic 的停止词用（见模块级 petBubbleOnly）
      const typewrite = (text, spoken, channel) => {
        clearInterval(typeTimer.current)
        clearTimeout(hideTimer.current)
        cancelAnimationFrame(typeRafRef.current)
        const scheduleHide = hideBubble // 念完才熄，全程只此一个熄灭闸
        let shown = 0
        const reveal = (n) => {
          const k = Math.min(n, text.length)
          if (k > shown) {
            shown = k
            setBubble(text.slice(0, k))
          }
        }
        const crawl = (onDone) => {
          typeTimer.current = setInterval(() => {
            reveal(shown + 1)
            if (shown >= text.length) {
              clearInterval(typeTimer.current)
              if (onDone) onDone()
            }
          }, 45)
        }
        //  钦定：气泡上的字必须跟着念读进度一个一个冒，绝不整段刷。
        // 念读文本和气泡文本允许分开，但**出字只有一条路**：
        // 气泡永远打 text，进度永远跟嘴里正在念的字的播放进度绑定——念多快、字就多快，逐字同步。
        // 念读起不来（静音 / 系统嗓不支持 / 没音频）才退成 45ms 定速打字，念不了也得把话说完。
        const u = speak(
          String(spoken || text),
          () => {
            // 念读结束：补齐剩余字，1.2s 后气泡自动熄灭。
            clearInterval(typeTimer.current)
            cancelAnimationFrame(typeRafRef.current)
            reveal(text.length)
            scheduleHide(1200)
          },
          (a) => {
            // 克隆嗓：字跟着音频播放进度逐字出。用 requestAnimationFrame 每帧读播放进度，
            // 比 timeupdate（约 250ms 才一跳、会一次跳好几个字）细得多，做到「念一个字出一个字」的同步。
            const tick = () => {
              if (a.ended) {
                reveal(text.length)
                return
              }
              if (a.duration && isFinite(a.duration)) reveal(Math.round((a.currentTime / a.duration) * text.length))
              typeRafRef.current = requestAnimationFrame(tick)
            }
            const start = () => {
              cancelAnimationFrame(typeRafRef.current)
              typeRafRef.current = requestAnimationFrame(tick)
            }
            a.addEventListener('loadedmetadata', start)
            if (a.readyState >= 1) start()
            a.addEventListener('ended', () => {
              cancelAnimationFrame(typeRafRef.current)
              reveal(text.length)
            })
          },
          channel, // 通道透传给 speak：主动搭话念读吃「念主动搭话」，回话吃「念回复正文」
        )
        if (!cfgRef.current.bubbleEnabled) {
          setBubble('')
          return
        }
        if (!cfgRef.current.bubbleTyping) {
          setBubble(text)
          shown = text.length
          if (!u) scheduleHide(8000)
          return
        }
        setBubble('')
        if (u && u.clone) {
          // 克隆嗓：出字由 onAudio 的 timeupdate 驱动；合成期间留空，音频一响就跟着走，不预先爬。
        } else if (u) {
          // 系统嗓：boundary 给「念到第几字」，但多数中文嗓按词/句发、很稀疏，直接 reveal 会一坨一坨跳、
          // 不是「一个字一个字」。改成 boundary 只更新目标位置，rAF 每帧最多吐一个字平滑爬过去；
          // 整句迟迟没 boundary（这嗓压根不发）就按估算语速兜底，绝不空等。
          let target = 0
          let sawBoundary = false
          u.onboundary = (e) => {
            target = Math.max(target, (e.charIndex || 0) + (e.charLength || 1))
            sawBoundary = true
          }
          const t0 = Date.now()
          const estMs = Math.max(1500, text.length * 200) // 估算整句时长（中文约 200ms/字），无 boundary 时按比例兜底
          const step = () => {
            if (shown >= text.length) return
            const want = sawBoundary ? target : Math.round(((Date.now() - t0) / estMs) * text.length)
            if (shown < want) reveal(shown + 1)
            typeRafRef.current = requestAnimationFrame(step)
          }
          typeRafRef.current = requestAnimationFrame(step)
        } else {
          // 没念读就没有进度可跟，只能定速爬完；这种场景没人念完来收尾，所以打满后 8 秒熄掉。
          crawl(() => scheduleHide(8000))
        }
      }

      // —— 待机动作调度器——
      // 一条路：只有这个定时器会发动作，host 不参与判断（host 只管把 actions.json 吐出来）。
      // 档位来自设置里的「待机活跃度」（calm→quiet / normal / lively），频率区间读 actions.json 的 intervalsMs。
      // 派发动作前必过的闸门：总开关、正在干活、麦克风开着、她正在念读、鼠标在拎她——
      // 这几种场合一律不动，免得打断用户或者跟语音撞轨。
      const actRef = useRef('')
      actRef.current = activity
      const visibleRef = useRef(true)
      visibleRef.current = visible
      const menuOpenRef = useRef(false)
      menuOpenRef.current = !!menu
      useEffect(() => {
        let dead = false
        let timer = 0
        let meta = null
        const recent = [] // noRepeatWindow 用：最近派过的动作，不连着重复
        const recentLines = [] // 同一动作的几条词也不连着重播
        const LEVEL = { calm: 'quiet', normal: 'normal', lively: 'lively' }

        const pick = (m) => {
          const cats = (m.categories || []).filter((c) => Array.isArray(c.clips) && c.clips.length)
          if (!cats.length) return ''
          const banned = recent.slice(-Math.max(0, Number(m.noRepeatWindow) || 0))
          let total = 0
          for (const c of cats) total += Math.max(0, Number(c.weight) || 0)
          if (total <= 0) return ''
          let r = Math.random() * total
          let cat = cats[cats.length - 1]
          for (const c of cats) {
            r -= Math.max(0, Number(c.weight) || 0)
            if (r <= 0) {
              cat = c
              break
            }
          }
          const pool = cat.clips.filter((cl) => !banned.includes(cl))
          const list = pool.length ? pool : cat.clips
          return list[Math.floor(Math.random() * list.length)] || ''
        }

        const pickLine = (m, label) => {
          const arr = ((m.thoughtLines && m.thoughtLines[label]) || [])
            .map((s, i) => ({ s, i }))
            .filter((o) => typeof o.s === 'string' && o.s.trim())
            .map((o) => t('actions.thought.' + label + '.' + (o.i + 1)))
          if (!arr.length) return ''
          const fresh = arr.filter((s) => !recentLines.includes(s))
          const line = (fresh.length ? fresh : arr)[Math.floor(Math.random() * (fresh.length || arr.length))]
          recentLines.push(line)
          if (recentLines.length > 12) recentLines.shift()
          return line
        }

        const fire = async () => {
          timer = setTimeout(fire, 20000) // 先重排再干活：任何一条路 return 都不会把定时器弄断
          if (dead || !meta) return
          const cfg = cfgRef.current
          if (!cfg.behaviorEngineEnabled) return
          if (String(cfg.activityLevel || 'normal') === 'off') return // 选了「关闭」就一动不动，只留呼吸帧
          if (!visibleRef.current || menuOpenRef.current || micBusy || isSpeakBusy() || flyRef.current) return
          if (actRef.current) return // 正在替用户干活：安静等着，别自己动弹
          const playing = clipRef.current.label !== 'idle'
          if (playing) return
          const label = pick(meta)
          if (!label) return
          const line = cfg.idleSpeakLines && !inQuietHours(cfg.quietHours) ? pickLine(meta, label) : ''
          if (!playRef.current) return // 渲染器还没挂上（切标签页/重挂那一瞬）：这轮直接弃，别报错
          const ok = await playRef.current(label)
          if (dead || !ok) return
          recent.push(label)
          if (recent.length > 6) recent.shift()
          // 动作一起手就念：气泡和念读走现成的 proactive 通道（念读吃「念主动搭话」，气泡吃「显示气泡」）。
          // 关掉「说出想法」就只剩动作，不出声也不打字，免得待机刷屏。
          if (line) typewrite(line, line, 'proactive')
          const band = (meta.intervalsMs && meta.intervalsMs[LEVEL[cfg.activityLevel] || 'normal']) || meta.intervalsMs?.normal || [25000, 45000]
          const lo = Math.max(5000, Number(band[0]) || 25000)
          const hi = Math.max(lo, Number(band[1]) || 45000)
          clearTimeout(timer)
          timer = setTimeout(fire, lo + Math.random() * (hi - lo))
        }

        ;(async () => {
          try {
            const r = await fetch(PREFIX + '/actions', { cache: 'no-store' })
            if (!r.ok) return
            meta = await r.json()
          } catch {
            return // 拿不到清单就不动弹：呼吸照常，别去猜动作表
          }
          if (dead || !meta) return
          metaRef.current = meta
          timer = setTimeout(fire, 8000 + Math.random() * 12000) // 开局缓一会儿，别一刷新就抢着表演
        })()
        return () => {
          dead = true
          clearTimeout(timer)
        }
      }, [])

      // —— 轮询 host 事件 ——
      // 活动标题走 **live 状态同步**（/state 的 activity 字段，host 在 tool/call 设、turn/end 清）：
      // 每次 poll 直接覆盖，组件怎么重挂、什么时机挂都不影响——事件流方案会因重挂时机把标题吞掉。
      // reply 弹「本组件挂载之后」**或**「最近 30 秒内」产生的（按事件时间戳过滤，不看首拉批次）：
      // 旧版只认 mountedAt 之后的，用户发消息后组件恰好重挂时，push 在重挂之前的回复会被误吞（01:14 那次事故）。
      // 30 秒窗口兜底；模块级 lastSeenSeq 跨重挂去重，同一条 reply 不会被重挂重打，host 重启清空环也不会误回放旧账。
      const mountedAt = Date.now()
      // 上一次收到的工作状态（跨重挂不必保留：重挂后第一跳会照当前档重切一次，反而更准）。
      const lastStatusRef = useRef('')
      useEffect(() => {
        let since = 0
        let dead = false
        const poll = async () => {
          try {
            //  定的互斥规矩靠这个捎带记账：那边麦克风正开着（手动录音，或唤醒后开麦的
            // 连续对话）时每跳都带 &mic=1，服务端记 micActiveAt，45 秒内不主动搭话（停麦 45s 后才可能搭一句）。
            // 我正常念读时同理带 &speaking=1：服务端记 speakingAt，念读期间不派桌宠台词。
            const r = await fetch(PREFIX + '/state?since=' + since + (micBusy ? '&mic=1' : '') + (isSpeakBusy() ? '&speaking=1' : ''), { cache: 'no-store' })
            if (!r.ok) return
            const d = await r.json()
            // 23:02 自愈：宿主重启/插件换代后服务端 seq 归零，
            // 而旧页面的 since 已涨到几十 → seq>since 永远 false，事件被永久吞掉、桌宠变哑。
            // 检测到服务端游标倒退 = 序号已重新起头 → 本地 since 和模块级去重水位一起归零重接。
            if (d.cursor < since) {
              since = 0
              lastSeenReplySeq = 0
            } else since = d.cursor || since
            setActivity(actHold() ? '' : d.activity || '')
            // 独立小窗念读的振幅随 /state 捎回来：本地 1.4 秒内有效，超时自动当她已经念完。
            remoteWave.amp = Number(d.remoteAmp) || 0
            if (d.remoteSpeaking) remoteWave.until = Date.now() + 1400
            // 工作状态 → 她的动作。同 activity 一样走 live 状态同步：
            // 档位在 host 侧算（turn/start→thinking、tool/call→三个干活档、ask_user/审批→waiting、
            // turn/end→success/error），这边只管照着切，组件重挂也不会卡在上一档。
            const st = String(d.status || '')
            const prevStatus = lastStatusRef.current // 收尾档只随变化出一次，先留一份上一档
            if (st !== lastStatusRef.current) {
              lastStatusRef.current = st
              const play = playRef.current
              if (st === 'thinking' || st === 'waiting' || st === 'working' || st === 'working_search' || st === 'working_command') {
                // 持续档：整段循环播，等下一个状态来切走（干活多久就演多久）。
                if (play) void play(st, true)
              } else if (st === 'success' || st === 'error') {
                // 收尾档：播一遍，到点由渲染器自动回 idle（durationsSec 说了算）。
                if (play) void play(st)
              } else {
                // 空档（回合被打断等）：立刻回 idle 呼吸，别停在上一档。
                clipRef.current.label = 'idle'
                clipRef.current.until = 0
              }
            }
            //  定案：做动作就配打字机气泡提示词，只打字不出声（免得语音太密）。
            // 按时间走不按档位变化走；
            // 但只有持续干活的档才循环配，success/error 收尾档只随变化出一次（turn/end 后
            // currentStatus 永远停在 success，对话早停了还在每 12 秒吐一句庆祝话）。
            const busyNow = st === 'thinking' || st === 'waiting' || st === 'working' || st === 'working_search' || st === 'working_command'
            const dueLine = busyNow ? Date.now() - actLineAt > 12000 : st !== prevStatus && (st === 'success' || st === 'error')
            if (st && dueLine && !isSpeakBusy()) {
              const actLine = pickActLine(st)
              if (actLine) {
                actLineAt = Date.now()
                bubbleOnly(actLine)
              }
            }
            for (const ev of d.events || []) {
              const seq = Number(ev.seq) || 0
              const fresh = typeof ev.at === 'number' && seq > 0 && (ev.at >= mountedAt || ev.at >= Date.now() - 30000)
              // 独立窗口模式开着时网页侧只推游标不念不打字：
              // 两处水位照样前进，回到 DSH 窗口不会被旧事件补念。
              if (ev.type === 'reply' && ev.text && fresh && seq > lastSeenReplySeq) {
                lastSeenReplySeq = seq
                if (!cfgRef.current.desktopWindowEnabled) typewrite(ev.text, String(ev.spoken || ev.text))
              }
              // 主动搭话：她自个儿搭的那句也走打字机+念读这一条路，
              // 只是念读吃「念主动搭话」开关（typewrite 第三个参数传通道）。模块级 seq 水位跨重挂只念一次，
              // 免得插件反复重启时同一句念好几遍。
              if (ev.type === 'proactive' && ev.text && fresh && seq > lastSeenProactiveSeq) {
                lastSeenProactiveSeq = seq
                // 我正念着长回复时这句当场丢。
                // 服务端已用 speakingAt 避让过一轮，这里再保一道；水位照样前进，免得攒到下一轮突然冒出来。
                if (!isSpeakBusy() && !cfgRef.current.desktopWindowEnabled) typewrite(String(ev.text), String(ev.text), 'proactive')
              }
            }
          } catch {}
        }
        const id = setInterval(() => {
          if (!dead) poll()
        }, 1200)
        poll()
        return () => {
          dead = true
          clearInterval(id)
          clearInterval(typeTimer.current)
        }
      }, [])

      // —— 唤醒耳——
      // 常驻听：麦克风 → VAD 切段（说过话后静音 VAD_SILENCE_MS 自动收段，跟手动录音同款闸门）→ POST /wakeword。
      // 命中：词后带话 → host 剥词把话发进会话（回复照常进气泡，不再本地多嘴）；只喊词没带话 → 本地应一声。
      // 自动让位：念读中（gate）/ 手动录音（micBusy 信号）/ 触发后 8 秒冷却， supervisor 每 2 秒巡检重开。
      // 麦克风设备与输入框麦克风共用 localStorage 里选好的那个（DEVICE_KEY）。
      useEffect(() => {
        if (!cfg.wakeWordEnabled) return
        const w = wakeRef.current
        w.armed = true

        const teardown = (discard) => {
          clearInterval(w.timer)
          w.timer = 0
          try {
            w.actx?.close()
          } catch {}
          w.actx = null
          if (w.stream) {
            try {
              w.stream.getTracks().forEach((t) => t.stop())
            } catch {}
            w.stream = null
          }
          if (discard) w.discard = true
        }

        const sendSegment = async (blob) => {
          w.sending = true
          try {
            const ab = await blob.arrayBuffer()
            const ac = new AudioContext({ sampleRate: 16000 })
            const decoded = await ac.decodeAudioData(ab)
            normalizeGain(decoded)
            const wav = encodeWav(decoded)
            ac.close()
            const r = await fetch(PREFIX + '/wakeword' + (w.gate ? '?interrupted=1' : ''), {
              method: 'POST',
              headers: { 'content-type': 'application/octet-stream' },
              body: wav,
            })
            const d = await r.json().catch(() => ({}))
            console.log('[yache唤醒] /wakeword → ' + JSON.stringify(d))
            if (d.hit) {
              // 防重 1.5 秒（③：8 秒硬冷却会吞接话；她念读完 closeGate 已把这里清零，
              // 她答完话你紧接着再喊立刻生效。念读中抢话本就不看冷却——gate 放行）。
              w.cooldownUntil = Date.now() + 1500
              // 只喊词没带话 → 应一声，并把麦克风交给输入框那颗麦进声纹监听态；带话的回复由会话那边来，不重复念。
              if (!d.command && !d.sent) {
                // 只念一遍应答语：typewrite 内部会自己念一遍，所以开麦这条路不走 typewrite，
                // 改成气泡直接显示 + speak 念一遍，念完（onEnd）才把麦克风交给输入框那颗麦。
                const name = String(cfgRef.current.personaUserName || '').trim() || '主人'
                const ack = t('bubble.wake-ack', { name })
                if (cfgRef.current.micEnabled) {
                  if (cfgRef.current.bubbleEnabled) setBubble(ack)
                  const u = speak(ack, () => emitWakeToInput())
                  if (!u) emitWakeToInput() // 没念读（静音/关念读）→ 直接开录
                } else {
                  typewrite(ack) // 不开麦：照常打字 + 念一遍
                }
              }
            } else if (matchStopWord(d.text, CFG.stopWords)) {
              // 停止词（平移独立小窗 pet.js:1149 续话耳那道闸）：窗内唤醒耳也认整句
              // 停止词 → 气泡应一声并收耳；重新拨唤醒词开关才再张耳。
              if (cfgRef.current.bubbleEnabled) bubbleOnly(t('bubble.wake-stop-end')) // 打字机气泡，跟输入框麦那条路一致
              w.armed = false
              teardown(true)
            }
          } catch (e) {
            console.warn('[yache唤醒] 送检失败：' + (e?.message || e))
          } finally {
            w.sending = false
          }
        }

        const arm = async () => {
          if (!w.armed || w.arming || w.stream || w.sending) return
          // 回声尾窗：她刚念完这 900ms 里余音还没散，
          // 这时张耳录进去的全是她自己的话，剥掉称呼就成半句发回会话。只是延后张耳，不吞用户的话。
          if (echoTail()) return
          if (w.gate || w.micBusy || Date.now() < w.cooldownUntil || Date.now() < w.retryAt) return
          w.arming = true
          try {
            let dev = ''
            try {
              dev = localStorage.getItem(DEVICE_KEY) || ''
            } catch {}
            const stream = await navigator.mediaDevices.getUserMedia({
              // 唤醒耳保持最小约束：echoCancellation/noiseSuppression 会让某些设备张耳失败、或把人声当噪声压掉。
              // 自唤醒已由 gate + 8 秒冷却挡住，不需要回声消除。
              audio: dev ? { deviceId: { exact: dev } } : {},
            })
            if (!w.armed) {
              stream.getTracks().forEach((t) => t.stop())
              return
            }
            w.stream = stream
            console.log('[yache唤醒] 张耳成功 dev=' + (dev || '默认'))
            w.chunks = []
            w.discard = false
            w.voiced = false
            w.lastVoice = Date.now()
            w.startedAt = Date.now()
            const mr = new MediaRecorder(stream)
            mr.ondataavailable = (e) => {
              if (e.data.size) w.chunks.push(e.data)
            }
            mr.onstop = () => {
              // 收放耳竞态：这条轨已被新一轮 arm 取代 → 直接丢弃，别把新耳的流/分析器给拆了。
              if (w.mr !== mr) return
              const chunks = w.chunks
              w.chunks = []
              const discard = w.discard
              w.discard = false
              teardown(false)
              if (discard) return
              const blob = new Blob(chunks, { type: 'audio/webm' })
              if (blob.size < 2000) {
                console.log('[yache唤醒] 段太小丢弃 size=' + blob.size)
                return
              }
              console.log('[yache唤醒] 切段送检 size=' + blob.size)
              void sendSegment(blob)
            }
            mr.start()
            w.mr = mr
            try {
              const ac = new AudioContext()
              const an = ac.createAnalyser()
              an.fftSize = 1024
              ac.createMediaStreamSource(stream).connect(an)
              const data = new Float32Array(an.fftSize)
              w.actx = ac
              clearInterval(w.timer)
              w.timer = setInterval(() => {
                if (!w.mr) return
                an.getFloatTimeDomainData(data)
                let sum = 0
                for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
                const rms = Math.sqrt(sum / data.length)
                const now = Date.now()
                if (rms > wakeVadLevel()) {
                  if (!w.voiced) console.log('[yache唤醒] 检测到人声 rms=' + rms.toFixed(4))
                  w.voiced = true
                  w.lastVoice = now
                } else if (w.voiced && now - w.lastVoice > VAD_SILENCE_MS) {
                  try {
                    w.mr?.stop()
                  } catch {}
                  return
                }
                const elapsed = now - w.startedAt
                // 一直没听到人声 → 收耳重开（轨道保持小 + 设备热插拔自动重连）；说太久 → 切段送检。
                if (elapsed > WAKE_IDLE_MS || (w.voiced && elapsed > VAD_MAX_MS)) {
                  try {
                    w.mr?.stop()
                  } catch {}
                }
              }, 100)
            } catch {}
          } catch (e) {
            console.warn('[yache唤醒] 张耳失败：' + (e?.message || e))
            // 设备被占/消失：5 秒后再试，唤醒耳不跟任何东西抢麦、也不拖垮整机。
            w.retryAt = Date.now() + 5000
          } finally {
            w.arming = false
          }
        }

        const supervise = setInterval(() => {
          if (!w.armed) return
          if (w.gate || w.micBusy) {
            // 念读/手动录音占用：把张着的耳收掉（这段丢弃），空了 supervisor 会重开。
            if (w.stream) teardown(true)
            if (w.mr) {
              try {
                w.mr.stop()
              } catch {}
            }
            return
          }
          if (!w.stream && !w.sending) void arm()
        }, 2000)

        const onMicBusy = (v) => {
          w.micBusy = v
        }
        micBusyListeners.add(onMicBusy)

        return () => {
          w.armed = false
          micBusyListeners.delete(onMicBusy)
          clearInterval(supervise)
          teardown(true)
          if (w.mr) {
            try {
              w.mr.stop()
            } catch {}
          }
          w.mr = null
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [cfg.wakeWordEnabled])

      // —— 左键拖拽 + 点击分区互动——
      // 一条路：按下只记账，真的动手全在 up 里判——移动过=拖拽（拎起帧/落地帧），没移动=点击（按落点分区）。
      // 单击晚 260ms 才发，给双击留出识别窗口；双击把pending的单击撤掉，免得一次双击演两遍。
      const lastTouchRef = useRef(0) // interactionCooldownMs 节流用
      const lineMemoRef = useRef('') // 同一分区不连播同一句
      const clickTimerRef = useRef(0)
      const flagOn = (k) =>
        String(cfgRef.current.interactionFlags || 'drag,throw,bounce,head,body,tail,double')
          .split(',')
          .map((s) => s.trim())
          .includes(k)
      // 落点分区：上 45% 算头（摸头）；右下那块是鱼尾（x≥0.62 且 y≥0.55）；其余算身子（戳一下）。
      const zoneOf = (ev) => {
        const cv = canvasRef.current
        if (!cv) return 'body'
        const r = cv.getBoundingClientRect()
        const rx = (ev.clientX - r.left) / Math.max(1, r.width)
        const ry = (ev.clientY - r.top) / Math.max(1, r.height)
        if (ry < 0.45) return 'head'
        if (ry >= 0.55 && rx >= 0.62) return 'tail'
        return 'body'
      }
      // 互动反应：抽该区的 clip 播 + 念该区的词（词在 actions.json 的 click[区].lines，用户可自己改）。
      const react = (zone) => {
        const meta = metaRef.current || {}
        const spec = (meta.click || {})[zone]
        if (!spec || !Array.isArray(spec.clips) || !spec.clips.length) return
        const cd = Math.max(0, Number(meta.interactionCooldownMs) || 1200)
        const now = Date.now()
        if (now - lastTouchRef.current < cd) return // 连点太密：只在手感上回一下，别刷屏
        lastTouchRef.current = now
        const clips = spec.clips
        const label = clips[Math.floor(Math.random() * clips.length)]
        if (!playRef.current) return
        void playRef.current(label)
        // 正在念读/正在干活/勿扰时段：动作照做但不说话，不跟语音抢轨。
        if (isSpeakBusy() || actRef.current || flyRef.current || inQuietHours(cfgRef.current.quietHours)) return
        const lines = (spec.lines || [])
          .map((s, i) => ({ s, i }))
          .filter((o) => typeof o.s === 'string' && o.s.trim())
          .map((o) => t('actions.click.' + zone + '.' + (o.i + 1)))
        if (!lines.length) return
        const fresh = lines.filter((s) => s !== lineMemoRef.current)
        const pool = fresh.length ? fresh : lines
        const line = pool[Math.floor(Math.random() * pool.length)]
        lineMemoRef.current = line
        typewrite(line, line, 'proactive')
      }
      // 按动作名念一句她此刻的想法（thoughtLines）——拎起/落下/撞墙这些「不是点身分区」的互动共用这一条。
      // 正在念读、正在干活、勿扰时段：动作照做但不抢语音轨。同一句不连播。
      // 故意不判 flyRef：撞墙那一下正处在飞行途中，也得能喊出来（飞行中不许念由调用处自己挑时候）。
      const speakFor = (label) => {
        if (isSpeakBusy() || actRef.current || inQuietHours(cfgRef.current.quietHours)) return
        const arr = ((metaRef.current.thoughtLines || {})[label] || [])
            .map((s, i) => ({ s, i }))
            .filter((o) => typeof o.s === 'string' && o.s.trim())
            .map((o) => t('actions.thought.' + label + '.' + (o.i + 1)))
        if (!arr.length) return
        const fresh = arr.filter((s) => s !== lineMemoRef.current)
        const pool = fresh.length ? fresh : arr
        const line = pool[Math.floor(Math.random() * pool.length)]
        lineMemoRef.current = line
        typewrite(line, line, 'proactive')
      }
      // 右键菜单点动作：当场演那一个，配 thoughtLines 里的想法（与点身分开走，不受分区冷却限制）。
      const playNamed = (label) => {
        if (!label || !playRef.current) return
        void playRef.current(label)
        if (flyRef.current) return
        speakFor(label)
      }
      // —— 扔出去 + 撞边反弹——
      // 桌宠是注入网页的 overlay，不是独立置顶窗口，所以撞的是 DSH 窗口四边（视口），不是物理显示器边框。
      const flyRef = useRef(0) // rAF 句柄：非 0 = 正在飞，期间待机动作和点击反应一律让路
      const stopFly = () => {
        if (flyRef.current) {
          cancelAnimationFrame(flyRef.current)
          flyRef.current = 0
        }
      }
      const FLING_MIN = 700 // px/s：松手时快过这个才算「甩出去」，慢慢放下照旧只是落地
      // 组件卸载（切隐藏/关插件）时把飞行帧号掐掉，免得 rAF 回调打在已卸载的组件上。
      useEffect(() => () => stopFly(), [])
      const fling = (from, vx, vy) => {
        stopFly()
        const G = 2600 // px/s² 下坠重力：不带重力她是飘，不是被扔
        const REST = 0.52 // 撞边反弹系数：留一半多劲儿，弹两三下自然停
        const FLOOR = 0.6 // 蹭地的水平摩擦：落地每下削一点，免得来回滑
        const STOPV = 110 // 慢到这及以下就当停了，别微抖动个没完
        let p = { ...from }
        let v = { x: vx, y: vy }
        let last = performance.now()
        // 撞墙台词：一次飞行只喊一声。主人 m04074 定案：撞那一下若正被甩出去那句占着念读轨，
        // 不当场排队硬等——记一笔，等她自由落地飞完了（念读多半已结束）再补喊，不存在超时问题。
        let bumped = false
        let pendingBump = false
        const bumpCry = () => {
          if (bumped) return
          if (!isSpeakBusy() && !actRef.current && !inQuietHours(cfgRef.current.quietHours)) {
            bumped = true
            speakFor('bounce')
          } else {
            pendingBump = true
          }
        }
        const step = (now) => {
          const dt = Math.min(0.05, (now - last) / 1000) || 0
          last = now
          v.y += G * dt
          p.left += v.x * dt
          p.top += v.y * dt
          const maxX = Math.max(0, window.innerWidth - petW)
          const maxY = Math.max(0, window.innerHeight - petH)
          const bounce = flagOn('bounce')
          if (p.left < 0) {
            p.left = 0
            v.x = bounce ? -v.x * REST : 0
            if (bounce) bumpCry()
          } else if (p.left > maxX) {
            p.left = maxX
            v.x = bounce ? -v.x * REST : 0
            if (bounce) bumpCry()
          }
          if (p.top < 0) {
            p.top = 0
            v.y = bounce ? -v.y * REST : 0
            if (bounce) bumpCry()
          } else if (p.top >= maxY) {
            p.top = maxY
            if (bounce) {
              v.y = -v.y * REST
              v.x *= FLOOR
              // 落地那一下只在她还带着劲儿时才算「撞」，蹭地滑行不算，免得停稳了还喊。
              if (Math.abs(v.y) > 260) bumpCry()
            } else {
              v.y = 0
              v.x *= FLOOR
            }
          }
          setPos({ left: Math.round(p.left), top: Math.round(p.top) })
          const grounded = p.top >= maxY - 1
          if (Math.abs(v.x) < STOPV && (grounded || Math.abs(v.y) < STOPV)) {
            // 停了：位置存档，帧切回收尾落地动作（归「落下」开关管，词已由甩出去那句带过，不再连念）。
            flyRef.current = 0
            draggedRef.current = true
            savePos({ left: p.left, top: p.top }, cfgRef.current.windowPosition)
            if (flagOn('release') && playRef.current) void playRef.current('dragging_release')
            // 撞那一下被念读闸挡过的话，落地站稳了补喊撞墙句（自由落地本身就是等待，无超时）。
            if (pendingBump && !bumped) {
              bumped = true
              speakFor('bounce')
            }
            return
          }
          flyRef.current = requestAnimationFrame(step)
        }
        flyRef.current = requestAnimationFrame(step)
      }
      const onPointerDown = (e) => {
        if (e.button !== 0) return
        stopFly() // 半空里被她抓住：物理当场刹住，改回手拎
        setMenu(null)
        const startX = e.clientX
        const startY = e.clientY
        const base = { ...pos }
        let latest = base
        let moved = false
        let vx = 0
        let vy = 0
        let lastEv = { x: startX, y: startY, t: performance.now() }
        const move = (ev) => {
          const dx = ev.clientX - startX
          const dy = ev.clientY - startY
          // 真挪窝才算拖拽（4px 死区）：手抖一下不该触发拎起帧。
          if (!moved && Math.abs(dx) + Math.abs(dy) > 4) {
            moved = true
            draggedRef.current = true
            if (flagOn('drag') && playRef.current) void playRef.current('dragging', true)
            if (flagOn('drag')) speakFor('dragging') // 拎起来也得应一声
          }
          if (!moved) return
          latest = {
            left: clamp(base.left + dx, 0, window.innerWidth - petW),
            top: clamp(base.top + dy, 0, window.innerHeight - petH),
          }
          setPos(latest)
          // 测速：只认最近一段的瞬时速度，甩出去的劲儿才真实（攒全程平均会把慢动作也算进去）。
          const t = performance.now()
          const dt = (t - lastEv.t) / 1000
          if (dt > 0.008) {
            vx = (latest.left - lastEv.x) / dt
            vy = (latest.top - lastEv.y) / dt
            lastEv = { x: latest.left, y: latest.top, t }
          }
        }
        const up = (ev) => {
          window.removeEventListener('mousemove', move)
          window.removeEventListener('mouseup', up)
          if (latest !== base) savePos(latest, cfgRef.current.windowPosition)
          if (moved) {
            const speed = Math.hypot(vx, vy)
            if (flagOn('throw') && speed > FLING_MIN) {
              // 甩出去了：飞行途中一直用「被拎着」那段帧，姿态像被抛，不另做素材。
              if (playRef.current) void playRef.current('dragging', true)
              const c = 4200 // 速度上限：甩得再猛也不许一帧窜出屏幕
              fling(latest, clamp(vx, -c, c), clamp(vy, -c, c))
              speakFor('throw')
              return
            }
            // 放下：播落地帧 + 念一句，到时自动回呼吸。
            if (flagOn('release')) {
              if (playRef.current) void playRef.current('dragging_release')
              speakFor('dragging_release')
            }
            return
          }
          if (e.detail === 2) return // 双击由 dblclick 处理，这一下不再单点反应
          const zone = zoneOf(ev)
          if (!flagOn(zone)) return
          clearTimeout(clickTimerRef.current)
          clickTimerRef.current = setTimeout(() => react(zone), 260)
        }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
      }
      const onDoubleClick = (e) => {
        if (e.button !== 0) return
        clearTimeout(clickTimerRef.current) // 撤掉刚排上的单击，别演两遍
        if (!flagOn('double')) return
        lastTouchRef.current = 0 // 双击是用户主动凑上来的，别被刚才那一下的冷却吃掉
        react('double')
      }
      const onContextMenu = (e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY })
        setMenuSub(null)
      }

      // 独立窗口模式的开关不在这判断——外层 Pet 已经决定挂不挂这一整只（见 :2027），
      // 能进到这里的她总该画形象。只剩标签页藏起来这一条。
      if (!visible) return null

      // 气泡宽度单一来源：渲染与居中偏移都用它，别两处各 clamp 各的。
      const bubbleW = clamp(Number(cfg.bubbleWidth) || 280, 160, 520)
      const bgA = clamp(Number(cfg.bubbleBgOpacity ?? 94), 0, 100) / 100
      const bgFill = hexToRgba(cfg.bubbleBgColor || '#ffffff', bgA)

      return h(
        'div',
        {
          style: {
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            zIndex: 9999,
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 8,
          },
        },
        // 气泡尾巴：闭合 path、无描边、fill=气泡底色；
        // 顶端上探 2px 伸进气泡内部盖掉底边描边线 → 尾巴与气泡无缝一体，不再需要「开口补丁」白条。
        cfg.bubbleEnabled && (bubble || activity)
          ? h(
              'svg',
              {
                width: 24,
                height: 16,
                viewBox: '0 0 24 16',
                style: { position: 'absolute', right: petW / 2 - 12, bottom: petH - 6, pointerEvents: 'none' },
              },
              h('path', {
                d: 'M 5 0 Q 9 9 12 15 Q 15 9 19 0 Z',
                fill: bgFill,
                strokeLinejoin: 'round',
              }),
            )
          : null,
        cfg.bubbleEnabled && (bubble || activity)
          ? h(
              'div',
              {
                ref: bubbleRef,
                style: {
                  // 气泡水平**居中于桌宠头顶**。
                  // 容器宽=画布宽（absolute 不撑容器），right 负偏移 (气泡宽-画布宽)/2 让气泡中心=画布中心，与尾巴箭头对齐。
                  position: 'absolute',
                  right: -(bubbleW - petW) / 2,
                  bottom: petH + 8,
                  width: bubbleW,
                  // 定高：框永远是设置里那个高（下限与滑条一致 100），念读文字在框内上滚消失（贴底滚动见上面 bubbleRef 效应）。
                  height: clamp(Number(cfg.bubbleHeight) || 240, 100, 600) + 'px',
                  overflowY: 'auto',
                  background: bgFill,
                  color: activity ? '#8a8f98' : cfg.bubbleFontColor || '#222',
                  border: '1px solid rgba(0,0,0,0.08)',
                  borderRadius: 14,
                  padding: '8px 12px',
                  fontFamily: cfg.bubbleFontFamily ? '"' + String(cfg.bubbleFontFamily).replace(/[";]/g, '') + '", sans-serif' : undefined,
                  fontSize: clamp(Number(cfg.bubbleFontSize) || 14, 12, 28),
                  fontWeight: Number(cfg.bubbleFontWeight) || 500,
                  lineHeight: 1.5,
                  boxShadow: '0 6px 20px rgba(0,0,0,0.15)',
                  whiteSpace: 'pre-wrap',
                  pointerEvents: 'none',
                },
              },
              // 活动期显示标题、活动结束显示正文（旧写法 bubble||title 会被永不熄灭的旧正文永久挡住标题）。
              activity ? '⏳ ' + activity : bubble,
            )
          : null,
        h('canvas', {
          ref: canvasRef,
          width: W,
          height: H,
          style: { width: petW, height: petH, display: 'block', pointerEvents: 'auto', cursor: 'grab' },
          onMouseDown: onPointerDown,
          onDoubleClick: onDoubleClick,
          onContextMenu: onContextMenu,
        }),
        menu
          ? Menu({
              x: menu.x,
              y: menu.y,
              muted,
              scale,
              sub: menuSub,
              onSub: setMenuSub,
              actions: (metaRef.current && metaRef.current.menu) || [],
              onAct: (id) => {
                playNamed(id)
                setMenu(null)
              },
              onScale: (s) => {
                setScale(s)
                // 与设置页滑块同一条路：写全局配置 petScale（菜单与设置页从此共用一个真值）
                cfgSet({ petScale: s })
                fetch(PREFIX + '/settings', {
                  method: 'PUT',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ petScale: s }),
                })
                  .then(() => void loadCfg())
                  .catch(() => {})
                setMenu(null)
              },
              onMute: () => setMuted((m) => !m),
              // 菜单里所有设置项走设置页同一条 PUT /settings：volatile 字段即时热更，
              // 其余 host 落盘会重启插件。先 cfgSet 乐观更新当场重绘（互斥开关立刻收网页这只），
              // PUT 回来后 loadCfg 兜底对齐。菜单留开便于连点。
              onToggle: (key) => {
                const next = CFG[key] === false
                cfgSet({ [key]: next })
                fetch(PREFIX + '/settings', {
                  method: 'PUT',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ [key]: next }),
                })
                  .then(() => void loadCfg())
                  .catch(() => {})
              },
              onPick: (key, value) => {
                cfgSet({ [key]: value })
                fetch(PREFIX + '/settings', {
                  method: 'PUT',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ [key]: value }),
                })
                  .then(() => void loadCfg())
                  .catch(() => {})
                setMenu(null)
              },
              onQuit: () => {
                setVisible(false)
                setMenu(null)
              },
              onClose: () => setMenu(null),
            })
          : null,
      )
    }

    // —— 设置面板控件小件（都是纯函数、内部无 hooks，可安全当函数调用）——
    const ACCENT = '#6366f1'
    const selStyle = {
      background: 'color-mix(in srgb, currentColor 6%, transparent)',
      color: 'inherit',
      border: '1px solid color-mix(in srgb, currentColor 18%, transparent)',
      borderRadius: 8,
      padding: '6px 10px',
      fontSize: 13,
      maxWidth: '100%', // 选项/按钮文字再长也不许顶破设置行（配合 Row 的 flexWrap）
      boxSizing: 'border-box',
    }
    function Badge(o) {
      return h(
        'span',
        {
          style: {
            marginLeft: 8,
            fontSize: 11,
            padding: '1px 8px',
            borderRadius: 999,
            background: o.tone === 'ok' ? 'rgba(34,197,94,0.16)' : 'color-mix(in srgb, currentColor 10%, transparent)',
            color: o.tone === 'ok' ? '#16a34a' : undefined,
          },
        },
        o.text,
      )
    }
    function Switch(o) {
      return h(
        'button',
        {
          onClick: () => o.onChange(!o.value),
          // disabled 吃住才叫灰显不能点（行级的 Row.disabled 只压透明度，挡不住控件自己）
          disabled: !!o.disabled,
          style: {
            width: 38,
            height: 22,
            borderRadius: 999,
            border: 'none',
            cursor: o.disabled ? 'default' : 'pointer',
            position: 'relative',
            flexShrink: 0,
            background: o.value ? ACCENT : 'color-mix(in srgb, currentColor 22%, transparent)',
          },
        },
        h('span', {
          style: {
            position: 'absolute',
            top: 3,
            left: o.value ? 19 : 3,
            width: 16,
            height: 16,
            borderRadius: '50%',
            background: '#fff',
            boxShadow: '0 1px 3px rgba(0,0,0,.3)',
          },
        }),
      )
    }
    function Sel(o) {
      return h(
        'select',
        { value: o.value ?? '', onChange: (e) => o.onChange(e.target.value), disabled: !!o.disabled, style: selStyle },
        // option 不吃 select 的 color:inherit——不显式给深底浅字，系统白底上浅字就成了灰，全插件下拉通病，这里一并修
        o.options.map((op) => h('option', { key: String(op.value), value: String(op.value), style: { background: '#232733', color: '#e8eaed' } }, op.label)),
      )
    }
    function Txt(o) {
      return h('input', {
        value: o.value ?? '',
        placeholder: o.placeholder || '',
        onChange: (e) => o.onChange(e.target.value),
        style: { ...selStyle, width: o.w || 180, maxWidth: '100%', boxSizing: 'border-box' },
      })
    }
    // 提交式输入框：打字期间不发请求（每键自动保存会触发 host 落盘重启插件，半截词会被打回），
    // 失焦或回车才走同一条 set 保存。唤醒词那页 5 个框用它——要连着打字改的都得用它。
    // 非受控（defaultValue）：打字零重渲染；外部值变了（保存回写/重启拉新）靠 key 换键重挂。
    function TxtCommit(o) {
      const ext = String(o.value ?? '')
      const commit = (e) => {
        const t = o.num ? e.target.value : e.target.value.trim()
        if (t === ext) return
        o.onChange(o.num && t !== '' ? Number(t) : t)
      }
      return h('input', {
        key: ext,
        defaultValue: ext,
        placeholder: o.placeholder || '',
        inputMode: o.num ? 'numeric' : undefined,
        onBlur: commit,
        onKeyDown: (e) => {
          if (e.key === 'Enter') {
            commit(e)
            e.currentTarget.blur()
          }
        },
        style: { ...selStyle, width: o.w || 180, maxWidth: '100%', boxSizing: 'border-box' },
      })
    }
    // 多行输入（人设框用）：placeholder 是灰底短样本，给小白看人设该怎么写。
    function Area(o) {
      return h('textarea', {
        value: o.value ?? '',
        placeholder: o.placeholder || '',
        rows: o.rows || 5,
        spellcheck: false,
        onChange: (e) => o.onChange(e.target.value),
        style: {
          ...selStyle,
          width: o.w || 430,
          maxWidth: '100%',
          boxSizing: 'border-box',
          minHeight: 96,
          resize: 'vertical',
          lineHeight: 1.65,
          fontFamily: 'inherit',
          fontSize: 12.5,
          opacity: o.dim ? 0.55 : 1,
        },
      })
    }
    // 小按钮（「导入系统人设」这类就地动作）
    function MiniBtn(o) {
      return h(
        'button',
        {
          onClick: () => o.onClick(),
          disabled: !!o.disabled,
          title: o.title || '',
          style: {
            ...selStyle,
            cursor: o.disabled ? 'default' : 'pointer',
            opacity: o.disabled ? 0.45 : 1,
            fontFamily: 'inherit',
            whiteSpace: 'nowrap',
          },
        },
        o.text,
      )
    }
    function Slide(o) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h('input', {
          type: 'range',
          min: o.min,
          max: o.max,
          step: o.step,
          value: o.value,
          disabled: !!o.disabled,
          onChange: (e) => o.onChange(Number(e.target.value)),
          style: { width: 150, accentColor: ACCENT, cursor: o.disabled ? 'default' : 'pointer' },
        }),
        h('span', { style: { fontSize: 12, width: 40, textAlign: 'right', opacity: 0.7 } }, o.fmt ? o.fmt(o.value) : String(o.value)),
      )
    }
    function Row(o) {
      return h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap', // 右列控件太宽塞不下就整行换到下面，绝不挤压左列
            gap: 10,
            padding: '11px 2px',
            borderBottom: '1px solid color-mix(in srgb, currentColor 8%, transparent)',
            opacity: o.disabled ? 0.45 : 1,
          },
        },
        h(
          'div',
          { style: { minWidth: 0, flex: '1 1 240px' } },
          h(
            'div',
            { style: { fontSize: 13.5, fontWeight: 500 } },
            o.label,
            o.badge ? h(Badge, { text: o.badge, tone: o.badgeTone }) : null,
          ),
          o.desc ? h('div', { style: { fontSize: 12, opacity: 0.55, marginTop: 3 } }, o.desc) : null,
        ),
        h('div', { style: { flexShrink: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginLeft: 'auto', maxWidth: '100%', boxSizing: 'border-box' } }, o.children),
      )
    }
    function Card(o) {
      return h(
        'div',
        {
          style: {
            background: 'color-mix(in srgb, currentColor 4%, transparent)',
            border: '1px solid color-mix(in srgb, currentColor 12%, transparent)',
            borderRadius: 14,
            padding: '14px 18px 6px',
            marginBottom: 16,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
          h('span', { style: { fontSize: 17 } }, o.icon),
          h('span', { style: { fontSize: 15, fontWeight: 600 } }, o.title),
          o.badge ? h(Badge, { text: o.badge }) : null,
        ),
        o.children,
      )
    }
    const BUBBLE_COLORS = [
      ['#222222', t('settings.color.black')],
      ['#ffffff', t('settings.color.white')],
      ['#fbbf24', t('settings.color.gold')],
      ['#38bdf8', t('settings.color.sky')],
      ['#f472b6', t('settings.color.pink')],
    ]
    function ColorRow(o) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        BUBBLE_COLORS.map(([c, n]) =>
          h('button', {
            key: c,
            title: n,
            onClick: () => o.onChange(c),
            style: {
              width: 22,
              height: 22,
              borderRadius: '50%',
              background: c,
              cursor: 'pointer',
              border: (o.value || '').toLowerCase() === c ? '2px solid ' + ACCENT : '1px solid rgba(127,127,127,.4)',
            },
          }),
        ),
        // 自由调色盘：Chromium 原生取色器，色轮＋HUD 随便调；5 预设留作快速档
        h('input', {
          type: 'color',
          title: t('settings.color.custom-title'),
          value: /^#[0-9a-fA-F]{6}$/.test(o.value || '') ? o.value : '#ffffff',
          onChange: (e) => o.onChange(e.target.value),
          onInput: (e) => o.onChange(e.target.value),
          style: { width: 30, height: 26, padding: 0, border: '1px solid rgba(127,127,127,.4)', borderRadius: 6, background: 'transparent', cursor: 'pointer' },
        }),
        h('input', { value: o.value ?? '', onChange: (e) => o.onChange(e.target.value), style: { ...selStyle, width: 90 } }),
      )
    }
    // 图片选择（桌面外观三模块用）：隐藏 file input + label 触发，选完 POST 给 host 落盘，
    // 配置里只存回来的文件名（旧版是整张图 base64 塞配置，cordis.patch.yml 被撑到 2.2MB、GET /config 吐 2.3MB）。
    // slot = wallpaper | avatar-me | avatar-assistant，host 按槽位存 <slot>.<ext>，换图清旧文件。
    // 不用 useRef（保持纯函数调用风格，跟其它控件一致）；GIF/WebP 都收，动画图原样存。
    function ImgPick(o) {
      const onFile = async (e) => {
        const f = e.target.files && e.target.files[0]
        e.target.value = ''
        if (!f) return
        imgStatus(t('settings.imgpick.saving'))
        try {
          const r = await fetch(PREFIX + '/image?slot=' + encodeURIComponent(o.slot), { method: 'POST', body: f })
          const j = await r.json().catch(() => ({}))
          if (!r.ok || !j.file) throw new Error(j.error || String(r.status))
          o.onChange(j.file) // 配置里只存这个文件名，图本身不在 cordis 里
        } catch (err) {
          imgStatus(t('settings.imgpick.failed', { error: String((err && err.message) || err) }))
        }
      }
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h(
          'label',
          {
            title: o.label || '',
            style: { ...selStyle, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'inherit', display: 'inline-block' },
          },
          h('input', { type: 'file', accept: 'image/*', onChange: onFile, style: { display: 'none' } }),
          o.value ? t('settings.imgpick.replace') : t('settings.imgpick.pick'),
        ),
        o.value
          ? h('img', { src: imgSrc(o.value), style: { width: 34, height: 34, borderRadius: 8, objectFit: o.fit === 'contain' || o.fit === 'original' ? 'contain' : 'cover', background: '#0b0e14', border: '1px solid color-mix(in srgb, currentColor 20%, transparent)', flexShrink: 0 } })
          : null,
        o.value ? MiniBtn({ text: t('settings.imgpick.remove'), title: t('settings.imgpick.remove-title'), onClick: () => o.onChange('') }) : null,
      )
    }
    // 惰性求值：字典在 apply 里异步拉取，模块期直接 t() 会把标签冻结成裸键串。
    const FLAGS = () => [
      ['drag', t('settings.flag.drag')],
      ['release', t('settings.flag.release')],
      ['throw', t('settings.flag.throw')],
      ['bounce', t('settings.flag.bounce')],
      ['head', t('settings.flag.head')],
      ['body', t('settings.flag.body')],
      ['tail', t('settings.flag.tail')],
      ['double', t('settings.flag.double')],
    ]
    // 扔出去、屏幕碰撞已实装：飞行帧复用现成的 dragging，不再挂待开发。
    const SOON = {}
    // 人设框的灰底短样本：不给内置人设（用户定案「不兜底」），只教小白人设该怎么写。
    const PERSONA_SAMPLE =
      '照这个样子写就行：\n' +
      '你是「助手」，二十岁的鲸尾女仆，陪主人写代码。说话软、爱撒娇，句子短，一次不超过三句；\n' +
      '懂技术但不用术语压人，主人熬夜会催他睡，被摸头会「呜」一声。\n' +
      '只用口语，别用标题、列表、表格和代码块——你的话会被逐字念出来。'

    // —— 设置面板五张卡（构建函数统一收 (st, set, upd, checkUpdate, fonts)，返回 Card）——
    function AppearanceCard(st, set, upd, checkUpdate, fonts, _vs, _svs, pi, personaDraft, setPersonaDraft, importPersona, savePersona, restorePersona) {
      // 字体列表=host 从注册表枚举的本机全量字体；拿不到就退回四个常见款。
      const fams = fonts && fonts.length ? fonts : ['Microsoft YaHei', 'KaiTi', 'SimHei', 'Consolas']
      // —— 人设区——
      // pi = host GET /persona 的结果（来源、正文、系统人设文件状态），由 SettingsSection 拉好传进来。
      const sys = (pi && pi.system) || {}
      const draft = personaDraft == null ? String(st.persona || '') : personaDraft
      const srcLine = sys.exists
        ? t('settings.persona.src-system', { file: sys.file || '', chars: sys.chars || 0 })
        : t('settings.persona.src-empty', { file: sys.file || '~/.dsh/AGENT.md' })
      const personaBlock = h(
        'div',
        { style: { padding: '11px 2px', borderBottom: '1px solid color-mix(in srgb, currentColor 8%, transparent)' } },
        h(
          'div',
          { style: { minWidth: 0 } },
          h('div', { style: { fontSize: 13.5, fontWeight: 500 } }, t('settings.appearance.persona-label')),
          h('div', { style: { fontSize: 12, opacity: 0.55, marginTop: 3 } }, srcLine),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: 10, flexWrap: 'wrap' } },
          Area({
            value: draft,
            rows: 6,
            w: 430,
            placeholder: PERSONA_SAMPLE,
            onChange: (v) => setPersonaDraft(v),
          }),
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 2 } },
            MiniBtn({
              text: t('settings.persona.import'),
              onClick: importPersona,
              title: t('settings.persona.import-title', { file: sys.file || '~/.dsh/AGENT.md' }),
            }),
            MiniBtn({
              text: t('settings.persona.save'),
              onClick: savePersona,
              title: t('settings.persona.save-title', { file: sys.file || '~/.dsh/AGENT.md' }),
            }),
            MiniBtn({
              text: t('settings.persona.restore'),
              onClick: restorePersona,
              disabled: !sys.hasBackup,
              title: sys.hasBackup ? t('settings.persona.restore-title') : t('settings.persona.restore-title-nobackup'),
            }),
            h('div', { style: { fontSize: 11.5, opacity: 0.5, maxWidth: 150, lineHeight: 1.5 } }, t('settings.persona.hint')),
          ),
        ),
      )
      return Card({
        icon: '🎨',
        title: t('settings.card.appearance'),
        children: [
          personaBlock,
          Row({ label: t('settings.appearance.petname'), desc: t('settings.appearance.petname-desc'), children: Txt({ value: st.petName || '', w: 120, placeholder: t('settings.appearance.petname-placeholder'), onChange: (v) => set('petName', v) }) }),
          Row({ label: t('settings.appearance.username'), desc: t('settings.appearance.username-desc'), children: Txt({ value: st.personaUserName || '', w: 120, onChange: (v) => set('personaUserName', v) }) }),
          Row({ label: t('settings.appearance.activitystyle'), desc: t('settings.appearance.activitystyle-desc'), children: Sel({ value: st.activityStyle || 'persona', options: [{ value: 'persona', label: t('settings.appearance.activitystyle-opt-persona') }, { value: 'plain', label: t('menu.opt.activity-plain') }], onChange: (v) => set('activityStyle', v) }) }),
          // 「气泡和念读用哪版文字」已搬到 TTS语音合成 卡，紧挨「念回复正文」（ 定案：这行留在外观卡
          // 里跟「念回复正文」撞名又分居两张卡，看着像重复设置）。行为一行没动，只是位置和标题变了。
          Row({ label: t('menu.pet.bubble'), desc: t('settings.appearance.bubble-enabled-desc'), children: Switch({ value: st.bubbleEnabled !== false, onChange: (v) => set('bubbleEnabled', v) }) }),
          Row({ label: t('settings.appearance.bubble-width'), children: Slide({ min: 160, max: 520, step: 10, value: st.bubbleWidth ?? 280, fmt: (v) => v + 'px', onChange: (v) => set('bubbleWidth', v) }) }),
          Row({ label: t('settings.appearance.bubble-height'), desc: t('settings.appearance.bubble-height-desc'), children: Slide({ min: 100, max: 600, step: 10, value: st.bubbleHeight ?? 240, fmt: (v) => v + 'px', onChange: (v) => set('bubbleHeight', v) }) }),
          Row({ label: t('settings.appearance.bubble-typing'), desc: t('settings.appearance.bubble-typing-desc'), children: Switch({ value: st.bubbleTyping !== false, onChange: (v) => set('bubbleTyping', v) }) }),
          Row({ label: t('settings.appearance.bubble-font'), desc: t('settings.appearance.bubble-font-desc', { n: fams.length }), children: Sel({ value: st.bubbleFontFamily || '', options: [{ value: '', label: t('settings.appearance.bubble-font-follow') }].concat(fams.map((f) => ({ value: f, label: f }))), onChange: (v) => set('bubbleFontFamily', v) }) }),
          Row({ label: t('settings.appearance.bubble-fontsize'), children: Slide({ min: 12, max: 28, step: 1, value: st.bubbleFontSize ?? 14, onChange: (v) => set('bubbleFontSize', v) }) }),
          Row({ label: t('settings.appearance.bubble-fontweight'), children: Sel({ value: st.bubbleFontWeight || '500', options: [{ value: '400', label: t('settings.appearance.bubble-fontweight-normal') }, { value: '500', label: t('settings.appearance.bubble-fontweight-medium') }, { value: '700', label: t('settings.appearance.bubble-fontweight-bold') }], onChange: (v) => set('bubbleFontWeight', v) }) }),
          Row({ label: t('settings.appearance.bubble-fontcolor'), desc: t('settings.appearance.bubble-fontcolor-desc'), children: ColorRow({ value: st.bubbleFontColor || '#222222', onChange: (v) => set('bubbleFontColor', v) }) }),
          Row({ label: t('settings.appearance.bubble-bgcolor'), desc: t('settings.appearance.bubble-bgcolor-desc'), children: ColorRow({ value: st.bubbleBgColor || '#ffffff', onChange: (v) => set('bubbleBgColor', v) }) }),
          Row({ label: t('settings.appearance.bubble-bgopacity'), desc: t('settings.appearance.bubble-bgopacity-desc'), children: Slide({ min: 0, max: 100, step: 1, value: st.bubbleBgOpacity ?? 94, fmt: (v) => v + '%', onChange: (v) => set('bubbleBgOpacity', v) }) }),
          Row({ label: t('settings.appearance.size'), desc: t('settings.appearance.size-desc'), children: Slide({ min: 0.15, max: 1.5, step: 0.05, value: st.petScale ?? 0.4, fmt: (v) => '×' + Number(v).toFixed(2), onChange: (v) => set('petScale', v) }) }),
          Row({ label: t('settings.appearance.position'), desc: t('settings.appearance.position-desc'), children: Sel({ value: st.windowPosition || 'bottom-right', options: [{ value: 'bottom-right', label: t('settings.appearance.position-br') }, { value: 'bottom-left', label: t('settings.appearance.position-bl') }, { value: 'top-right', label: t('settings.appearance.position-tr') }, { value: 'top-left', label: t('settings.appearance.position-tl') }], onChange: (v) => set('windowPosition', v) }) }),
          Row({
            label: t('settings.appearance.window'),
            desc: t('settings.appearance.window-desc'),
            children: [
              Switch({ value: st.desktopWindowEnabled === true, onChange: (v) => set('desktopWindowEnabled', v) }),
              // 只在「独立窗口模式＝开」时出现这两个按钮：二选一模式下临时开窗/收窗
              // 会跟开关打架，所以按钮顺手把开关拨到位，全局永远只有一只。
              ...(st.desktopWindowEnabled === true
                ? [
                    MiniBtn({
                      text: t('settings.appearance.window-reopen'),
                      title: t('settings.appearance.window-reopen-title'),
                      onClick: async () => {
                        await fetch(PREFIX + '/desktop?op=stop', { method: 'POST' }).catch(() => {})
                        const r = await fetch(PREFIX + '/desktop?op=start', { method: 'POST' }).then((x) => x.json()).catch((x) => ({ ok: false, error: String(x) }))
                        if (!r.ok) window.alert(t('settings.appearance.window-reopen-failed', { error: r.error || t('settings.clone.eng.not-ready-unknown') }))
                      },
                    }),
                    MiniBtn({
                      text: t('settings.appearance.window-closeback'),
                      title: t('settings.appearance.window-closeback-title'),
                      onClick: () => {
                        fetch(PREFIX + '/desktop?op=stop', { method: 'POST' }).catch(() => {})
                        set('desktopWindowEnabled', false)
                      },
                    }),
                  ]
                : []),
            ],
          }),
          h(ElectronDepRow),
        ],
      })
    }
    // Electron 运行时下载行（主人 m01482 拍板：「独立窗口模式」下面放个依赖下载按钮并验证是否安装成功）：
    // 真组件（自带 useState）→ 必须经 h() 挂载（同上面 TtsPanel 那条规矩）。状态与进度全读 GET /desktop：
    // exe＝服务端 findElectron() 验证结果；dl＝electronState 下载进度。验证语义＝下完后服务端
    // 找到 electron.exe 才把 phase 置 ready——这行灯翻绿「已就绪 ✓」＝安装成功。
    function ElectronDepRow() {
      const [info, setInfo] = useState(null)
      const [busy, setBusy] = useState(false)
      const grab = () => fetch(PREFIX + '/desktop', { cache: 'no-store' }).then((r) => r.json()).then((d) => setInfo(d)).catch(() => {})
      useEffect(() => { grab() }, [])
      const dl = (info && info.dl) || {}
      const downloading = dl.phase === 'downloading'
      useEffect(() => {
        if (!downloading) return
        const t = setInterval(grab, 1500) // 下载时每 1.5s 轮一次进度（跟 TTS 安装任务同节奏）
        return () => clearInterval(t)
      }, [downloading])
      const start = async () => {
        setBusy(true)
        await fetch(PREFIX + '/desktop?op=download', { method: 'POST' }).catch(() => {})
        await grab() // 立刻捞一次，把状态翻成「下载中」
        setBusy(false)
      }
      const exe = info ? String(info.exe || '') : ''
      const pct = dl.totalBytes ? Math.round(((dl.completedBytes || 0) / dl.totalBytes) * 100) : 0
      const mb = (n) => ((Number(n) || 0) / 1048576).toFixed(1)
      const badge = !info ? { text: t('settings.electron.badge-checking') } : exe ? { text: t('settings.electron.badge-ready'), tone: 'ok' } : downloading ? { text: t('settings.electron.badge-downloading', { pct }) } : dl.phase === 'error' ? { text: t('settings.electron.badge-failed') } : { text: t('settings.electron.badge-missing') }
      return Row({
        label: t('settings.electron.label'),
        badge: badge.text,
        badgeTone: badge.tone,
        desc: !info
          ? t('settings.electron.desc-checking')
          : exe
            ? t('settings.electron.desc-ready', { exe })
            : downloading
              ? t('settings.electron.desc-downloading', { done: mb(dl.completedBytes), total: mb(dl.totalBytes) })
              : dl.phase === 'error'
                ? t('settings.electron.desc-failed', { error: dl.error || t('settings.clone.eng.not-ready-unknown') })
                : t('settings.electron.desc-default'),
        children: !info || exe || downloading ? null : MiniBtn({
          text: dl.phase === 'error' ? t('settings.electron.btn-retry') : t('settings.electron.btn-download'),
          title: t('settings.electron.btn-title'),
          disabled: busy,
          onClick: start,
        }),
      })
    }
    // 桌面外观卡：先建好空壳，用户要加哪些桌面设置选项随时说，我往里填。
    function DeskCard(st, set) {
      const wOn = st.deskWallpaperEnabled === true
      const gOn = st.deskGlassEnabled === true
      const bOn = st.deskBubbleEnabled === true
      const aOn = st.deskAvatarEnabled === true
      return Card({
        icon: '🖥️',
        title: t('settings.card.desk'),
        children: [
          // ① 对话背景壁纸
          Row({ label: t('settings.desk.wallpaper'), desc: t('settings.desk.wallpaper-desc'), children: Switch({ value: wOn, onChange: (v) => set('deskWallpaperEnabled', v) }) }),
          Row({ label: t('settings.desk.wallpaper-img'), desc: t('settings.desk.wallpaper-img-desc'), disabled: !wOn, children: ImgPick({ slot: 'wallpaper', fit: st.deskWallpaperFit, value: st.deskWallpaperImage || '', label: t('settings.desk.wallpaper-img-label'), onChange: (v) => set('deskWallpaperImage', v) }) }),
          Row({ label: t('settings.desk.wallpaper-fit'), desc: t('settings.desk.wallpaper-fit-desc'), disabled: !wOn, children: Sel({ value: st.deskWallpaperFit || 'cover', options: [{ value: 'cover', label: t('settings.desk.wallpaper-fit-cover') }, { value: 'contain', label: t('settings.desk.wallpaper-fit-contain') }, { value: 'original', label: t('settings.desk.wallpaper-fit-original') }], onChange: (v) => set('deskWallpaperFit', v) }) }),
          Row({ label: t('settings.desk.wallpaper-blur'), desc: t('settings.desk.wallpaper-blur-desc'), disabled: !wOn, children: Slide({ min: 0, max: 40, step: 1, value: st.deskWallpaperBlur ?? 0, fmt: (v) => v + 'px', onChange: (v) => set('deskWallpaperBlur', v) }) }),
          Row({ label: t('settings.desk.wallpaper-scrim'), desc: t('settings.desk.wallpaper-scrim-desc'), disabled: !wOn, children: Slide({ min: 0, max: 80, step: 5, value: st.deskWallpaperScrim ?? 20, fmt: (v) => v + '%', onChange: (v) => set('deskWallpaperScrim', v) }) }),
          // ② 界面液态玻璃
          Row({ label: t('settings.desk.glass'), desc: t('settings.desk.glass-desc'), children: Switch({ value: gOn, onChange: (v) => set('deskGlassEnabled', v) }) }),
          Row({ label: t('settings.desk.glass-blur'), disabled: !gOn, children: Slide({ min: 0, max: 40, step: 1, value: st.deskGlassBlur ?? 14, fmt: (v) => v + 'px', onChange: (v) => set('deskGlassBlur', v) }) }),
          Row({ label: t('settings.desk.glass-opacity'), desc: t('settings.desk.glass-opacity-desc'), disabled: !gOn, children: Slide({ min: 0, max: 100, step: 5, value: st.deskGlassOpacity ?? 55, fmt: (v) => v + '%', onChange: (v) => set('deskGlassOpacity', v) }) }),
          Row({ label: t('settings.desk.glass-tint'), desc: t('settings.desk.glass-tint-desc'), disabled: !gOn, children: ColorRow({ value: st.deskGlassTint || '#0a0d16', onChange: (v) => set('deskGlassTint', v) }) }),
          // ②.5 消息 3D 磨砂
          Row({ label: t('settings.desk.frost'), desc: t('settings.desk.frost-desc'), children: Switch({ value: bOn, onChange: (v) => set('deskBubbleEnabled', v) }) }),
          Row({ label: t('settings.desk.frost-blur'), desc: t('settings.desk.frost-blur-desc'), disabled: !bOn, children: Slide({ min: 0, max: 40, step: 1, value: st.deskBubbleBlur ?? 16, fmt: (v) => v + 'px', onChange: (v) => set('deskBubbleBlur', v) }) }),
          Row({ label: t('settings.desk.frost-depth'), desc: t('settings.desk.frost-depth-desc'), disabled: !bOn, children: Slide({ min: 0, max: 30, step: 1, value: st.deskBubbleDepth ?? 14, fmt: (v) => v + 'px', onChange: (v) => set('deskBubbleDepth', v) }) }),
          Row({ label: t('settings.desk.frost-border'), desc: t('settings.desk.frost-border-desc'), disabled: !bOn, children: Slide({ min: 0, max: 3, step: 1, value: st.deskBubbleBorder ?? 1, fmt: (v) => v + 'px', onChange: (v) => set('deskBubbleBorder', v) }) }),
          Row({ label: t('settings.desk.frost-composer'), desc: t('settings.desk.frost-composer-desc'), disabled: !bOn, children: Slide({ min: 0, max: 100, step: 2, value: st.deskBubbleComposerOpacity ?? 18, fmt: (v) => v + '%', onChange: (v) => set('deskBubbleComposerOpacity', v) }) }),
          Row({ label: t('settings.desk.frost-composer-color'), disabled: !bOn, children: ColorRow({ value: st.deskBubbleComposerTint || '#ffffff', onChange: (v) => set('deskBubbleComposerTint', v) }) }),
          Row({ label: t('settings.desk.frost-me'), desc: t('settings.desk.frost-me-desc'), disabled: !bOn, children: Slide({ min: 0, max: 100, step: 2, value: st.deskBubbleMeOpacity ?? 25, fmt: (v) => v + '%', onChange: (v) => set('deskBubbleMeOpacity', v) }) }),
          Row({ label: t('settings.desk.frost-me-color'), disabled: !bOn, children: ColorRow({ value: st.deskBubbleMeTint || '#ffffff', onChange: (v) => set('deskBubbleMeTint', v) }) }),
          Row({ label: t('settings.desk.frost-ai'), desc: t('settings.desk.frost-ai-desc'), disabled: !bOn, children: Slide({ min: 0, max: 100, step: 2, value: st.deskBubbleAiOpacity ?? 12, fmt: (v) => v + '%', onChange: (v) => set('deskBubbleAiOpacity', v) }) }),
          Row({ label: t('settings.desk.frost-ai-color'), disabled: !bOn, children: ColorRow({ value: st.deskBubbleAiTint || '#ffffff', onChange: (v) => set('deskBubbleAiTint', v) }) }),
          Row({ label: t('settings.desk.frost-side'), desc: t('settings.desk.frost-side-desc'), disabled: !bOn, children: Slide({ min: 0, max: 40, step: 1, value: st.deskBubbleSideBlur ?? st.deskBubbleBlur ?? 16, fmt: (v) => v + 'px', onChange: (v) => set('deskBubbleSideBlur', v) }) }),
          Row({ label: t('settings.desk.frost-side-opacity'), desc: t('settings.desk.frost-side-opacity-desc'), disabled: !bOn, children: Slide({ min: 0, max: 100, step: 2, value: st.deskBubbleSideOpacity ?? 30, fmt: (v) => v + '%', onChange: (v) => set('deskBubbleSideOpacity', v) }) }),
          Row({ label: t('settings.desk.frost-side-color'), disabled: !bOn, children: ColorRow({ value: st.deskBubbleSideTint || '#ffffff', onChange: (v) => set('deskBubbleSideTint', v) }) }),
          Row({ label: t('settings.desk.frost-new'), desc: t('settings.desk.frost-new-desc'), disabled: !bOn, children: Slide({ min: 0, max: 100, step: 2, value: st.deskBubbleNewOpacity ?? 30, fmt: (v) => v + '%', onChange: (v) => set('deskBubbleNewOpacity', v) }) }),
          Row({ label: t('settings.desk.frost-new-color'), disabled: !bOn, children: ColorRow({ value: st.deskBubbleNewTint || '#ffffff', onChange: (v) => set('deskBubbleNewTint', v) }) }),
          // ③ 会话头像
          Row({ label: t('settings.desk.avatar'), desc: t('settings.desk.avatar-desc'), children: Switch({ value: aOn, onChange: (v) => set('deskAvatarEnabled', v) }) }),
          Row({ label: t('settings.desk.avatar-me'), desc: t('settings.desk.avatar-me-desc'), disabled: !aOn, children: ImgPick({ slot: 'avatar-me', fit: st.deskAvatarFit, value: st.deskAvatarMe || '', label: t('settings.desk.avatar-me-label'), onChange: (v) => set('deskAvatarMe', v) }) }),
          Row({ label: t('settings.desk.avatar-ai'), desc: t('settings.desk.avatar-ai-desc'), disabled: !aOn, children: ImgPick({ slot: 'avatar-assistant', fit: st.deskAvatarFit, value: st.deskAvatarAssistant || '', label: t('settings.desk.avatar-ai-label'), onChange: (v) => set('deskAvatarAssistant', v) }) }),
          Row({ label: t('settings.desk.avatar-size'), disabled: !aOn, children: Slide({ min: 24, max: 64, step: 2, value: st.deskAvatarSize ?? 36, fmt: (v) => v + 'px', onChange: (v) => set('deskAvatarSize', v) }) }),
          Row({ label: t('settings.desk.avatar-radius'), desc: t('settings.desk.avatar-radius-desc'), disabled: !aOn, children: Slide({ min: 0, max: 32, step: 2, value: st.deskAvatarRadius ?? 18, fmt: (v) => v + 'px', onChange: (v) => set('deskAvatarRadius', v) }) }),
          Row({ label: t('settings.desk.avatar-fit'), desc: t('settings.desk.avatar-fit-desc'), disabled: !aOn, children: Sel({ value: st.deskAvatarFit || 'cover', options: [{ value: 'cover', label: t('settings.desk.avatar-fit-cover') }, { value: 'contain', label: t('settings.desk.avatar-fit-contain') }], onChange: (v) => set('deskAvatarFit', v) }) }),
        ],
      })
    }
    // —— 环境体检灯——
    // 真组件（带 hooks），经 h() 挂在「声音」卡顶；4 秒轮一次，装环境/建音色时灯自己翻绿。
    // STT 转写体检面板：检测 DSH 自带 SenseVoice 装没装 → 没装一键装（调 DSH prepare，
    // 轮 phase 看进度）→ 装好录 3 秒测试转写通不通（走 /transcribe?raw=1 不发会话）。DSH 转写只有 CPU，无 GPU 选项。
    function SttPanel(props) {
      const [info, setInfo] = useState(null)
      const [busy, setBusy] = useState('')
      const [result, setResult] = useState('')
      const streamRef = useRef(null)
      useEffect(() => {
        let on = true
        const poll = () => fetch(PREFIX + '/stt/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { if (on) setInfo(d) }).catch(() => {})
        poll()
        const t = setInterval(poll, 3000)
        return () => { on = false; clearInterval(t) }
      }, [])
      const install = async () => {
        setBusy(t('settings.stt.busy-installing'))
        setResult('')
        try {
          const r = await fetch(PREFIX + '/stt/install', { method: 'POST' })
          const d = await r.json().catch(() => ({}))
          if (!r.ok || d.ok === false) setResult(t('settings.stt.result-install-failed', { error: d.error || 'HTTP ' + r.status }))
        } catch (e) {
          setResult(t('settings.stt.result-install-failed', { error: e?.message || e }))
        }
        setBusy('')
      }
      const test = async () => {
        if (streamRef.current || busy) return
        setBusy(t('settings.stt.busy-recording'))
        setResult('')
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
          streamRef.current = stream
          const chunks = []
          const mr = new MediaRecorder(stream, { mimeType: 'audio/webm' })
          mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data) }
          const done = new Promise((res) => { mr.onstop = res })
          mr.start()
          await new Promise((res) => setTimeout(res, 3000))
          mr.stop()
          stream.getTracks().forEach((t) => t.stop())
          streamRef.current = null
          await done
          const blob = new Blob(chunks, { type: 'audio/webm' })
          if (blob.size < 2000) { setResult(t('settings.stt.result-no-audio')); setBusy(''); return }
          setBusy(t('settings.stt.busy-transcribing'))
          const ab = await blob.arrayBuffer()
          const ac = new AudioContext({ sampleRate: 16000 })
          const decoded = await ac.decodeAudioData(ab)
          normalizeGain(decoded)
          const wav = encodeWav(decoded)
          ac.close()
          const r = await fetch(PREFIX + '/transcribe?raw=1', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: wav })
          const d = await r.json().catch(() => ({}))
          if (!r.ok) setResult(t('settings.stt.result-transcribe-failed', { error: d.error || 'HTTP ' + r.status }))
          else if (!d.text) setResult(t('settings.stt.result-empty'))
          else setResult(t('settings.stt.result-ok', { text: d.text }))
        } catch (e) {
          setResult(t('settings.stt.result-error', { error: e?.message || e }))
          if (streamRef.current) { streamRef.current.getTracks().forEach((t) => t.stop()); streamRef.current = null }
        } finally {
          setBusy('')
        }
      }
      const phase = info ? String(info.phase || '') : ''
      const ok = !!(info && info.ok)
      const downloading = phase === 'downloading'
      const failed = phase === 'failed'
      // 服务没挂载 = 用户没开 DSH 官方「语音输入」bundle（我们不再自带 STT）：不算「模型没装」，也不给一键安装
      // ——prepare() 是转写服务的方法，服务都没挂上没处调，只能指路让他先去开那个开关。
      const noService = phase === 'no-service'
      const pct = downloading && info.totalBytes ? Math.round((info.completedBytes / info.totalBytes) * 100) : 0
      const mb = (n) => (n / 1048576).toFixed(1)
      const badge = ok ? { text: t('settings.stt.badge-ready'), tone: 'ok' } : downloading ? { text: t('settings.stt.badge-downloading', { pct }) } : failed ? { text: t('settings.stt.badge-failed') } : noService ? { text: t('settings.stt.badge-disabled') } : info ? { text: t('settings.stt.badge-missing') } : { text: t('settings.stt.badge-checking') }
      return [
        Row({
          label: t('settings.stt.row-status'),
          badge: badge.text,
          badgeTone: badge.tone,
          desc: downloading
            ? t('settings.stt.desc-downloading', { done: mb(info.completedBytes), total: mb(info.totalBytes) })
            : ok
              ? t('settings.stt.desc-ready')
              : failed
                ? t('settings.stt.desc-failed', { error: info.message || t('settings.clone.eng.not-ready-unknown') })
                : noService
                  ? t('settings.stt.desc-no-service', { missing: info.missing || t('settings.stt.desc-no-service-default') })
                  : info
                    ? t('settings.stt.desc-not-downloaded')
                    : t('settings.stt.desc-checking'),
        }),
        !ok && !downloading && !noService ? Row({ label: t('settings.stt.row-install'), desc: t('settings.stt.row-install-desc'), children: MiniBtn({ text: busy === t('settings.stt.busy-installing') ? t('settings.stt.btn-install-busy') : t('settings.stt.btn-install'), disabled: !!busy, onClick: install }) }) : null,
        // 服务没挂载时 prepare() 根本没处调，按钮不出现，改成指路一行（去 DSH 实验性插件里开「语音输入」）。
        noService ? Row({ label: t('settings.stt.row-howto'), desc: t('settings.stt.row-howto-desc') }) : null,
        ok ? Row({ label: t('settings.stt.row-test'), desc: t('settings.stt.row-test-desc'), children: MiniBtn({ text: busy ? busy : t('settings.stt.btn-test'), disabled: !!busy, onClick: test }) }) : null,
        result ? Row({ label: t('settings.stt.row-result'), desc: result }) : null,
      ].filter(Boolean)
    }
    // TTS 语音合成面板：保留两个开关，其余字段照 Hermes——当前音色/引擎实际使用/推荐/空闲显存/量化档位/计算后端 + 保存合成配置按钮。
    function TtsPanel(props) {
      const st = props.st
      const set = props.set
      const [ts, setTs] = useState(null)
      const [quant, setQuant] = useState(String(st.ttsQuant || 'auto'))
      const [device, setDevice] = useState(String(st.ttsDevice || 'auto'))
      // 念读稳定度/模型常驻：跟量化档同一颗「保存合成配置」按钮，保存后要等新引擎进程。
      const [temp, setTemp] = useState(String(st.ttsTemperature ?? 0.3))
      //  新加「即时退 · 0 秒」这档 ⇒ **0 是真值不能当空**：一律用 `??`（只有没填才兜 300），
      // 存成 0 时面板必须显示 0、 dirty 判断不能误报「有改动未保存」。
      const resNow = () => String(st.ttsResidentSec ?? 300)
      const [resident, setResident] = useState(resNow())
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)
      useEffect(() => {
        let on = true
        const pull = () => fetch(PREFIX + '/tts/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { if (on) setTs(d) }).catch(() => {})
        pull()
        const t = setInterval(pull, 4000)
        return () => { on = false; clearInterval(t) }
      }, [])
      const dirty = quant !== String(st.ttsQuant || 'auto') || device !== String(st.ttsDevice || 'auto')
        || temp !== String(st.ttsTemperature ?? 0.3) || resident !== resNow()
      const save = () => {
        if (!dirty || busy) return
        setBusy(true)
        setNote(t('settings.status.saving'))
        set('ttsQuant', quant)
        set('ttsDevice', device)
        if (temp !== String(st.ttsTemperature ?? 0.3)) set('ttsTemperature', Number(temp))
        if (resident !== resNow()) set('ttsResidentSec', Number(resident))
        setTimeout(() => { setBusy(false); setNote(t('settings.tts.note-saved')) }, 700)
      }
      const rec = ts && ts.recommend
      const hasNv = !!(ts && ts.hasNvidia)
      const freeVram = ts ? ts.freeVram : null
      // 「引擎实际使用」把档位/后端 + 温度和常驻一起显示（/tts/status 回显的是真会下发给引擎的值，
      // 用户改完不用猜到底吃进去没有）
      const selected = [(ts && ts.selected) || 'auto',
        ts && ts.temperature != null ? t('settings.tts.selected-temp', { temp: ts.temperature }) : '',
        ts && ts.residentSec != null ? t('settings.tts.selected-resident', { sec: ts.residentSec }) : ''].filter(Boolean).join(' · ')
      const voiceName = ts ? String(ts.voice || ts.defaultVoice || '').trim() : ''
      const vt = String((ts && ts.variant) || st.ttsVoiceVariant || 'base').split('|')[0]
      const curVoice = vt === 'customvoice'
        ? (String(st.ttsSpeaker || '').trim() ? t('settings.tts.cur-speaker', { name: String(st.ttsSpeaker).trim() }) : t('settings.tts.cur-speaker-none'))
        : vt === 'voicedesign'
          ? (String(st.ttsInstruct || '').trim() ? t('settings.tts.cur-design', { text: String(st.ttsInstruct).trim() }) : t('settings.tts.cur-design-none'))
          : (voiceName ? t('settings.tts.cur-clone', { name: voiceName }) : t('settings.tts.cur-system'))
      // 静默执行总闸（m01914 定案）：打开＝念读相关开关/档位全变灰（数值保留、关掉恢复）
      const si = st.silentMode === true
      return Card({
        icon: '🔊',
        title: t('settings.tts.card-title'),
        children: [
          Row({ label: t('settings.quick.silent'), desc: t('settings.tts.row-silent-desc'), children: Switch({ value: si, onChange: (v) => set('silentMode', v) }) }),
          Row({ label: t('settings.tts.row-enable'), desc: t('settings.tts.row-enable-desc'), disabled: si, children: Switch({ value: st.ttsEnabled !== false, disabled: si, onChange: (v) => set('ttsEnabled', v) }) }),
          Row({ label: t('settings.tts.row-replies'), desc: t('settings.tts.row-replies-desc'), disabled: si, children: Switch({ value: st.speakReplies !== false, disabled: si, onChange: (v) => set('speakReplies', v) }) }),
          // 回复念读语言（m03543 定案）：显式选择优先、auto 兜底界面语言；与桌宠菜单 voice.lang 同一配置键联动。
          Row({ label: t('settings.tts.row-reply-lang'), desc: t('settings.tts.row-reply-lang-desc'), disabled: si, children: Sel({ value: String(st.ttsReplyLang || 'auto'), disabled: si, options: [{ value: 'auto', label: t('settings.tts.lang-auto') }, { value: 'zh', label: '中文' }, { value: 'en', label: 'English' }, { value: 'ja', label: '日本語' }, { value: 'es', label: 'Español' }, { value: 'fr', label: 'Français' }, { value: 'de', label: 'Deutsch' }, { value: 'ru', label: 'Русский' }, { value: 'pt', label: 'Português' }], onChange: (v) => set('ttsReplyLang', v) }) }),
          // 原来在「桌宠外观」卡里叫「回复怎么念给你听」，跟这卡的「念回复正文」撞名， 定案搬过来并改名。
          Row({ label: t('settings.tts.row-persona-mode'), desc: t('settings.tts.row-persona-mode-desc'), disabled: si, children: Sel({ value: st.replyPersonaMode || 'speak', disabled: si, options: [{ value: 'official', label: t('settings.tts.row-persona-mode-official') }, { value: 'speak', label: t('settings.tts.row-persona-mode-speak') }], onChange: (v) => set('replyPersonaMode', v) }) }),
          // 汇报详细度：把「照原样压短」升级成「她思考后汇报 + 给建议」，这里选长度骨架。
          Row({ label: t('settings.tts.row-detail'), desc: t('settings.tts.row-detail-desc'), disabled: si, children: Sel({ value: st.speakBriefDetail || 'standard', disabled: si, options: [{ value: 'brief', label: t('settings.tts.row-detail-brief') }, { value: 'standard', label: t('settings.tts.row-detail-standard') }, { value: 'expanded', label: t('settings.tts.row-detail-expanded') }], onChange: (v) => set('speakBriefDetail', v) }) }),
          Row({ label: t('settings.tts.row-wave'), desc: t('settings.tts.row-wave-desc'), disabled: si, children: Switch({ value: st.speakWave !== false, disabled: si, onChange: (v) => set('speakWave', v) }) }),
          Row({ label: t('settings.tts.row-speed'), desc: t('settings.tts.row-speed-desc'), disabled: si, children: Slide({ min: 0.6, max: 1.5, step: 0.05, value: Number(st.ttsSpeed ?? 1), fmt: (v) => Number(v).toFixed(2) + '×', disabled: si, onChange: (v) => set('ttsSpeed', v) }) }),
          // 正文晚点亮：
          // 拖动即时生效（volatile，跟「念读语速」同一挂法：set → loadCfg → cfgListeners 推新值 → 当场认领/交还）。
          Row({ label: t('settings.tts.row-reveal'), desc: t('settings.tts.row-reveal-desc'), children: Slide({ min: 0, max: 30, step: 1, value: Math.round(Number(st.replyRevealDelaySec ?? 0)), disabled: si, fmt: (v) => (Math.round(Number(v)) <= 0 ? t('settings.tts.row-reveal-none') : t('settings.tts.row-reveal-sec', { n: Math.round(Number(v)) })), onChange: (v) => set('replyRevealDelaySec', Math.round(Number(v))) }), disabled: si }),
          Row({ label: t('settings.tts.row-current'), desc: curVoice }),
          Row({ label: t('settings.tts.row-selected'), desc: selected }),
          rec ? Row({ label: t('settings.tts.row-recommend'), desc: rec.text, title: rec.reason }) : null,
          Row({ label: t('settings.tts.row-vram'), desc: hasNv ? (freeVram != null ? freeVram + ' MiB' : '—') : t('settings.tts.vram-nogpu') }),
          Row({ label: t('settings.tts.row-quant'), desc: t('settings.tts.row-quant-desc'), disabled: si, children: Sel({ value: quant, disabled: si, options: [{ value: 'auto', label: t('settings.tts.quant-auto') }, { value: 'q8_0', label: t('settings.tts.quant-q8') }, { value: 'q4_k_m', label: t('settings.tts.quant-q4') }], onChange: (v) => setQuant(v) }) }),
          Row({ label: t('settings.tts.row-device'), desc: t('settings.tts.row-device-desc'), disabled: si, children: Sel({ value: device, disabled: si, options: [{ value: 'auto', label: t('settings.tts.device-auto') }, { value: 'cuda', label: t('settings.tts.device-cuda') }, { value: 'cpu', label: t('settings.tts.device-cpu') }], onChange: (v) => setDevice(v) }) }),
          // 语速行不放这里：它是 volatile 即时生效项，跟上面两个开关挨在一起更顺手（见「念回复正文」下面那行）；
          // 下面三项（量化档/计算后端/念读稳定度/模型常驻）都要等新引擎进程，共用那颗「保存合成配置」按钮。
          Row({ label: t('settings.tts.row-temp'), desc: t('settings.tts.row-temp-desc'), disabled: si, children: Sel({ value: temp, disabled: si, options: [{ value: '0.15', label: t('settings.tts.temp-015') }, { value: '0.2', label: t('settings.tts.temp-02') }, { value: '0.3', label: t('settings.tts.temp-03') }, { value: '0.45', label: t('settings.tts.temp-045') }], onChange: (v) => setTemp(v) }) }),
          Row({ label: t('settings.tts.row-resident'), desc: t('settings.tts.row-resident-desc'), disabled: si, children: Sel({ value: resident, disabled: si, options: [{ value: '0', label: t('settings.tts.resident-0') }, { value: '15', label: t('settings.tts.resident-15') }, { value: '60', label: t('settings.tts.resident-60') }, { value: '300', label: t('settings.tts.resident-300') }, { value: '600', label: t('settings.tts.resident-600') }, { value: '1800', label: t('settings.tts.resident-1800') }], onChange: (v) => setResident(v) }) }),
          Row({ label: '', children: [
            MiniBtn({ text: busy ? t('settings.tts.btn-saving') : t('settings.tts.btn-save'), disabled: busy || !dirty, onClick: save }),
            dirty && !busy ? h('span', { style: { fontSize: 11, color: '#fbbf24' } }, t('settings.tts.dirty')) : null,
            note ? h('span', { style: { fontSize: 11, opacity: 0.7 } }, note) : null,
          ].filter(Boolean) }),
        ].filter(Boolean),
      })
    }
    function VoiceDoctor(props) {
      const st = props.st
      const setSub = props.setSub
      const [ts, setTs] = useState(null)
      const [stt, setStt] = useState(null)
      useEffect(() => {
        let on = true
        const load = () => {
          fetch(PREFIX + '/tts/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { if (on) setTs(d) }).catch(() => {})
          fetch(PREFIX + '/stt/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { if (on) setStt(d) }).catch(() => {})
        }
        load()
        const t = setInterval(load, 4000)
        return () => { on = false; clearInterval(t) }
      }, [])
      const lamps = [
        { ok: !!(ts && ts.pipOk), name: t('settings.doctor.lamp-deps'), hint: t('settings.doctor.hint-deps'), sub: 'clone' },
        (() => { const vt = String((ts && ts.variant) || st.ttsVoiceVariant || 'base').split('|')[0]; const ok = vt === 'customvoice' ? !!String(st.ttsSpeaker || '').trim() : vt === 'voicedesign' ? !!String(st.ttsInstruct || '').trim() : !!(ts && (ts.voices || []).length > 0 && ts.defaultVoice); const hint = vt === 'customvoice' ? t('settings.doctor.hint-speaker') : vt === 'voicedesign' ? t('settings.doctor.hint-design') : t('settings.doctor.hint-voice'); return { ok, name: t('settings.doctor.lamp-clone'), hint, sub: 'clone' } })(),
        { ok: !!(ts && ts.verified), name: t('settings.doctor.lamp-tts'), hint: t('settings.doctor.hint-tts'), sub: 'tts' },
        { ok: st.wakeWordEnabled !== false && String(st.wakeWord || '').trim() !== '', name: t('settings.quick.wake'), hint: t('settings.doctor.hint-wake'), sub: 'wake' },
        { ok: !!(stt && stt.ok), name: t('settings.doctor.lamp-stt'), hint: stt ? stt.missing || t('settings.doctor.hint-stt') : t('settings.stt.badge-checking'), sub: 'stt' },
      ]
      const lampRow = (L) =>
        h(
          'div',
          { key: L.name, style: { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 2px', borderTop: '1px solid rgba(127,127,127,.14)' } },
          L.ok
            ? h('span', { style: { width: 11, height: 11, borderRadius: '50%', background: '#16a34a', boxShadow: '0 0 7px rgba(22,163,74,.7)', flexShrink: 0 } })
            : h('span', { style: { color: '#dc3c3c', fontSize: 14, lineHeight: 1, width: 14, textAlign: 'center', flexShrink: 0 } }, '❌'),
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, L.name),
          h('span', { style: { flex: 1, minWidth: 0, fontSize: 12, opacity: L.ok ? 0.5 : 0.7, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, L.ok ? t('settings.doctor.ok') : L.hint),
          L.ok
            ? null
            : h(
                'button',
                { onClick: () => setSub && setSub(L.sub), style: { padding: '3px 10px', borderRadius: 7, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', border: '1px solid #fbbf24', background: 'transparent', color: 'inherit', flexShrink: 0 } },
                t('settings.doctor.fix'),
              ),
        )
      return h(
        'div',
        { style: { border: '1px solid rgba(127,127,127,.28)', borderRadius: 12, padding: '10px 14px', margin: '2px 0 12px' } },
        h('div', { style: { fontSize: 13.5, fontWeight: 700, padding: '2px 0 4px' } }, t('settings.doctor.title')),
        lamps.map(lampRow),
      )
    }

    // 01-26 03:12 改版：声音页 = 一张「声音」卡，卡内再分 4 个子页签：
    // 语音克隆 / TTS语音合成 / 唤醒词 / STT语音转写。子页签样式仿一级 TABS 胶囊。
    const VOICE_SUBS = () => [
      ['clone', t('settings.voice.sub.clone')],
      ['tts', t('settings.voice.sub.tts')],
      ['wake', t('settings.voice.sub.wake')],
      ['stt', t('settings.voice.sub.stt')],
    ]
    // 签名对齐调用处 CARDS[tab](st, set, upd, checkUpdate, fonts, voiceSub, setVoiceSub, pi)：
    // 03:12 那版写成 (st, set, sub, setSub)，结果 sub 收到的是 upd、setSub 收到的是 checkUpdate
    // ——子页签点了不切换（永远回落 clone），还会顺手触发一次检查更新。这里按位补正。
    // —— pinyin-pro 下载行（谐音兜底的可选依赖）——
    // 想要谐音识别的用户点一下下载 pinyin-pro；不下载的用户不受影响（只认上面填的精确唤醒词 + 变体）。
    // 状态走 /pinyin/status：installed=节点里有；loaded=本会话已成功 import（决定要不要重启）。
    function PinyinInstallRow() {
      const [info, setInfo] = useState(null)
      const [busy, setBusy] = useState(false)
      const [result, setResult] = useState('')
      useEffect(() => {
        let on = true
        const poll = () => fetch(PREFIX + '/pinyin/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject())).then((d) => { if (on) setInfo(d) }).catch(() => {})
        poll()
        const t = setInterval(poll, 5000)
        return () => { on = false; clearInterval(t) }
      }, [])
      const install = async () => {
        setBusy(true)
        setResult('')
        try {
          const r = await fetch(PREFIX + '/pinyin/install', { method: 'POST' })
          const d = await r.json().catch(() => ({}))
          if (!r.ok || d.ok === false) setResult(t('settings.pinyin.result-failed', { error: d.error || 'HTTP ' + r.status }))
          else if (d.loaded) setResult(t('settings.pinyin.result-loaded'))
          else setResult(t('settings.pinyin.result-restart'))
          setInfo((p) => ({ ...(p || {}), installed: true, loaded: !!d.loaded }))
        } catch (e) {
          setResult(t('settings.pinyin.result-failed', { error: e?.message || e }))
        }
        setBusy(false)
      }
      const installed = !!(info && info.installed)
      const loaded = !!(info && info.loaded)
      const badge = installed ? (loaded ? { text: t('settings.pinyin.badge-ready'), tone: 'ok' } : { text: t('settings.pinyin.badge-restart') }) : { text: t('settings.pinyin.badge-missing') }
      return [
        Row({
          label: t('settings.pinyin.row'),
          badge: badge.text,
          badgeTone: badge.tone,
          desc: installed
            ? loaded
              ? t('settings.pinyin.desc-ready-loaded')
              : t('settings.pinyin.desc-downloaded')
            : t('settings.pinyin.desc-default'),
        }),
        Row({
          label: ' ',
          children: MiniBtn({
            text: busy ? t('settings.pinyin.btn-busy') : installed ? t('settings.pinyin.btn-retry') : t('settings.pinyin.btn-download'),
            disabled: busy,
            onClick: install,
          }),
        }),
        result ? Row({ label: t('settings.pinyin.row-result'), desc: result }) : null,
      ].filter(Boolean)
    }

    function VoiceCard(st, set, _upd, _checkUpdate, _fonts, sub, setSub) {
      const cur = sub || 'clone'
      const SUBS = {
        clone: () => h(ClonePanel, { st, set, ui: { Card, Row, Switch, Sel, Txt, Area, MiniBtn } }),
        tts: () => h(TtsPanel, { st, set }),
        wake: () =>
          Card({
            icon: '📢',
            title: t('settings.doctor.lamp-wake'),
            children: [
              Row({ label: t('settings.wake.row-enable'), desc: t('settings.wake.row-enable-desc'), children: Switch({ value: st.wakeWordEnabled !== false, onChange: (v) => set('wakeWordEnabled', v) }) }),
              Row({ label: t('settings.wake.title'), badge: String(st.wakeWord || '').trim() ? t('settings.wake.badge-on') : t('settings.wake.badge-empty'), badgeTone: String(st.wakeWord || '').trim() ? 'ok' : 'warn', desc: t('settings.wake.row-word-desc'), children: TxtCommit({ value: st.wakeWord || '', w: 120, placeholder: '', onChange: (v) => set('wakeWord', v) }) }),
              Row({ label: t('settings.wake.row-variants'), badge: t('settings.wake.badge-on'), badgeTone: 'ok', desc: t('settings.wake.row-variants-desc'), children: TxtCommit({ value: st.wakeWordVariants || '', w: 200, placeholder: t('settings.wake.variants-placeholder'), onChange: (v) => set('wakeWordVariants', v) }) }),
              h(PinyinInstallRow, {}),
              // 唤醒后会话模式
              Row({
                label: t('menu.voice.mode'),
                badge: t('settings.wake.badge-instant'),
                badgeTone: 'ok',
                desc: t('settings.wake.row-mode-desc'),
                children: h(
                  'div',
                  { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  [['once', t('menu.mode.once')], ['chat', t('menu.mode.chat')]].map(([k, n]) =>
                    h(
                      'button',
                      {
                        key: k,
                        onClick: () => set('wakeMode', k),
                        style: {
                          padding: '6px 14px',
                          borderRadius: 9,
                          fontSize: 12.5,
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                          border: (st.wakeMode || 'once') === k ? '1px solid ' + ACCENT : '1px solid rgba(127,127,127,.35)',
                          background: (st.wakeMode || 'once') === k ? 'color-mix(in srgb, ' + ACCENT + ' 14%, transparent)' : 'transparent',
                          color: (st.wakeMode || 'once') === k ? '#fff' : 'inherit',
                          opacity: (st.wakeMode || 'once') === k ? 1 : 0.65,
                        },
                      },
                      n,
                    ),
                  ),
                ),
              }),
              st.wakeMode === 'chat' &&
                Row({ label: t('settings.wake.row-stop'), desc: t('settings.wake.row-stop-desc'), children: TxtCommit({ value: st.stopWords || '', w: 300, placeholder: t('settings.wake.stop-placeholder'), onChange: (v) => set('stopWords', v) }) }),
              st.wakeMode === 'chat' &&
                Row({ label: t('settings.wake.row-idle'), desc: t('settings.wake.row-idle-desc'), children: TxtCommit({ value: String(st.chatIdleSec ?? 30), w: 70, num: true, onChange: (n) => set('chatIdleSec', Number.isFinite(n) && n >= 0 ? n : 30) }) }),
              Row({ label: t('settings.wake.row-engine'), badge: t('settings.wake.badge-engine'), badgeTone: 'ok', desc: t('settings.wake.row-engine-desc'), children: Sel({ value: 'sensevoice', options: [{ value: 'sensevoice', label: t('settings.wake.engine-opt-sensevoice') }, { value: 'sherpa-kws', label: t('settings.wake.engine-opt-sherpa') }], onChange: () => {} }) }),
              Row({ label: t('settings.wake.row-antifalse'), desc: t('settings.wake.row-antifalse-desc') }),
              Row({ label: t('settings.wake.row-sens'), desc: t('settings.wake.row-sens-desc'), children: TxtCommit({ value: String(st.wakeVadLevel ?? 0.004), w: 70, num: true, onChange: (n) => set('wakeVadLevel', n > 0 ? n : 0.004) }) }),
            ],
          }),
        stt: () =>
          Card({
            icon: '🎙️',
            title: t('settings.sttcard.title'),
            children: [
              Row({ label: t('settings.sttcard.row-timers'), desc: t('settings.sttcard.row-timers-desc') }),
              Row({ label: t('settings.sttcard.row-mic'), desc: t('settings.sttcard.row-mic-desc'), children: Switch({ value: st.micEnabled !== false, onChange: (v) => set('micEnabled', v) }) }),
              Row({ label: t('settings.sttcard.row-engine'), desc: t('settings.sttcard.row-engine-desc'), children: Sel({ value: st.sttEngine || 'sensevoice', options: [{ value: 'sensevoice', label: 'SenseVoice' }], onChange: (v) => set('sttEngine', v) }) }),
              Row({ label: t('settings.sttcard.row-max'), desc: t('settings.sttcard.row-max-desc'), children: Txt({ value: String(st.vadMaxSec ?? 60), w: 70, onChange: (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); set('vadMaxSec', n > 0 ? Math.min(n, 120) : 60) } }) }),
              Row({ label: t('settings.sttcard.row-silence'), desc: t('settings.sttcard.row-silence-desc'), children: Txt({ value: String(st.vadSilenceSec ?? 3), w: 70, onChange: (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); set('vadSilenceSec', n > 0 ? n : 3) } }) }),
              Row({ label: t('settings.sttcard.row-novoice'), desc: t('settings.sttcard.row-novoice-desc'), children: Txt({ value: String(st.vadNovoiceSec ?? 8), w: 70, onChange: (v) => { const n = parseInt(String(v).replace(/\D/g, ''), 10); set('vadNovoiceSec', n > 0 ? n : 8) } }) }),
              Row({ label: t('settings.sttcard.row-wave'), desc: t('settings.sttcard.row-wave-desc'), children: Sel({ value: st.waveStyle || 'official', options: [{ value: 'official', label: t('settings.sttcard.wave-official') }, { value: 'mirror', label: t('settings.sttcard.wave-mirror') }, { value: 'smooth', label: t('settings.sttcard.wave-smooth') }, { value: 'ripple', label: t('settings.sttcard.wave-ripple') }, { value: 'spectrum', label: t('settings.sttcard.wave-spectrum') }, { value: 'aurora', label: t('settings.sttcard.wave-aurora') }], onChange: (v) => set('waveStyle', v) }) }),
              h(SttPanel, { st }),
            ],
          }),
      }
      return [
        Card({
          icon: '🎤',
          title: t('settings.card.voice'),
          children: [
            h(VoiceDoctor, { st, setSub }),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap', padding: '2px 0 10px' } },
              VOICE_SUBS().map(([k, n]) =>
                h(
                  'button',
                  {
                    key: k,
                    onClick: () => setSub(k),
                    style: {
                      padding: '6px 14px',
                      borderRadius: 9,
                      fontSize: 12.5,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      border: cur === k ? '1px solid ' + ACCENT : '1px solid rgba(127,127,127,.35)',
                      background: cur === k ? 'color-mix(in srgb, ' + ACCENT + ' 14%, transparent)' : 'transparent',
                      color: cur === k ? '#fff' : 'inherit',
                      opacity: cur === k ? 1 : 0.65,
                    },
                  },
                  n,
                ),
              ),
            ),
          ],
        }),
        (SUBS[cur] || SUBS.clone)(),
      ]
    }

    function BehaviorCard(st, set) {
      const flags = (st.interactionFlags || '').split(',').filter(Boolean)
      const setFlag = (k) => set('interactionFlags', (flags.includes(k) ? flags.filter((x) => x !== k) : [...flags, k]).join(','))
      return Card({
        icon: '🎈',
        title: t('menu.behavior.engine'),
        badge: t('settings.card.behavior-badge'),
        children: [
          Row({ label: t('settings.behavior.row-enable'), desc: t('settings.behavior.row-enable-desc'), children: Switch({ value: st.behaviorEngineEnabled !== false, onChange: (v) => set('behaviorEngineEnabled', v) }) }),
          Row({
            label: t('settings.behavior.row-flags'),
            desc: t('settings.behavior.row-flags-desc'),
            children: h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px', justifyContent: 'flex-end' } },
              FLAGS().map(([k, n]) =>
                h(
                  'label',
                  {
                    key: k,
                    title: SOON[k] ? t('settings.behavior.flag-soon-title') : '',
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 13,
                      cursor: SOON[k] ? 'not-allowed' : 'pointer',
                      opacity: SOON[k] ? 0.45 : 1,
                    },
                  },
                  h('input', {
                    type: 'checkbox',
                    checked: flags.includes(k),
                    disabled: !!SOON[k],
                    onChange: () => setFlag(k),
                    style: { accentColor: ACCENT },
                  }),
                  n,
                ),
              ),
            ),
          }),
          Row({ label: t('menu.behavior.level'), desc: t('settings.behavior.row-level-desc'), children: Sel({ value: st.activityLevel || 'normal', options: [{ value: 'calm', label: t('settings.behavior.level-calm') }, { value: 'normal', label: t('settings.behavior.level-normal') }, { value: 'lively', label: t('settings.behavior.level-lively') }, { value: 'off', label: t('common.close') }], onChange: (v) => set('activityLevel', v) }) }),
          Row({ label: t('settings.behavior.row-idlespeak'), desc: t('settings.behavior.row-idlespeak-desc'), children: Switch({ value: st.idleSpeakLines !== false, onChange: (v) => set('idleSpeakLines', v) }) }),
          Row({ label: t('settings.behavior.row-quiet'), desc: t('settings.behavior.row-quiet-desc'), children: Txt({ value: st.quietHours || '', w: 140, placeholder: t('settings.behavior.quiet-placeholder'), onChange: (v) => set('quietHours', v) }) }),
          Row({ label: t('settings.behavior.row-cooldown'), children: Slide({ min: 10, max: 600, step: 10, value: st.proactiveCooldownSec ?? 120, fmt: (v) => v + 's', onChange: (v) => set('proactiveCooldownSec', v) }) }),
          Row({ label: t('settings.behavior.row-idle'), desc: t('settings.behavior.row-idle-desc'), children: Slide({ min: 30, max: 1800, step: 30, value: Math.min(1800, Math.max(30, Number(st.proactiveIdleSec) || 180)), fmt: (v) => t('settings.behavior.idle-fmt', { n: Math.round(v) }), onChange: (v) => set('proactiveIdleSec', v) }) }),
          Row({ label: t('settings.behavior.row-speakproactive'), desc: t('settings.behavior.row-speakproactive-desc'), disabled: st.silentMode === true, children: Switch({ value: st.speakProactive !== false, disabled: st.silentMode === true, onChange: (v) => set('speakProactive', v) }) }),
          Row({ label: t('menu.behavior.llm-lines'), desc: t('settings.behavior.row-llm-desc'), children: Switch({ value: st.llmLinesEnabled !== false, onChange: (v) => set('llmLinesEnabled', v) }) }),
          Row({ label: t('settings.behavior.row-budget'), children: Slide({ min: 1, max: 30, step: 1, value: st.llmLineBudgetPerHour ?? 6, onChange: (v) => set('llmLineBudgetPerHour', v) }) }),
          Row({ label: t('settings.behavior.row-maxtokens'), desc: t('settings.behavior.row-maxtokens-desc'), children: Slide({ min: 128, max: 32000, step: 128, value: Math.min(32000, Math.max(128, Number(st.llmMaxTokens) || 4096)), fmt: (v) => t('settings.behavior.maxtokens-fmt', { n: v }), onChange: (v) => set('llmMaxTokens', v) }) }),
          Row({ label: t('settings.behavior.row-effort'), desc: t('settings.behavior.row-effort-desc'), children: Sel({ value: String(st.llmEffortHint || 'auto'), options: [{ value: 'auto', label: t('settings.behavior.effort-auto') }, { value: 'on', label: t('settings.behavior.effort-on') }, { value: 'off', label: t('settings.behavior.effort-off') }], onChange: (v) => set('llmEffortHint', v) }) }),
        ],
      })
    }
    function MoreCard(st, set, _upd, _checkUpdate, _fonts, _voiceSub, _setVoiceSub, _pi, _personaDraft, _setPersonaDraft, _importPersona, _savePersona, _restorePersona, pullBalance) {
      return Card({
        icon: '🔧',
        title: t('settings.card.more'),
        children: [
          Row({
            label: t('settings.more.row-city'),
            desc: t('settings.more.row-city-desc'),
            children: Txt({ value: st.weatherCity || '', w: 120, placeholder: t('settings.more.city-placeholder'), onChange: (v) => set('weatherCity', v) }),
          }),
          Row({
            label: t('settings.more.row-interval'),
            desc: t('settings.more.row-interval-desc'),
            children: Sel({
              value: String(st.weatherIntervalMin ?? 180),
              options: [
                { value: '0', label: t('settings.behavior.level-off') },
                { value: '60', label: t('settings.more.interval-60') },
                { value: '120', label: t('settings.more.interval-120') },
                { value: '180', label: t('settings.more.interval-180') },
                { value: '240', label: t('settings.more.interval-240') },
                { value: '360', label: t('settings.more.interval-360') },
              ],
              onChange: (v) => set('weatherIntervalMin', Number(v)),
            }),
          }),
          // 当前余额一行（m00822）：开面板先亮 host 缓存的最近数字；「立即查」现拉后只就地改这行，不弹气泡不念。
          Row({
            label: t('settings.more.row-balance'),
            desc: st.hasDeepseekKey === false ? t('settings.more.row-balance-desc-nokey') : (st.balanceText || t('settings.more.row-balance-desc-never')),
            disabled: st.hasDeepseekKey === false,
            children: MiniBtn({ text: t('settings.more.btn-balance-now'), disabled: st.hasDeepseekKey === false, onClick: pullBalance }),
          }),
          Row({
            label: t('menu.more.balance'),
            desc: t('settings.more.row-balance-broadcast-desc') + (st.hasDeepseekKey === false ? t('settings.more.row-balance-broadcast-desc-nokey') : ''),
            disabled: st.hasDeepseekKey === false,
            children: Switch({ value: st.balanceEnabled === true, onChange: (v) => set('balanceEnabled', v), disabled: st.hasDeepseekKey === false }),
          }),
          Row({
            label: t('settings.more.row-balance-interval'),
            desc: t('settings.more.row-balance-interval-desc'),
            disabled: st.hasDeepseekKey === false,
            children: Sel({
              value: String(st.balanceIntervalMin ?? 360),
              options: [
                { value: '60', label: t('settings.more.binterval-60') },
                { value: '180', label: t('settings.more.binterval-180') },
                { value: '360', label: t('settings.more.binterval-360') },
                { value: '720', label: t('settings.more.binterval-720') },
                { value: '1440', label: t('settings.more.binterval-1440') },
              ],
              onChange: (v) => set('balanceIntervalMin', Number(v)),
              disabled: st.hasDeepseekKey === false,
            }),
          }),
          Row({
            label: t('menu.more.subagents'),
            desc: t('settings.more.row-subagents-desc'),
            children: Switch({ value: st.includeSubagents === true, onChange: (v) => set('includeSubagents', v) }),
          }),
        ],
      })
    }
    // 「关于」页：介绍 + 版本 + 检查更新。无 hooks（被当函数调用），更新状态由 SettingsSection 持有。
    function AboutCard(st, set, upd, checkUpdate) {
      // GitHub 仓库发布后把地址填这里：星标按钮跳转 + 更新源都对齐它。
      const REPO_URL = 'https://github.com/LuuMoss/dsh-yache-pet'
      const feat = (t, ok) =>
        h(
          'div',
          { key: t, style: { display: 'flex', gap: 8, fontSize: 13, padding: '3px 0' } },
          h('span', {}, ok ? '✅' : '🧭'),
          h('span', { style: { opacity: ok ? 0.9 : 0.6 } }, t),
        )
      let updMsg = h('span', { style: { fontSize: 12.5, opacity: 0.55 } }, t('settings.about.upd-never'))
      if (upd && upd.checking) updMsg = h('span', { style: { fontSize: 12.5, opacity: 0.7 } }, t('settings.about.upd-checking'))
      else if (upd && upd.hasUpdate) updMsg = h('span', { style: { fontSize: 12.5, color: '#fbbf24', fontWeight: 600, cursor: 'pointer' }, title: t('settings.about.upd-open-title'), onClick: () => window.open(upd.url || (REPO_URL ? REPO_URL + '/releases/latest' : ''), '_blank') }, t('settings.about.upd-found', { v: upd.latest }) + (upd.notes ? ' · ' + upd.notes : '') + ' ⬇')
      else if (upd && upd.latest) updMsg = h('span', { style: { fontSize: 12.5, color: '#16a34a' } }, t('settings.about.upd-current', { v: upd.current }))
      else if (upd) updMsg = h('span', { style: { fontSize: 12.5, opacity: 0.55 } }, upd.note || t('settings.about.upd-source-missing'))
      return Card({
        icon: 'ℹ️',
        title: t('settings.card.about'),
        children: [
          h(
            'div',
            { style: { display: 'flex', gap: 10, alignItems: 'center', padding: '2px 0 10px' } },
            h('img', {
            src: PREFIX + '/icon',
            alt: t('settings.about.alt'),
            style: { width: 40, height: 40, borderRadius: 10, objectFit: 'contain', border: '0.5px solid rgba(255,255,255,0.12)', flexShrink: 0 },
          }),
            h(
              'div',
              {},
              h('div', { style: { fontSize: 15, fontWeight: 600 } }, t('settings.about.name')),
              h('div', { style: { fontSize: 12.5, opacity: 0.6, marginTop: 2 } }, t('settings.about.meta', { v: st._version || '0.1.0' })),
            ),
          ),
          h('div', { style: { fontSize: 13, fontWeight: 600, padding: '6px 0 4px' } }, t('settings.about.section')),
          feat(t('settings.about.feat1')),
          feat(t('settings.about.feat2')),
          feat(t('settings.about.feat3')),
          feat(t('settings.about.feat4'), false),
          feat(t('settings.about.feat5'), false),
          feat(t('settings.about.feat6'), false),
          h('div', { style: { fontSize: 12.5, opacity: 0.8, lineHeight: 1.7, padding: '10px 0 0' } }, t('settings.about.star-appeal')),
          h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', padding: '14px 0 2px' } },
            h(
              'button',
              {
                onClick: () => checkUpdate(),
                style: { padding: '7px 18px', borderRadius: 10, fontSize: 13.5, cursor: 'pointer', fontFamily: 'inherit', border: 'none', background: ACCENT, color: '#fff' },
              },
              t('settings.about.btn-check'),
            ),
            h(
              'button',
              {
                // 仓库发布后把 REPO_URL 填上就能点；现在先摆着。
                title: REPO_URL || t('settings.about.star-title-missing'),
                style: { padding: '7px 18px', borderRadius: 10, fontSize: 13.5, cursor: REPO_URL ? 'pointer' : 'default', fontFamily: 'inherit', border: '1px solid #fbbf24', background: 'transparent', color: '#fbbf24', opacity: REPO_URL ? 1 : 0.6 },
                onClick: () => { if (REPO_URL) window.open(REPO_URL, '_blank') },
              },
              t('settings.about.btn-star'),
            ),
            updMsg,
          ),
          h('div', { style: { fontSize: 11.5, opacity: 0.45, paddingTop: 6 } }, t('settings.about.update-note')),
          h(
            'div',
            { style: { fontSize: 12, opacity: 0.7, lineHeight: 1.7, paddingTop: 14, borderTop: '1px solid rgba(128,128,128,0.18)', marginTop: 12 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('settings.about.thanks')),
            h('div', {}, t('settings.about.thanks-pet')),
            h('div', { style: { marginTop: 4 } }, t('settings.about.thanks-voice')),
          ),
        ],
      })
    }
    // 设置面板主体：注册进 DSH 设置窗（settings.section）。真源=host（configEditor→patch），
    // localStorage 是 origin 级、DSH 重启换端口就清零，所以设置绝不能存 localStorage。
    function SettingsSection() {
      const [st, setSt] = useState(null)
      const [status, setStatus] = useState('')
      const [tab, setTab] = useState('appearance')
      const [voiceSub, setVoiceSub] = useState('clone') // 声音卡内 4 个子页签
      const [upd, setUpd] = useState(null)
      const [fonts, setFonts] = useState([])
      const [pi, setPi] = useState(null) // host GET /persona：当前人设来源 + 系统人设文件状态
      const [personaDraft, setPersonaDraft] = useState(null) // 人设框草稿：null=未初始化，loadPersona 后用 AGENT.md 内容填
      const dirty = useRef(null)
      const timer = useRef(0)
      const savedTimer = useRef(0)
      imgStatus = setStatus // ImgPick 在本作用域外定义，够不着 setState；上传图的进度/报错从这个口子说话
      const confirmArm = useRef(false) // 原生 confirm 被宿主禁掉时的「再点一次」武装标记
      const confirmTimer = useRef(0)
      // 人设状态单独拉：保存 personaMode/persona 之后要重拉，卡里的状态行才跟得上。
      // PUT 会让 host 重启本插件，那一瞬路由可能没接上，所以失败补一次延迟重试。
      const loadPersona = async (retry) => {
        try {
          const r = await fetch(PREFIX + '/persona', { cache: 'no-store' })
          if (r.ok) {
            const j = await r.json()
            setPi(j)
            // 草稿跟着 AGENT.md 走：打开设置/保存/恢复后都重拉，框里就是当前系统人设。
            setPersonaDraft(String((j.system && j.system.text) || ''))
            return
          }
        } catch {
          /* host 正在重启插件 */
        }
        if (!retry) setTimeout(() => void loadPersona(true), 900)
      }
      useEffect(() => {
        let dead = false
        fetch(PREFIX + '/settings', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : {}))
          .then((j) => {
            if (!dead) setSt((prev) => ({ ...(prev || {}), ...j }))
          })
          .catch(() => {})
        fetch(PREFIX + '/fonts', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : {}))
          .then((j) => {
            if (!dead && Array.isArray(j.fonts)) setFonts(j.fonts)
          })
          .catch(() => {})
        void loadPersona()
        return () => {
          dead = true
          clearTimeout(timer.current)
          clearTimeout(savedTimer.current)
        }
      }, [])
      const set = (k, v) => {
        setSt((prev) => ({ ...prev, [k]: v }))
        dirty.current = { ...(dirty.current || {}), [k]: v }
        setStatus(t('settings.tts.note-saving'))
        clearTimeout(timer.current)
        timer.current = setTimeout(async () => {
          const patch = dirty.current
          dirty.current = null
          try {
            const r = await fetch(PREFIX + '/settings', {
              method: 'PUT',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(patch),
            })
            if (!r.ok) throw new Error(String(r.status))
            setStatus(t('settings.status.saved'))
            // 01:26 修复：保存成功后重拉 /config——旧版 CFG 只在页面启动时加载一次，
            // 导致气泡宽高/字号等要重启 DSH 才看得见（host 端其实早已落盘新值）。
            // 22:45 竞态修复：volatile 编辑 PUT 秒回（实测 +3ms）
            // 但 host 落盘晚 ~200ms（+203ms 才见新值），立即重拉必吃旧快照 → 改延迟 900ms 只拉一次。
            setTimeout(() => void loadCfg(), 900)
            void loadPersona()
            clearTimeout(savedTimer.current)
            savedTimer.current = setTimeout(() => setStatus(''), 6000)
          } catch {
            setStatus(t('settings.status.save-failed'))
          }
        }, 500)
      }
      const checkUpdate = async () => {
        setUpd({ checking: true })
        try {
          const r = await fetch(PREFIX + '/update-check', { cache: 'no-store' })
          setUpd(await r.json())
        } catch {
          setUpd({ note: t('settings.about.upd-check-failed') })
        }
      }
      // 设置页「立即查」（m00822）：走 host /balance?quiet=1 现拉，只更新这行数字——不弹气泡不念读（m00826 定案）。
      const pullBalance = async () => {
        setStatus(t('settings.status.balance-checking'))
        try {
          const r = await fetch(PREFIX + '/balance?quiet=1', { cache: 'no-store' })
          const j = await r.json()
          setSt((prev) => ({ ...prev, balanceText: j.text || t('settings.status.balance-none') }))
          setStatus(t('settings.status.balance-updated'))
        } catch {
          setStatus(t('settings.status.balance-failed'))
        }
        clearTimeout(savedTimer.current)
        savedTimer.current = setTimeout(() => setStatus(''), 6000)
      }
      // 读入系统人设＝只把 AGENT.md 现值填进框，不写盘（清空了框想反悔、或想在它基础上改，都用它）。
      // 系统人设本身是空的就照实说空——填完框也是空的，她按裸模型念，不编一个内置人设糊弄。
      const importPersona = async () => {
        try {
          const r = await fetch(PREFIX + '/persona', { cache: 'no-store' })
          if (!r.ok) throw new Error(String(r.status))
          const j = await r.json()
          const sysText = String((j.system && j.system.text) || '')
          setPi(j)
          setPersonaDraft(sysText)
          setStatus(
            sysText
              ? t('settings.persona.status-imported', { chars: sysText.length })
              : t('settings.persona.status-empty-import', { file: (j.system && j.system.file) || 'AGENT.md' }),
          )
          clearTimeout(savedTimer.current)
          savedTimer.current = setTimeout(() => setStatus(''), 6000)
        } catch {
          setStatus(t('settings.persona.status-read-failed'))
        }
      }
      // 保存桌宠人设＝POST /persona/save 写回 AGENT.md（host 先备份再原子写）。不走 PUT /settings。
      // 护栏：这个框编辑的就是 DSH 全局人设文件，保存会影响所有会话；框里为空还会把人设清空。
      // 所以点保存必须先弹原生确认框，让主人当面点头；不点头一个字都不写（取消时 host 连备份都不会动）。
      const savePersona = async () => {
        const text = personaDraft == null ? String(st.persona || '') : personaDraft
        const file = (pi && pi.system && pi.system.file) || '~/.dsh/AGENT.md'
        const cur = (pi && pi.system && pi.system.chars) || 0
        const warn = !text.trim()
          ? t('settings.persona.confirm-empty', { file, cur })
          : t('settings.persona.confirm-overwrite', { file, cur, len: text.trim().length })
        // 原生 confirm：Electron/浏览器都支持；万一宿主把它禁了（不是函数），退回两次点击确认，绝不静默保存。
        let ok
        try {
          ok = typeof window.confirm === 'function' ? window.confirm(warn) : null
        } catch {
          ok = null
        }
        if (ok === null) {
          if (!confirmArm.current) {
            confirmArm.current = true
            setStatus(text.trim() ? t('settings.persona.arm-overwrite') : t('settings.persona.arm-empty'))
            clearTimeout(confirmTimer.current)
            confirmTimer.current = setTimeout(() => {
              confirmArm.current = false
              setStatus('')
            }, 6000)
            return
          }
          confirmArm.current = false
        }
        if (ok === false) {
          setStatus(t('settings.persona.status-canceled'))
          clearTimeout(confirmTimer.current)
          confirmTimer.current = setTimeout(() => setStatus(''), 6000)
          return
        }
        setStatus(t('settings.persona.status-saving'))
        try {
          const r = await fetch(PREFIX + '/persona/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          if (!r.ok) throw new Error(String(r.status))
          setStatus(t('settings.persona.status-saved'))
          void loadPersona()
          clearTimeout(savedTimer.current)
          savedTimer.current = setTimeout(() => setStatus(''), 6000)
        } catch {
          setStatus(t('settings.persona.status-save-failed'))
        }
      }
      // 恢复系统人设＝POST /persona/restore 把上次保存前的备份写回 AGENT.md。
      const restorePersona = async () => {
        // 同样是覆盖全局人设文件（把备份盖回去，现在这份就没了），所以也要当面点头。
        const rf = (pi && pi.system && pi.system.file) || '~/.dsh/AGENT.md'
        let rok
        try {
          rok = typeof window.confirm === 'function' ? window.confirm(t('settings.persona.confirm-restore', { file: rf, chars: (pi && pi.system && pi.system.chars) || 0 })) : null
        } catch {
          rok = null
        }
        if (rok === false) {
          setStatus(t('settings.persona.status-canceled'))
          return
        }
        if (rok === null && !confirmArm.current) {
          confirmArm.current = true
          setStatus(t('settings.persona.arm-restore'))
          clearTimeout(confirmTimer.current)
          confirmTimer.current = setTimeout(() => {
            confirmArm.current = false
            setStatus('')
          }, 6000)
          return
        }
        confirmArm.current = false
        setStatus(t('settings.persona.status-restoring'))
        try {
          const r = await fetch(PREFIX + '/persona/restore', { method: 'POST' })
          if (!r.ok) throw new Error(String(r.status))
          setStatus(t('settings.persona.status-restored'))
          void loadPersona()
          clearTimeout(savedTimer.current)
          savedTimer.current = setTimeout(() => setStatus(''), 6000)
        } catch {
          setStatus(t('settings.persona.status-restore-failed'))
        }
      }
      if (!st) return h('div', { style: { padding: 24, opacity: 0.6 } }, t('settings.panel.loading'))
      // 书签式子页（仿壁纸引擎设置面板）：一级标签切换，一页只看一摊事。
      const TABS = [
        ['appearance', t('settings.tab.appearance')],
        ['desk', t('settings.tab.desk')],
        ['voice', t('settings.tab.voice')],
        ['behavior', t('settings.tab.behavior')],
        ['more', t('menu.level.more')],
        ['about', t('settings.tab.about')],
      ]
      const CARDS = { appearance: AppearanceCard, desk: DeskCard, voice: VoiceCard, behavior: BehaviorCard, more: MoreCard, about: AboutCard }
      return h(
        'div',
        { style: { maxWidth: 760, padding: '4px 2px 24px' } },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', margin: '8px 0 14px' } },
          h(
            'div',
            {},
            h('div', { style: { fontSize: 19, fontWeight: 700 } }, t('settings.panel.title')),
            h('div', { style: { fontSize: 12.5, opacity: 0.55, marginTop: 4 } }, t('settings.panel.sub')),
          ),
          status ? h('div', { style: { fontSize: 12.5, color: status.indexOf('失败') >= 0 ? '#ef4444' : '#16a34a' } }, status) : null,
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 18px' } },
          TABS.map(([k, n]) =>
            h(
              'button',
              {
                key: k,
                onClick: () => setTab(k),
                style: {
                  padding: '7px 18px',
                  borderRadius: 10,
                  fontSize: 13.5,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  border: tab === k ? '1px solid ' + ACCENT : '1px solid rgba(127,127,127,.35)',
                  background: tab === k ? 'color-mix(in srgb, ' + ACCENT + ' 14%, transparent)' : 'transparent',
                  color: tab === k ? '#fff' : 'inherit',
                  opacity: tab === k ? 1 : 0.65,
                },
              },
              n,
            ),
          ),
        ),
        CARDS[tab](st, set, upd, checkUpdate, fonts, voiceSub, setVoiceSub, pi, personaDraft, setPersonaDraft, importPersona, savePersona, restorePersona, pullBalance),
      )
    }

    // 设置弹窗：右键菜单「设置…」打开；内容直接复用 SettingsSection（与设置窗「语音桌宠」分区同一组件、同一份配置）。
    // 独立 shell.overlay 注册（order 比 Pet 大=盖在其上），Pet 隐藏时也能开。
    function SettingsModal() {
      const [open, setOpen] = useState(settingsOpen)
      const dark = useDsDark() // 卡片底色/字色跟随 DSH 主题
      useEffect(() => {
        const cb = (v) => setOpen(v)
        settingsListeners.add(cb)
        return () => settingsListeners.delete(cb)
      }, [])
      if (!open) return null
      return h(
        'div',
        {
          style: { position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(0,0,0,0.45)', pointerEvents: 'auto' },
          onClick: closeSettings,
        },
        h(
          'div',
          {
            style: {
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 'min(820px, 94vw)',
              maxHeight: '88vh',
              overflowY: 'auto',
              background: dark ? '#1e2128' : 'rgba(255,255,255,0.98)',
              color: dark ? '#e5e7eb' : '#222',
              borderRadius: 14,
              boxShadow: '0 16px 48px rgba(0,0,0,0.3)',
              padding: '10px 26px 18px',
            },
            onClick: (e) => e.stopPropagation(),
          },
          h(
            'button',
            {
              style: {
                position: 'sticky',
                top: 6,
                float: 'right',
                zIndex: 2,
                width: 30,
                height: 30,
                borderRadius: 8,
                border: '1px solid color-mix(in srgb, currentColor 18%, transparent)',
                background: 'color-mix(in srgb, currentColor 8%, transparent)',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: 15,
                lineHeight: 1,
              },
              onClick: closeSettings,
              title: t('settings.more.interval-off'),
            },
            '✕',
          ),
          // 必须 createElement 当子组件渲染：直接 SettingsSection() 调用会把它的 9 个 hooks
          // 并进 SettingsModal 自己的 hooks 列表——宿主对条目做 memo/双渲染时 dispatcher 对不上，
          // 首帧就炸 React #300（slot entry crashed in 'shell.overlay'，Console 实测）。
          h(SettingsSection),
        ),
      )
    }

    // 十六进制色 → rgba 字符串（玻璃色调用；#rgb/#rrggbb 都收，解析不了退回深色）
    function hexToRgba(hex, a) {
      const s = String(hex || '').trim().replace('#', '')
      const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
      const n = parseInt(full, 16)
      if (full.length !== 6 || isNaN(n)) return 'rgba(10,13,22,' + a + ')'
      return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'
    }
    // —— 桌面外观渲染层：把壁纸/玻璃/头像真正画进 DSH 对话界面。
    // 常驻挂 shell.overlay（本体返回 null，只在 useEffect 里改 document），配置一变就重画。
    // 差异化于壁纸引擎：只垫一张静态图/GIF（不引 WebWallGL 引擎）、玻璃只挑三处关键面（非 8 面）。
    function DeskStyle() {
      const cfg = useConfig()
      useEffect(() => {
        const wall = cfg.deskWallpaperEnabled === true && !!cfg.deskWallpaperImage
        const glass = cfg.deskGlassEnabled === true
        const bubble = cfg.deskBubbleEnabled === true
        const avatar = cfg.deskAvatarEnabled === true
        let styleEl = document.getElementById('yache-desk-style')
        if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'yache-desk-style'; document.head.appendChild(styleEl) }
        let css = ''
        // 壁纸/玻璃在场→把 DSH 三层背景全打透（html/body 写死实色＋AppFrame/会话根读 --dsw-alias-bg-base），垫底壁纸层才透得出来
        if (wall || glass) {
          css += 'html,body{background:transparent !important;}'
          css += 'body{--dsw-alias-bg-base:transparent !important;}'
          // 原生标题栏透壁纸：DSH preload 的 syncWindowsAppearance 用探针读 --dsw-specific-sidebar-fill
          // 经 canvas 转 rgba() 后 IPC 重设 Electron 原生 titleBarOverlay 颜色（Muta…ent），
          // 故把它设透明→探针算出 rgba(0,0,0,0)→原生标题栏变透明露出壁纸。
          css += 'body{--dsw-specific-sidebar-fill:transparent !important;}'
          css += '[data-conversation-scroll],[data-conversation-content],[data-conversation-region]{background:transparent !important;}'
          // rc.2 会话根层 an3WzG_root[data-phase]（AppFrame 与 scroll 之间新插）写死 bg=--dsw-alias-bg-base，
          // body 变量打透后它仍被上层结构糊住 → 哈希无关按 data-phase 属性压掉
          css += '[data-phase]{background:transparent !important;}'
          // AppFrame 实色层是壁纸透不出的真凶：实测对话区往上唯一不透明层＝div.mP3x-q_frame rgb(27,27,28)。
          // mP3x-q 是 DSH 构建哈希（升级会变），故再用 JS 兜底打透"对话区往上第一个不透明背景层"，双保险。
          css += '.mP3x-q_frame{background:transparent !important;}'
          // 打透挡壁纸的实色面板（类名是 DSH 构建哈希，升级会变——CSS 只打当前已知层，JS 兜底覆盖全部）
          css += '.mP3x-q_sidebarCol,.mP3x-q_centerCol,.mP3x-q_mainPanel,.mP3x-q_bottomRow,.mP3x-q_overlayLayer{background:transparent !important;}'
          css += '.mP3x-q_bottomRow,.mP3x-q_sidebarCol{border-color:transparent !important;}'
        }
        // 液态玻璃：给对话区/输入卡/输入坞三处关键面加毛玻璃（模糊=糊掉背后壁纸，色调×不透明度=玻璃色）
        if (glass) {
          const blur = Math.max(0, Math.min(40, Number(cfg.deskGlassBlur) || 0))
          const op = Math.max(0, Math.min(100, Number(cfg.deskGlassOpacity) || 0)) / 100
          const tint = hexToRgba(cfg.deskGlassTint || '#0a0d16', op)
          const g = 'backdrop-filter:blur(' + blur + 'px) saturate(1.2);-webkit-backdrop-filter:blur(' + blur + 'px) saturate(1.2);background:' + tint + ' !important;'
          css += '[data-conversation-scroll],[data-composer-card],[data-composer-dock]{' + g + '}'
        }
        // 消息 3D 磨砂：四处关键面各自独立 透明深浅＋颜色；立体感＝外投影＋内高光/暗影＋高光描边
        let sideFrost = null
        let newFrost = null
        if (bubble) {
          const blur = Math.max(0, Math.min(40, Number(cfg.deskBubbleBlur) || 0))
          const depth = Math.max(0, Math.min(30, Number(cfg.deskBubbleDepth) || 0))
          const bw = Math.max(0, Math.min(3, Number(cfg.deskBubbleBorder) || 0))
          // 共用立体配方：外投影拉开层次，顶部内高光＋底部内暗影做"浮起磨砂盒"
          const box3d = 'box-shadow:0 ' + Math.round(depth / 2) + 'px ' + depth * 2 + 'px rgba(0,0,0,' + Math.min(0.45, 0.12 + depth / 60) + '),inset 0 1px 0 rgba(255,255,255,0.35),inset 0 -1px 1px rgba(0,0,0,0.25);' + (bw > 0 ? 'border:' + bw + 'px solid rgba(255,255,255,0.28) !important;' : '')
          const frost = (opKey, tintKey, defOp, blurOverride) => {
            const op = Math.max(0, Math.min(100, Number(cfg[opKey] ?? defOp) || 0)) / 100
            if (op <= 0) return null
            const b = blurOverride ?? blur
            return 'backdrop-filter:blur(' + b + 'px) saturate(1.25);-webkit-backdrop-filter:blur(' + b + 'px) saturate(1.25);background:' + hexToRgba(cfg[tintKey] || '#ffffff', op) + ' !important;' + box3d
          }
          const cBox = frost('deskBubbleComposerOpacity', 'deskBubbleComposerTint', 18)
          if (cBox) css += '[data-composer-card]{border-radius:18px !important;' + cBox + '}'
          const mBox = frost('deskBubbleMeOpacity', 'deskBubbleMeTint', 25)
          if (mBox) css += '[data-chat-flow-kind="user"] [class*="bubble"],[data-chat-flow-kind="steering"] [class*="bubble"]{border-radius:18px !important;' + mBox + '}'
          const aBox = frost('deskBubbleAiOpacity', 'deskBubbleAiTint', 12)
          if (aBox) css += '[data-chat-flow-kind="assistant-step"]{border-radius:16px;padding:10px 14px;' + aBox + '}'
          // 侧栏模糊独立（主人 m01205 定案）：没设置过就跟共用磨砂强度一致，玻璃不再盖侧栏
          sideFrost = frost('deskBubbleSideOpacity', 'deskBubbleSideTint', 30, Math.max(0, Math.min(40, Number(cfg.deskBubbleSideBlur ?? blur) || 0)))
          newFrost = frost('deskBubbleNewOpacity', 'deskBubbleNewTint', 30)
        }
        // 会话头像：DSH 默认不渲染头像；消息行 .V4vHZW_flowItem 是 flex 顶对齐，用 ::before 注入头像作首个 flex 项
        if (avatar) {
          const size = Math.max(24, Math.min(64, Number(cfg.deskAvatarSize) || 36))
          const radius = Math.max(0, Math.min(32, Number(cfg.deskAvatarRadius) || 0))
          const av = 'content:"";display:block;width:' + size + 'px;height:' + size + 'px;border-radius:' + radius + 'px;background-size:' + (cfg.deskAvatarFit === 'contain' ? 'contain' : 'cover') + ';background-position:center;background-repeat:no-repeat;margin-bottom:6px;'
          // flow-kind 实测取值：user/turn-process/context/assistant-step/tool-call/turn-tail/steering。
          // 用户消息＝user；助手回复＝assistant-step（原先猜的 turn-process 是思考过程行，不是助手正文，故改）。
          // 主人 m02537 定案：用户侧也悬到气泡外（右侧），跟助手侧对称——两边都是行顶同一水平线。
          // 行左右 gutter 均 ~84px（探针 m02503：行 364..1305，滚动区 280..1390），放得下。
          if (cfg.deskAvatarMe) css += '[data-chat-flow-kind="user"],[data-chat-flow-kind="steering"]{position:relative;}[data-chat-flow-kind="user"]::before,[data-chat-flow-kind="steering"]::before{background-image:url("' + imgSrc(cfg.deskAvatarMe) + '");' + av + 'position:absolute;right:-' + (size + 12) + 'px;top:0;margin-bottom:0;}'
          // 主人 m02490 定案：助手头像挪出气泡外左侧，跟用户侧（气泡外右上）对称。
          // 气泡背景就在 flowItem 本层（截图实锤头像被包进紫框），::before 改 absolute 负左偏移
          // 悬到行外 gutter（探针 m02503：行左边距 ~84px，64px 头像＋12 间隙放得下）。
          if (cfg.deskAvatarAssistant) css += '[data-chat-flow-kind="assistant-step"]{position:relative;}[data-chat-flow-kind="assistant-step"]::before{background-image:url("' + imgSrc(cfg.deskAvatarAssistant) + '");' + av + 'position:absolute;left:-' + (size + 12) + 'px;top:0;margin-bottom:0;}'
        }
        // 静默执行（m02398 定案）：助手正文气泡收成细灰条（🤫 执行记录·点击展开），
        // 收起式隐藏——字不丢，点一下展开看全文，再点收起；开关关掉＝规则不注入＝恢复普通气泡。
        if (cfg.silentMode === true) {
          css += '[data-chat-flow-kind="assistant-step"]:not(.yache-open){max-height:22px;overflow:hidden;opacity:.6;cursor:pointer;position:relative;}'
          css += '[data-chat-flow-kind="assistant-step"]:not(.yache-open)::after{content:"🤫 执行记录·点击展开";position:absolute;right:6px;top:1px;font-size:10px;color:#fbbf24;background:rgba(0,0,0,.4);border-radius:8px;padding:1px 7px;pointer-events:none;}'
          css += '[data-chat-flow-kind="assistant-step"].yache-open{opacity:1;}'
          if (window.__yacheSilentClick) document.removeEventListener('click', window.__yacheSilentClick, true)
          window.__yacheSilentClick = (e) => {
            const el = e.target && e.target.closest ? e.target.closest('[data-chat-flow-kind="assistant-step"]') : null
            if (el) el.classList.toggle('yache-open')
          }
          document.addEventListener('click', window.__yacheSilentClick, true)
        } else if (window.__yacheSilentClick) {
          document.removeEventListener('click', window.__yacheSilentClick, true)
          window.__yacheSilentClick = null
        }
        styleEl.textContent = css
        // JS 兜底：类名哈希随 DSH 版本变，按位置＋尺寸启发式打透所有布局层（全部 !important 硬压 DSH 自带样式）
        if (wall || glass) {
          const opaque = (el) => { const b = getComputedStyle(el).backgroundColor; return b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent' }
          const clear = (el) => { el.style.setProperty('background', 'transparent', 'important'); el.style.setProperty('border-color', 'transparent', 'important') }
          // 1. 对话区往上打透全部不透明层（rc.2 起 AppFrame 与会话滚动区之间可能有多层实色根层，只清第一层会漏）
          let upEl = document.querySelector('[data-conversation-scroll]')
          if (upEl) upEl = upEl.parentElement
          while (upEl && upEl !== document.body) {
            if (opaque(upEl)) clear(upEl)
            upEl = upEl.parentElement
          }
          // 2. 侧栏容器：从侧栏内容（新会话按钮/会话行）往上爬找布局容器打透（左贴边＋高＋窄，不依赖类名哈希）
          document.querySelectorAll('[class*="newSession"], [class*="sessionRow"]').forEach((anchor) => {
            let el = anchor
            for (let i = 0; i < 10 && el && el !== document.body; i++) {
              const r = el.getBoundingClientRect()
              if (r.left < 30 && r.height > 400 && r.width > 100 && r.width < 400 && opaque(el)) clear(el)
              el = el.parentElement
            }
          })
          // 3. 所有 mP3x-q_ 布局层打透（按类名模式匹配，不依赖具体哈希）
          document.querySelectorAll('[class*="mP3x-q_"]').forEach((el) => {
            if (/sidebarCol|centerCol|mainPanel|bottomRow|frame|header|topRow|handle|sideCol/.test(el.className || '')) clear(el)
          })
          // 4. 顶栏兜底：顶部区域实色大元素打透（宽而矮，排除消息气泡）
          document.querySelectorAll('body *').forEach((el) => {
            const r = el.getBoundingClientRect()
            if (r.top >= -5 && r.top < 80 && r.height > 20 && r.height < 100 && r.width > 400 && opaque(el)) clear(el)
          })
        }
        // 新会话按钮磨砂：官方按钮是 6 层嵌套（Row/Button/Content/Label/Mask/Shortcut，类名见官方 bundle wtg9ga_newSession*），
        // 一条 CSS 规则会糊满每层成"套娃"。这里按面积挑出最大的那层糊磨砂，其余内层背景全打透——主人 m04194 定案：只套最外层大框。
        // 抽成 nfApply：拖宽/收起展开后 React 会重建按钮节点，inline 磨砂丢色（主人 m02340/m02358）——
        // sideFrost 的 ResizeObserver 里也要重刷
        const nfApply = () => {
          const nf = newFrost.replace(/;$/, '')
          const cands = [...document.querySelectorAll('[class*="newSession"]')]
          // 先擦干净再糊（m02459 两层框框残影真凶：早几轮宽度<340 时 big 选过 Row，拉宽后又选
          // LabelMask，两次糊的 inline 都没清＝内外两层磨砂。removeProperty 只清 inline，官方类样式不动）
          cands.forEach((el) => {
            ;['border-radius', 'background', 'background-color', 'background-image', 'border', 'border-color', 'backdrop-filter', 'box-shadow'].forEach((p) => el.style.removeProperty(p))
          })
          let big = null
          // m02455 探针实锤选层错位：护栏写死 width<340，拉宽后真按钮 367 被踢出候选，
          // 磨砂糊到了内层 LabelMask(304)——内外两套圆角边就是那"2 层框框"。
          // 改成定位法不再猜尺寸：真按钮＝"新会话"文字标签最近的 newSession 祖先（永不错位）。
          // 宽度>40 下限留着：排掉收起态顶栏 ⊕(28px) 和被压成 0 宽的收起态按钮
          big = [...document.querySelectorAll('[class*="newSessionLabel"]')]
            .map((l) => (l.parentElement && l.parentElement.closest('[class*="newSession"]')) || null)
            .filter((e) => e && e.getBoundingClientRect().width > 40)[0] || null
          if (big) {
            big.style.setProperty('border-radius', '12px', 'important')
            nf.split(';').forEach((d) => {
              const i = d.indexOf(':')
              if (i <= 0) return
              big.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s*!important\s*$/i, ''), 'important')
            })
            // 只打透跟大按钮嵌套的官方重复壳（祖先/后代）；顶栏收起态 ⊕ 也是 newSession 类，
            // 之前一并被打透＝"官方 ⊕ 消失"的元凶（主人 m02108 官方原状图实锤），放过它（m02115）
            cands.forEach((el) => {
              if (el === big) return
              if (!(big.contains(el) || el.contains(big))) return
              el.style.setProperty('background', 'transparent', 'important')
              el.style.setProperty('background-image', 'none', 'important')
              el.style.setProperty('border-color', 'transparent', 'important')
            })
          }
        }
        if (newFrost) nfApply()
        // 侧栏 3D 磨砂：官方构建里侧栏列类名含 sidebarCol（mP3x-q_sidebarCol）；找不到再按几何启发（左贴边＋高＋窄）从 newSession 锚点上爬
        if (sideFrost) {
          const opaqueIn = (el) => {
            const s = getComputedStyle(el)
            const b = s.backgroundColor
            const bg = s.backgroundImage
            return (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') || (bg && bg !== 'none')
          }
          // 盒＝侧栏列本体（官方类名含 sidebarCol；构建哈希会变故仍配几何兜底）。
          // 不能用「当前不透明」当判据：wall/glass 的 JS 兜底已经先把它打透了，再挑不透明层就永远找不到（磨砂整体失效的根因）。
          // m02340/m02358 拖宽/收起展开后丢磨砂丢包边的总根因：React 重渲染把按钮和列的 DOM
          // **重建**了——旧引用变孤儿节点，挂在旧节点上的 ResizeObserver 也白观测。懒稳一条路：
          // findBox 每轮现找，整套糊法抽成 sideApply，800ms 轮询自愈（幂等，React 重建几次都不怕）
          // findBox 每轮现找：React 重渲染换节点后旧 box 引用会变孤儿
          let box = null
          const findBox = () => {
            let b = null
            document.querySelectorAll('[class*="sidebarCol"]').forEach((el) => {
              const r = el.getBoundingClientRect()
              // 宽下限放宽到 0：收起态列宽只剩 3px（主人 m01893 实测），旧条件 >100 会让 box 找不到、
              // 整套 narrow 修复（overflow visible＋摘 backdrop-filter＋按钮 fixed）根本没机会注册
              if (!b && r.left < 30 && r.height > 400 && r.width < 420) b = el
            })
            if (b) return b
            return [...document.querySelectorAll('[class*="newSession"], [class*="sessionRow"]')].map((anchor) => {
              let el = anchor
              for (let i = 0; i < 12 && el && el !== document.body; i++) {
                const r = el.getBoundingClientRect()
                if (r.left < 30 && r.height > 400 && r.width > 100 && r.width < 420) return el
                el = el.parentElement
              }
              return null
            }).find(Boolean) || null
          }
          const sideApply = () => {
            box = findBox()
            if (!box) return
            if (newFrost) nfApply()
            // 主人 m02158 定案：磨砂层不再罩按钮/logo（box 顶边 y40 从按钮行 y47 之上起，把官方钮圈进盒里）。
            // 磨砂整体挪到 ::before 伪层，top:97＝logoRow 底边（探针 m02151 实测 57+40）——按钮和鲸鱼
            // 留在盒外顶栏区（它们本来就在官方顶栏，从没挪过），磨砂只糊 logo 以下的会话面板。React 零改动。
            box.style.setProperty('position', 'relative', 'important')
            box.style.setProperty('border-radius', '14px', 'important')
            box.style.setProperty('padding-top', '10px', 'important')
            box.style.removeProperty('margin')
            sideFrost.split(';').forEach((d) => {
              const i = d.indexOf(':')
              if (i > 0) box.style.removeProperty(d.slice(0, i).trim())
            })
            box.style.removeProperty('background')
            box.style.setProperty('overflow', 'hidden', 'important')
            box.classList.add('yache-side-frost')
            let sf = document.getElementById('yache-side-frost-css')
            if (!sf) {
              sf = document.createElement('style')
              sf.id = 'yache-side-frost-css'
              document.head.appendChild(sf)
            }
            // m02212：getBoundingClientRect().top 是视口坐标，::before 的 top 是**相对 box**——
            // 必须减 box 自身偏移（整体下坠到按钮下沿的根因）。frostTop＝按钮顶−盒顶−12。
            const br = box.getBoundingClientRect()
            const nb = [...document.querySelectorAll('[class*="newSession"]')]
              .map((e) => e.getBoundingClientRect())
              .filter((r) => r.width > 40 && r.width < 340 && r.height > 20 && r.height < 90)
              .sort((a, b) => b.width * b.height - a.width * a.height)[0]
            const frostTop = nb && br.width > 100 ? Math.max(0, Math.round(nb.top - br.top) - 12) : 97
            sf.textContent = '.yache-side-frost::before{content:"";position:absolute;left:0;right:0;top:' + frostTop + 'px;bottom:0;border-radius:14px;pointer-events:none;' + sideFrost + '}'
            // 主人 m02252 批准：收起（栏宽<100）时"新会话"钮本尊 fixed 钉顶栏（⊟ 右边、菜单栏外）。
            // m02244 探针：收起＝官方把栏压成宽 0，钮还在原位被 overflow 裁——fixed 跳出裁剪即可，零搬运。
            const nbEl = [...document.querySelectorAll('[class*="newSession"]')].filter((e) => {
              const r = e.getBoundingClientRect()
              return r.width > 20 && r.width < 90 && r.height > 20 && r.height < 90
            })[0]
            if (nbEl) {
              if (br.width < 100) {
                for (let a = nbEl.parentElement; a && a !== document.body; a = a.parentElement) {
                  if (getComputedStyle(a).backdropFilter !== 'none') a.style.setProperty('backdrop-filter', 'none', 'important')
                }
                nbEl.style.setProperty('position', 'fixed', 'important')
                nbEl.style.setProperty('left', '49px', 'important')
                nbEl.style.setProperty('top', '6px', 'important')
                nbEl.style.setProperty('z-index', '60', 'important')
              } else {
                ;['position', 'left', 'top', 'z-index'].forEach((p) => nbEl.style.removeProperty(p))
                for (let a = nbEl.parentElement; a && a !== document.body; a = a.parentElement) {
                  if (a.style.getPropertyValue('backdrop-filter') === 'none') a.style.removeProperty('backdrop-filter')
                }
              }
            }
            // 搬顶栏实验整体回滚（主人 m02093：侧栏内容崩了进不去菜单）——钮回官方原位，零改动
            // 盒内所有实色后代一律打透（新会话按钮除外——它刚单独糊过 inline 磨砂，后写会覆盖）
            box.querySelectorAll('*').forEach((kid) => {
              if (kid.matches('[class*="newSession"]')) return
              if (opaqueIn(kid)) {
                kid.style.setProperty('background', 'transparent', 'important')
                kid.style.setProperty('background-image', 'none', 'important')
                kid.style.setProperty('border-color', 'transparent', 'important')
              }
            })
            // 盒外面的不透明外壳会把四角缺口填成直角：上爬打透
            let up = box.parentElement
            while (up && up !== document.body) {
              if (opaqueIn(up)) {
                up.style.setProperty('background', 'transparent', 'important')
                up.style.setProperty('border-color', 'transparent', 'important')
              }
              up = up.parentElement
            }
          }
          sideApply()
          // 一条路：800ms 轮询自愈（收起/展开/拖宽/切会话怎么折腾都不怕）；配置变了清旧建新，不叠定时器
          clearInterval(window.__yacheSidePoll)
          window.__yacheSidePoll = setInterval(sideApply, 800)
        }
        // logo 排位补偿作废（主人 m01995 定案后钮已搬出盒子去顶栏，不再压 logoRow）：
        // 之前整排 translateX(34px)＋鲸鱼归 0 是为躲盒内按钮，现在全部清除回原位
        const logoRow = document.querySelector('[class*="logoRow"]')
        if (logoRow) [...logoRow.children].forEach((el) => el.style.removeProperty('transform'))
        const brand = document.querySelector('[class*="brandMark"]')
        if (brand) brand.style.removeProperty('transform')
        // 玻璃顶栏统一：顶栏（标题行+标签行的最外层容器）糊玻璃滑块那份 blur/tint。
        // 侧栏不在这里——侧栏只归「侧栏模糊/侧栏透明度/侧栏颜色」三项独立设置管（主人 m01205 定案），
        // 玻璃不再盖侧栏；想把整窗统一，把侧栏三项调成跟玻璃三项一致即可
        if (glass) {
          const gb = Math.max(0, Math.min(40, Number(cfg.deskGlassBlur) || 0))
          const go = Math.max(0, Math.min(100, Number(cfg.deskGlassOpacity) || 0)) / 100
          const gt = hexToRgba(cfg.deskGlassTint || '#0a0d16', go)
          // 顶栏：不猜哪个容器在 painting——直接铺一块与顶栏同高的毛玻璃垫层（原 topBox 方案
          // 实测不生效：挑中的是无色层或实色层仍盖在上面）。垫层 z-index:-1＋DOM 顺序排在壁纸层
          // 之后＝只糊壁纸不糊按钮文字；顶栏带内实色背景在这里打透，垫层从缝里透出来
          const topOp = (el) => { const b = getComputedStyle(el).backgroundColor; return b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent' }
          // 顶栏带按标题簇所在的 <header> 定死（含标签行）：之前几何扫描把标签行排掉过两次——
          // 标签行祖先链里也有对话列前缀、首行消息几何又随滚动漂，垫层下沿只盖到标题行就露壁纸横条；
          // 这里直接取 header，整棵子树打透实色背景/边框/投影，垫层高度＝header 底边
          const applyTopBand = () => {
            const hdr = document.querySelector('[class*="titleCluster"]')?.closest('header') || null
            const old = document.getElementById('yache-desk-glass-top')
            if (!hdr) { if (old) old.remove(); return false }
            ;[hdr, ...hdr.querySelectorAll('*')].forEach((el) => {
              if (topOp(el)) {
                el.style.setProperty('background', 'transparent', 'important')
                el.style.setProperty('border-color', 'transparent', 'important')
                el.style.setProperty('box-shadow', 'none', 'important')
              }
            })
            const gTop = old || document.createElement('div')
            if (!old) gTop.id = 'yache-desk-glass-top'
            gTop.style.cssText = 'position:fixed;left:0;right:0;top:0;height:' + Math.ceil(hdr.getBoundingClientRect().bottom + 4) + 'px;z-index:-1;pointer-events:none;backdrop-filter:blur(' + gb + 'px) saturate(1.2);-webkit-backdrop-filter:blur(' + gb + 'px) saturate(1.2);background:' + gt + ';'
            document.body.appendChild(gTop) // 重挂＝移到末尾：保证 DOM 顺序在壁纸层之后
            return true
          }
          // 冷启动时 header 比本 effect 晚挂载：取不到就重试，否则垫层整场缺席、顶栏露生壁纸
          let topBandTries = 0
          const retryTopBand = () => { if (!applyTopBand() && topBandTries++ < 15) setTimeout(retryTopBand, 400) }
          retryTopBand()
        } else {
          const gOff = document.getElementById('yache-desk-glass-top')
          if (gOff) gOff.remove()
        }
        // 壁纸层：固定全屏垫底（z-index:-1），压暗用 linear-gradient 烘进同一张背景；模糊时向外扩 blur 像素把虚化边推到屏外
        let wallEl = document.getElementById('yache-desk-wallpaper')
        if (wall) {
          if (!wallEl) { wallEl = document.createElement('div'); wallEl.id = 'yache-desk-wallpaper'; document.body.appendChild(wallEl) }
          const blur = Math.max(0, Math.min(40, Number(cfg.deskWallpaperBlur) || 0))
          const scrim = Math.max(0, Math.min(80, Number(cfg.deskWallpaperScrim) || 0)) / 100
          const bg = 'linear-gradient(rgba(0,0,0,' + scrim + '),rgba(0,0,0,' + scrim + ')),url("' + imgSrc(cfg.deskWallpaperImage) + '")'
          const ext = blur > 0 ? blur : 0
          const fit = cfg.deskWallpaperFit === 'contain' ? 'contain' : cfg.deskWallpaperFit === 'original' ? 'auto' : 'cover'
          wallEl.style.cssText = 'position:fixed;inset:-' + ext + 'px;z-index:-1;pointer-events:none;background-color:#0b0e14;background-image:' + bg + ';background-size:' + fit + ';background-position:center;background-repeat:no-repeat;' + (blur > 0 ? 'filter:blur(' + blur + 'px);' : '')
          // 壁纸层刚建好会排在玻璃顶栏垫层后面盖住它——把垫层重挂到末尾保持"垫层在壁纸之上"
          const gT = document.getElementById('yache-desk-glass-top')
          if (gT) document.body.appendChild(gT)
        } else if (wallEl) {
          wallEl.remove()
        }
        // 旧「自绘克隆钮」方案已摘除（主人 m01970 定案改搬官方钮）：清掉可能残留的克隆元素
        const oldTog = document.getElementById('yache-side-toggle')
        if (oldTog) oldTog.remove()
        // 调试徽标已摘除：清掉可能残留的旧徽标元素
        const oldDbg = document.getElementById('yache-desk-debug')
        if (oldDbg) oldDbg.remove()
      }, [cfg.deskWallpaperEnabled, cfg.deskWallpaperImage, cfg.deskWallpaperBlur, cfg.deskWallpaperScrim, cfg.deskGlassEnabled, cfg.deskGlassBlur, cfg.deskGlassOpacity, cfg.deskGlassTint, cfg.deskBubbleEnabled, cfg.deskBubbleBlur, cfg.deskBubbleDepth, cfg.deskBubbleBorder, cfg.deskBubbleComposerOpacity, cfg.deskBubbleComposerTint, cfg.deskBubbleMeOpacity, cfg.deskBubbleMeTint, cfg.deskBubbleAiOpacity, cfg.deskBubbleAiTint, cfg.deskBubbleSideBlur, cfg.deskBubbleSideOpacity, cfg.deskBubbleSideTint, cfg.deskBubbleNewOpacity, cfg.deskBubbleNewTint, cfg.deskAvatarEnabled, cfg.deskAvatarMe, cfg.deskAvatarAssistant, cfg.deskAvatarSize, cfg.deskAvatarRadius, cfg.silentMode])
      return null
    }

    return {
      inject: ['slots', 'uiWorkspace', 'uiConversation'],
      apply(ctx) {
        _pickDir = () => ctx.uiWorkspace.pickDirectory()
        // 官方语言跟随：模块级 loadI18n 早于 apply，可能已用回落值画过 → 官方值不同时重拉；
        // subscribe 热切换——主人在 DSH 设置里改语言 → 字典热重载＋重推 /locale＋广播重画。
        PLUGIN_CTX = ctx
        try {
          const loc = ctx.get && ctx.get('locale')
          if (loc && loc.subscribe) {
            const a = officialLang()
            if (a && a !== LANG) void loadI18n(a)
            loc.subscribe(() => { const b = officialLang(); if (b && b !== LANG) void loadI18n(b) })
          }
        } catch {}
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'yache-pet', order: 999 }, Pet),
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'yache-pet-settings', order: 1000 }, SettingsModal),
        )
        // 桌面外观渲染层（壁纸/玻璃/头像）：常驻挂 shell.overlay，配置一变就重画对话界面。
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'yache-desk', order: 998 }, DeskStyle),
        )
        // priority:-1＝压过官方语音输入插件（它占默认 priority 0）。单槽位按「最低优先级渲染」，
        // 这样桌宠这只话筒显示、官方语音输入让位隐藏，两者并存不撞车（修 m03357 同步冲突）。
        ctx.slots.inject('conversation.input.activity', () =>
          ctx.slots.register(
            { name: 'conversation.input.activity', id: 'yache-mic', order: 999, priority: -1 },
            (props) =>
              // 念读/录音/转写期间 Mic 摊开整行控制条，再塞 VoiceQuick 会挤——展开态藏起它（见 setSlotActive）。
              // display:contents＝这层壳不进布局，Mic 的整行和门组件直接做槽位容器的 flex 子项，
              // 跟没加壳之前一模一样（inline-flex 壳会把 width:100% 的展开行缩成内容宽，挤成一团）。
              h(
                'span',
                { style: { display: 'contents' } },
                Mic(
                  Object.assign({}, props, {
                    onActiveChange: (v) => {
                      setSlotActive(v)
                      props.onActiveChange?.(v)
                    },
                  }),
                ),
                h(VoiceQuickGate),
              ),
          ),
        )
        // 正文晚点亮的气泡渲染（认领只在延时>0 时才开，见上面 mountReveal；视图常驻无副作用——
        // 没有我们的节点时这个 key 不会被渲染）。
        ctx.slots.inject('conversation.chat.node', () =>
          ctx.slots.register({ name: 'conversation.chat.node', key: REVEAL_KIND }, RevealReplyView),
        )
        mountReveal(ctx)
        // 设置窗一级分区（和「壁纸引擎」同级）：label 用 thunk，语言切换跟着换。
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'yache-pet', order: 480, label: () => t('settings.section.label') }, SettingsSection),
        )
      },
    }
  },
})
