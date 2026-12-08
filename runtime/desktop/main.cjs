/**
 * 助手桌宠「独立窗口模式」主进程。
 *
 * 由 DSH 侧（src/index.js）用 ~/.dsh/electron/electron.exe 直接拉起：
 *   electron.exe <本文件>  + 环境变量 DSH_YACHE_BASE / DSH_YACHE_SCALE / DSH_YACHE_POS / DSH_YACHE_HOST_PID
 * 机制照本机已跑通的 dsh-pet helper 抄：透明 + 无边框 + 置顶 + 不进任务栏，数据仍从 DSH 的 HTTP 路由取。
 * 与 dsh-pet 的区别：第一版**不开点击穿透**，窗口整块接收鼠标，点她、拖她、双击都照旧。
 *
 * 物理（下坠 + 撞边反弹）放在主进程做：飞行时每帧都要 setBounds，走 IPC 往返会抖。
 * 位置存档在主进程写文件（%LOCALAPPDATA%\dsh-yache-pet\desktop-pos.json），不依赖网页 localStorage。
 */
let electronApi
try {
  electronApi = require('electron')
} catch (error) {
  // 被以纯 Node 模式拉起时内置 electron 模块不注册（宿主 spawn 前必须删掉 ELECTRON_RUN_AS_NODE）
  process.stderr.write(
    '[yache-desktop] 启动失败：被以纯 Node 模式拉起（ELECTRON_RUN_AS_NODE=' +
      JSON.stringify(process.env.ELECTRON_RUN_AS_NODE ?? null) +
      '）。宿主 spawn 前必须删除该变量。原始错误：' +
      (error instanceof Error ? error.message.split('\n')[0] : String(error)) +
      '\n',
  )
  process.exit(3)
}
const { app, BrowserWindow, ipcMain, screen, shell, session, net } = electronApi
const fs = require('node:fs')
const path = require('node:path')

app.setName('dsh-yache-pet-desktop')

// 念读要在没人点过的情况下自己开口（回复到了就播 WAV），Chromium 默认的自动播放策略会拦，
// 报 "play() failed because the user didn't interact"。这里直接放行——独立小窗本来就是她自己的嗓子。
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// Windows 的透明分层窗（WS_EX_LAYERED）两条合成路各有毛病：
//   硬件合成（DWM）——拖动时四周出黑边，本机这种装了虚拟显示器的环境还可能整窗黑底；
//   软件合成——拖动后旧位置像素擦不掉，留一串残影。
// 默认走软件合成，用户可用环境变量 DSH_YACHE_GPU=1 切回硬件合成对比看哪条路干净。
if (process.platform === 'win32') {
  if (process.env.DSH_YACHE_GPU !== '1') app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu-sandbox')
}

const BASE = String(process.env.DSH_YACHE_BASE || '').replace(/\/+$/, '')
// 宿主准入 fence 上线后页面必须与 API 同源才能进 fence：插件 spawn 时塞进来的
// launch-token 地址，拿它预热 cookie 后走 BASE + '/page' 路由加载页面；
// 换不到 cookie（宿主没给/失败）就回退 loadFile 老路，小窗降级不崩
const AUTH_URL = String(process.env.DSH_YACHE_AUTH_URL || '').replace(/\/+$/, '')
let cookieWarmed = false
async function warmCookie() {
  if (cookieWarmed || !AUTH_URL || !BASE) return
  cookieWarmed = true
  try {
    await net.fetch(AUTH_URL, { redirect: 'follow' })
  } catch (e) {
    log('cookie 预热失败：' + (e && e.message))
  }
}
function sessionHasCookie(url) {
  return new Promise((resolve) => {
    try {
      const r = session.defaultSession.cookies.get({ url })
      if (r && typeof r.then === 'function') r.then((cs) => resolve(Array.isArray(cs) && cs.length > 0), () => resolve(false))
      else session.defaultSession.cookies.get({ url }, (cs) => resolve(Array.isArray(cs) && cs.length > 0))
    } catch { resolve(false) }
  })
}
async function loadPet(q) {
  const search = q.toString()
  if (AUTH_URL && BASE) {
    await warmCookie()
    if (await sessionHasCookie(BASE)) {
      try {
        await win.loadURL(BASE + '/page?' + search)
        return
      } catch (e) {
        log('loadURL page 失败：' + (e && e.message))
      }
    }
  }
  return win.loadFile(path.join(__dirname, 'pet.html'), { search })
}
// petScale 现在有两个来源：环境变量（插件 spawn 时按当时的设置给的初值）与右键菜单「大小」档
// （渲染端报 yache:scale，改完全局设置再让主进程按新比例重建窗口）——所以 SCALE 不能再是 const。
let SCALE = Math.min(1.5, Math.max(0.15, Number(process.env.DSH_YACHE_SCALE) || 0.4))
const POS_FILE = process.env.DSH_YACHE_POS || ''
// 初始位置四角（全局设置 windowPosition）与置顶（alwaysOnTop）：插件 spawn 时按当时的设置给初值。
// 语义与网页版一致——只有「从没拖过」（无 POS_FILE 存档）才按 windowPosition 落位，拖过以存档为准。
const ANCHOR = String(process.env.DSH_YACHE_ANCHOR || 'bottom-right')
const ON_TOP = process.env.DSH_YACHE_ONTOP !== '0'
const HOST_PID = Number(process.env.DSH_YACHE_HOST_PID || 0)
const LOG = process.env.DSH_YACHE_LOG || ''

// 帧画布原始尺寸 412×344（assets/pet 全部帧同源）。画布按 petScale 等比缩放后贴窗口底部，
// 上面那块是气泡区——宽高**直接取全局设置里的 bubbleWidth/bubbleHeight 原值**（
// 全局设置只有一个来源，小窗要跟 DSH 窗口里那只一模一样；网页版 src/client.js:3044-3074 的气泡
// 本来就不跟 petScale 折算），所以窗口总尺寸由渲染端报了气泡尺寸现算，见下面 yache:layout。
const SHEET_W = 412
const SHEET_H = 344
let PET_W = Math.round(SHEET_W * SCALE)
let PET_H = Math.round(SHEET_H * SCALE)
const BUB_GAP = 8 // 与网页版容器 gap:8 同值
// 气泡是圆角 14 + 带投影的，窗口边贴到气泡边就会把圆角和投影裁成直角，四周留出余量。
const PAD_X = 14
const PAD_TOP = 14
// 念读声纹那条带的高度（pet.js 里 WAVE_H=24 + 4px 间距），窗口得给它让位，否则波会被裁掉
// 开机先按设置默认值（280×240）开窗，渲染端读到 /config 后用真值纠正一次。
// 现在由宿主 spawn 时用 DSH_YACHE_BUB="宽x高" 把设置里的真气泡宽高带进来（区间与 pet.js 的 clamp 同值）。
// 之前这里写死 280x240：设置改过气泡尺寸后，开窗先按 280x240 开、渲染端报到真尺寸再缩一次，
// 按脚底锚定就把窗口顶边往下推一截；那个纠正落点又被 writePos 存了盘，于是每重启一次往下漂一次。
const BUB_PARTS = String(process.env.DSH_YACHE_BUB || '').split(/[x,\s]+/)
const BUB_W0 = Math.min(520, Math.max(160, Math.round(Number(BUB_PARTS[0]) || 280)))
const BUB_H0 = Math.min(600, Math.max(100, Math.round(Number(BUB_PARTS[1]) || 240)))
let WIN_W = Math.max(PET_W, BUB_W0) + PAD_X * 2
let WIN_H = PET_H + BUB_GAP + BUB_H0 + PAD_TOP
// 渲染端报过来的真气泡宽高，换大小时照它重算窗口（不回到 280x240 的初值）
let curBub = { w: BUB_W0, h: BUB_H0 }

// 物理参数与网页侧 src/client.js 的 fling() 逐字同源，只把边界换成真实屏幕。
const G = 2600 // px/s² 下坠重力
const REST = 0.52 // 撞边反弹系数
const FLOOR = 0.6 // 蹭地水平摩擦
const STOPV = 110 // 低于此速视为停下
const TICK_MS = 16

function log(msg) {
  if (!LOG) return
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`)
  } catch {
    /* 日志写不动不影响桌宠 */
  }
}

// 宿主进程没了就自己退：绝不留一个赖在屏幕上的僵尸助手。
let hostGone = false
function exitForDeadHost() {
  if (hostGone) return
  hostGone = true
  log('host gone, exit')
  app.exit(0)
}
for (const s of [process.stdout, process.stderr]) s.on('error', () => exitForDeadHost())
if (HOST_PID > 0) {
  setInterval(() => {
    try {
      process.kill(HOST_PID, 0)
    } catch (e) {
      if (e && e.code === 'ESRCH') exitForDeadHost()
    }
  }, 3000).unref()
}

// 存档按「脚底中心」记（cx = 窗口水平中心，by = 窗口底边，h = 存档当时的窗高）。
// 原先存的是窗口左上角，可窗高随气泡高变化：同一只脚的位置在「默认 240 高」和「设置真值」两种窗高下
// 对应的顶边差着一截，读档后布局再纠正一次就变成一次向下漂移。存脚底 + 窗高，读档时按当前窗高换算回去。
function readPos() {
  if (!POS_FILE) return null
  try {
    const d = JSON.parse(fs.readFileSync(POS_FILE, 'utf8'))
    // 存档带「当时用的四角」标记：设置里改了四角（d.wp !== ANCHOR）就不认这份存档，按新四角重摆；
    // 同一个四角下拖过的位置才继续用。DSH 窗口内那只（src/client.js 的 yache-pet:pos）走同一条规则。
    if (d.wp && d.wp !== ANCHOR) return null
    const cx = Number(d.cx)
    const by = Number(d.by)
    if (Number.isFinite(cx) && Number.isFinite(by)) return { x: Math.round(cx - WIN_W / 2), y: Math.round(by - WIN_H) }
    const x = Number(d.x)
    const y = Number(d.y) // 老格式（左上角）：读一次即可，本次改动后写回的就是新格式
    return Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : null
  } catch {
    return null
  }
}
function writePos(p) {
  if (!POS_FILE) return
  try {
    fs.mkdirSync(path.dirname(POS_FILE), { recursive: true })
    fs.writeFileSync(POS_FILE, JSON.stringify({ cx: Math.round(p.x + WIN_W / 2), by: Math.round(p.y + WIN_H), h: WIN_H, wp: ANCHOR }))
  } catch (e) {
    log(`writePos 失败：${e && e.message}`)
  }
}

/** 窗口所在屏的工作区（多屏跟随她当前所在那块屏；任务栏不算可落区）。 */
function workAreaOf(b) {
  const d = screen.getDisplayMatching(b) || screen.getPrimaryDisplay()
  return d.workArea
}

let win = null
let flying = 0
let flyStop = null

function stopFlight() {
  if (flying) {
    clearInterval(flying)
    flying = 0
  }
  flyStop = null
}

function toRenderer(evt, data) {
  if (win && !win.isDestroyed()) win.webContents.send('yache:event', { evt, data })
}

function clampToWork(b) {
  const wa = workAreaOf(b)
  return {
    x: Math.min(Math.max(b.x, wa.x), wa.x + Math.max(0, wa.width - b.width)),
    y: Math.min(Math.max(b.y, wa.y), wa.y + Math.max(0, wa.height - b.height)),
    width: b.width,
    height: b.height,
  }
}

/**
 * 「她身子」贴边用的窗口越界量。
 * 撞边原先拿**整个透明窗口**当边界，可窗口比画布大一圈——画布在 pet.html 里是 `bottom:0; left:50%`
 * 贴窗底居中，左右各多出 (WIN_W-PET_W)/2、上方多出 (WIN_H-PET_H)（那截是气泡留的空位），
 * 实测窗 278x328 / 画布 247x206 ⇒ 身子离屏幕边还差 15（左右）/ 122（上）像素就先弹了。
 * 所以允许窗口超出工作区这么多：身子真贴屏幕四边，超出去的是空透明区，画面上无所谓。
 * 底边仍按工作区算——画布贴窗底，窗口底就是她的脚。
 * 注意：这只管独立小窗（撞真实屏幕）。DSH 窗口内那只撞的是 DSH 视口，另在 src/client.js:3043-3044
 * 按 window.innerWidth/innerHeight 算，两边边界本就不同，别混用。
 */
function bodyOver() {
  return { dx: Math.max(0, Math.round((WIN_W - PET_W) / 2)), dy: Math.max(0, WIN_H - PET_H) }
}

/** 按身子贴边把窗口夹进所在屏工作区（拖拽与飞行共用）。 */
function bodyLimits(x, y) {
  const wa = workAreaOf({ x, y, width: WIN_W, height: WIN_H })
  const { dx, dy } = bodyOver()
  const minX = wa.x - dx
  const minY = wa.y - dy
  return {
    minX,
    maxX: Math.max(minX, wa.x + wa.width - WIN_W + dx),
    minY,
    maxY: Math.max(minY, wa.y + wa.height - WIN_H),
  }
}

app
  .whenReady()
  .then(() => {
    // 唤醒耳要常驻录麦：这窗没有系统权限弹窗可点，直接放行媒体权限，
    // 渲染端 getUserMedia 才不会一直 5 秒一轮回「张耳失败」。只放媒体一类，别的照旧拒。
    try {
      const ses = session.defaultSession
      ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media' || permission === 'mediaKeySystem'))
      ses.setPermissionCheckHandler((_wc, permission) => permission === 'media' || permission === 'mediaKeySystem')
    } catch {}
    // 旧缓存一次性清干净：
    // 改成协商缓存之前发出的响应带 `max-age=86400`，小窗磁盘里那批**同名旧帧**在有效期内
    // 连请求都不会发，光改服务端头没用。所以这次开机清一次，写标记文件，往后不再清
    // （往后靠 etag 的 304 保证素材一改立刻生效）。
    try {
      const flag = path.join(app.getPath('userData'), 'cache-cleared-v1')
      if (!fs.existsSync(flag)) {
        session.defaultSession.clearCache().then(() => {
          try {
            fs.mkdirSync(path.dirname(flag), { recursive: true })
            fs.writeFileSync(flag, String(Date.now()))
          } catch {}
        })
      }
    } catch {}
    const wa = workAreaOf(screen.getPrimaryDisplay().bounds)
    const saved = readPos()
    // 没存过位置才按设置里的「初始位置」落角（拖过的位置以 POS_FILE 为准）
    const M = 24
    const start = saved || {
      x: ANCHOR.endsWith('left') ? wa.x + M : wa.x + wa.width - WIN_W - M,
      y: ANCHOR.startsWith('top') ? wa.y + M : wa.y + wa.height - WIN_H - M,
    }
    win = new BrowserWindow({
      x: start.x,
      y: start.y,
      width: WIN_W,
      height: WIN_H,
      show: false,
      useContentSize: true,
      transparent: true,
      // 透明窗必须显式给全透明底色，否则 Chromium 仍按默认底色合成一层，拖动时旧位置擦不干净
      backgroundColor: '#00000000',
      frame: false,
      alwaysOnTop: ON_TOP,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      focusable: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        // 不许 Chromium 缓存「隐藏期的那一帧」拿来当新位置的内容——透明窗挪动时的残影正来自这份旧帧
        paintWhenInitiallyHidden: false,
      },
    })
    win.setAlwaysOnTop(ON_TOP, 'screen-saver')
    win.webContents.setBackgroundThrottling(false)
    win.webContents.on('context-menu', (e) => e.preventDefault())
    // 渲染进程（pet.js）的 console 原本哪都不落，排障全瞎。
    // 把 [唤醒耳]/[续话耳] 这些日志转进主日志，一次改动以后都能靠它定位。
    // 上一版这里有个白名单正则（只放 唤醒耳|续话耳|语音|念读），结果新加的 [事件]/[声纹] 探针
    // 被它整条滤掉，害我误判「小窗没收到事件」。现在照单全收，
    // 连 level 一起落，报错和警告一眼看得出。
    win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      log(`[渲染]${['', '（提示）', '（警告）', '（报错）'][Number(level)] || ''} ${message}${sourceId ? ` (${String(sourceId).split(/[\\/]/).pop()}:${line})` : ''}`)
    })
    win.once('ready-to-show', () => win.showInactive())
    // 关掉 GPU 合成后首帧有时不产出、ready-to-show 永不触发（dsh-pet windows.js:238 同款兜底）
    setTimeout(() => {
      if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive()
    }, 600).unref()
    cur = { x: start.x, y: start.y }
    lastReqKey = start.x + ',' + start.y + ',' + WIN_W + ',' + WIN_H
    // 位置只在「主人真挪完」时落盘：拖完 yache:drop、甩停落地各写一次，足够。
    // 原先这里还挂个 moved 事件写盘，可 setContentBounds（布局纠正、菜单借高、换大小）也会触发 moved，
    // 等于把程序性挪动也存了盘——「从没拖过才按四角」当场失效，还每重启叠一次偏移。
    // 菜单展开时渲染端收不到窗口外的点击（这窗只有桌宠那么大，点桌面根本传不进来），所以靠失焦收菜单。
    win.on('blur', () => toRenderer('blur'))
    win.on('closed', () => {
      win = null
    })
    const q = new URLSearchParams({ base: BASE, scale: String(SCALE), sheet: `${SHEET_W}x${SHEET_H}` })
    loadPet(q).catch((e) => {
      log(`页面加载失败：${e && e.message}`)
      app.exit(1)
    })
    log(`窗口就绪 ${WIN_W}x${WIN_H} @${start.x},${start.y} base=${BASE}`)
  })
  .catch((e) => {
    log(`启动失败：${e && e.stack}`)
    app.exit(1)
  })

// —— IPC：渲染端只报「拖了多少 / 甩多快」，位置和物理都由主进程算，少一跳往返 ——
// 全程只用 contentBounds（内容区），绝不与 getBounds/setBounds 混用：无边框窗在 Windows 上
// 带一圈不可见边，setBounds 会把这圈边算进高度，于是 每拖一下窗口就长高一截。
// 位置以「我们自己请求过的值」为唯一权威（cur），从不拿 getContentBounds() 回读值当准：
// dsh-pet 的 ipc.js:30-31 专门写明——跨缩放屏 DIP↔物理往返有向外取整与原点舍入，回读值永远不等于
// 设定值；拿回读值喂下一轮，等于每次挪动都顺带改一次尺寸，透明窗一改尺寸就整窗重画、旧位置擦不掉，
// 这正是 一路反馈的拖动残影。尺寸恒定 WIN_W×WIN_H，只有 x/y 会变。
let cur = { x: 0, y: 0 }
let lastReqKey = ''

function geoSet(x, y) {
  const nx = Math.round(x)
  const ny = Math.round(y)
  cur = { x: nx, y: ny }
  const key = nx + ',' + ny + ',' + WIN_W + ',' + WIN_H
  if (key === lastReqKey) return cur // 同一落点不重复设，省掉一次整窗重画
  lastReqKey = key
  win.setContentBounds({ x: nx, y: ny, width: WIN_W, height: WIN_H }, false)
  return cur
}
function boundsNow() {
  return { x: cur.x, y: cur.y, width: WIN_W, height: WIN_H }
}

ipcMain.handle('yache:geo', () => {
  if (!win) return null
  const b = boundsNow()
  return { bounds: b, work: workAreaOf(b), scale: SCALE }
})

ipcMain.on('yache:drag', (_e, d) => {
  if (!win) return
  stopFlight()
  // 渲染端弹簧已经算好「这一帧该落到哪」（绝对 DIP），主进程只负责夹进工作区再挪窗。
  // 不再收增量：增量是拿 clientX 算的，窗口每帧在动，参考系被污染——dsh-pet input.js:89-98
  // 的注释专门写明要用屏幕坐标，手感和小步长就是这么来的。
  const rx = Number(d && d.x)
  const ry = Number(d && d.y)
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return
  // 拖拽也按「她身子」夹边：拖到屏幕边时身子贴边，不再差那 15/122 像素。
  const L = bodyLimits(rx, ry)
  geoSet(Math.min(Math.max(rx, L.minX), L.maxX), Math.min(Math.max(ry, L.minY), L.maxY))
})

ipcMain.on('yache:drop', () => {
  if (win) writePos(cur)
})

ipcMain.on('yache:fling', (_e, v) => {
  if (!win) return
  stopFlight()
  let x = cur.x
  let y = cur.y
  let vx = Number(v && v.vx) || 0
  let vy = Number(v && v.vy) || 0
  let last = Date.now()
  // 撞墙喊一声：一次飞行只报渲染进程一次（渲染端按 bounce 开关决定念不念），弹两三下不连喊。
  let bumped = false
  const bump = () => {
    if (bumped) return
    bumped = true
    toRenderer('bump', null)
  }
  toRenderer('flying', null)
  flying = setInterval(() => {
    if (!win) return stopFlight()
    const now = Date.now()
    const dt = Math.min(0.05, (now - last) / 1000) || 0
    last = now
    vy += G * dt
    x += vx * dt
    y += vy * dt
    // 边界按「她身子」算，不按透明窗口外框算：允许窗口超出工作区那截空透明区。
    const L = bodyLimits(x, y)
    if (x < L.minX) {
      x = L.minX
      if (Math.abs(vx) > 260) bump()
      vx = -vx * REST
    } else if (x > L.maxX) {
      x = L.maxX
      if (Math.abs(vx) > 260) bump()
      vx = -vx * REST
    }
    if (y < L.minY) {
      y = L.minY
      if (Math.abs(vy) > 260) bump()
      vy = -vy * REST
    } else if (y >= L.maxY) {
      y = L.maxY
      if (Math.abs(vy) > 260) bump()
      vy = -vy * REST
      vx *= FLOOR
    }
    geoSet(x, y)
    const grounded = cur.y >= L.maxY - 1
    if (Math.abs(vx) < STOPV && (grounded || Math.abs(vy) < STOPV)) {
      stopFlight()
      writePos(cur)
      toRenderer('landed', null)
    }
  }, TICK_MS)
})

// 渲染端读到 /config 里的气泡宽高后报过来：窗口尺寸现算（宽=画布宽与气泡宽取大、高=气泡高+间距+画布高），
// 宠物贴窗口底部不动——所以「气泡变高」只会把窗往上长，绝不会盖到宠物身上。
ipcMain.on('yache:layout', (_e, d) => {
  if (!win) return
  const bw = Math.min(520, Math.max(160, Math.round(Number(d && d.w) || BUB_W0)))
  const bh = Math.min(600, Math.max(100, Math.round(Number(d && d.h) || BUB_H0)))
  const nw = Math.max(PET_W, bw) + PAD_X * 2
  const nh = PET_H + BUB_GAP + bh + PAD_TOP
  if (nw === WIN_W && nh === WIN_H) return
  const oldW = WIN_W
  const oldH = WIN_H
  WIN_W = nw
  WIN_H = nh
  // 以「脚底中心」为锚：横向居中不变、底部不跳，只有顶边随气泡长短伸缩
  const c = clampToWork({ x: cur.x + Math.round((oldW - nw) / 2), y: cur.y + (oldH - nh), width: nw, height: nh })
  cur = { x: c.x, y: c.y }
  lastReqKey = ''
  geoSet(c.x, c.y)
  curBub = { w: bw, h: bh }
  log(`布局更新 窗 ${nw}x${nh}（画布 ${PET_W}x${PET_H} + 气泡 ${bw}x${bh}）@${cur.x},${cur.y}`)
})

// 右键菜单「大小」档：petScale 是全局设置（渲染端已 PUT /settings 存好），这里只按新比例重建窗口，
// 再带新 scale 重载页面——画布尺寸是渲染端按 query 里的 scale 算的，不重载就会出现窗口与画布不一致。
// 仍以「脚底中心」为锚（同 yache:layout），换大小时她的脚不离开原地。
ipcMain.on('yache:scale', (_e, s) => {
  if (!win) return
  const v = Math.min(1.5, Math.max(0.15, Number(s) || 0.4))
  if (Math.abs(v - SCALE) < 0.001) return
  const oldW = WIN_W
  const oldH = WIN_H
  SCALE = v
  PET_W = Math.round(SHEET_W * SCALE)
  PET_H = Math.round(SHEET_H * SCALE)
  const nw = Math.max(PET_W, curBub.w) + PAD_X * 2
  const nh = PET_H + BUB_GAP + curBub.h + PAD_TOP
  WIN_W = nw
  WIN_H = nh
  const c = clampToWork({ x: cur.x + Math.round((oldW - nw) / 2), y: cur.y + (oldH - nh), width: nw, height: nh })
  cur = { x: c.x, y: c.y }
  lastReqKey = ''
  geoSet(c.x, c.y)
  writePos(cur)
  const q = new URLSearchParams({ base: BASE, scale: String(SCALE), sheet: `${SHEET_W}x${SHEET_H}` })
  loadPet(q).catch((e) => log(`换大小重载失败：${e && e.message}`))
  log(`大小改为 ${SCALE}，窗口 ${nw}x${nh} @${cur.x},${cur.y}`)
})

// 菜单「设置…」：小窗里没有 DSH 的 React 设置面板，用系统浏览器打开同一份设置页
ipcMain.on('yache:open', (_e, u) => {
  const url = String(u || '')
  if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {})
})

// 右键菜单临时借高。
// 渲染端报来需要多高：窗口照它说的往**上**长（底边不动⇒她的脚不离开原地），菜单关了就缩回原尺寸。
// 存的是 menuBack=借高之前的 bounds，收回时原样还回去，绝不跟 yache:layout 算出来的正常尺寸打架。
let menuBack = null
ipcMain.on('yache:menu', (_e, d) => {
  if (!win) return
  const need = Math.max(0, Math.min(600, Math.round(Number(d && d.h) || 0)))
  if (!need) {
    if (!menuBack) return
    const b = menuBack
    menuBack = null
    WIN_W = b.width
    WIN_H = b.height
    cur = { x: b.x, y: b.y }
    geoSet(b.x, b.y)
    lastReqKey = ''
    log(`菜单收起，窗口缩回 ${b.width}x${b.height} @${b.x},${b.y}`)
    return
  }
  if (!menuBack) menuBack = { x: cur.x, y: cur.y, width: WIN_W, height: WIN_H }
  else if (WIN_H - menuBack.height >= need) return // 早就借够了，别再长一次
  const nh = menuBack.height + need
  const c = clampToWork({ x: menuBack.x, y: menuBack.y - (nh - menuBack.height), width: menuBack.width, height: nh })
  const realAdd = menuBack.y - c.y // 顶边被工作区上沿夹住时实际往上挪得少，渲染端要按这个挪菜单
  WIN_W = c.width
  WIN_H = c.height
  cur = { x: c.x, y: c.y }
  lastReqKey = ''
  geoSet(c.x, c.y)
  toRenderer('menuGeo', { add: Math.max(0, realAdd) })
  log(`菜单借高 ${WIN_W}x${WIN_H} @${cur.x},${cur.y}`)
})

ipcMain.on('yache:quit', () => app.exit(0))

