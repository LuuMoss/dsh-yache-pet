/*
 * 独立窗口渲染端：帧播放 + 待机动作调度 + 鼠标互动。
 * 位置与飞行物理在主进程（main.cjs），这里通过 window.yacheWin 的 drag/fling/drop 上报；
 * 主进程飞完会发 landed 事件回来，这边只负责切帧和念想法（气泡）。
 * 逻辑与 src/client.js 里网页版那套同源（同一份 assets/actions.json、同一套采样与防重复规则）。
 */
;(() => {
  const q = new URLSearchParams(location.search)
  const BASE = (q.get('base') || '').replace(/\/+$/, '')
  const SCALE = Math.min(1.5, Math.max(0.15, Number(q.get('scale')) || 0.4))
  const SHEET = (q.get('sheet') || '412x344').split('x').map((n) => Number(n) || 0)
  const FPS = 12
  const TALK_FPS = 7 // 口型档单独降速（同网页版 client.js）：12fps 开合比语速快， 定案

  const canvas = document.getElementById('stage')
  const g = canvas.getContext('2d')
  const bubble = document.getElementById('bubble')
  const tail = document.getElementById('tail')
  const menu = document.getElementById('menu')

  canvas.width = SHEET[0]
  canvas.height = SHEET[1]
  // 形象按原始比例等比缩放
  const PET_W = Math.round(SHEET[0] * SCALE)
  const PET_H = Math.round(SHEET[1] * SCALE)
  canvas.style.width = PET_W + 'px'
  canvas.style.height = PET_H + 'px'
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || lo))
  // hex → rgba：同网页版 src/client.js:4539 那份，坏值一律回退白（气泡底色默认就是白）
  const hexToRgba = (hex, a) => {
    const s = String(hex || '').trim().replace('#', '')
    const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s
    const n = parseInt(full, 16)
    if (full.length !== 6 || isNaN(n)) return 'rgba(255,255,255,' + a + ')'
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'
  }

  let meta = {} // GET /actions 的结果：categories / intervalsMs / durationsSec / thoughtLines / click
  let cfg = {} // GET /config 的子集：behaviorEngineEnabled / activityLevel / idleSpeakLines / quietHours / interactionFlags / petScale
  const cache = new Map() // label -> Image[]
  const clip = { label: 'idle', until: 0 }
  let pos = 0 // 帧游标（小数累加，见 tick）
  let last = 0
  let flying = false
  let statusBusy = false // 正在替用户干活（thinking/working…档）：这期间不自己动弹，见 schedule 闸门
  let lastTouch = 0
  let lineMemo = ''

  const LEVEL = { calm: 'quiet', normal: 'normal', lively: 'lively' }
  function flagOn(k) {
    const raw = String(cfg.interactionFlags || 'drag,release,throw,bounce,head,body,tail,double')
    return raw
      .split(',')
      .map((s) => s.trim())
      .includes(k)
  }
  function inQuiet(spec) {
    const m = /^(?<a>\d{1,2}:\d{2})\s*[-—~至]\s*(?<b>\d{1,2}:\d{2})$/.exec(String(spec || '').trim())
    if (!m) return false
    const now = new Date()
    const nowMin = now.getHours() * 60 + now.getMinutes()
    const [a, b] = [m.groups.a, m.groups.b].map((t) => {
      const [h, mi] = t.split(':').map(Number)
      return h * 60 + mi
    })
    return a <= b ? nowMin >= a && nowMin < b : nowMin >= a || nowMin < b
  }
  // —— 念读 + 打字机——
  // 克隆嗓：POST /tts/speak 拿 WAV → Audio 播；合成首枪宽限 60s、重试一次 30s，再废就退系统嗓。
  // 出字只有一条路：气泡永远打 text，进度跟嘴里那段音频的播放进度绑死。
  const stripMd = (s) =>
    String(s || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[*_#>~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const stripEm = (s) => String(s || '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, '')
  let speakBusy = false
  let speakBusyAt = 0
  const SPEAK_MAX_MS = 180000 // 看门狗：哪条路漏收尾也只多搭一句，不会把搭话和待机动作永久锁死
  // 防回声加固：
  // 她念读期间唤醒段本来就整段作废（下面 VAD 里那道闸），但**念完那一刻房间里的余音还在**——
  // 巡检两秒一轮，一收尾就立刻张耳，把这几百毫秒的尾音当成用户的话切段送转写，
  // 剥掉称呼后就成半句发回会话（她自己的话被当成用户的话）。所以念完再加一道回声尾窗：
  // 尾窗内不张新耳（只是延后张耳，不是丢用户的话——尾窗过后才开录，说过的话不会被吞）。
  let speakEndAt = 0
  const ECHO_TAIL_MS = 900
  const isSpeakBusy = () => speakBusy && Date.now() - speakBusyAt < SPEAK_MAX_MS
  const echoTail = () => Date.now() - speakEndAt < ECHO_TAIL_MS
  const setSpeakBusy = (v) => {
    speakBusy = v
    if (v) speakBusyAt = Date.now()
    else speakEndAt = Date.now()
  }
  let audioEl = null
  let sysU = null
  let interrupt = null
  // —— 念读声纹的振幅源——
  // 振幅算法照网页版 src/client.js:119-176 同源：克隆嗓吃解码包络，回落系统嗓吃按字数伪波；
  // 这里只负责「量出她此刻多响」，每 100ms POST /speak-amp 交给服务端，网页侧输入框那条波（六种样式都现成）吃它。
  const speakWave = { el: null, env: null, pseudoStart: 0, pseudoSpan: 0, pseudoUntil: 0, voiceOn: false }
  function speakWaveLive() {
    if (speakWave.pseudoUntil && Date.now() < speakWave.pseudoUntil) return true
    const a = speakWave.el
    return !!a && !a.ended && !!speakWave.env
  }
  function speakWaveAmp() {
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
  function clearSpeakWave() {
    speakWave.el = null
    speakWave.env = null
    speakWave.pseudoUntil = 0
    speakWave.voiceOn = false
  }
  // 合成好的 WAV 抽一条 100ms 一档的 RMS 包络（解码在后台做，晚几十毫秒没关系，她起音本来就淡入）
  async function buildSpeakEnv(blob) {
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
      const g = peak > 0.14 ? 0.14 / peak : 1 // 太响压回录音 RMS 量级，别顶满
      if (g !== 1) for (let i = 0; i < n; i++) env[i] *= g
      speakWave.env = env
      console.log('[声纹] 包络就绪 ' + n + ' 点，峰值 ' + peak.toFixed(4))
    } catch (e) {
      // 解码失败就没包络，speakWaveLive() 判假、那条波退回麦克风采不到值的死线——必须留痕
      console.log('[声纹] 包络解码失败：' + (e && e.message))
    }
    try {
      ac?.close()
    } catch {}
  }
  // 振幅上报：她念读期间每 100ms 把瞬时振幅 POST 给服务端（POST /speak-amp），
  // DSH 窗口输入框里那条共用波（录音/转写/念读/主动搭话同一条、同一套「录音声纹样式」）吃它画。
  let ampTimer = 0
  // 续话耳张开时，麦克风的实时 RMS 也照同一条 /speak-amp 上报（小窗看不见麦开没开，
  // 而那条波按定案只画在 DSH 窗口输入框里）——她那句念完、麦还张着时，输入框的波就跟着用户的声音跳。
  let micLive = false
  let micAmp = 0
  let lastSpeaking = false // 只为「包络激活/收工」这行诊断日志记上一次状态
  function ampPump() {
    clearInterval(ampTimer)
    ampTimer = setInterval(() => {
      if (cfg.speakWave === false) return
      const speaking = speakWaveLive()
      const amp = speaking ? speakWaveAmp() : micLive ? micAmp : 0
      if (speaking !== lastSpeaking) {
        lastSpeaking = speaking
        console.log('[声纹] 念读包络 ' + (speaking ? '激活' : '收工') + '（env ' + (speakWave.env ? speakWave.env.length + ' 点' : '空') + '，伪波 ' + (speakWave.pseudoUntil ? '有' : '无') + '）')
      }
      if (!speaking && !micLive) return
      fetch(`${BASE}/speak-amp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amp }),
      }).catch(() => {})
    }, 100)
  }
  ampPump()
  function speakSys(text, onEnd) {
    try {
      if (!window.speechSynthesis) return null
      const u = new SpeechSynthesisUtterance(text)
      u.lang = 'zh-CN'
      u.rate = Math.min(2, Math.max(0.1, Number(cfg.ttsSpeed) || 1))
      let ended = false
      const done = () => {
        if (ended) return
        ended = true
        clearSpeakWave()
        speakWave.voiceOn = false
        setSpeakBusy(false)
        if (onEnd) onEnd()
      }
      setSpeakBusy(true)
      // 系统嗓没有 PCM 可解码，按字数估一段时长走柔和伪波（同网页版 client.js:2201 那条定案）
      speakWave.el = null
      speakWave.env = null
      speakWave.pseudoStart = Date.now()
      speakWave.pseudoSpan = Math.max(1200, (String(text || '').length * 220) / (u.rate || 1))
      speakWave.pseudoUntil = speakWave.pseudoStart + speakWave.pseudoSpan
      interrupt = () => {
        try {
          window.speechSynthesis.cancel()
        } catch {}
        done()
      }
      u.onstart = () => { speakWave.voiceOn = true } // 系统嗓出声那一刻才张嘴
      u.onend = done
      u.onerror = done
      // 「还是系统嗓」：以前这条路上来一声不吭，分不清是被谁叫来的
      console.log('[念读] 走系统嗓（Electron 内置语音）念 ' + String(text || '').length + ' 字')
      window.speechSynthesis.speak(u)
      sysU = u
      return u
    } catch {
      setSpeakBusy(false)
      return null
    }
  }
  function speak(text, onEnd, onAudio, channel) {
    const sayOn = cfg.silentMode !== true && (channel === 'proactive' ? cfg.speakProactive !== false : cfg.speakReplies !== false)
    if (!sayOn || muted || cfg.ttsEnabled === false) return null
    const t = stripMd(stripEm(text))
    if (!t) return null
    rememberSpoken(t) // 记进回声账本：发送路闸门靠它认「她自己的话被录回去」
    if (cfg.ttsCloneEnabled === false) return speakSys(t, onEnd)
    setSpeakBusy(true) // 占坑趁早：合成首枪最长 60 秒，这段真空期别让动作和搭话挤进来
    let dead = false
    const CLONE_FIRST_MS = 60000
    const CLONE_RETRY_MS = 30000
    const playBlob = (b) => {
      if (dead) {
        setSpeakBusy(false)
        return
      }
      const a = new Audio(URL.createObjectURL(b))
      a.addEventListener('playing', () => { speakWave.voiceOn = true }, { once: true }) // 出声那一刻才张嘴（同网页版 client.js voiceOn 定案）
      audioEl = a
      console.log('[念读] 克隆音频到手 ' + Math.round(b.size / 1024) + 'KB，开始播并喂包络')
      // 声纹：这段音频解码成包络喂给那条波
      speakWave.el = a
      speakWave.env = null
      speakWave.pseudoUntil = 0
      void buildSpeakEnv(b)
      interrupt = () => {
        if (dead) return
        dead = true
        clearSpeakWave()
        try {
          a.pause()
        } catch {}
        setSpeakBusy(false)
        if (onEnd) onEnd()
      }
      const sp = Math.min(1.5, Math.max(0.6, Number(cfg.ttsSpeed) || 1))
      if (sp !== 1) {
        a.playbackRate = sp
        a.preservesPitch = true
        a.webkitPreservesPitch = true
      }
      if (onAudio) onAudio(a)
      setSpeakBusy(true)
      a.onended = () => {
        clearSpeakWave()
        setSpeakBusy(false)
        if (onEnd) onEnd()
      }
      a.onerror = () => {
        clearSpeakWave()
        setSpeakBusy(false)
        speakSys(t, onEnd)
      }
      a.play().catch(() => {
        clearSpeakWave()
        setSpeakBusy(false)
        speakSys(t, onEnd)
      })
    }
    const fallback = () => {
      if (dead) return
      clearSpeakWave() // 转系统嗓前把克隆那段的波交掉，speakSys 自己会换伪波
      if (!speakSys(t, onEnd)) setSpeakBusy(false)
    }
    const attempt = (first) => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), first ? CLONE_FIRST_MS : CLONE_RETRY_MS)
      fetch(`${BASE}/tts/speak`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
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
        .catch((e) => {
          clearTimeout(timer)
          if (dead) return
          // 「还是系统嗓」：克隆失败以前一声不吭就转系统嗓，查不到为什么失败
          console.log('[念读] 克隆' + (first ? '首枪' : '补枪') + '失败：' + ((e && e.message) || e))
          if (first) attempt(false)
          else fallback()
        })
    }
    attempt(true)
    return { clone: true }
  }
  let shown = 0
  let typeTimer = 0
  let typeRaf = 0
  let hideTimer = 0
  // 气泡框规格与网页版 src/client.js:3044-3074 逐字同一套：
  // 宽高/字体族/字号/字重/字色直接吃全局设置原值，**不跟 petScale 折算**（网页版本来也不折算）；
  // 定高不随字数长，字在框内往上滚、旧字滚出顶部。尾巴与网页版同相对关系（气泡底=画布顶+8、尾巴=画布顶-6）。
  let lastBox = ''
  function syncBubbleBox() {
    const bw = clamp(Number(cfg.bubbleWidth) || 280, 160, 520)
    const bh = clamp(Number(cfg.bubbleHeight) || 240, 100, 600)
    bubble.style.width = bw + 'px'
    bubble.style.height = bh + 'px'
    bubble.style.bottom = PET_H + 8 + 'px' // 画布正上方
    bubble.style.fontFamily = cfg.bubbleFontFamily ? '"' + String(cfg.bubbleFontFamily).replace(/[";]/g, '') + '", sans-serif' : ''
    bubble.style.fontSize = clamp(Number(cfg.bubbleFontSize) || 14, 12, 28) + 'px'
    bubble.style.fontWeight = String(Number(cfg.bubbleFontWeight) || 500)
    // 气泡底色与尾巴：吃全局设置「气泡框颜色 / 气泡框透明」，跟网页版 client.js:3241-3242 同一算法
    const bgA = clamp(Number(cfg.bubbleBgOpacity ?? 94), 0, 100) / 100
    const bgFill = hexToRgba(cfg.bubbleBgColor || '#ffffff', bgA)
    bubble.style.background = bgFill
    const tailPath = tail.querySelector('path')
    if (tailPath) tailPath.setAttribute('fill', bgFill)
    tail.style.bottom = PET_H - 6 + 'px'
    const key = bw + 'x' + bh
    if (key === lastBox) return
    lastBox = key
    // 报主进程把窗开大：气泡只往上长，物理上盖不到贴窗底的宠物
    if (window.yacheWin && window.yacheWin.layout) window.yacheWin.layout({ w: bw, h: bh })
  }
  function setBubble(t) {
    actShown = false // 正文/台词一上手就接管气泡，活动文案那行就此让位
    listenShown = false // 「🎙 我在听…」也让位：有正经话要说了
    bubble.textContent = t
    if (t) {
      bubble.style.color = String(cfg.bubbleFontColor || '#222222')
      tail.classList.add('on')
      bubble.classList.add('on')
      bubble.scrollTop = bubble.scrollHeight // 贴底滚动：最新那句总在框里（同网页版 client.js:2003）
    } else {
      tail.classList.remove('on')
    }
  }
  function hideBubble(ms) {
    clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      listenShown = false // 气泡熄了，「我在听」那行也跟着作废，别留个空标志
      bubble.classList.remove('on')
      tail.classList.remove('on')
    }, ms)
  }
  let typingActive = false // 打字机正在吐字：这期间不拿「⏳ 活动文案」去盖正文
  let pending = null // 正在念时来的一条台词先存这里，念完自动补——不再并发抢同一支笔
  let actShown = false // 气泡上现在打的是「⏳ 活动文案」：活儿干完得主动摘掉
  function showActivity(t) {
    if (!t || cfg.bubbleEnabled === false) return
    actShown = true
    bubble.textContent = '⏳ ' + t
    bubble.style.color = '#8a8f98'
    bubble.classList.add('on')
    tail.classList.add('on') // 气泡尾巴要跟正文/搭话一致
    bubble.scrollTop = bubble.scrollHeight
  }
  // 续话耳张开期间的「她在听」指示（小窗交接后没任何动静，麦克风开着也看不出来，
  // 而上一句台词的气泡还挂在脸上不走）。样式同活动文案那行：灰字，不跟正文台词抢色。
  let listenShown = false
  function showListen() {
    if (cfg.bubbleEnabled === false) return
    listenShown = true
    clearTimeout(hideTimer)
    bubble.textContent = t('bubble.listen')
    bubble.style.color = '#8a8f98'
    bubble.classList.add('on')
    tail.classList.add('on')
  }
  function clearListen() {
    if (!listenShown) return
    listenShown = false
    bubble.classList.remove('on')
    tail.classList.remove('on')
  }
  function clearActivity() {
    if (!actShown) return
    actShown = false
    bubble.classList.remove('on')
    tail.classList.remove('on')
  }
  function drainPending(ms) {
    if (!pending) return
    const p = pending
    pending = null
    setTimeout(() => typewrite(p.text, p.spoken, p.channel), ms)
  }
  function typewrite(text, spoken, channel) {
    clearInterval(typeTimer)
    clearTimeout(hideTimer)
    cancelAnimationFrame(typeRaf)
    shown = 0
    typingActive = true
    text = String(text || '')
    const reveal = (n) => {
      const k = Math.min(n, text.length)
      if (k > shown) {
        shown = k
        setBubble(text.slice(0, k))
      }
    }
    // 念完这一段的收尾：交还念读坑、补播排队的那条
    const finish = () => {
      typingActive = false
      clearInterval(typeTimer)
      cancelAnimationFrame(typeRaf)
      reveal(text.length)
      hideBubble(1200)
      drainPending(400)
    }
    const u = speak(String(spoken || text), finish, (a) => {
      const tick = () => {
        if (a.ended) {
          reveal(text.length)
          return
        }
        if (a.duration && isFinite(a.duration)) reveal(Math.round((a.currentTime / a.duration) * text.length))
        typeRaf = requestAnimationFrame(tick)
      }
      const start = () => {
        cancelAnimationFrame(typeRaf)
        typeRaf = requestAnimationFrame(tick)
      }
      a.addEventListener('loadedmetadata', start)
      if (a.readyState >= 1) start()
      a.addEventListener('ended', () => {
        cancelAnimationFrame(typeRaf)
        reveal(text.length)
      })
    }, channel)
    if (cfg.bubbleEnabled === false) {
      typingActive = false
      setBubble('')
      return
    }
    if (cfg.bubbleTyping === false) {
      typingActive = false
      setBubble(text)
      if (!u) {
        hideBubble(8000)
        drainPending(8000)
      }
      return
    }
    setBubble('')
    if (u && u.clone) {
      // 克隆嗓：出字由音频进度驱动，合成期间留空
    } else if (u) {
      let target = 0
      let sawBoundary = false
      u.onboundary = (e) => {
        target = Math.max(target, (e.charIndex || 0) + (e.charLength || 1))
        sawBoundary = true
      }
      const t0 = Date.now()
      const estMs = Math.max(1500, text.length * 200)
      const step = () => {
        if (shown >= text.length) return
        const want = sawBoundary ? target : Math.round(((Date.now() - t0) / estMs) * text.length)
        if (shown < want) reveal(shown + 1)
        typeRaf = requestAnimationFrame(step)
      }
      typeRaf = requestAnimationFrame(step)
    } else {
      typeTimer = setInterval(() => {
        reveal(shown + 1)
        if (shown >= text.length) {
          clearInterval(typeTimer)
          typingActive = false
          hideBubble(8000)
          drainPending(8000)
        }
      }, 45)
    }
  }
  let actHoldUntil = 0 // 台词气泡占位到几时，这期间 ⏳ 灰字别来抢（配套上面 bubbleOnly）
  let lastActLineAt = 0 // 上一次给状态档配台词是几点（持续档要隔一阵再换一句，别只配第一次）
  // 只做打字机、不出声。
  // 占 typingActive 这个坑，好让下面那条 ⏳ 活动文案这会儿不去盖台词，也不挡真正的正文。
  function bubbleOnly(text) {
    clearInterval(typeTimer)
    clearTimeout(hideTimer)
    cancelAnimationFrame(typeRaf)
    shown = 0
    typingActive = true
    text = String(text || '')
    actHoldUntil = Date.now() + text.length * 45 + 6500 // 打完再加 6 秒展示期，⏳ 灰字别中途盖上来
    setBubble('')
    typeTimer = setInterval(() => {
      if (shown < text.length) {
        shown++
        setBubble(text.slice(0, shown))
      } else {
        clearInterval(typeTimer)
        typingActive = false
        hideBubble(6000)
        // 台词短、几十毫秒就腾出坑：排队着的正文几乎不等（这里给长了会把念读拖出好几秒）
        drainPending(120)
      }
    }, 45)
  }
  function say(line) {
    if (!line) return
    typewrite(line, line, 'proactive')
  }
  function pickLine(label) {
    // 台词本体在 actions.json（中文源），按行号取字典键 actions.thought.<label>.<n>，缺键回落 zh 再回落原文。
    const arr = ((meta.thoughtLines || {})[label] || [])
      .map((s, i) => ({ s, i }))
      .filter((o) => typeof o.s === 'string' && o.s.trim())
      .map((o) => t('actions.thought.' + label + '.' + (o.i + 1)))
    if (!arr.length) return ''
    const fresh = arr.filter((s) => s !== lineMemo)
    const pool = fresh.length ? fresh : arr
    lineMemo = pool[Math.floor(Math.random() * pool.length)]
    return lineMemo
  }

  async function load(label, loop) {
    const hit = cache.get(label)
    if (hit && hit.length) return hit
    const r = await fetch(`${BASE}/frames/${label}`).catch(() => null)
    if (!r || !r.ok) return null
    const d = await r.json().catch(() => null)
    const all = ((d && d.frames) || []).filter((f) => typeof f === 'string')
    if (!all.length) return null
    let picks = all
    if (label !== 'idle' && !loop) {
      const secs = Number((meta.durationsSec || {})[label]) || 4
      const want = Math.min(all.length, Math.max(6, Math.round(secs * FPS)))
      if (want < all.length) {
        picks = []
        for (let i = 0; i < want; i++) picks.push(all[Math.round((i * (all.length - 1)) / Math.max(1, want - 1))])
      }
    }
    const imgs = picks.map((f) => {
      const im = new Image()
      im.src = `${BASE}/frames/${label}/${f}`
      return im
    })
    cache.set(label, imgs)
    return imgs
  }

  async function play(label, loop) {
    if (!label) return false
    const imgs = await load(label, loop).catch(() => null)
    if (!imgs || !imgs.length) return false
    pos = 0
    clip.label = label
    clip.until = loop ? 0 : Date.now() + Math.round((imgs.length / FPS) * 1000)
    return true
  }

  let dragging = false // 拖窗期间暂停换帧：残影来自「窗口被挪 + 内容同时重画」两件事叠在一起
  function tick(now) {
    // clip.until 存的是 Date.now() 刻度（与网页版 client.js:2099 一致），而 rAF 给的 now 是
    // 页面加载起算的性能时间——两个刻度混用会让 until 永远不成立，动作播完不回 idle，
    // 于是一直原地循环那段动作帧，看着就是 说的「小幅上下跳动」。
    if (clip.label !== 'idle' && clip.until && Date.now() >= clip.until) {
      clip.label = 'idle'
      clip.until = 0
      pos = 0
    }
    const imgs = cache.get(clip.label)
    // 与网页版 src/client.js:2097-2115 逐字同一套节奏：隔到 1000/FPS 毫秒才进一格，
    // 不是每个 rAF 都进一格。
    const stepMs = clip.label === 'talking' ? 1000 / TALK_FPS : 1000 / FPS
    // 拎着拖动时若正在念读（talking 档）也继续换帧，让小嘴跟着动；其它动画仍暂停避免残影
    if ((!dragging || clip.label === 'talking') && !flying && imgs && imgs.length && now - last > stepMs) {
      last = now
      const im = imgs[pos % imgs.length]
      if (im && im.complete && im.naturalWidth) {
        g.clearRect(0, 0, canvas.width, canvas.height)
        g.drawImage(im, 0, 0, canvas.width, canvas.height)
      }
      pos++
    }
    requestAnimationFrame(tick)
  }

  // 念读口型 hook（同网页版 client.js 定案）：出声那一刻（voiceOn）切 talking 循环，念完即回 idle。
  // 独立小窗自己念读（speak→POST /tts/speak→Audio），所以只吃本地 voiceOn，不吃 remoteWaveLive。
  let talkingHookBusy = false
  setInterval(() => {
    if (speakWave.voiceOn) {
      if (clip.label !== 'talking' && !talkingHookBusy) {
        talkingHookBusy = true
        play('talking', true).catch(() => {}).finally(() => { talkingHookBusy = false })
      }
    } else if (clip.label === 'talking') {
      clip.label = 'idle'
      clip.until = 0
      pos = 0
    }
  }, 150)

  // —— i18n 八语（方案 B）—— 与 client.js 同款 t() 通道（缺键回落 zh 再回落键名）。
  // 小窗不猜浏览器语言：跟 host 的 /config.lang 走（网页 client 启动时 POST /locale 推来的最后值）。
  const I18N_LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
  const I18N = { zh: {} }
  let LANG = 'zh'
  function t(key, vars) {
    const s = (I18N[LANG] && I18N[LANG][key]) ?? I18N.zh[key] ?? key
    return vars ? String(s).replace(/\{(\w+)\}/g, (m2, k) => (k in vars ? String(vars[k]) : m2)) : String(s)
  }
  async function loadI18n(lang) {
    const l = I18N_LANGS.includes(lang) ? lang : 'zh'
    try {
      const r = await fetch(`${BASE}/i18n?lang=${l}`, { cache: 'no-store' })
      if (r.ok) I18N[l] = await r.json()
      const rz = await fetch(`${BASE}/i18n?lang=zh`, { cache: 'no-store' })
      if (rz.ok) I18N.zh = await rz.json()
      LANG = l
    } catch {}
  }

  async function boot() {
    const [a, c] = await Promise.all([
      fetch(`${BASE}/actions`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
      fetch(`${BASE}/config`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
    ])
    meta = a || {}
    cfg = c || {}
    await loadI18n(cfg.lang)
    syncBubbleBox()
    await load('idle')
    // 断线自退：连续 4 轮（约 20 秒）抓不到 DSH——不管是宿主退了还是重启换了端口——
    // 就自己关掉。之前 .catch 里塞了个空对象，等于把 cfg 抹成空的还当成功，既看不出断线又丢了设置。
    let deadRounds = 0
    setInterval(async () => {
      const c2 = await fetch(`${BASE}/config`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
      if (!c2 || typeof c2 !== 'object') {
        if (++deadRounds >= 4 && window.yacheWin && window.yacheWin.quit) window.yacheWin.quit()
        return
      }
      deadRounds = 0
      cfg = c2
      syncBubbleBox()
      // 语言热切换：网页 client 切语言会 POST /locale 推给 host，小窗 5 秒巡检见 cfg.lang 变了就重拉字典
      // （菜单/气泡标签惰性求值，下次打开就是新语言）。boot 早于首次 POST 的冷启动竞态也靠这条兜住。
      if (c2.lang !== LANG) void loadI18n(c2.lang)
      // 大小也走这条巡检：设置页改了 petScale（本窗口收不到推送），5 秒内让主进程按新比例原地重建窗口
      const ns = Number(c2.petScale)
      if (Number.isFinite(ns) && ns >= 0.15 && ns <= 1.5 && Math.abs(ns - SCALE) > 1e-3 && window.yacheWin && window.yacheWin.scale) window.yacheWin.scale(ns)
    }, 5000).unref?.()
    requestAnimationFrame((t) => {
      last = t
      tick(t)
    })
    schedule()
    pollStatus()
    say(t('bubble.moved-out'))
  }

  // —— 工作状态 → 动作 + 事件队列（回复正文 / 主动搭话）——
  // host 在 /state 里带 status：turn/start→thinking、tool/call→working/working_search/working_command、
  // ask_user+审批→waiting、turn/end→success/error。持续档循环播到状态切走，收尾档播一遍自动回 idle。
  let lastStatus = ''
  let since = 0
  let seenReply = 0
  let seenProactive = 0
  const mountedAt = Date.now()
  let lastPollErr = ''
  function pollStatus() {
    setTimeout(async () => {
      try {
        // 念读中、或打字机还在吐字，每一跳都上报 speaking=1：服务端靠这个避让，别再派台词进来撞车
        // 续话耳张开（＝正录着主人的话、连续对话进行中）每一跳上报 mic=1：服务端麦闸靠这个在对话期间不派台词插话。
        // 只认 follow 耳——唤醒耳是常驻裸听环境声，要是也算「麦开着」，主动搭话就永远没机会了。
        const micOn = w.mode === 'follow' && !!w.stream
        const r = await fetch(`${BASE}/state?since=${since}` + (isSpeakBusy() || typingActive ? '&speaking=1' : '') + (micOn ? '&mic=1' : ''), { cache: 'no-store' })
        if (r.ok) {
          const d = await r.json()
          //  正文念读全哑：先把「这一跳到底收到几个事件、都是什么类型」落到日志里，
          // 否则只能靠猜。事件为空时不打（每秒一条会淹掉日志）。
          if (Array.isArray(d.events) && d.events.length) {
            console.log('[事件] 收到 ' + d.events.length + ' 条：' + d.events.map((e) => e.type + '#seq' + e.seq + (typeof e.at === 'number' ? '@' + new Date(e.at).toTimeString().slice(0, 8) : '无at')).join(' '))
          }
          // 宿主重启后服务端 seq 归零：游标不倒着追就会永远吞事件（网页版 23:02 变哑事故同款）
          if (Number(d.cursor) < since) {
            since = 0
            seenReply = 0
            seenProactive = 0
          } else since = Number(d.cursor) || since
          const st = String(d.status || '')
          // 台词不许只跟第一次：服务端 currentStatus 只在 turn/end 清、tool/call 又反复重置成
          // thinking（src\index.js:2698 附近），于是 st 字符串一路不变，原来套在 if (st!==lastStatus) 里的
          // 这句 pickLine 一辈子只跑一回。改成按「她上次开口」计时：这段时间没念读、没打字，就再配一句。
          // 但只有【持续干活的档】才循环配（turn/end 后 currentStatus 永远停在 success，
          // 结果对话早停了还在每 12 秒吐一句庆祝话）。success/error 这种收尾档只随档位变化出一次。
          const ACT_LINE_GAP_MS = 12000
          const busyNow = st === 'thinking' || st === 'waiting' || st === 'working' || st === 'working_search' || st === 'working_command'
          const dueLine = busyNow ? Date.now() - lastActLineAt > ACT_LINE_GAP_MS : st !== lastStatus && (st === 'success' || st === 'error')
          if (st && dueLine && !isSpeakBusy() && !typingActive) {
            const probe = pickLine(st)
            if (probe) {
              lastActLineAt = Date.now()
              bubbleOnly(probe)
            }
          }
          if (st !== lastStatus) {
            lastStatus = st
            statusBusy = st === 'thinking' || st === 'waiting' || st === 'working' || st === 'working_search' || st === 'working_command'
            // 帧加载失败也别把这一跳的事件处理一起带崩（lastStatus 已推进，不补播就再没机会）
            const go = statusBusy ? play(st, true) : st === 'success' || st === 'error' ? play(st) : null
            if (go) await go.catch(() => {})
            else {
              clip.label = 'idle'
              clip.until = 0
            }
          }
          // 台词已由上面那段按时间统一配，这里不再重复出，免得同一秒打两句。
          // 干活中的「⏳ 活动文案」补进气泡——网页版 client.js:3073 同款灰字，
          // 但只在没在念读、打字机也没在吐字时才显示，绝不去盖正文；台词气泡那 6 秒里也让位（actHoldUntil）。
          if (statusBusy && !isSpeakBusy() && !typingActive && Date.now() > actHoldUntil) showActivity(String(d.activity || ''))
          else if (!statusBusy && !isSpeakBusy() && !typingActive) clearActivity()
          for (const ev of d.events || []) {
            const seq = Number(ev.seq) || 0
            const fresh = typeof ev.at === 'number' && seq > 0 && (ev.at >= mountedAt || ev.at >= Date.now() - 30000)
            if (ev.type === 'reply' && ev.text && fresh && seq > seenReply) {
              seenReply = seq
              const text = String(ev.text)
              const spoken = String(ev.spoken || ev.text)
              console.log('[念读] 收到正文事件 seq=' + seq + ' 字数=' + text.length + (isSpeakBusy() || typingActive ? ' → 排队' : ' → 开念'))
              // 正忙就排队（正文优先，顶掉排队的搭话），不再两条抢同一支笔
              if (isSpeakBusy() || typingActive) pending = { text, spoken, channel: undefined }
              else typewrite(text, spoken)
            }
            if (ev.type === 'proactive' && ev.text && fresh && seq > seenProactive) {
              seenProactive = seq
              const text = String(ev.text)
              if (isSpeakBusy() || typingActive) {
                if (!pending) pending = { text, spoken: text, channel: 'proactive' }
              } else typewrite(text, text, 'proactive')
            }
          }
        }
      } catch (e) {
        // 以前这层完全静默（「拿不到就当没跳」），结果 pollStatus 一直失败也查不出来
        // ——正文念读/主动搭话/活动气泡一起哑了还不知道。
        if (String(e && e.message) !== lastPollErr) {
          lastPollErr = String(e && e.message)
          console.log('[事件] 这一跳取不到：' + lastPollErr + '（连续同样错误只报一次）')
        }
      }
      pollStatus()
    }, 1200)
  }

  // —— 待机动作调度：加权抽一个、按活跃度隔一段时间，动作起手同步念想法（与网页版同规则）——
  // categories 在 assets\actions.json 里是**数组**：[{id,label,weight,clips:[动作id…]}]，
  // 旧写法当成 {名字:权重} 的字典遍历，拿到的 weight 是个对象 → Number() 得 NaN → 归 0 →
  // 候选池永远空 → 小窗一辈子不自己动弹。
  // 现在照网页版 src\client.js:2575-2594 那条唯一正确的路重写：先按 weight 加权抽一类，
  // 再在那一类的 clips 里随机一个，noRepeatWindow 条内不重复。
  const recentActs = []
  function pickAction() {
    const cats = (meta.categories || []).filter((c) => c && Array.isArray(c.clips) && c.clips.length)
    if (!cats.length) return null
    const banned = recentActs.slice(-Math.max(0, Number(meta.noRepeatWindow) || 0))
    let total = 0
    for (const c of cats) total += Math.max(0, Number(c.weight) || 0)
    if (total <= 0) return null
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
    const id = list[Math.floor(Math.random() * list.length)] || null
    if (id) {
      recentActs.push(id)
      if (recentActs.length > 12) recentActs.shift()
    }
    return id
  }
  function schedule() {
    setTimeout(async () => {
      try {
        if (cfg.behaviorEngineEnabled !== false && String(cfg.activityLevel || 'normal') !== 'off' && !flying && !statusBusy && !isSpeakBusy()) {
          const label = pickAction()
          if (label) {
            const ok = await play(label)
            if (ok && cfg.idleSpeakLines !== false && !inQuiet(cfg.quietHours)) say(pickLine(label))
          }
        }
      } catch {
        /* 这一轮没做成就算了，下一轮再来 */
      }
      schedule()
    }, Math.max(5000, 20000 + Math.random() * 25000))
  }

  // —— 鼠标：整窗接收。拖 = 挪窗，甩 = 交给主进程做重力弹跳 ——
  // 拖拽手感照 dsh-pet 那套：
  //   · 增量一律用 e.screenX/Y（input.js:89-98：屏幕坐标与窗口位置无关，不受窗口逐帧移动影响；
  //     旧写法用 clientX，窗口每帧都在挪，参考系跟着动，差值被污染 → 手感忽大忽小、旧位置擦不净）
  //   · 宠物不硬跟手，由 rAF 弹簧逐帧追目标（motion.js:64-90 + shared-core.js:2564-2565、:2903），
  //     每帧位移被限成几像素小步、速度连续，旧位置在系统擦除前就被下一帧轻轻盖住
  const FLING_MIN = 700
  const SPRING_K = 200
  const SPRING_C = 30
  const TRAIL_KEEP_MS = 200
  const RELEASE_WINDOW_MS = 150
  const springStep = (v, x, target, dt) => v + ((target - x) * SPRING_K - v * SPRING_C) * dt
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    menu.style.display = 'none'
    const sx0 = e.screenX
    const sy0 = e.screenY
    let moved = false
    let draggingNow = false
    let haveGeo = false
    let baseX = 0
    let baseY = 0
    let petX = 0
    let petY = 0
    let targetX = 0
    let targetY = 0
    let velX = 0
    let velY = 0
    let followRef = 0
    let last = performance.now()
    const trail = []
    window.yacheWin?.geo?.().then((geo) => {
      if (!geo || !geo.bounds) return
      petX = baseX = geo.bounds.x
      petY = baseY = geo.bounds.y
      targetX = petX
      targetY = petY
      haveGeo = true
    })
    const step = () => {
      if (!draggingNow) {
        followRef = 0
        return
      }
      const now = performance.now()
      const dt = Math.min((now - last) / 1000, 1 / 30)
      last = now
      velX = springStep(velX, petX, targetX, dt)
      velY = springStep(velY, petY, targetY, dt)
      petX += velX * dt
      petY += velY * dt
      window.yacheWin?.drag?.({ x: petX, y: petY })
      followRef = requestAnimationFrame(step)
    }
    const move = (ev) => {
      const ddx = ev.screenX - sx0
      const ddy = ev.screenY - sy0
      if (!moved && Math.abs(ddx) + Math.abs(ddy) > 3) {
        moved = true
        draggingNow = true
        dragging = true
        last = performance.now()
        if (flagOn('drag')) {
          play('dragging', true)
          if (!inQuiet(cfg.quietHours) && !isSpeakBusy()) say(pickLine('dragging')) // 拎起来也得应一声
        }
        if (!followRef) followRef = requestAnimationFrame(step)
      }
      if (!moved || !haveGeo) return
      // 目标 = 按下瞬间的窗口落点 + 指针自按下起的屏幕总位移（dsh-pet input.js:131-133 同款）
      targetX = baseX + ddx
      targetY = baseY + ddy
      const t = performance.now()
      trail.push({ t, x: ev.screenX, y: ev.screenY })
      const cutoff = t - TRAIL_KEEP_MS
      while (trail.length && trail[0].t < cutoff) trail.shift()
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      draggingNow = false
      dragging = false
      if (followRef) {
        cancelAnimationFrame(followRef)
        followRef = 0
      }
      if (!moved) {
        react(e)
        return
      }
      // 甩出初速：照 dsh-pet release.ts 只取最近 RELEASE_WINDOW_MS 那段手指轨迹算平均速度
      const now = performance.now()
      const win0 = trail.filter((s) => now - s.t <= RELEASE_WINDOW_MS)
      let vx = 0
      let vy = 0
      if (win0.length >= 2) {
        const a = win0[0]
        const b = win0[win0.length - 1]
        const dt = (b.t - a.t) / 1000
        if (dt > 0.001) {
          vx = (b.x - a.x) / dt
          vy = (b.y - a.y) / dt
        }
      }
      const speed = Math.hypot(vx, vy)
      if (flagOn('throw') && speed > FLING_MIN) {
        play('dragging', true)
        const c = 4200
        window.yacheWin?.fling?.({ vx: Math.max(-c, Math.min(c, vx)), vy: Math.max(-c, Math.min(c, vy)) })
      } else {
        window.yacheWin?.drop?.()
        if (flagOn('release')) {
          play('dragging_release')
          if (!inQuiet(cfg.quietHours) && !isSpeakBusy()) say(pickLine('dragging_release'))
        }
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  })

  // 点击分区（头/身/尾/双击）：与网页版同一套比例判定和台词来源
  function zoneOf(e) {
    const r = canvas.getBoundingClientRect()
    const rx = (e.clientX - r.left) / Math.max(1, r.width)
    const ry = (e.clientY - r.top) / Math.max(1, r.height)
    if (ry < 0.45) return 'head'
    if (ry >= 0.55 && rx >= 0.62) return 'tail'
    return 'body'
  }
  function react(e, dbl) {
    if (flying) return
    const zone = dbl ? 'double' : zoneOf(e)
    if (!flagOn(zone)) return
    const now = Date.now()
    if (!dbl && now - lastTouch < Number(meta.interactionCooldownMs || 1200)) return
    lastTouch = now
    const spec = ((meta.click || {})[zone]) || {}
    const clips = (spec.clips || []).filter((s) => typeof s === 'string')
    // 同 pickLine：点击分区台词按行号取 actions.click.<zone>.<n> 键。
    const lines = (spec.lines || [])
      .map((s, i) => ({ s, i }))
      .filter((o) => typeof o.s === 'string' && o.s.trim())
      .map((o) => t('actions.click.' + zone + '.' + (o.i + 1)))
    const label = clips.length ? clips[Math.floor(Math.random() * clips.length)] : ''
    const go = label ? play(label) : Promise.resolve(false)
    void go.then((ok) => {
      if (!ok || inQuiet(cfg.quietHours) || isSpeakBusy()) return
      if (!lines.length) return
      const fresh = lines.filter((s) => s !== lineMemo)
      const pool = fresh.length ? fresh : lines
      lineMemo = pool[Math.floor(Math.random() * pool.length)]
      say(lineMemo)
    })
  }
  let lastClick = 0
  canvas.addEventListener('dblclick', (e) => {
    const now = Date.now()
    lastClick = now
    setTimeout(() => {
      if (Date.now() - lastClick >= 240) react(e, true)
    }, 260)
  })

  // —— 唤醒耳——
  // 与网页版 src/client.js:2617-2808 同一套流程与阈值：常驻录麦 → 100ms 一轮 RMS 切段
  // （说过话后静音 VAD_SILENCE_MS 自动收段）→ 16k WAV POST /wakeword → 命中带话由服务端剥词发进会话，
  // 只喊词没带话就本地应一声。她念读中（isSpeakBusy）自动收耳让位，收掉的段丢弃。
  const VAD_SILENCE_MS = 3000
  // 长句切段上限：吃设置的 vadMaxSec，但**硬夹 120 秒**——官方转写端点写死 `content-length > maxAudioBytes`
  // 直接 413「Invalid speech audio size」（maxAudioBytes 默认 4MB、maxDurationSeconds 默认 120 秒），
  // 而 16k 单声道 16bit WAV 是 32000 字节/秒，4MB ≈ 131 秒。设置里填 600 秒官方根本吃不下。
  const STT_MAX_MS = 120000
  const vadMaxMs = () => Math.min(secMs(cfg.vadMaxSec, 60), STT_MAX_MS)
  const WAKE_IDLE_MS = 30000
  const wakeVadLevel = () => Number(cfg.wakeVadLevel) || 0.004
  function encodeWav(audioBuffer) {
    const ch = audioBuffer.getChannelData(0)
    const n = ch.length
    const sr = audioBuffer.sampleRate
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
    dv.setUint16(20, 1, true)
    dv.setUint16(22, 1, true)
    dv.setUint32(24, sr, true)
    dv.setUint32(28, sr * 2, true)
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
  // —— 送检前峰值归一化 + 发送路文字闸 ——
  // 同网页版 src/client.js:722-739 同源：轻声录音会让 SenseVoice 幻觉日文假名或空串；
  // 编码前把峰值抬到 0.3——只提不压（够响或纯静音的段不动），增益封顶 10 倍免得纯底噪一起放大。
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
  const w = {
    armed: false,
    arming: false,
    stream: null,
    actx: null,
    timer: 0,
    mr: null,
    chunks: [],
    discard: false,
    voiced: false,
    lastVoice: 0,
    startedAt: 0,
    sending: false,
    cooldownUntil: 0,
    retryAt: 0,
    // 唤醒交接与连续对话：mode='wake' 等唤醒词；'follow' 是交接后接着录用户下半句。
    mode: 'wake',
    wakeSeg: false, // 这次张耳是「唤醒交接那一段」→ 送 ?wake=1 交服务端剥称呼
    followUntil: 0, // 续话窗口截止；到点自动回唤醒耳
    chatEmpty: 0, // 连续模式连吃空转写的次数（仅作记录；收麦只随停止词或闲置闸 chatIdleSec）
    barSince: 0,
  }
  function wakeTeardown(discard) {
    clearListen() // 麦一关，「🎙 我在听…」立刻摘掉
    micLive = false
    micAmp = 0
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
  // 唤醒交接 + 连续对话：
  //   wakeMode='once' → 只喊词后交接**一段**续话，发完回唤醒耳；
  //   wakeMode='chat' → 你一句我一句自动续听，整句一字不差命中停止词才收麦（闲置 chatIdleSec 也收）。
  // 断句比唤醒耳快（网页版 client.js:1696 的 vChatCut：连续模式停顿 1.5 秒就切给停止词探测；
  // 单次模式按设置的 vadSilenceSec，默认 3 秒）。
  const FOLLOW_CHAT_CUT_MS = 1500
  const matchStopWord = (text, list) => {
    const norm = (s) => String(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
    const a = norm(text)
    return !!a && String(list || '').split(/[,，、;；\n]+/).map(norm).some((x) => x && x === a)
  }
  const secMs = (v, d) => {
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n * 1000 : d * 1000
  }
  const chatOn = () => String(cfg.wakeMode || 'once') === 'chat'
  // 填 0＝不计时：闲置闸关掉，只有停止词才收麦。
  const chatIdleMs = () => (Number(cfg.chatIdleSec) === 0 ? Infinity : secMs(cfg.chatIdleSec, 30))
  async function toWav(blob) {
    const ab = await blob.arrayBuffer()
    const ac = new AudioContext({ sampleRate: 16000 })
    const decoded = await ac.decodeAudioData(ab)
    normalizeGain(decoded) // 送检前提轻声：不然 SenseVoice 拿轻声幻觉假名（同网页版 client.js 定案）
    const wav = encodeWav(decoded)
    ac.close()
    return wav
  }
  async function wakeSend(blob) {
    w.sending = true
    try {
      const wav = await toWav(blob)
      // 诊断：hit:false 时分不清是「麦克风采到静音」还是「降噪把人声压掉」，
      // 这里把 WebM 原始大小与转成 WAV 的字节数打出来——WAV 每秒 32000 字节，能直接反推录了多久。
      console.log('[唤醒耳] 送段 webm=' + blob.size + 'B wav=' + wav.byteLength + 'B ≈' + Math.round(wav.byteLength / 32000) + 's voiced=' + w.voiced)
      const r = await fetch(`${BASE}/wakeword${isSpeakBusy() ? '?interrupted=1' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: wav,
      })
      const d = await r.json().catch(() => ({}))
      console.log('[唤醒耳] /wakeword → ' + JSON.stringify(d))
      w.cooldownUntil = Date.now() + 1500
      // 只喊词没带话 → 应一声，并把麦克风交给「续话耳」（交接这一步小窗以前是缺的，
      // 所以答完「我在呢」之后没人接着录，用户紧接着说的话被当新音频送去匹配唤醒词、直接丢掉）。
      // 交接的段走 ?wake=1 交服务端剥称呼直发；wakeMode='chat' 则之后自动续听，停止词才收麦。
      if (d.hit && !d.command && !d.sent) {
        const name = String(cfg.personaUserName || '').trim() || t('common.fallback-username')
        const ack = t('bubble.wake-ack', { name })
        w.followUntil = Date.now() + (chatOn() ? chatIdleMs() : secMs(cfg.vadMaxSec, 60))
        w.wakeSeg = true
        w.chatEmpty = 0
        if (cfg.micEnabled === false) {
          typewrite(ack) // 麦克风整个关掉：只打字念一遍，不交接
        } else {
          setBubble(ack)
          const u = speak(ack, () => setTimeout(() => void wakeArm(), 250))
          if (!u) setTimeout(() => void wakeArm(), 250) // 静音/没开念读 → 直接开录
        }
      }
    } catch (e) {
      console.warn('[唤醒耳] 送检失败：' + (e?.message || e))
    } finally {
      w.sending = false
    }
  }
  // 续话段送检：chat 的唤醒交接段走 ?wake=1（服务端剥词直发）；chat 的续话段走 ?raw=1 先探测停止词，
  // 不是停止词才经 /follow 发出（停止词那句不会当提问进会话）；once 模式转写即发一段就回唤醒耳。
  async function followSend(blob, wakeSeg) {
    w.sending = true
    const chat = chatOn()
    let keep = false
    try {
      const wav = await toWav(blob)
      const q = chat ? (wakeSeg ? '?wake=1' : '?raw=1') : ''
      const r = await fetch(`${BASE}/transcribe${q}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: wav,
      })
      const d = await r.json().catch(() => ({}))
      console.log('[续话耳] /transcribe' + q + ' → ' + JSON.stringify(d))
      // 转写报错（撞官方 4MB、网络抖、模型忙）只提示，**不收麦**——连续模式下整轮对话不该被一次失败掐断
      if (!r.ok) {
        setBubble(t('bubble.transcribe-failed', { error: d.error || 'HTTP ' + r.status }))
        if (chat) {
          w.chatEmpty = 0
          keep = true
        }
      } else if (chat && wakeSeg) {
        // 唤醒交接段：剥词发送与服务端应答都在 host 做，这边只管续听。
        // 发送失败只提示，**不收麦**
        if (d.followError) setBubble(t('bubble.follow-send-failed', { error: d.followError }))
        w.chatEmpty = 0
        keep = true
      } else if (!d.text) {
        if (chat) {
          // 空转写一律只续听不收麦：麦克风只在停止词（或闲置闸 chatIdleSec）时关。
          // 旧版连吃 3 段空就收麦（「背景噪音有点大，先结束对话」），但续话耳开了
          // 回声消除＋降噪，等回答的空档里环境噪声常被切成空段——对话中途被误关。
          // w.chatEmpty 仅作记录，不再触发收麦。
          w.chatEmpty += 1
          keep = true // 环境噪音切出空段：静默重开继续听
        }
      } else if (chat && matchStopWord(d.text, cfg.stopWords)) {
        setBubble(t('bubble.wake-stop-end'))
        w.followUntil = 0 // 停止词：不发不续，麦克风就此关上
      } else if (chat) {
        w.chatEmpty = 0
        // 她自己的回声或假名垃圾（STT 听轻声）：不发进会话，只续听
        if (sendGateEcho(d.text)) {
          keep = true
        } else {
          let f = {}
          try {
            const fr = await fetch(`${BASE}/follow`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ text: d.text }),
            })
            f = await fr.json().catch(() => ({}))
          } catch (e) {
            f = { followError: String(e?.message || e) }
          }
          if (f.followError) setBubble(t('bubble.follow-send-failed', { error: f.followError }))
          else {
            keep = true
            setBubble(t('bubble.follow-sent'))
          }
          // 没发进会话也只提示不收麦
          if (f.followError) {
            w.chatEmpty = 0
            keep = true
          }
        }
      } else if (d.followError) setBubble(t('bubble.follow-send-failed', { error: d.followError }))
      else setBubble(t('bubble.follow-sent'))
    } catch (e) {
      console.warn('[续话耳] 送检失败：' + (e?.message || e))
      setBubble(t('bubble.transcribe-error', { error: e?.message || e }))
      if (chat) {
        w.chatEmpty = 0
        keep = true
      }
    } finally {
      w.sending = false
      if (keep) {
        w.cooldownUntil = 0 // 续话要紧接下一段，别吃唤醒那条 1.5 秒防重
        setTimeout(() => void wakeArm(), 300) // 等上一段轨道彻底散架再开下一段
      } else if (Date.now() >= w.followUntil) w.cooldownUntil = Date.now() + 1500
      // 不续听了就明确关窗：once 模式发完这一段必须回唤醒耳，否则巡检看窗口没到期会又张开续话耳。
      if (!keep) {
        w.wakeSeg = false
        w.followUntil = 0
      }
    }
  }
  async function wakeArm() {
    if (!w.armed || w.arming || w.stream || w.sending) return
    // 续话窗口内不受「她正在念读」限制：她答话时那颗输入框麦在网页版是照常录的（用户抢话要能打断）。
    // 唤醒段多让一道回声尾窗：念完 900ms 内余音还没散，这时张耳录进去的全是她自己。
    const follow = Date.now() < w.followUntil
    if (!follow && (isSpeakBusy() || echoTail() || flying)) return
    // 唤醒交接段也让一道回声尾窗：应答「我在呢您说」念完那一刻余音还没散，
    // 这时张耳会把尾音录进去转写、当用户的话发进会话（m00926 那串回声漏的就是这条：
    // 应答念完 250ms 就交接张耳，余音被转写成「亲爱的老爹我在呢您说」）。
    if (follow && w.wakeSeg && echoTail()) return
    if (Date.now() < w.cooldownUntil || Date.now() < w.retryAt) return
    w.arming = true
    w.mode = follow ? 'follow' : 'wake'
    const wakeSeg = follow && w.wakeSeg
    if (wakeSeg) w.wakeSeg = false
    try {
      // 唤醒耳约束保持最小：回声消除会让某些设备张耳失败、或把人声当噪声压掉。
      // 续话耳相反：必须开回声消除+降噪，否则她自己念读的回声会被录回去转写成用户的话。
      const stream = await navigator.mediaDevices.getUserMedia(
        // 唤醒段回裸采：上一版给唤醒段也开了 AEC＋降噪，
        // 正踩了网页版  那条老教训——回声消除会把人声当噪声压掉，转写回来的 text 全是空串。
        // 防她自己念读的回声被当成用户的话本来就还有第二道闸：VAD 里她念读期间唤醒段整段作废。
        // 续话段相反，AEC＋降噪留着（那一段她几乎不念长句，且要防续话时把她的短应答录回去）。
        follow
          ? { audio: { echoCancellation: true, noiseSuppression: true } }
          : { audio: true },
      )
      if (!w.armed) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      console.log('[唤醒耳] 张耳 ' + w.mode + (wakeSeg ? '（唤醒交接段）' : '') + ' chat=' + chatOn())
      if (follow) showListen() // 麦张开的那一刻就把「🎙 我在听…」挂上
      w.stream = stream
      w.chunks = []
      w.discard = false
      w.voiced = false
      w.barSince = 0
      w.lastVoice = Date.now()
      w.startedAt = Date.now()
      const mr = new MediaRecorder(stream)
      mr.ondataavailable = (e) => {
        if (e.data.size) w.chunks.push(e.data)
      }
      mr.onstop = () => {
        if (w.mr !== mr) return // 已被新一轮张耳取代，别拆新耳
        const chunks = w.chunks
        w.chunks = []
        const discard = w.discard
        w.discard = false
        wakeTeardown(false)
        if (discard) return
        const blob = new Blob(chunks, { type: 'audio/webm' })
        if (blob.size < 2000) return
        if (w.mode === 'follow') void followSend(blob, wakeSeg)
        else void wakeSend(blob)
      }
      mr.start()
      w.mr = mr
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
        // 她在念读时唤醒耳整段作废：这段录进去的基本全是她自己的回声，收掉等念完巡检会重开。
        if (w.mode === 'wake' && isSpeakBusy()) {
          micLive = false
          micAmp = 0
          w.discard = true
          try {
            w.mr?.stop()
          } catch {}
          return
        }
        // 她在说话时续话耳照常录，但不算断句也不算闲置（同网页版 client.js:1713 那道 ttsGate 冻结）：
        // 否则她念得比闲置久，闸门一关就被判成没等到话而收麦，连续对话白修。
        const gated = w.mode === 'follow' && isSpeakBusy()
        // 麦克风实时 RMS 交给 ampPump 上报——但**只在续话段报**：
        // 唤醒耳是常驻裸听环境声（等您喊「助手」），要是也报，输入框那条波就从早到晚常亮，
        // 看着像她一直在录您的话，停止词收了麦两秒后巡检重开唤醒耳又亮起来。
        // 续话段＝她确定在录您说话，这时才值得亮；她念读段由念读包络驱动，不用麦克风。
        micLive = w.mode === 'follow' || rms > wakeVadLevel() * 2
        micAmp = gated ? 0 : rms
        if (rms > (gated ? Math.max(wakeVadLevel() * 2.2, speakWaveAmp() * 1.5 + 0.006) : wakeVadLevel())) {
          w.voiced = true
          w.lastVoice = now
        } else if (!gated && w.voiced && now - w.lastVoice > (w.mode === 'follow' ? (chatOn() ? FOLLOW_CHAT_CUT_MS : secMs(cfg.vadSilenceSec, 3)) : VAD_SILENCE_MS)) {
          try {
            w.mr?.stop()
          } catch {}
          return
        }
        if (gated) {
          w.lastVoice = now
          return
        }
        const elapsed = now - w.startedAt
        // 长句切段**无条件**按 vadMaxMs 切（对齐网页版 src\client.js:1767 的 `else if (elapsed > vMax)`）：
        // 之前写成 `w.voiced && elapsed > VAD_MAX_MS`，她念读期间录进来的全是低于阈值的回声、voiced 一直 false，
        // 再赶上 chatIdleSec=0（idle=Infinity），两条闸同时失效 → 一路录到 169 秒撞官方 4MB 报
        // 「Invalid speech audio size」。
        // 闲置计时对齐网页版 src\client.js:1773：连续模式按**最后一次出声**起算（chatIdleSec 填 0＝Infinity＝永不闲置）。
        // 之前按 elapsed（这段开麦起算）判，用户在一段里 120 秒没出声就被判成闲置、连带把续话窗口清零踢回唤醒耳——
        // 就是 说的「麦克风没有一直监听」。
        const followChat = w.mode === 'follow' && chatOn()
        const idleOver = followChat
          ? now - w.lastVoice > chatIdleMs()
          : elapsed > (w.mode === 'follow' ? secMs(cfg.vadNovoiceSec, 8) : WAKE_IDLE_MS)
        if (idleOver || elapsed > vadMaxMs()) {
          if (followChat && !w.voiced) {
            w.discard = true // 一个字没录到，这段别发
            // 只有**真闲置**才收麦回唤醒耳；长句切段到点而窗口还在（chatIdleSec=0）→ 留着窗口重开继续听，
            // 对齐网页版 client.js（录满 vMax 没 voiced 只 discard；空段只续听，收麦只随停止词/闲置闸）。
            if (idleOver) {
              w.followUntil = 0
              w.wakeSeg = false
            }
          } else if (w.mode === 'follow' && !w.voiced) {
            w.discard = true
            w.followUntil = 0
            w.wakeSeg = false
          }
          try {
            w.mr?.stop()
          } catch {}
        }
      }, 100)
    } catch (e) {
      console.warn('[唤醒耳] 张耳失败：' + (e?.message || e))
      w.retryAt = Date.now() + 5000 // 设备被占/没权限：5 秒后再试，不跟任何东西抢麦
    } finally {
      w.arming = false
    }
  }
  // 开关跟着全局设置走（PUT /settings 落盘后 /config 5 秒一轮会刷进来）；张耳/收耳由这条巡检驱动。
  let wakeOn = false
  setInterval(() => {
    // 互斥：只有选了独立窗口模式，唤醒耳才归小窗；回到 DSH 窗口就收耳，
    // 免得「立刻开窗」临时开一只时两边两份耳朵抢同一句话。
    wakeOn = cfg.wakeWordEnabled !== false && cfg.desktopWindowEnabled === true
    w.armed = wakeOn
    if (!wakeOn) {
      if (w.stream) wakeTeardown(true)
      if (w.mr) {
        try {
          w.mr.stop()
        } catch {}
      }
      return
    }
    if (isSpeakBusy() || flying) {
      // 续话态不收耳：她答话时麦要一直张着，VAD 那条闸自己会冻结计时。
      if (w.mode === 'follow' && w.stream) return
      if (w.stream) wakeTeardown(true)
      if (w.mr) {
        try {
          w.mr.stop()
        } catch {}
      }
      return
    }
    if (!w.stream && !w.sending) void wakeArm()
  }, 2000)

  // 右键菜单：跟 DSH 窗口里那只的四模块三级树对齐（src/client.js:708-849）——
  // 一级：🎨桌宠设置 / 🎤语音 / 🎈行为 / 🔧扩展功能 / ⚙️设置… / 🚪退出桌宠；
  // 二级挂一级右侧。小窗窄放不下第三块面板：三级直接替换二级内容，顶上带「← 返回」。
  // 所有开关/选档都走 PUT /settings 单字段（与设置页同路），本地先改一笔 ✓ 立刻翻；
  // 非 volatile 字段 host 落盘会重启插件，小窗跟着 GET /config 5 秒一轮对齐。
  const sub = document.getElementById('sub')
  // 惰性求值（SIZES/MODES 同理）：字典异步拉取，模块期 t() 会冻结成裸键串。
  const SIZES = () => [
    [t('menu.size.xs'), 0.25],
    [t('menu.size.sm'), 0.4],
    [t('menu.size.md'), 0.6],
    [t('menu.size.lg'), 0.9],
  ]
  let muted = false
  let menuXY = { x: 0, y: 0 }
  let subKind = null
  // 菜单比窗口高时向主进程借高
  let menuGrew = false
  let menuBorrow = 0
  // 对话模式两档互斥：once=说完即关 / chat=停止词才关。
  // 只有 settings.js 那一个 wakeMode 字段，选了一档另一档自然灭，不存在同时开。
  const MODES = () => [
    ['once', t('menu.mode.once')],
    ['chat', t('menu.mode.chat')],
  ]
  // 行首打 ✓（当前档/已开的开关），与网页版 Menu 一个语义
  const row = (label, act, id, checked, dis) =>
    `<div class="it${dis ? ' dis' : ''}"${act ? ` data-act="${act}"` : ''}${id ? ` data-id="${id}"` : ''}>${checked ? '✓ ' : '　'}${label}</div>`
  const HR = '<div class="hr"></div>'
  // 本地先改一笔再 PUT，菜单里的 ✓ 不用等 5 秒一轮的 /config 就翻（张耳巡检等同理）
  function setCfg(patch) {
    cfg = { ...cfg, ...patch }
    fetch(`${BASE}/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => {})
  }
  // 布尔快捷开关：data-id 带默认值方向（t=默开，f=默关），勾选语义跟字段默认走
  const tog = (label, key, defTrue) =>
    row(label, 'tog', key + '|' + (defTrue ? 't' : 'f'), defTrue ? cfg[key] !== false : cfg[key] === true)
  const drill = (id, label) => row(label + ' ▶', 'sub', id, subKind === id)
  const mod = (id, label) =>
    row(label + ' ▶', 'sub', id, subKind === id || String(subKind || '').indexOf(id + '.') === 0)
  function closeMenu() {
    menu.style.display = 'none'
    sub.style.display = 'none'
    subKind = null
    if (menuGrew) {
      menuGrew = false
      menuBorrow = 0
      window.yacheWin?.menu?.({ h: 0 }) // 借来的窗口高度还回去
    }
  }
  function buildMenu() {
    menu.innerHTML =
      mod('pet', t('menu.root.pet')) +
      mod('voice', t('menu.root.voice')) +
      mod('behavior', t('menu.root.behavior')) +
      mod('more', t('menu.root.more')) +
      HR +
      row(t('menu.root.settings'), 'settings') +
      HR +
      row(t('menu.root.quit'), 'quit')
  }
  // 二级=模块开关清单；带 '.' 的 kind=三级选项组（替换二级面板，顶行返回）
  function subBody(kind) {
    const back = row(t('menu.back'), 'sub', String(kind).split('.')[0])
    if (kind === 'pet')
      return (
        drill('pet.size', t('menu.sub.size')) +
        drill('pet.activity', t('menu.sub.activity')) +
        tog(t('menu.sub.bubble'), 'bubbleEnabled', true) +
        tog(t('menu.sub.window'), 'desktopWindowEnabled', false)
      )
    if (kind === 'voice')
      return (
        row(muted ? t('menu.sub.unmute') : t('menu.sub.mute'), 'mute') +
        tog(t('menu.sub.wake'), 'wakeWordEnabled', true) +
        tog(t('menu.sub.silent'), 'silentMode', false) +
        (cfg.silentMode === true ? row(t('menu.sub.speak-disabled'), null, null, false, true) : tog(t('menu.sub.speak'), 'speakReplies', true)) +
        drill('voice.lang', t('menu.sub.lang')) +
        drill('voice.mode', t('menu.sub.mode'))
      )
    if (kind === 'behavior')
      return (
        tog(t('menu.sub.behavior'), 'behaviorEngineEnabled', true) +
        drill('behavior.level', t('menu.sub.level')) +
        tog(t('menu.sub.proactive'), 'speakProactive', true) +
        tog(t('menu.sub.llm'), 'llmLinesEnabled', true) +
        ((meta.menu || []).length ? drill('behavior.act', t('menu.sub.act')) : '')
      )
    if (kind === 'more') {
      // 余额类认 DeepSeek 钥匙（与网页版同判据，m00720）：从没配过 → 灰行不能点。
      const noKey = cfg.hasDeepseekKey === false
      return (
        tog(t('menu.sub.weather'), 'weatherEnabled', true) +
        (noKey ? row(t('menu.sub.balance-nokey'), null, null, false, true) : tog(t('menu.sub.balance'), 'balanceEnabled', false)) +
        (noKey ? row(t('menu.sub.balance-check-nokey'), null, null, false, true) : row(t('menu.sub.balance-check'), 'balance')) +
        tog(t('menu.sub.subagents'), 'includeSubagents', false)
      )
    }
    if (kind === 'pet.size') {
      const cur = Number(cfg.petScale) || 0.4
      return back + SIZES().map(([label, s]) => row(label, 'scale', String(s), cur === s)).join('')
    }
    if (kind === 'pet.activity')
      return (
        back +
        row(t('menu.opt.persona'), 'opt', 'activityStyle|persona', String(cfg.activityStyle || 'persona') !== 'plain') +
        row(t('menu.opt.plain'), 'opt', 'activityStyle|plain', String(cfg.activityStyle || '') === 'plain')
      )
    if (kind === 'voice.mode')
      return (
        back +
        MODES().map(([k, label]) => row(label, 'opt', 'wakeMode|' + k, String(cfg.wakeMode || 'once') === k)).join('')
      )
    // 回复念读语言（m03543）：与网页 TTS 卡同一配置键；语言名用原生写法不译，pick 的 key|value 通用解析直接复用。
    if (kind === 'voice.lang')
      return (
        back +
        [
          ['auto', t('menu.lang.auto')],
          ['zh', '中文'],
          ['en', 'English'],
          ['ja', '日本語'],
          ['es', 'Español'],
          ['fr', 'Français'],
          ['de', 'Deutsch'],
          ['ru', 'Русский'],
          ['pt', 'Português'],
        ]
          .map(([k, label]) => row(label, 'opt', 'ttsReplyLang|' + k, String(cfg.ttsReplyLang || 'auto') === k))
          .join('')
      )
    if (kind === 'behavior.level')
      return (
        back +
        [
          ['calm', t('menu.level.calm')],
          ['normal', t('menu.level.normal')],
          ['lively', t('menu.level.lively')],
          ['off', t('menu.level.off')],
        ]
          .map(([k, label]) => row(label, 'opt', 'activityLevel|' + k, String(cfg.activityLevel || 'normal') === k))
          .join('')
      )
    if (kind === 'behavior.act')
      return back + (meta.menu || []).filter((m) => m && m.id && m.label).map((m) => row(m.label, 'play', m.id)).join('')
    return ''
  }
  function subTop(kind) {
    // 三级是从二级里点进去的，返回行贴在原位置行顶
    const anchor = menu.querySelector('[data-act="sub"][data-id="' + kind + '"]')
    if (anchor) return menuXY.y + (typeof anchor.offsetTop === 'number' ? anchor.offsetTop : 34)
    const parent = String(kind).split('.')[0]
    const pa = menu.querySelector('[data-act="sub"][data-id="' + parent + '"]')
    const si = sub.querySelector('[data-act="sub"][data-id="' + kind + '"]')
    const base = Number.parseInt(sub.style.top, 10)
    if (si && Number.isFinite(base)) return base + si.offsetTop
    return menuXY.y + (pa && typeof pa.offsetTop === 'number' ? pa.offsetTop : 34)
  }
  function showSub(kind) {
    const first = subKind === null
    // 顶边要先按【旧】内容量（三级返回行的位置挂在二级那行上），innerHTML 一换就量不到了
    const y = subTop(kind)
    subKind = kind
    sub.innerHTML = subBody(kind)
    sub.style.display = 'block'
    const sh = Math.min(280, sub.scrollHeight || 0)
    const w = window.innerWidth
    const left = menuXY.x + 158 + 150 > w ? Math.max(4, menuXY.x - 150) : menuXY.x + 158
    if (first) menuXY.y = Math.max(4, Math.min(menuXY.y, window.innerHeight - 320))
    // 二级/三级面板比窗口高时向主进程借高，否则底下的行被窗口边裁掉
    const needSub = Math.max(0, y + sh + 12 - window.innerHeight)
    if (needSub > menuBorrow) {
      menuGrew = true
      menuBorrow = needSub
      window.yacheWin?.menu?.({ h: needSub })
    }
    const top = Math.max(4, Math.min(y, window.innerHeight - sh - 8))
    sub.style.left = left + 'px'
    sub.style.top = top + 'px'
  }
  function buildSub(kind) {
    showSub(kind)
  }
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    buildMenu()
    // 先显形再量尺寸：display:none 时 offsetHeight 恒为 0，拿 180 兜底会把菜单顶出窗口
    menu.style.display = 'block'
    const mw = menu.offsetWidth || 150
    const mh = menu.offsetHeight || 180
    const need = Math.max(0, mh + 12 - window.innerHeight)
    if (need) {
      menuGrew = true
      menuBorrow = need
      window.yacheWin?.menu?.({ h: need })
    }
    menuXY = {
      x: Math.max(4, Math.min(e.clientX, window.innerWidth - mw - 6)),
      // 借高会把窗口顶边往上推 need，同一点屏幕坐标在新窗口里就低了 need，跟着补上
      y: Math.max(4, Math.min(e.clientY + need, window.innerHeight + need - mh - 6)),
    }
    menu.style.left = menuXY.x + 'px'
    menu.style.top = menuXY.y + 'px'
    subKind = null
    sub.style.display = 'none'
  })
  function pick(el) {
    const act = el.dataset.act
    if (!act) return
    // 一级模块 / 二级钻取 / 返回：同一个 'sub' 动作，再点同一项收起
    if (act === 'sub') {
      const k = el.dataset.id
      if (subKind === k) {
        sub.style.display = 'none'
        subKind = null
      } else buildSub(k)
      return
    }
    // 布尔开关：本地翻 ✓ + PUT，菜单留开便于连点（与网页版 onToggle 同行为）
    if (act === 'tog') {
      const [key, def] = String(el.dataset.id).split('|')
      const on = def === 't' ? cfg[key] !== false : cfg[key] === true
      setCfg({ [key]: !on })
      if (sub.style.display === 'block') sub.innerHTML = subBody(subKind)
      return
    }
    // 静音是这只窗的本地状态（不进全局设置）
    if (act === 'mute') {
      muted = !muted
      if (sub.style.display === 'block') sub.innerHTML = subBody(subKind)
      return
    }
    closeMenu()
    if (act === 'quit') return window.yacheWin?.quit?.()
    if (act === 'play') return playNamed(el.dataset.id)
    // 查一次余额（m00683）：host 现拉后把结果 push 成 proactive 台词，本窗 1.2 秒轮询自动进气泡念读。
    if (act === 'balance') {
      fetch(BASE + '/balance', { cache: 'no-store' }).catch(() => {})
      return
    }
    // 多档选择（干活提示风格/对话模式/活跃度）：key|value 走同一个 PUT /settings，
    // 本地先改一笔，2 秒巡检与 chatOn() 立刻照新档走，不用等 5 秒一轮的 /config。
    if (act === 'opt') {
      const [key, value] = String(el.dataset.id).split('|')
      setCfg({ [key]: value })
      return
    }
    if (act === 'scale') {
      // 大小走全局设置那一条路：PUT petScale，再让主进程按新比例重建窗口
      setCfg({ petScale: Number(el.dataset.id) })
      if (window.yacheWin && window.yacheWin.scale) window.yacheWin.scale(Number(el.dataset.id))
      return
    }
    // 小窗里没有 DSH 的 React 设置面板。旧做法只 POST /focus-host 唤窗，还得主人自己点进设置。
    // m00913 定案：改 POST /settings-open —— host 记时间戳+唤窗一个请求全包，
    // 网页侧 5 秒 /config 巡检见 settingsAt 变新就在主窗里直接弹设置弹窗（最多延迟 5 秒）。
    if (act === 'settings') {
      fetch(BASE + '/settings-open', { method: 'POST' }).catch(() => {})
    }
  }
  menu.addEventListener('click', (e) => e.target && e.target.dataset ? pick(e.target) : null)
  // 收留与不收留由 pick 自己定：sub 钻取/tog/mute 留开连点，opt/scale/play/quit/settings 收
  sub.addEventListener('click', (e) => {
    if (!e.target || !e.target.dataset) return
    pick(e.target)
  })
  // 点别处收起（同网页版那层透明遮罩的作用）
  document.addEventListener('mousedown', (e) => {
    if (menu.style.display !== 'block') return
    if (menu.contains(e.target) || sub.contains(e.target)) return
    closeMenu()
  })
  // 菜单点一下：播那段动作 + 念她做这动作的想法（thoughtLines）
  async function playNamed(id) {
    if (flying) return
    const ok = await play(id)
    if (!ok) return
    if (inQuiet(cfg.quietHours) || isSpeakBusy()) return
    const line = pickLine(id)
    if (line) say(line)
  }

  // 主进程飞行动作的事件：落地切回收尾帧 + 念一句
  window.yacheWin?.onEvent?.((d) => {
    if (!d) return
    if (d.evt === 'flying') flying = true
    // 主进程报来窗口实际往上借了多少高（顶上放不下时会少借）：菜单顶边按实数校正
    if (d.evt === 'menuGeo') {
      const add = Math.max(0, Math.round(Number(d.data && d.data.add) || 0))
      const back = menuBorrow - add
      menuBorrow = add
      if (back > 0 && menu.style.display === 'block') {
        menuXY = { x: menuXY.x, y: Math.max(4, menuXY.y - back) }
        menu.style.top = menuXY.y + 'px'
      }
    }
    // 菜单开着时用户点了桌宠外面：这窗只有桌宠那么大，外面的点击进不了渲染进程，
    // 只能靠主进程报失焦来收菜单
    if (d.evt === 'blur') closeMenu()
    // 主进程报撞了一下墙：按「屏幕碰撞」开关决定念不念（一次飞行只喊一声，主进程那边已记账）
    if (d.evt === 'bump') {
      if (flagOn('bounce') && !inQuiet(cfg.quietHours) && !isSpeakBusy()) say(pickLine('bounce'))
    }
    if (d.evt === 'landed') {
      flying = false
      if (flagOn('release')) play('dragging_release')
      if (!inQuiet(cfg.quietHours)) say(pickLine('throw'))
    }
  })

  boot().catch(() => {})
})()
