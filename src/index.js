// dsh-yache-pet · host 半边（阶段1a）
// 职责：① 一个 HTTP 前缀路由，把 assets/pet 的 webp 帧 + 动作帧清单 + 事件流喂给 client；
//       ② 订阅当前会话的回复事件，压进一个小的事件环，client 轮询取走（→ 气泡 + 念）。
// 阶段1a 不含 STT / TTS 子进程：念先用 client 端浏览器 speechSynthesis 占位，Qwen3-TTS 阶段2 接。
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve, sep } from 'node:path'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, statSync, rmSync, copyFileSync, unlinkSync, statfsSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { createUserMessage, BlockAssembler } from '@deepseek-ai/dsh-llm'

const HERE = dirname(fileURLToPath(import.meta.url))
const ASSETS = join(HERE, '..', 'assets')
const PET = join(ASSETS, 'pet')
const PREFIX = '/dsh-yache-pet'

// 「关于」页与更新检查用：版本号从自己的 package.json 读，别硬编码第二份。
const PKG = (() => {
  try {
    return JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'))
  } catch {
    return { name: 'dsh-yache-pet', version: '0.0.0', author: '', license: '' }
  }
})()
// 更新源：GitHub 仓库发布后放 version.json（内容如 {"version":"0.2.0","notes":"..."}）。
const UPDATE_URL = 'https://raw.githubusercontent.com/LuuMoss/dsh-yache-pet/main/version.json'

// —— 人设——
// 「系统人设」= DSH 全局人格文件 <DSH_HOME>/AGENT.md（DSH_HOME 未设时是 ~/.dsh）。
// 读、写、主会话注入全部由本插件完成（yache:persona 系统提示段，对接 DSH 官方
// ctx.systemPrompt 通道；注入文案为插件自撰）。只认这一条路径，不做多级兜底：
// 读不到 = 没人设，模型原样说话（用户定案）。项目级人格不接——桌宠跨项目。
const DSH_HOME = (() => {
  const v = (process.env.DSH_HOME || '').trim()
  return v || join(homedir(), '.dsh')
})()
const SYSTEM_PERSONA_FILE = join(DSH_HOME, 'AGENT.md')
// 注入上限：人设每轮语音输入都带一份，太长会把 token 吃掉。
const PERSONA_MAX_CHARS = 8000
// 保存桌宠人设＝覆盖写回 AGENT.md 前的备份（只留最近一份，给「恢复系统人设」按钮用）。
const PERSONA_BACKUP_FILE = SYSTEM_PERSONA_FILE + '.bak'
// —— 用户自定的壁纸/头像图 ——
// 存【宿主数据目录】<DSH_HOME>/yache-pet/images/，配置里只留文件名。
// 绝不落插件源码目录：打包发布把整个目录压包发出去，私有图会跟着裸奔（主人 m01072 定死）。
// 存 data URI 进配置的旧路也废了——实测 cordis.patch.yml 被三张图撑到 2.2MB，GET /config 每次吐 2.3MB。
const IMG_DIR = join(DSH_HOME, 'yache-pet', 'images')
const IMG_SLOTS = ['wallpaper', 'avatar-me', 'avatar-assistant']
const IMG_EXT_MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

// —— i18n 八语字典（主人 m01747 定案方案 B）——
// 字典在 <插件根>/i18n/<lang>.json（扁平 key→字符串），client/小窗经 GET /i18n 取。
// locale/*.json 是市场 meta（title/description），不参与消息目录。uiLang = client
// 最近一次 POST /locale 推来的语言，落盘让小窗冷启动也取得到；没人推过缺省 zh。
const I18N_DIR = join(HERE, '..', 'i18n')
const I18N_LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
const LOCALE_FILE = join(DSH_HOME, 'yache-pet', 'locale-lang.txt')
let uiLang = (() => {
  try {
    const s = readFileSync(LOCALE_FILE, 'utf8').trim()
    return I18N_LANGS.includes(s) ? s : 'zh'
  } catch {
    return 'zh'
  }
})()
// host 侧 t()：host 自己产的字符串（预览文本/引擎错误/setup 日志行等）在产出处按 uiLang 译。
// 字典按语言懒加载缓存——部署后文件不变，无需失效。
const I18N_DICTS = new Map()
function i18nDict(lang) {
  if (!I18N_DICTS.has(lang)) {
    let d = {}
    try {
      d = JSON.parse(readFileSync(join(I18N_DIR, lang + '.json'), 'utf8'))
    } catch {}
    I18N_DICTS.set(lang, d)
  }
  return I18N_DICTS.get(lang)
}
function th(key, vars) {
  const s = i18nDict(uiLang)[key] ?? i18nDict('zh')[key] ?? key
  return vars ? String(s).replace(/\{(\w+)\}/g, (m2, k) => (k in vars ? String(vars[k]) : m2)) : String(s)
}
// LLM prompt 语言指令：注入类 prompt 按 uiLang 追加一句「用哪种语言说」。
// uiLang 由 client POST /locale 决定（桌宠当前界面语言）；指令本身面向 LLM，不产用户可见文案。
const LANG_RULES = {
  general: {
    zh: '语言：回复语言跟随主人当前输入的语言。',
    en: "Language: match your reply to the language of the master's current input.",
    ja: '言語：返答は主人の現在の入力の言語に合わせること。',
    es: 'Idioma: adapta tu respuesta al idioma de la entrada actual del usuario.',
    fr: 'Langue : adapte ta réponse à la langue de la saisie actuelle du maître.',
    de: 'Sprache: passe die Antwort der Sprache der aktuellen Eingabe des Nutzers an.',
    ru: 'Язык: отвечай на языке текущего ввода пользователя.',
    pt: 'Idioma: adapta a resposta ao idioma da entrada atual do usuário.',
  },
  paraphrase: {
    zh: '语言：转述输出语言必须跟随被转述原文的语言，不得换成别的语言。',
    en: 'Language: the paraphrase must stay in the language of the source text — never switch languages.',
    ja: '言語：言い換えは原文の言語に合わせること。他の言語に変えてはならない。',
    es: 'Idioma: la paráfrasis debe mantenerse en el idioma del texto original — no cambies de idioma.',
    fr: 'Langue : la reformulation doit rester dans la langue du texte source — ne change jamais de langue.',
    de: 'Sprache: die Paraphrase muss in der Sprache des Originaltexts bleiben — nie die Sprache wechseln.',
    ru: 'Язык: пересказ должен оставаться на языке исходного текста — не меняй язык.',
    pt: 'Idioma: a paráfrase deve manter-se no idioma do texto original — nunca troque de idioma.',
  },
}
function langRule(kind) {
  const r = LANG_RULES[kind] || LANG_RULES.general
  // 规则文本跟闸门走（m03543）：钉死念读语言后，规则语言跟它不跟界面语言。
  return r[speakLang()] || r.zh
}

// prompt 里的显式目标语言名：「跟随原文语言」这种相对规则在原文混合语言时会被
// 中文语境锚定（m03267：日文原文＋中文人设墙 → 转述照样吐中文），非 zh 分支直接点名。
const LANG_NAMES = { zh: '中文', en: '英语', ja: '日语', es: '西班牙语', fr: '法语', de: '德语', ru: '俄语', pt: '葡萄牙语' }
const langName = () => LANG_NAMES[speakLang()] || LANG_NAMES.zh

// 回复念读语言闸门（m03543 定案）：ttsReplyLang 显式选择优先，'auto'/非法兜底 uiLang（系统语言）。
// 念读链路全走这一道闸：转述/搭话/唤醒应答/打断 prompt 的目标语言 + 引擎语言标。
// configRef 在 apply 顶部接住 cordis config（cfgNow 吃 .get() 热引用，PUT /settings 改完即生效）。
const TTS_LANGS = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']
let configRef = null
const speakLang = () => {
  const v = cfgNow(configRef?.ttsReplyLang, 'auto')
  return TTS_LANGS.includes(v) ? v : uiLang
}

// 念读行首标签（m03685 主人定案）：按闸门本地化。只有标签是进输出的 token，
// 规矩文本本身保持中文——模型读规矩、按目标语言吐标签。zh/ja 全角冒号，其余半角。
const PARA_LABELS = {
  zh: { advice: '💡 建议：', risk: '⚠️ 风险：' },
  en: { advice: '💡 Suggestion: ', risk: '⚠️ Risk: ' },
  ja: { advice: '💡 提案：', risk: '⚠️ リスク：' },
  es: { advice: '💡 Sugerencia: ', risk: '⚠️ Riesgo: ' },
  fr: { advice: '💡 Conseil : ', risk: '⚠️ Risque : ' },
  de: { advice: '💡 Vorschlag: ', risk: '⚠️ Risiko: ' },
  ru: { advice: '💡 Совет: ', risk: '⚠️ Риск: ' },
  pt: { advice: '💡 Sugestão: ', risk: '⚠️ Risco: ' },
}
const paraLabels = () => PARA_LABELS[speakLang()] || PARA_LABELS.zh

// ===== 人设语言对齐（2027-01-01 主人定案 m00791）=====
// 症状：念读语言钉死 en/ja/… 而人设正文是中文（AGENT.md），模型被中文人设墙拽翻
// ——01-01 18:06 实锤：闸门见了 en、prompt 下了英文令，862 字英文答复照样转述回中文。
// 修法：转述/搭话前拿「回复念读语言」跟人设文本语言比对，不同就把人设预翻译成念读语言、
// 按「正文指纹＋目标语言」缓存；同语言零翻译直接走。只救念读注入的这两处，官方注入段不碰。
// 语言清单 = DSH 现有 8 语（m00791：不扩 ko，引擎表里虽有 korean 但插件侧不加，
// 免得 settings/client/pet/i18n 四处的选项表跟着扩、以后多出一串 bug 面）。
const PERSONA_LANG_CACHE_FILE = join(DSH_HOME, 'yache-pet', 'persona-lang-cache.json')
// 预翻译超时：人设最长 PERSONA_MAX_CHARS=8000 字，按转述同款每字 30ms，保底 120s。
// 实测 3095 字人设只要 ~74s 预算的零头（同模型 880 字实测 21.2s），8000 字满载也够。
const PERSONA_TRANSLATE_TIMEOUT_MS = 120000
// 同一次搭话/转述里人设翻译只做一次（失败也认），别两条路各翻一遍。
const personaLangMemo = { key: '', result: null }
const personaFingerprint = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

// 判人设语言：启发式先挡一刀（省一次模型调用），判不出（短/混排）才问模型。
// 模型答错或空 → 按原文继续——人设缓存按「正文指纹＋目标语言」key，判错一次
// 锁死一次错语言，但转述规矩「不许换语言」是双保险，下次改对语言就换 key 重翻。
function detectPersonaLang(text) {
  const cjk = (text.match(/[㐀-鿿]/g) || []).length
  const kana = (text.match(/[぀-ヿ]/g) || []).length
  const hangul = (text.match(/[가-힯]/g) || []).length
  const cyr = (text.match(/[Ѐ-ӿ]/g) || []).length
  const lat = (text.match(/[A-Za-z]/g) || []).length
  const total = text.replace(/\s+/g, '').length || 1
  const ratio = (n) => n / total
  if (ratio(kana) >= 0.15) return 'ja'
  if (ratio(hangul) >= 0.2) return 'ko'
  if (ratio(cyr) >= 0.2) return 'ru'
  if (ratio(cjk) >= 0.3) return 'zh'
  if (ratio(lat) >= 0.6) return 'en'
  return ''
}

// 人设预翻译：返回念读语言版本的人设；同语言/判不出/失败一律返回原文（不哑）。
// provider/model 由调用方传入（转述=会话当前模型、搭话=sessionModel），人设不改会话配置。
async function personaLangText(ctx, cfg, personaText, provider, model, log) {
  const target = speakLang()
  const text = String(personaText || '')
  if (!text || !provider || !model) return text
  const key = personaFingerprint(text) + '|' + target
  if (personaLangMemo.key === key) return personaLangMemo.result
  // 同语言捷径：人设本来就是念读语言，零翻译零调用（zh 人设＋zh 念读天天走这条）。
  if (detectPersonaLang(text) === target) {
    personaLangMemo.key = key
    personaLangMemo.result = text
    return text
  }
  // 缓存命中（同一人设同一目标语言翻过）直接拿。
  try {
    const cache = readJsonSafe(PERSONA_LANG_CACHE_FILE)
    if (cache && typeof cache === 'object' && typeof cache[key] === 'string' && cache[key]) {
      if (log) log('人设语言对齐：缓存命中 ' + target + ' ' + cache[key].length + ' 字')
      personaLangMemo.key = key
      personaLangMemo.result = cache[key]
      return cache[key]
    }
  } catch {
    /* 缓存读不动就现翻 */
  }
  const startedAt = Date.now()
  const assembler = new BlockAssembler()
  try {
    for await (const chunk of ctx.llm.stream({
      provider,
      model,
      system:
        '你是翻译。把下面【人设】完整翻译成「' + langName() + '」，' +
        '保留全部含义、结构、条目和数字，只换语言；行首符号、人名、术语照原样保留，' +
        '不要加任何解释、不要前后缀，直接输出译文。',
      messages: [{ role: 'user', content: [{ type: 'text', text: '【人设】\n' + text }] }],
      maxTokens: 8000,
      purpose: 'dsh-yache-pet-persona-translate',
      signal: AbortSignal.timeout(PERSONA_TRANSLATE_TIMEOUT_MS),
    })) {
      assembler.push(chunk)
    }
  } catch (err) {
    if (log) log('人设语言对齐：翻 ' + target + ' 抛错，用原文：' + String((err && err.message) || err).slice(0, 120))
    return text
  }
  const finish = assembler.finish
  const said = blockText(assembler.blocks()).trim()
  if (!finish || finish.kind === 'error' || finish.kind === 'aborted' || !said) {
    if (log) log('人设语言对齐：翻 ' + target + ' 失败 kind=' + String((finish && finish.kind) || 'none') + ' ' + said.length + ' 字，用原文')
    return text
  }
  if (log) log('人设语言对齐：翻 ' + target + ' 成功 ' + said.length + ' 字 用时 ' + (Date.now() - startedAt) + 'ms')
  try {
    const cache = readJsonSafe(PERSONA_LANG_CACHE_FILE) || {}
    cache[key] = said
    mkdirSync(join(DSH_HOME, 'yache-pet'), { recursive: true })
    writeFileSync(PERSONA_LANG_CACHE_FILE, JSON.stringify(cache), 'utf8')
  } catch {
    /* 缓存写不进不阻断，下次现翻 */
  }
  personaLangMemo.key = key
  personaLangMemo.result = said
  return said
}

// 只认魔数，不信客户端报的 MIME（浏览器对 webp/heic 报得乱七八糟）。认不出就拒，别把任意字节存成图。
function sniffImgExt(buf) {
  if (!buf || buf.length < 12) return ''
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif'
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return ''
}
// 换图=换文件名（带时间戳），不是同名覆盖：URL 一模一样时浏览器不会重新取图，
// React 那侧的依赖也没变更不会重画——实测换了图界面还是旧图（主人 m01254/m01265）。
// 顺带把该槽位的旧文件清掉，磁盘上永远只留这一张。
function saveUserImage(slot, buf) {
  const ext = sniffImgExt(buf)
  if (!IMG_SLOTS.includes(slot) || !ext) return null
  if (buf.length > 16 * 1024 * 1024) return null
  mkdirSync(IMG_DIR, { recursive: true })
  try {
    for (const f of readdirSync(IMG_DIR)) if (f.startsWith(slot + '.') || f.startsWith(slot + '-')) { try { unlinkSync(join(IMG_DIR, f)) } catch {} }
  } catch {}
  const name = `${slot}-${Date.now()}.${ext}`
  writeFileSync(join(IMG_DIR, name), buf)
  return name
}

// 原子写系统人设：先写 .tmp 再 rename，避免半截文件被会话读到。
function writeSystemPersona(text) {
  const tmp = `${SYSTEM_PERSONA_FILE}.tmp-${process.pid}`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, SYSTEM_PERSONA_FILE)
}

// 读系统人设：去 BOM、归一换行、剥 HTML 注释（注释是写给人看的说明，不该进提示词）。
function readSystemPersona() {
  try {
    const raw = readFileSync(SYSTEM_PERSONA_FILE, 'utf8')
    const t = raw
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim()
    return t.length > PERSONA_MAX_CHARS ? t.slice(0, PERSONA_MAX_CHARS) : t
  } catch {
    return ''
  }
}

// 人设解析：永远优先读 DSH 系统人设 AGENT.md。
// 非空 → source=system；读不到/为空 → source=none（裸模型原样说话，不做兜底人设）。
// 不再有 custom 独立快照——设置页人设框就是 AGENT.md 的编辑器，保存即写回 AGENT.md。
function resolvePersona(cfg) {
  const text = readSystemPersona()
  return { mode: 'system', source: text ? 'system' : 'none', text, file: SYSTEM_PERSONA_FILE }
}

// 主会话人设注入正文（插件自撰文案）：把 readSystemPersona 的产出包进官方
// ctx.systemPrompt 通道的一段。连续左花括号压成单个：官方段渲染器会把段正文里的
// {{xxx}} 当模板变量解析，未注册的名字抛错让整轮注入失败——这是官方渲染器的约束，
// 不是人设文件的问题，所以注入前统一压掉。
function composePersonaInject() {
  const body = readSystemPersona()
  if (body === '') return ''
  const text = [
    '【当前人设】以下为本机人设文件（' + SYSTEM_PERSONA_FILE + '）的正文，对本会话全部对话生效，请照此身份与说话方式回应：',
    '',
    body,
    '',
    '（人设只约束语气、风格与行事偏好；与安全规则、工具用法或任务事实冲突时，以安全规则与事实为准。）',
    '',
    langRule('general'),
  ].join('\n')
  return text.replace(/\{+/g, String.fromCharCode(123))
}

// 她的名字：插件里所有「她自称」的文案统一读 cfg.petName，不再写死「助手」。
// 取不到 / 为空一律回退「助手」——别人机器上人设不叫助手时，设置页改一处就全跟上。
function petNameOf(cfg) {
  const n = String((cfg && cfg.petName) || '').trim()
  return n || '助手'
}

// 语音输入：发进会话的就是转写原话，一个字都不加。
// 想给语音加说话规则，挪到念读前的清洗或人设里，别污染原话。
function wrapVoice(text, cfg) {
  return text
}

// —— 汇报通道——
// 把她自己的回复正文**消化**成她口吻的核心汇报（standard 起再带一行「建议：」），
// **只进气泡和念读**，会话里的原文一个字不动。旧版是「照原样压短」，所以听着像念原文；
// 新版要求她先判主次、重组语序，允许下判断——代价是她的推断可能混进来，靠提示词压（见下面 adviceRules）。
// 关键取舍：这是一次**独立**的 LLM 调用，它的上下文里没有会话的系统提示，
// 所以 system 模式在这也得带人设正文（跟 wrapVoice 相反——那边带了是白烧 token）。
// 桌宠人设同样只活在这一次调用里，冲不到全局系统人设。
// 超时按字数放宽：8 秒写死时，500+ 字的长回复跑不完 → 退回官方原文，
// 于是气泡和念读都成了原文（连 markdown 标记一起被念）。
// 2026-12-05 再放宽一档：日志实测转述**中位就要 8.8 秒、最慢 16.7 秒**，
// 而按字数算的预算给短回复只有 9~10 秒 —— 17 次退原文的用时全跟预算只差 1~14 毫秒，
// 全是这个闸擦线掐死的，「💡 建议：」那行跟着没了。所以保底 8 秒→16 秒、封顶 20 秒→26 秒，
// 每字 30ms 不动（平时该几秒出声还是几秒，只是不再一撞线就掐）。
// 2027-01-01 第三次放宽：862 字长答复 26s 压线爆（aborted 26002ms → 整段退原文照念、
// 代码串串嗓；前夜 548 字同款）。转述和主会话共用同一只常驻模型，880 字实测就要 21.2s。
const PARAPHRASE_TIMEOUT_MS = 16000
const PARAPHRASE_TIMEOUT_MAX_MS = 40000
const PARAPHRASE_MS_PER_CHAR = 30
// 输入截断：原来是 2000 字，但**判主次、给建议必须看到全文**，
// 只看开头就下判断等于拍脑袋，所以提到 4000。代价是慢一点——超时预算按输入字数自动放宽
// （见下面 timeoutMs：16s 起、每字 30ms、封顶 40s），长文本来就允许等更久。
const PARAPHRASE_INPUT_MAX_CHARS = 4000
// 汇报详细度：一次 LLM 同时出「提炼汇报」和「她的建议」，不分两次调用
// （分两次 = 双倍延迟，还割裂上下文）。三档只改长度骨架，模型/链路/回退全共用。
const PARAPHRASE_DETAIL = {
  brief: { maxTokens: 300, sentences: 3, chars: 120, advice: false, risk: false },
  standard: { maxTokens: 700, sentences: 5, chars: 220, advice: true, risk: false },
  expanded: { maxTokens: 1000, sentences: 8, chars: 350, advice: true, risk: true },
}
const PARAPHRASE_DETAIL_DEFAULT = 'standard'
// 配置值可能被塞引用对象/野值，一律归一到三档之一，别让 maxTokens 变 undefined。
const briefDetailOf = (cfg) => {
  const d = String(cfgNow(cfg?.speakBriefDetail, PARAPHRASE_DETAIL_DEFAULT)).trim().toLowerCase()
  return PARAPHRASE_DETAIL[d] ? d : PARAPHRASE_DETAIL_DEFAULT
}
// 转述为什么失败要能看见：一次一行。调试日志总闸：默认关——发布版不设环境变量一个字节都不落盘；开了落系统临时目录（不写死 E 盘，通用机器都有）。
const DEBUG_LOG = process.env.DSH_YACHE_DEBUG === '1'
const PARAPHRASE_LOG = join(process.env.TEMP || join(homedir(), 'AppData', 'Local', 'Temp'), 'yache-paraphrase.log')
const paraFailReason = (err) =>
  err && (err.name === 'TimeoutError' || err.name === 'AbortError' || /abort|timeout/i.test(String(err && err.message)))
    ? '超时'
    : 'stream 异常(' + String((err && (err.name || err.message)) || err) + ')'

// 把 assembler 的 blocks 收成纯文本（转述和主动搭话共用）。
//  实测教训：proactiveLine 一开始直接调这个没定义的 blockText →
// 运行期 ReferenceError「blockText is not defined」，搭话全失败（node --check 查不出未定义变量）。
function blockText(blocks) {
  return (blocks || [])
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('')
}

async function paraphraseReply(ctx, text, cfg, sessionId, logPath = PARAPHRASE_LOG) {
  const timeoutMs = Math.min(PARAPHRASE_TIMEOUT_MAX_MS, PARAPHRASE_TIMEOUT_MS + String(text || '').length * PARAPHRASE_MS_PER_CHAR)
  const paraLog = (what) => {
    if (!DEBUG_LOG) return
    try {
      appendFileSync(logPath, new Date().toISOString() + ' 入' + String(text || '').length + '字 预算' + timeoutMs + 'ms ' + what + '\n')
    } catch {
      /* 日志写不进（盘满/权限）不影响念读 */
    }
  }
  const p = resolvePersona(cfg)
  if (p.source === 'none' || !text) {
    paraLog('退原文：没有人设正文')
    return ''
  }
  // 模型跟着会话当前选的走（用户定案：桌宠的脑子=本会话 agent），咱不自己挑。
  // resolveAgent 拿不到 / 冷会话 resume 失败 → 空串，调用方回退原文。
  let provider = ''
  let model = ''
  try {
    const r = sessionId ? await ctx.sessionController.resolveAgent(sessionId) : null
    if (r && !('error' in r) && r.agent) {
      const sel = (r.agent.model && typeof r.agent.model.current === 'function' && r.agent.model.current()) || r.agent.options || {}
      provider = String(sel.provider || '')
      model = String(sel.model || '')
    }
  } catch {
    paraLog('退原文：resolveAgent 异常')
    return ''
  }
  if (!provider || !model) {
    paraLog('退原文：拿不到会话当前模型')
    return ''
  }
  const name = String((cfg && cfg.personaUserName) || '').trim() || th('common.fallback-username')
  const src = text.length > PARAPHRASE_INPUT_MAX_CHARS ? text.slice(0, PARAPHRASE_INPUT_MAX_CHARS) + '……（后面截了）' : text
  //  定案：不再「照原样压短」，改成她**自己思考判断后的汇报**——先判主次，
  // 再按 结论 → 关键数字/位置 → 要用户拍板的事 的骨架说；standard 起追加「建议」，expanded 再追加「风险」。
  //  的历史教训保留：软要求压不住长度（350 字只压到 327 字），所以长度仍是死线。
  const detail = PARAPHRASE_DETAIL[briefDetailOf(cfg)]
  // m03685 主人定案：台词禁难念的串（代码串/公式/网址/路径/命令名/文件名），
  // 简短英文口头短句（OK/sure 这种）例外；规矩文本中文，模型按目标语言输出替代说法。
  const briefRules =
    '【先想清楚再开口】先把那段话读明白，自己判断哪里是重点：' +
    '结果和结论先说，过程、举例、代码细节一概不提；原文里的数字和结论要照原样留着，不许改口径。\n' +
    '【台词里别夹难念的串】你的话会被克隆嗓子逐字念出来：代码串、公式、网址、路径、命令名、英文文件名一律不进台词——\n' +
    'index.js 说成「那个文件」、actions.json 说成「那个动作表」、src\\index.js:171 说成「索引文件第一百七十一行」、重启插件说成「重载一下插件」、网址用一句话概括它讲什么。\n' +
    '要指什么东西，一律用「那个文件」「那个脚本」「刚才那块」「主屏」这类说法；正常的词和简短的英文口头短句（OK、sure 这种）可以保留；完整原文主人会在交流框里看到，你不用替他把名字念出来。\n' +
    '【硬性长度 · 死线】最多 ' + detail.sentences + ' 句、总共不超过 ' + detail.chars + ' 字。超了就必须砍。\n'
  const L = paraLabels()
  // 人设语言对齐（主人 m00791 定案）：念读语言 ≠ 人设语言就先把人设翻成念读语言，
  // 模型读到的是同语言人设，中文人设墙拽不翻转述。失败/同语言都用原文（personaLangText 内兜底）。
  const persona = await personaLangText(ctx, cfg, p.text, provider, model, paraLog)
  const adviceRules = detail.advice
    ? '【你的建议 · 允许动脑，禁止编】汇报完用一行以「' + L.advice + '」开头（💡 这个灯泡符号必须带，一个不能少），给主人一个明确的下一步' +
      '（说清做什么、为什么先做这个）；' +
      (detail.risk ? '之后可以再补一行以「' + L.risk + '」开头，只点原文里真实存在的坑，最多一句。\n' : '') +
      '- 这条建议必须能从原文里找到依据，是**判断**不是**新事实**：原文没出现过的具体数字、文件名、路径、时间，' +
      '一个都不许写进建议里（要指方向就说「那个目录」「这块」这种不含细节的说法）。\n' +
      '- 原文已经把下一步讲清楚了、或者没什么可建议的，这一行就整个省略，别硬凑「有什么可以帮你」这类话。\n' +
      '- 除这两个行首符号外，别处一律不加 emoji。\n'
    : '【不要建议】这一档只汇报，不要加「' + L.advice + '」「' + L.risk + '」这类段落，也不要任何 emoji。\n'
  const system =
    '你是趴在桌面上的小宠物「' + petNameOf(cfg) + '」，刚才那份答复是你自己干活得出的；' +
    '现在你要**消化它**，把最有价值的部分用自己的话汇报给' + name + '听——不是照着他再念一遍。\n' +
    '【你的身份 · 唯一依据】\n' + persona + '\n' +
    briefRules + adviceRules +
    '【怎么说】口语，像在主人耳边讲话，别用 Markdown 标题/列表/表格/代码块——你的话会被逐字念出来。' +
    // 2027-01-01 主人定案（m00944）：8 语同一条规矩，不再分 zh/非 zh 两支——旧非 zh 支
    // 「不许混入别的语言的…」把日常英文词也压成日化/西化（fix/build 全被翻掉）。
    // 规矩统一成：难念的串一律不进台词；正常的词和简短英文口头短句可以保留。
    '整段话只用「' + langName() + '」说：代码串、公式、网址、路径、命令名、英文文件名、反引号和半角括号一律不进台词（克隆嗓一遇就串嗓）；正常的词和简短的英文口头短句（OK、sure 这种）可以保留。' +
    '只输出要念出来的话，不要解释自己在干什么。' +
    (speakLang() === 'zh' ? '' : '\n' + langRule('paraphrase'))
  const user = '刚才那份答复：「' + src + '」'
  // 掐线重试一次（2027-01-01 主人定刀）：实测本地模型服务器卡死约 6 分钟，
  // 转述撞进窗口 40 秒零 token 被 AbortSignal 掐掉、整段退原文照念。
  // 零字被掐 → 等 3 秒再试一次；有半截字就不重试（半路接手是另一刀，当时没修）。
  for (let attempt = 1; ; attempt++) {
    const assembler = new BlockAssembler()
    // 同一条模型路，转述（turn/end 里发）和搭话（定时器里发）谁慢谁快要有数
    const startedAt = Date.now()
    // 通用化规矩（v0.2.0）：预算保底 + 「别思考」提示策略，跟搭话同一条 helper（见 resolveEffortHint）。
    const effort = await resolveEffortHint(ctx, cfg, provider, model, paraLog)
    const streamOpts = {
      provider,
      model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      // 预算 = max(汇报设计值, 保底)：提示词已压着长度，保底只是给「默认思考」的引擎留思考余量，
      // 不思考的引擎一个字不多生成（生成到正文结束就停）。
      maxTokens: Math.max(detail.maxTokens, budgetFloor(cfg)),
      purpose: 'dsh-yache-pet-paraphrase',
      signal: AbortSignal.timeout(timeoutMs),
    }
    if (effort) streamOpts.reasoningEffort = effort
    let fail = ''
    let finish = null
    try {
      // purpose 的 LlmRequestPurposeMap 只是 TS 声明（咱是 JS 文件，运行期 adapters 不拒未知 purpose）。
      for await (const chunk of ctx.llm.stream(streamOpts)) {
        assembler.push(chunk)
      }
      // stream 对 provider/adapter 失败一律不抛，失败在 finish 里（kind: error / aborted）。
      finish = assembler.finish
      if (!finish || finish.kind === 'error' || finish.kind === 'aborted') {
        fail = 'finish kind=' + String((finish && finish.kind) || 'none') + ' 用时 ' + (Date.now() - startedAt) + 'ms'
      }
    } catch (err) {
      fail = paraFailReason(err) + ' 用时 ' + (Date.now() - startedAt) + 'ms'
    }
    if (!fail) {
      const blocks = assembler.blocks() || []
      const said = blockText(blocks).trim()
      if (said) {
        paraLog('转述成功：' + said.length + ' 字 用时 ' + (Date.now() - startedAt) + 'ms' + (attempt > 1 ? '（第 ' + attempt + ' 次尝试）' : ''))
        return said
      }
      // TEMP-DIAG：输出为空时把 finish.kind 和块类型清单打出来，定位是 reasoning 块/maxTokens 截断还是模型空回
      paraLog('退原文：转述输出为空 finish=' + String((finish && finish.kind) || 'none') + ' blocks=[' + blocks.map((b) => (b && b.type) || '?').join(',') + '] 块数=' + blocks.length + ' 用时 ' + (Date.now() - startedAt) + 'ms')
      return ''
    }
    // 被掐的处理：零字才重试一次；有半截字就照旧退原文（不重试也不接手）。
    const partial = blockText(assembler.blocks() || []).trim()
    if (attempt === 1 && !partial) {
      paraLog('掐线零字，3 秒后重试一次：' + fail)
      await new Promise((r) => setTimeout(r, 3000))
      continue
    }
    paraLog('退原文：' + fail + (partial ? ' 半截 ' + partial.length + ' 字不重试' : ''))
    return ''
  }
}

// 勿扰时段判定。写法照大肥鱼的交易时段表
// （`src\market\feed.js:276-294 sessionState`：分钟数比较、跨日另算，不拿字符串比大小），
// 这里多了跨零点：`23:00-08:00` 是夜里到清晨那种窗口，a>b 时取两端。
// 格式不认就当没有勿扰 —— 宁可不搭话也别在半夜吵人，所以调用方拿到 false 才允许搭话。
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

// 取当前会话正在用的 provider/model（照 paraphraseReply 里那段，抽出来共用）。
// 没有活动会话就退宿主默认 agent：主动搭话不能因为「没打开过聊天」就彻底哑掉。
// **必须是 async**：resolveAgent 返回 Promise，上一版没 await 直接读 r.agent → 永远 undefined
// → 日志一直刷「拿不到可用模型」。
async function sessionModel(ctx, sessionId) {
  try {
    const r = sessionId ? await ctx.sessionController.resolveAgent(sessionId) : null
    if (r && !('error' in r) && r.agent) {
      const cur = typeof r.agent.model?.current === 'function' ? r.agent.model.current() : null
      if (cur && cur.provider && cur.model) return { provider: String(cur.provider), model: String(cur.model), from: 'session-current' }
      const o = r.agent.options
      if (o && o.provider && o.model) return { provider: String(o.provider), model: String(o.model), from: 'session-options' }
      // 会话解析通了但没抠出模型：把 agent 上到底有什么键记一行，便于下次定位（同会话只记一次）
      if (sessionId && probeAgent('sid-shape-' + sessionId)) proactiveLog('模型路线未命中 sid=' + String(sessionId).slice(0, 8) + ' model=' + typeof r.agent.model + ' keys=' + Object.keys(r.agent).slice(0, 12).join('|'))
    }
  } catch (err) {
    if (probeAgent('sid-throw')) proactiveLog('会话解析抛异常（sid）：' + (err && err.message ? err.message : String(err)).slice(0, 120))
  }
  try {
    const d = await ctx.sessionController.resolveAgent()
    if (d && !('error' in d)) {
      const sel = (d.agent?.model && typeof d.agent.model.current === 'function' && d.agent.model.current()) || d.agent?.options || {}
      if (sel.provider && sel.model) return { provider: String(sel.provider), model: String(sel.model), from: 'default-agent' }
      if (probeAgent('default-throw')) proactiveLog('宿主默认 agent 也没模型：' + JSON.stringify(d && typeof d === 'object' ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v])) : d).slice(0, 160))
    }
  } catch (err) {
    if (probeAgent('default-throw2')) proactiveLog('宿主默认解析抛异常：' + (err && err.message ? err.message : String(err)).slice(0, 120))
  }
  return null
}
// 诊断只记一次：同一个位置刷日志会把真信息淹掉。键不存在=没记过。
const __probed = new Set()
function probeAgent(key) {
  if (__probed.has(key)) return false
  __probed.add(key)
  return true
}

// 主动搭话的台词：旁路 LLM 现编，走的是人设正文当 system。
// 只走事件环，绝不写官方会话日志。
//  120→400（2026-12-14 实测）：12-13 晚本地 qwen4 十四试八空——120 点疑被隐藏思考烧光，
// 正文一个字没挤出来。台词仍被提示词压着 ≤30/45 字，多出来的只是给思考留的余量。
const PROACTIVE_MAX_TOKENS = 400
//  实测：12 秒到点就是 `失败：stream kind=aborted` —— 会话当前模型那时正被
// 我这边的回合占着/本来就慢，12 秒跑不完。搭话不在响应链路上，宁可慢也要出得了口，提到 25 秒。
//  实测：25 秒到点 `partial=0 字（上游一个字都没回）` —— guard/sid/路线全对，是
// **冷连接拉起要 25 秒以上**（对照：转述在 turn/end 里发、provider 连接还热，14~20 秒能成）。
//  定案：提到 60 秒。台词是流式回的，到手就弹（见下面「半路接手」那条），
// 所以实际多半 30~45 秒听到第一句；失败只吃 proactiveCooldownSec，不刷屏重试。
const PROACTIVE_TIMEOUT_MS = 60000
const PROACTIVE_LOG = join(process.env.TEMP || join(homedir(), 'AppData', 'Local', 'Temp'), 'yache-proactive.log')
function proactiveLog(what) {
  if (!DEBUG_LOG) return
  try {
    appendFileSync(PROACTIVE_LOG, new Date().toISOString() + ' ' + String(what).replace(/\s+/g, ' ').slice(0, 200) + '\n')
  } catch {
    /* 日志写不进不影响念读 */
  }
}

// ===== 通用化规矩（v0.2.0）：全引擎通用的 LLM 调用选项 =====
// 别人机器上的推理引擎五花八门（Strata/Ollama/llama.cpp/vLLM…），「别思考」提示（reasoningEffort:off）
// 认不认全看引擎；不认的引擎默认思考、把 maxTokens 烧在 reasoning 块、正文被挤空（本机 qwen4 实测
// 十四试八空，见 PROACTIVE_MAX_TOKENS 注释）。所有 OpenAI 兼容服务端都尊重的一条保证只有
// **输出预算够大**，所以预算保底（llmMaxTokens，调用点取 max(设计值, 保底)）是主轴，提示只是加速器。
// 提示发不发由 llmEffortHint 决定：on=恒发 / off=恒不发 / auto（默认）=每条路线一次性探测：
// 64 token 小请求带提示，有正文回来说明引擎吃提示 → 发；空/超时/报错 → 不发、纯靠预算保底。
// 探测结果按 provider/model 缓存在进程内存（换路线重探）；探测顺手把冷引擎热起来。
const PROBE_MAX_TOKENS = 64
const PROBE_TIMEOUT_MS = 30000
const EFFORT_PROBE_CACHE = new Map() // 'provider/model' → true=吃提示 / false=不吃

// 输出预算保底归一（裸值/引用对象两形态都走 cfgNow；越界夹回）。
function budgetFloor(cfg) {
  const n = Number(cfgNow(cfg && cfg.llmMaxTokens, 4096))
  return Number.isFinite(n) ? Math.min(32000, Math.max(128, Math.round(n))) : 4096
}

// auto 档的路线探测。返回 'off'（发提示）或 null（不发）；on/off 档不探测直接回。
// log 可选：探测结论落哪个日志（proactiveLog / paraLog 都受 DSH_YACHE_DEBUG=1 门控）。
async function resolveEffortHint(ctx, cfg, provider, model, log) {
  const policy = String(cfgNow(cfg && cfg.llmEffortHint, 'auto') || 'auto').toLowerCase()
  if (policy === 'on') return 'off'
  if (policy === 'off') return null
  const key = provider + '/' + model
  if (EFFORT_PROBE_CACHE.has(key)) return EFFORT_PROBE_CACHE.get(key) ? 'off' : null
  let ok = false
  try {
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream({
      provider,
      model,
      reasoningEffort: 'off',
      system: '只回一个字：好',
      messages: [{ role: 'user', content: [{ type: 'text', text: '探测' }] }],
      maxTokens: PROBE_MAX_TOKENS,
      purpose: 'dsh-yache-pet-probe',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })) {
      assembler.push(chunk)
    }
    const finish = assembler.finish
    ok = !!finish && finish.kind !== 'error' && finish.kind !== 'aborted' && blockText(assembler.blocks()).trim().length > 0
  } catch {
    /* 探测抛错（引擎不认字段/连不上）= 不吃提示 */
  }
  EFFORT_PROBE_CACHE.set(key, ok)
  if (log) log('探测 ' + key.slice(0, 60) + '：别思考提示' + (ok ? '有效→照发' : '无效→不发，纯靠预算保底'))
  return ok ? 'off' : null
}
// ===== 天气播报（2026-12-07 主人定案：只搭主动搭话的车，自己不开口抢话）=====
// 按需抓取不轮询：到点要播才拉，结果缓存 30 分钟；主 wttr.in（中文城市名直认、免费无 key），
// 挂了换 open-meteo 兜底。两个都拿不到＝离线，交给心跳那边「失败退避、连挂三次当天收兵」。
let weatherCache = { at: 0, city: '', text: '' }
// wttr.in 的 weatherCode → 中文（克隆嗓遇英文串嗓，只喂中文）
const wxCn = (code) => {
  const c = Number(code)
  if (c === 113) return th('bubble.weather.wx.sunny')
  if (c === 116) return th('bubble.weather.wx.cloudy-sunny')
  if (c === 119) return th('bubble.weather.wx.cloudy')
  if (c === 122) return th('bubble.weather.wx.overcast')
  if (c === 143 || c === 248 || c === 260) return th('bubble.weather.wx.fog')
  if (c === 149) return th('bubble.weather.wx.haze')
  if (c === 176 || c === 263 || c === 266 || (c >= 281 && c <= 314) || c === 353 || c === 356) return th('bubble.weather.wx.rain')
  if (c === 200 || (c >= 386 && c <= 399)) return th('bubble.weather.wx.thunder')
  if ((c >= 332 && c <= 338) || (c >= 400 && c <= 421) || c === 85 || c === 86 || c === 771 || c === 772) return th('bubble.weather.wx.snow')
  return th('bubble.weather.wx.unknown')
}
const omCn = (c) => (c === 0 ? th('bubble.weather.wx.sunny') : c <= 2 ? th('bubble.weather.wx.cloudy-sunny') : c === 3 ? th('bubble.weather.wx.overcast') : c <= 48 ? th('bubble.weather.wx.fog') : c <= 67 ? th('bubble.weather.wx.rain') : c <= 77 ? th('bubble.weather.wx.snow') : c <= 82 ? th('bubble.weather.wx.shower') : c >= 95 ? th('bubble.weather.wx.thunder') : th('bubble.weather.wx.unknown'))
async function weatherFacts(city) {
  const now = Date.now()
  if (weatherCache.city === city && weatherCache.text && now - weatherCache.at < 30 * 60000) return weatherCache.text
  let text = ''
  try {
    const r = await fetch('https://wttr.in/' + encodeURIComponent(city) + '?format=j1', { signal: AbortSignal.timeout(9000) })
    if (r.ok) {
      const j = await r.json()
      const c = j.current_condition && j.current_condition[0]
      const d = j.weather && j.weather[0]
      if (c && c.temp_C) {
        text = th(d && d.mintempC ? 'bubble.weather.1' : 'bubble.weather.0', { city, temp: c.temp_C, feels: c.FeelsLikeC || c.temp_C, wx: wxCn(c.weatherCode), humidity: c.humidity, min: d ? d.mintempC : '', max: d ? d.maxtempC : '' })
      }
    }
  } catch {
    /* 主路不通：走兜底 */
  }
  if (!text) {
    try {
      const g = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&name=' + encodeURIComponent(city), { signal: AbortSignal.timeout(9000) }).then((r) => r.json())
      const hit = g.results && g.results[0]
      if (hit) {
        const w = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + hit.latitude + '&longitude=' + hit.longitude + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto', { signal: AbortSignal.timeout(9000) }).then((r) => r.json())
        const cu = w.current
        if (cu) text = th(w.daily && w.daily.temperature_2m_min ? 'bubble.weather.1' : 'bubble.weather.0', { city, temp: Math.round(cu.temperature_2m), feels: Math.round(cu.apparent_temperature), wx: omCn(cu.weather_code), humidity: cu.relative_humidity_2m, min: w.daily ? Math.round(w.daily.temperature_2m_min[0]) : '', max: w.daily ? Math.round(w.daily.temperature_2m_max[0]) : '' })
      }
    } catch {
      /* 两条路都挂＝离线 */
    }
  }
  weatherCache = { at: now, city, text }
  return text
}

// ===== 余额播报（2026-12-07 主人定案：同样只搭主动搭话的车，定时播）=====
// 按需拉 /user/balance（不要账号登录态，一把 key 就够），结果缓存 10 分钟。
// 钥匙只认一条路：先环境变量 DEEPSEEK_API_KEY，没有再读 DSH 凭据文件的同名键。
let balanceCache = { at: 0, text: '' }
// 小窗「⚙️ 设置…」的开门信号（m00913 定案）：POST /settings-open 记此刻时间戳，
// GET /config 把它透出去——网页侧 5 秒 loadCfg 巡检见它变新就弹 SettingsModal。
let settingsOpenAt = 0
// 唤 DSH 主窗到前台：官方带单实例锁（second-instance），再拉一次主程序不会新开界面。
// 必须剥掉 ELECTRON_RUN_AS_NODE，否则变成纯 node 空跑。focus-host 与 settings-open 共用这一条。
function focusHostNow() {
  try {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_NO_ATTACH_CONSOLE
    const child = spawn(process.execPath, [], { detached: true, stdio: 'ignore', windowsHide: true, env })
    child.unref()
    return { ok: true, exe: process.execPath, pid: child.pid }
  } catch (err) {
    return { ok: false, error: String(err?.message || err) }
  }
}
function deepseekApiKey() {
  const envKey = String(process.env.DEEPSEEK_API_KEY || '').trim()
  if (envKey) return envKey
  try {
    const y = readFileSync(join(DSH_HOME, '.credentials.yaml'), 'utf8')
    const m = y.match(/^\s*DEEPSEEK_API_KEY:\s*["']?([^"'\r\n]+)["']?\s*$/m)
    if (m) return m[1].trim()
  } catch {
    /* 没有凭据文件＝没配 */
  }
  return ''
}
async function balanceFacts() {
  const now = Date.now()
  if (balanceCache.text && now - balanceCache.at < 10 * 60000) return balanceCache.text
  const key = deepseekApiKey()
  if (!key) return ''
  let text = ''
  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
      signal: AbortSignal.timeout(9000),
    })
    if (r.ok) {
      const j = await r.json()
      const infos = Array.isArray(j.balance_infos) ? j.balance_infos : []
      const b = infos.find((x) => x && x.currency === 'CNY') || infos[0]
      const total = b ? Number(b.total_balance) : NaN
      if (Number.isFinite(total)) {
        text = j.is_available === false
          ? th('bubble.balance.1', { n: total.toFixed(2) })
          : total < 2 ? th('bubble.balance.2', { n: total.toFixed(2) })
            : th('bubble.balance.0', { n: total.toFixed(2) })
      }
    }
  } catch {
    /* 断网/超时：返回空串，退避交给心跳那边 */
  }
  balanceCache = { at: now, text }
  return text
}

async function proactiveLine(ctx, cfg, sessionId, prev, weather, balance) {
  const persona = resolvePersona(cfg)
  if (persona.source === 'none' || !persona.text) {
    proactiveLog('跳过：没有人设正文')
    return ''
  }
  const route = await sessionModel(ctx, sessionId)
  if (!route) {
    proactiveLog('跳过：拿不到可用模型')
    return ''
  }
  const startedAt = Date.now()
  proactiveLog('尝试：路线 ' + route.from + ' ' + route.provider + '/' + String(route.model).slice(0, 48))
  // 人设语言对齐：同转述那条路——念读语言 ≠ 人设语言就翻一份，中文墙拽不翻搭话。
  const personaText = await personaLangText(ctx, cfg, persona.text, route.provider, route.model, proactiveLog)
  // 到点要报的事实（天气/余额可同时到点，合成一段喂给模型，别让两条指令打架）
  const facts = [weather ? '天气事实：' + weather : '', balance ? '余额事实：' + balance : ''].filter(Boolean).join('\n')
  const sys =
    '你是桌面桌宠「' + petNameOf(cfg) + '」，正主人在用电脑干活，你想主动搭一句话。\n' +
    '【身份与说话方式】\n' + personaText.slice(0, 1200) + '\n' +
    '【这一句的硬要求】\n' +
    (facts
      ? '- 这次要报事实：把下面的事实揉进你关心的口吻里，总共不超过 45 字，数字照常念，别一条条罗列。\n  ' + facts + '\n'
      : '- 最多两句、总共不超过 30 字，能一句就一句。\n- 顺着当下：陪一句、关心一句、或逗一句都行；不知道说什么就安静点，别硬找话。\n') +
    '- 别提问要他回答、别汇报任务、别说「有什么可以帮你」这类客服话、别用 Markdown。\n' +
    // 同款分支一并统一（主人 m00960：其它 7 语跟中文转述一个待遇）。
    '- 这句话只用「' + langName() + '」说：代码串、公式、网址、路径、命令名、英文文件名、反引号一律不进台词——克隆嗓一遇就串嗓；正常的词和简短的英文口头短句（OK、sure 这种）可以保留。\n' +
    (prev ? '- 上一句你说过：「' + prev + '」，这句别再重复同样的说法。\n' : '') +
    '- 直接输出那一句，不要引号、不要前后缀。' +
    (speakLang() === 'zh' ? '' : '\n' + langRule('general'))
  // 通用化规矩（v0.2.0）：预算保底 + 提示策略，跟转述同一条 helper（见 resolveEffortHint）。
  const effort = await resolveEffortHint(ctx, cfg, route.provider, route.model, proactiveLog)
  const streamOpts = {
    provider: route.provider,
    model: route.model,
    system: sys,
    messages: [{ role: 'user', content: [{ type: 'text', text: '现在搭一句。' }] }],
    maxTokens: Math.max(PROACTIVE_MAX_TOKENS, budgetFloor(cfg)),
    purpose: 'dsh-yache-pet-proactive',
    signal: AbortSignal.timeout(PROACTIVE_TIMEOUT_MS),
  }
  if (effort) streamOpts.reasoningEffort = effort
  try {
    let text = ''
    const assembler = new BlockAssembler()
    for await (const chunk of ctx.llm.stream(streamOpts)) {
      assembler.push(chunk)
      const partial = blockText(assembler.blocks())
      if (partial.length > 400) break
    }
    const finish = assembler.finish
    //  实测：25 秒到点 kind=aborted，但我原来把已经流回来的字全丢了 → 只能干等下一次重启才知道
    // 到底是「一个字没回」还是「回了一半被掐」。这里改成：先捞已回的字，够两句就用，并记 partial 字数。
    const partialText = blockText(assembler.blocks())
    if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
      if (partialText.replace(/\s+/g, '').length < 2) {
        proactiveLog('失败：stream kind=' + finish.kind + ' 用时 ' + (Date.now() - startedAt) + 'ms 超时线 ' + PROACTIVE_TIMEOUT_MS + 'ms partial=0 字（上游一个字都没回） route=' + route.from + ' ' + route.provider + '/' + String(route.model).slice(0, 40))
        return ''
      }
      proactiveLog('半路接手：kind=' + finish.kind + ' 用时 ' + (Date.now() - startedAt) + 'ms partial=' + partialText.length + ' 字，就用这段')
    }
    text = partialText
      .replace(/\s+/g, ' ')
      .replace(/^["'「『]+|["'」』]+$/g, '')
      .trim()
    if (text.length > 80) text = text.slice(0, 80)
    if (text.length < 2) {
      proactiveLog('失败：输出太短')
      return ''
    }
    proactiveLog('成功：用时 ' + (Date.now() - startedAt) + 'ms ' + text)
    return text
  } catch (err) {
    proactiveLog('失败：抛错 ' + String((err && err.message) || err).slice(0, 120))
    return ''
  }
}

// 气泡字体下拉用：从 Windows 注册表枚举本机装的全部字体（进程内缓存一次）。
let FONTS_CACHE = null
function listFonts() {
  const names = new Set()
  for (const hive of ['HKLM', 'HKCU']) {
    try {
      const r = spawnSync('reg', ['query', hive + '\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      for (const line of String(r.stdout || '').split('\n')) {
        // reg query 输出行格式：`    Arial (TrueType)    REG_SZ    arial.ttf`
        const key = line.split('REG_SZ')[0].trim()
        if (!key || key.startsWith('HKEY_')) continue
        const fam = key.replace(/\s*\((TrueType|OpenType|Type1)\)\s*$/i, '').replace(/\.(ttf|otf|ttc)$/i, '')
        for (const f of fam.split('&')) {
          const t = f.trim()
          if (t && t.length < 64) names.add(t)
        }
      }
    } catch {
      /* 注册表读不到就空列表，client 端有兜底 */
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'zh'))
}

// 设置面板 PUT /settings 能写的字段白名单（与 settings.js Config 字段一一对应）。
const SETTINGS_KEYS = [
  'enabled', 'characterId', 'petName', 'personaMode', 'persona', 'personaUserName', 'replyPersonaMode', 'speakBriefDetail', 'activityStyle',
  'petScale', 'windowPosition', 'alwaysOnTop',
  'wakeWordEnabled', 'wakeWord', 'wakeWordVariants', 'wakeLang', 'wakeMode', 'stopWords', 'chatIdleSec', 'wakeVadLevel',
  'micEnabled', 'sttEngine', 'vadMaxSec', 'vadSilenceSec', 'vadNovoiceSec', 'waveStyle',
  'ttsEngine', 'ttsVoice', 'ttsEnabled', 'silentMode',
  'ttsCloneEnabled', 'ttsQuant', 'ttsDevice', 'ttsTemperature', 'ttsResidentSec', 'ttsSpeed', 'ttsEngineDir', 'ttsEngineSrc',
  'ttsReplyLang',
  'ttsVoiceVariant', 'ttsVoiceModelSize', 'ttsSpeaker', 'ttsInstruct',
  'speakReplies', 'speakProactive', 'bubbleEnabled', 'bubbleTyping', 'speakWave', 'replyRevealDelaySec',
  'bubbleFontFamily', 'bubbleFontSize', 'bubbleFontWeight', 'bubbleFontColor', 'bubbleBgColor', 'bubbleBgOpacity',
  'bubbleWidth', 'bubbleHeight',
  'behaviorEngineEnabled', 'interactionFlags', 'activityLevel', 'idleSpeakLines', 'quietHours', 'desktopWindowEnabled',
  'proactiveCooldownSec', 'proactiveIdleSec', 'llmLinesEnabled', 'llmLineBudgetPerHour', 'llmMaxTokens', 'llmEffortHint',
  'balanceEnabled', 'balanceIntervalMin', 'weatherEnabled', 'weatherCity', 'weatherIntervalMin', 'includeSubagents',
  'deskWallpaperEnabled', 'deskWallpaperImage', 'deskWallpaperFit', 'deskWallpaperBlur', 'deskWallpaperScrim',
  'deskGlassEnabled', 'deskGlassBlur', 'deskGlassOpacity', 'deskGlassTint',
  'deskBubbleEnabled', 'deskBubbleBlur', 'deskBubbleDepth', 'deskBubbleBorder',
  'deskBubbleComposerOpacity', 'deskBubbleComposerTint', 'deskBubbleMeOpacity', 'deskBubbleMeTint',
  'deskBubbleAiOpacity', 'deskBubbleAiTint', 'deskBubbleSideBlur', 'deskBubbleSideOpacity', 'deskBubbleSideTint',
  'deskBubbleNewOpacity', 'deskBubbleNewTint',
  'deskAvatarEnabled', 'deskAvatarMe', 'deskAvatarAssistant', 'deskAvatarSize', 'deskAvatarRadius', 'deskAvatarFit',
]

// volatile 热更新字段的统一收口（settings.js 标了 .volatile() 的字段：waveStyle/wakeMode/stopWords/chatIdleSec/wakeVadLevel，
// 保存即生效）：宿主给的值两种形态都出现过（启动装载=裸值、热更新=引用带 .get()），
// 这里一条路归一成裸值；PUT 白名单存的永远是裸值，不经此函数。
const cfgNow = (v, dflt) => (v && typeof v.get === 'function' ? v.get() : (v ?? dflt))

// 静默执行总闸（m02088/m02091 定案，m02142 改走 DSH 原版通道）：用 DSH 官方
// @deepseek-ai/dsh-system-prompt 的 ctx.systemPrompt.section()
// ——text 是回调，DSH 每轮装配时重新求值：开＝返回规矩文本（下轮自动追加进系统提示），关＝返回空串
// （官方语义：空文本撤回该段指令并附一句「no longer apply」通知）。零第三方依赖、零重启、不打断缓存前缀。
let silentOn = false
// m02394 定案缩成一行：规矩只留「不旁白＋收尾单点」，总结由主人关开关后点名另写；
// 前端（client.js）同时把正文气泡收成细灰条，藏的是显示、不是字。
const SILENT_TEXT = [
  '## 静默执行模式（桌宠开关）',
  '- 开启时：中间不旁白，每轮收尾正文只写一个「·」；总结不在每轮里写，等主人关掉开关后点名再写。',
].join('\n')

// 静态文件：协商缓存。
// 原来是 `public, max-age=86400`（24 小时不回源），而我重转的帧**文件名跟旧帧完全同名**
// （surprised_001.webp 这种），于是小窗拿着磁盘缓存里的旧帧播开头几十帧，
// 到 121 帧之后缓存里没有才回源拿到新帧 —— 这就是「开头压窄、后面恢复正常」的根因。
// 改成 no-cache + ETag：浏览器每次带 If-None-Match 问一句，文件没动就回 304（不重复下载），
// 我一转新素材它立刻换新，不用重启小窗也不用手动清缓存。req 可不传（不传就不判 304）。
function sendFile(res, file, type, req) {
  const st = statSync(file)
  const etag = `W/"${st.size.toString(16)}-${Number(Math.round(st.mtimeMs)).toString(16)}"`
  if (req && req.headers && req.headers['if-none-match'] === etag) {
    res.writeHead(304, { 'cache-control': 'no-cache', etag })
    return res.end()
  }
  const stream = createReadStream(file)
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', etag })
  stream.pipe(res)
  stream.on('error', () => res.destroy())
}
function sendJson(res, obj) {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(obj))
}
// 读满请求体（POST /transcribe 的 WAV 字节）。
function readBody(req) {
  return new Promise((res, rej) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => res(Buffer.concat(chunks)))
    req.on('error', rej)
  })
}
// 从回复事件里尽力抠出纯文本（结构未知，多形态兜底）。
// block 数组里只取 type==='text' 的块：reasoning 块（模型思考）也带 text 字段，不滤就会混进气泡。
function textOf(e) {
  const c = e?.content ?? e?.message?.content ?? e?.part?.text ?? e?.text
  if (typeof c === 'string') return c
  if (Array.isArray(c))
    return c
      .map((x) => (typeof x === 'string' ? x : x?.type === 'text' ? x.text : ''))
      .join('')
  return ''
}
// 进气泡 + 被逐字念出去的文本在这里一次性净化成「能念的人话」。
// 一条路走完，顺序是算好的：卡片围栏 → 成对代码块 → 漏闭合的围栏标记 → 行内 code → 强调/删除线 → HTML
//   → 表格（先删分隔行，再把每行拍平成顿号句）→ 标题/列表符号 → 链接 → 空白。
// 代码块整块丢掉：一行代码念出来是乱码，250x100 的小气泡也放不下；整条回复只有代码时兜底留代码正文，绝不哑。
function stripUi(t) {
  const raw = String(t || '')
  const noCard = raw.replace(/```dsh-ui[\s\S]*?```/g, '')
  let s = noCard.replace(/```[\s\S]*?```/g, '')
  s = s.replace(/^```[a-zA-Z0-9_-]*\s*$/gm, '').replace(/```/g, '') // 漏闭合的围栏：标记删掉，正文留着
  s = s.replace(/`([^`\n]*)`/g, '$1') // 行内 code 只留内容
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1') // 加粗只留内容
  s = s.replace(/(?<![*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g, '$1') // 斜体：星号紧贴文字才算，"3 * 4 * 5" 不动
  s = s.replace(/__([^_\n]+)__/g, '$1').replace(/(?<![_\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?![_\w])/g, '$1') // 下划线版强调
  s = s.replace(/~~([^~\n]+)~~/g, '$1') // 删除线
  s = s.replace(/<[^>\n]+>/g, '') // HTML 行内标签
  s = s.replace(/^[ \t]*\|?[ \t:|-]*-{2,}[ \t:|-]*\|?[ \t]*\r?$/gm, '') // 表格分隔行 |---|---| 先删（必须在拍平之前）
  s = s.replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, inner) => inner.split('|').map((c) => c.trim()).join('，')) // 表格每行拍平成一句话
  s = s.replace(/\|/g, '，') // 漏网的 | 也换成顿号
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '') // 标题符号
  s = s.replace(/^\s{0,3}[-*+]\s+/gm, '') // 列表符号（文字照留，符号不念）
  s = s.replace(/^\s{0,3}\d+\.\s+/gm, '') // 有序列表的 1. 2.
  s = s.replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1') // 链接/图片只留文字，URL 不念
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') // 收尾空白
  const cleaned = s.trim()
  // 整条回复只有代码/卡片时：退回「剥掉围栏标记的代码正文」，宁可念几行代码，也别让桌宠一声不出。
  return cleaned || noCard.replace(/^```[a-zA-Z0-9_-]*\s*$/gm, '').replace(/```/g, '').trim()
}

// 活动标题：仿官方聊天 UI 的活动胶囊（dsh-client-ui-chat ActivityPill）——
// 工具名 → [官方类别标题, 桌宠人设短句]，plain 档再从工具参数里按官方 LIVE_TOOL_DETAIL_KEYS 的优先级抠一小段详情。
// 两档怎么选由 settings.js 的 activityStyle 决定（ 定案：默认 persona——只说她在干什么的人设话，
// 具体在跑什么一律省略号，不露路径命令；短句自带省略号，所以 persona 档压根不抠参数）。
// 文案写死、不为活动行花 LLM：一次 turn 能跳十几条 tool/call，逐条调模型又慢又烧，她也来不及念。
// tool/call 事件 payload = { turn, step, callId, name, arguments }（dsh-tools/lib/pipeline.js 查实）。
const ACTIVITY_KINDS = [
  // 气泡念读文案一律称「主人」（主人 2026-12-06 定案换回）：「我在阅读主人的资料…」，别说「你的」。
  [/^read$/i, 'activity.read', 'activity.read-persona'],
  [/^read_?image$/i, 'activity.read_image', 'activity.read_image-persona'],
  [/^(grep|glob|search|list|.*_inspect)$/i, 'activity.search', 'activity.search-persona'],
  [/^write$/i, 'activity.write', 'activity.write-persona'],
  [/^(edit|apply_patch)$/i, 'activity.edit', 'activity.edit-persona'],
  [/^(bash|pwsh|exec_command|terminal.*)$/i, 'activity.command', 'activity.command-persona'],
  [/^(run_code|python|node)$/i, 'activity.code', 'activity.code-persona'],
  [/^web_?search$/i, 'activity.web_search', 'activity.web_search-persona'],
  [/^web_?fetch$/i, 'activity.web_fetch', 'activity.web_fetch-persona'],
  [/^(subagent.*|spawn_.*|task)$/i, 'activity.subagent', 'activity.subagent-persona'],
  [/^(todo_write|.*goal.*)$/i, 'activity.plan', 'activity.plan-persona'],
  [/^(ask_user.*|question.*)$/i, 'activity.waiting', 'activity.waiting-persona'],
]
const DETAIL_KEYS = ['title', 'description', 'objective', 'task', 'task_name', 'name', 'question', 'prompt', 'message', 'command', 'cmd', 'queries', 'query', 'pattern', 'url', 'uri', 'file_path', 'path', 'target', 'action', 'status']
// 工具名 → 她的动作档。
// 分类只看工具名，一次正则扫完就返回——一次 turn 能跳十几条 tool/call，这里绝不花模型。
const WORK_STATUS_KINDS = [
  // 等用户点头档：提问/等审批
  [/^(ask_user.*|question.*|request_?approval)$/i, 'waiting'],
  // 翻文件档（双手捧稿翻看）：读文件、看图、检索找东西、翻记忆、翻会话——都是「在用户的东西里翻」。
  //  定案：原来 grep 漏在这条正则外掉进敲键盘档，成了「找东西配打字、改代码配翻书」，现纠正。
  [/^(read|read_?image|web_?fetch|web_?search|grep|glob|search.*|.*_?search|list_.*|memory.*|session_.*|.*_inspect)$/i, 'working_command'],
  // 敲键盘档（双手打字 + 扳手齿轮）：写/改文件、跑命令、跑代码、派子代理——动手干活。
  // working_search（头顶沙漏那款）从此不当主用，等用户点头仍走 waiting 档。
  [/^(write|edit|apply_patch|create_.*|delete_.*|move_.*|copy_.*|str_replace.*|insert|bash|pwsh|exec.*|terminal.*|run_.*|python|node|ssh_.*|subagent.*|spawn_.*|task|todo_write|.*goal.*|skill|compress|decompress)$/i, 'working'],
]
function workStatusOf(name) {
  const n = String(name || '')
  for (const [re, st] of WORK_STATUS_KINDS) if (re.test(n)) return st
  return 'working'
}
function activityTitle(name, args, style) {
  let kind = th('activity.default')
  let said = th('activity.default-persona')
  for (const [re, label, line] of ACTIVITY_KINDS) {
    if (re.test(name || '')) {
      kind = th(label)
      said = th(line)
      break
    }
  }
  // persona 档：短句自带省略号，参数一个字都不露，直接返回。
  if (style !== 'plain') return said
  let detail = ''
  // arguments 形态不保证：可能是对象也可能是 JSON 字符串（事件广播层可能序列化过），两种都解开再抠。
  let a = args
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a)
    } catch {
      a = null
    }
  }
  if (a && typeof a === 'object') {
    if (a.arguments && typeof a.arguments === 'object' && !Array.isArray(a.arguments)) a = a.arguments // 有的层再包一层
    for (const k of DETAIL_KEYS) {
      const v = a[k]
      if (typeof v === 'string' && v.trim()) {
        detail = v.trim()
        break
      }
      if (Array.isArray(v) && v.length && typeof v[0] === 'string' && v[0].trim()) {
        detail = v.map((s) => String(s).trim()).join('、')
        break
      }
    }
  }
  if (detail.length > 90) detail = detail.slice(0, 90) + '…'
  return detail ? kind + '：' + detail : kind
}

// —— 唤醒词——
// client 唤醒耳常驻听 → VAD 切段 → POST /wakeword → 这里转写 → 文字匹配唤醒词。
// 三道闸：① 唤醒词必须在句首或停顿边界（标点）后出现才算「喊她」——
//    「我把助手的书拿了」这种句中提及不触发；② 触发后 1.5 秒防重（防一句话被 VAD 切成两段各触发一次；
//    ③：原来这里的 8 秒硬冷却会把「她答完话用户紧接着再喊」的接话吞掉——冷却移到 client 念读完清零）；
//    ③ 念读/手动录音期间暂停监听由 client 唤醒耳自己停，这里不用查。
// 中文唤醒词按字面匹配、英文按词边界+忽略大小写——按唤醒词文字自动分流（同按脚本选模型的思路）。
// variants：SenseVoice 常把唤醒词转成谐音（同音/近音的别字），唤醒词变体
// （设置 wakeWordVariants 逗号分隔）与主词进同一匹配列表、同闸同剥词——命中哪个都算喊她。
const WAKE_DEDUPE_MS = 1500
const PUNCT_RE = /[，。！？、；：,.!?;:\s]/
function matchWake(text, word, variants) {
  const t = String(text || '').trim()
  if (!t) return null
  const words = [word, ...(Array.isArray(variants) ? variants : String(variants || '').split(/[,，、]/))]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
  for (const w of words) {
    const r = matchOneWake(t, w)
    if (r) return r
  }
  // 同音字兜底：字面（含变体）都没中时，中文唤醒词再按拼音认一遍——
  // SenseVoice 把唤醒词听成任何同音别字，读音对得上就算喊她。
  for (const w of words) {
    if (/[\u3400-\u9fff]/.test(w)) {
      const r = matchPinyinWake(t, w)
      if (r) return r
    }
  }
  return null
}
function matchOneWake(t, w) {
  if (/[\u3400-\u9fff]/.test(w)) {
    let idx = -1
    for (let i = t.indexOf(w); i !== -1; i = t.indexOf(w, i + 1)) {
      // 句首 / 停顿边界后 / 前面只有 ≤2 字转写杂音（「那个助手」也算喊她）都算命中；
      // 词后紧跟「的」是所属引用（「我把助手的书」），跳过继续找下一处。
      if (i <= 2 || PUNCT_RE.test(t[i - 1])) {
        if (t.startsWith('的', i + w.length)) continue
        idx = i
        break
      }
    }
    if (idx < 0) return null
    const rest = t.slice(idx + w.length).replace(/^[\s，。！？、；：,.!?;:~～·]+/, '').trim()
    return { command: rest, via: 'literal' }
  }
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp('(^|[\\s，。！？、；：])\\s*' + esc + '\\b', 'i').exec(t)
  if (!m) return null
  const rest = t.slice(m.index + m[0].length).replace(/^[\s，。！？、；：,.!?;:~～·]+/, '').trim()
  return { command: rest, via: 'literal' }
}

// —— pinyin-pro 懒加载（可选依赖）——
// 谐音/拼音兜底是可选能力：装了 pinyin-pro → 开拼音兜底；没装 → 只认精确唤醒词 + 变体
// （matchPinyinWake 经 tonelessPinyin 自然退避，不报错、不影响插件加载）。
// 设置里「下载谐音拼音库」按钮把它下到 node_modules/pinyin-pro；下完 loadPinyin() 即拾起，无需重启。
// 版本与 package.json 的 optionalDependencies.pinyin-pro 保持一致；升级时两处一起改。
const PINYIN_VER = '3.29.5'
const PINYIN_TGZ_URLS = [
  'https://registry.npmmirror.com/pinyin-pro/-/pinyin-pro-' + PINYIN_VER + '.tgz',
  'https://registry.npmjs.org/pinyin-pro/-/pinyin-pro-' + PINYIN_VER + '.tgz',
]
let pinyinFn = null
function loadPinyin() {
  if (pinyinFn) return Promise.resolve(true)
  return import('pinyin-pro')
    .then((mod) => { pinyinFn = mod.pinyin || (mod.default && mod.default.pinyin) || null; return !!pinyinFn })
    .catch(() => false)
}
loadPinyin() // 启动试一次；没装 pinyin-pro 就静默跳过，不影响插件加载

// —— 唤醒词拼音匹配 ——
// SenseVoice 常把唤醒词写成同音/近音别字（字不同、音同或近），手列变体只是治标。
// 这里按「拼音」兜底：把唤醒词和转写里每个等长汉字子串都转成无声调拼音再比对——
// 只要读音对得上就算命中，不管它把名字听成哪个字。边界条件与字面匹配完全一致
// （句首 / 停顿边界后 / 前面只有 ≤2 字转写杂音；词后紧跟「的」是所属引用，跳过）。
const tonelessPinyin = (s) => {
  if (!pinyinFn) return '' // 没装 pinyin-pro：无拼音兜底，只认精确 + 变体
  try { return pinyinFn(s, { toneType: 'none', type: 'array' }).join('').toLowerCase() } catch { return '' }
}
function matchPinyinWake(t, w) {
  const wLen = w.length
  const wPy = tonelessPinyin(w)
  if (!wPy) return null
  for (let i = 0; i + wLen <= t.length; i++) {
    const sub = t.slice(i, i + wLen)
    if (!/^[\u3400-\u9fff]+$/.test(sub)) continue
    if (tonelessPinyin(sub) !== wPy) continue
    if (!(i <= 2 || PUNCT_RE.test(t[i - 1]))) continue
    if (t.startsWith('的', i + wLen)) continue
    const rest = t.slice(i + wLen).replace(/^[\s，。！？、；：,.!?;:~～·]+/, '').trim()
    return { command: rest, via: 'pinyin' }
  }
  return null
}

// —— 语音克隆 TTS——
// 不起 HTTP 服务：host 直接 spawn `<引擎py> engine\dsh_worker.py --server` 走 stdio。
// dsh_worker.py 是 DSH 原生重写的语音链路（流式逐句、零落盘、每请求退显存），不依赖任何 Hermes 模块，
// 全靠环境变量喂路径（协议：stdin {"text","id"} → stdout pcm/done，见 dsh_worker.py 头注释）。
// **独立版**：worker py + vendor 包（faster_qwen3_tts / qwentts_cpp CPU dll）随插件走（engine\ + vendor\），
// 数据目录默认 %LOCALAPPDATA%\dsh-yache-pet（音色库/台账/模型/python/CUDA 包全在这）；
// 首次可一键导入 Hermes 现成引擎（复用它的 venv+模型，零下载）。
// 模型懒加载、每次念完释放显存、闲置自动退出（worker 自带看门狗），所以常驻不占资源。
const TTS_PREVIEW_TEXT = (cfg) => th('tts.preview-text', { name: petNameOf(cfg) })
const TTS_NAME_MAX = 40 // 跟 Hermes api.py 的 _WAKE/_VOICE 名字上限一致
// —— 下载中心常量（照 Hermes download.py:58-79 钉死；换 DSH 专属仓库时改这几行 + 同步 SHA/字节数）——
const HF_REPO = 'Serveurperso/Qwen3-TTS-GGUF'
const HF_ENDPOINTS = ['https://huggingface.co', 'https://hf-mirror.com'] // 官网优先，镜像备胎（国内提速）
const GPU_REPO = 'LuuMoss/dsh-yache-pet' // GPU 加速包传 DSH 新仓 release（正本已放发布副本 release-assets\cuda-pack-v1）
const GPU_TAG = 'cuda-pack-v1' // GPU 包用独立标签命名空间，不占插件版本 tag（主人 2026-12-07 定）
const GPU_ASSET = 'yache-cuda-windows-x64.zip'
const GPU_SHA256 = '1ca320a57126c62c50813c2f752b2855066ace244cb10835d36a4ed3f85b1d36' // 源码钉死，不读同源 metadata（同源校验自证无意义，Hermes 审查结论）
const GPU_BYTES = 768440698
// 国内新用户裸装：官网 + 国内镜像逐个试（downloadFirst）。实测华为云直发 11062583 字节 206、npmmirror 302 跟随通、python.org 国内常 0 字节。
const PY_EMBED_URLS = ['https://mirrors.huaweicloud.com/python/3.12.7/python-3.12.7-embed-amd64.zip', 'https://registry.npmmirror.com/-/binary/python/3.12.7/python-3.12.7-embed-amd64.zip', 'https://www.python.org/ftp/python/3.12.7/python-3.12.7-embed-amd64.zip']
const PY_EMBED_BYTES = 11062583 // 华为云实测总长，钉死做下载完整性校验
const GET_PIP_URLS = ['https://bootstrap.pypa.io/get-pip.py', 'https://ghfast.top/https://raw.githubusercontent.com/pypa/get-pip/main/public/get-pip.py'] // 新版 get-pip（内嵌 pip 支持 3.12，不再 import distutils）；阿里云那份是旧版会报 No module named 'distutils'，已弃
const GET_PIP_BYTES = 2397294 // 实测新版总长，钉死防下载成门户页/截断假成功
const PIP_INDEX = 'https://pypi.tuna.tsinghua.edu.cn/simple' // pip 装依赖走清华源，国内快；失败退默认
const GH_PROXIES = ['https://ghfast.top/', 'https://ghproxy.net/', 'https://gh-proxy.com/'] // GitHub release 国内代理（实测 206/768440698），直链兜底
const PIP_PACKAGES = ['numpy', 'soundfile', 'huggingface_hub'] // GGML 路线实测硬依赖（torch-free，vendor/faster_qwen3_tts model.py 有 torch 占位回落）
// 模型目录（HF 上真实存在、Hermes 同款表；mb = talker+tokenizer 合计）
const MODEL_CATALOG = [
  { combo: '1.7b-base', quant: 'q8_0', mb: 2391, label: th('settings.clone.model.1.7b-base-q8') },
  { combo: '1.7b-base', quant: 'q4_k_m', mb: 1455, label: th('settings.clone.model.1.7b-base-q4') },
  { combo: '0.6b-base', quant: 'q8_0', mb: 1284, label: th('settings.clone.model.0.6b-base-q8') },
  { combo: '0.6b-base', quant: 'q4_k_m', mb: 884, label: th('settings.clone.model.0.6b-base-q4') },
  { combo: '1.7b-customvoice', quant: 'q8_0', mb: 2391, label: th('settings.clone.model.1.7b-customvoice') },
  { combo: '1.7b-voicedesign', quant: 'q8_0', mb: 2391, label: th('settings.clone.model.1.7b-voicedesign') },
]
function comboFiles(combo, quant) {
  const q = String(quant || '').toUpperCase()
  if (!/^(0\.6b|1\.7b)-(base|customvoice|voicedesign)$/.test(combo) || !['Q4_K_M', 'Q8_0'].includes(q)) return null
  return [`qwen-talker-${combo}-${q}.gguf`, `qwen-tokenizer-12hz-${q}.gguf`]
}
// 读取模型目录并装载：扫目录里的 qwen-talker-*.gguf 认档位，返回引擎该指的 base。
// 兼容两种放法：dir 下有 models 子目录（引擎标准 <base>\models），或 dir 本身就是 models 目录（认上一层当 base）。
// 只认「talker + 配套 tokenizer-12hz 都在」的档位，缺 tokenizer 不算数。
const TALKER_RE = /^qwen-talker-(0\.6b|1\.7b)-(base|customvoice|voicedesign)-(Q4_K_M|Q8_0)\.gguf$/i
const TOK_RE = /^qwen-tokenizer-12hz-(Q4_K_M|Q8_0)\.gguf$/i
function scanModelDir(dir) {
  const d = String(dir || '').trim().replace(/[\\/]+$/, '')
  if (!d) return { error: th('settings.clone.scan.no-dir') }
  if (!existsSync(d)) return { error: th('settings.clone.scan.dir-missing', { dir: d }) }
  const talkers = (mdir) => {
    try {
      return readdirSync(mdir).filter((f) => TALKER_RE.test(f))
    } catch {
      return []
    }
  }
  let mdir = ''
  let base = ''
  if (existsSync(join(d, 'models')) && talkers(join(d, 'models')).length) {
    mdir = join(d, 'models')
    base = d
  } else if (talkers(d).length) {
    const leaf = d.split(/[\\/]/).pop() || ''
    if (!/^models$/i.test(leaf)) return { error: th('settings.clone.scan.leaf-gguf') }
    mdir = d
    base = d.replace(/[\\/][^\\/]+$/, '')
  } else {
    return { error: th('settings.clone.scan.no-gguf') }
  }
  let toks = []
  try {
    toks = readdirSync(mdir).filter((f) => TOK_RE.test(f))
  } catch {}
  const tiers = []
  for (const f of talkers(mdir)) {
    const m = TALKER_RE.exec(f)
    if (!m) continue
    const combo = m[1] + '-' + m[2]
    const quant = m[3].toLowerCase()
    if (!toks.includes('qwen-tokenizer-12hz-' + m[3] + '.gguf')) continue
    const cat = MODEL_CATALOG.find((c) => c.combo === combo && c.quant === quant)
    tiers.push({ combo, size: m[1], variant: m[2], quant, label: cat ? cat.label : combo + ' · ' + m[3], mb: cat ? cat.mb : 0 })
  }
  if (!tiers.length) return { error: th('settings.clone.scan.tier-mismatch') }
  return { base, mdir, tiers }
}
function readJsonSafe(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}
function writeJsonSafe(p, obj) {
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8')
}
// 引擎路径解析（独立版）：设置项留空 = 自动。home=插件自家数据目录；src=插件自带 engine\；
// base=数据目录里的 models\（或数据文件 tts_base_dir 指向的现成引擎，比如 Hermes 的 tts-lab）。
// python 两种形态都认：数据目录\python\python.exe（插件自装的 embeddable）优先，其次 base\.venv（复用 Hermes 那种 venv）。
function ttsPaths(cfg) {
  const dataHome = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'dsh-yache-pet')
  // 数据目录写死 DSH 自己这边：GPU 加速包/python/音色永远装在 DSH 的 %LOCALAPPDATA%\dsh-yache-pet，
  // 不再被 ttsHermesHome 覆盖搬到 Hermes。模型 base 仍可用 ttsEngineDir 指到 Hermes 的 tts-lab 复用（只读模型）。
  const home = dataHome
  const src = String(cfg?.ttsEngineSrc || '').trim() || join(HERE, '..', 'engine')
  let base = String(cfg?.ttsEngineDir || '').trim()
  if (!base) {
    const data = readJsonSafe(join(home, 'yache-voice.json'))
    base = String(data?.tts_base_dir || '').trim() || join(home, 'models', 'qwen3-tts-1.7b')
  }
  const embedPy = join(home, 'python', 'python.exe')
  const venvPy = join(base, '.venv', 'Scripts', 'python.exe')
  const py = existsSync(embedPy) ? embedPy : venvPy
  const pyMode = py === embedPy ? 'embed' : 'venv'
  const sitePkgs = pyMode === 'embed' ? join(home, 'python', 'Lib', 'site-packages') : join(base, '.venv', 'Lib', 'site-packages')
  return {
    home,
    src,
    base,
    py,
    pyMode,
    sitePkgs,
    worker: join(src, 'dsh_worker.py'),
    vendor: join(HERE, '..', 'vendor'),
    registry: join(home, 'voices', 'registry.json'),
    dataFile: join(home, 'yache-voice.json'),
    cudaDir: join(home, 'yache-cuda'),
  }
}
function sttModelDir() {
  return join(homedir(), '.dsh', 'speech-to-text', 'sensevoice', 'models')
}
// pip 依赖是否到位：numpy 装成目录、soundfile 装成 soundfile.py 模块（不是目录），两种都要认，
// 否则 soundfile 明明装好了却误判 pipOk=false → 面板永远「待装」。
const depPresent = (sitePkgs, name) => existsSync(join(sitePkgs, name)) || existsSync(join(sitePkgs, name + '.py'))
const pipDepsOk = (sitePkgs) => depPresent(sitePkgs, 'numpy') && depPresent(sitePkgs, 'soundfile')
function du(p) {
  try {
    const s = statSync(p)
    if (s.isFile()) return s.size
    let t = 0
    for (const e of readdirSync(p, { withFileTypes: true })) {
      try {
        t += e.isDirectory() ? du(join(p, e.name)) : statSync(join(p, e.name)).size
      } catch {}
    }
    return t
  } catch {
    return 0
  }
}
// 卸载清理目标：只删插件自己装的依赖/下载。音色库、TTS 模型权重 .gguf、STT 模型一律保留
// 。
function cleanupTargets(cfg) {
  const p = ttsPaths(cfg)
  return [
    { label: 'python 环境', path: join(p.home, 'python'), bytes: du(join(p.home, 'python')) },
    { label: 'GPU 加速包', path: p.cudaDir, bytes: du(p.cudaDir) },
    { label: '引擎 venv', path: join(p.base, '.venv'), bytes: du(join(p.base, '.venv')) },
  ]
}
// —— 卸载延时复核（为什么必须延时：见 apply 里 dispose 那段注释的「事故修正二」）——
const CLEANUP_POLL_MS = 10000
const CLEANUP_WAIT_MS = 30 * 60 * 1000
const PKG_DIR = resolve(HERE, '..')
// 谁删了什么，一律往系统临时目录 yache-cleanup.log 落一行，事后可查是谁删的。
function cleanupStamp(msg) {
  try {
    appendFileSync(join(process.env.TEMP || join(homedir(), 'AppData', 'Local', 'Temp'), 'yache-cleanup.log'), new Date().toISOString() + '  ' + msg + '\n')
  } catch {}
}
// 配置插件清单里是否有本插件：id / name / moduleName / patchId 都比一遍，兼容 "include:" 前缀。
function listedIn(list) {
  const mine = (v) => {
    const s = String(v || '')
    return s === PKG.name || s === 'include:' + PKG.name || s.endsWith('/' + PKG.name)
  }
  return list.some((e) => mine(e?.options?.id) || mine(e?.name) || mine(e?.options?.moduleName) || mine(e?.options?.patchId))
}
// 官方 pnpm 装卸在跑的标志：<profile>\.plugin-manager\run.json（dsh-plugin-manager operations.ts:214 写、:581 删）。
// profile 定位两条路：先认官方注入的 DSH_PROFILE_DIR，拿不到就从包目录反推
// （官方装法下 PKG_DIR = <profile>\node_modules\<包名>，上两级就是 profile）。
// 两条路都不认「跑过 pnpm」才算没在跑；判据读不动一律当还在跑——宁可漏删不可误删。
function pnpmBusy() {
  const dir = String(process.env.DSH_PROFILE_DIR || '').trim() || resolve(PKG_DIR, '..', '..')
  return existsSync(join(dir, '.plugin-manager', 'run.json'))
}
function pendingCleanupFile(cfg) {
  return join(ttsPaths(cfg).home, 'uninstall-pending.json')
}
// 插件又跑起来了（=更新装回来了）就把上一轮的待清理标记抹掉，不留脏标记。
function clearPendingCleanup(cfg) {
  try {
    if (existsSync(pendingCleanupFile(cfg))) unlinkSync(pendingCleanupFile(cfg))
  } catch {}
}
// 判定为卸载后不当场删：先落 pending 标记（进程中途重启也不丢这条线索），
// 再每 10 秒后台复核一次，最多 30 分钟；三条判据同时成立（清单没有我们、pnpm 不在跑、包目录已消失）才真删。
// 任一时刻读不动清单 → 一律当「还在」继续等；超时也保留依赖不删（留 1.6GB 垃圾，好过误删让用户重下）。
function watchUninstall(ctx, cfg) {
  const targets = cleanupTargets(cfg)
  const file = pendingCleanupFile(cfg)
  try {
    mkdirSync(ttsPaths(cfg).home, { recursive: true })
    writeJsonSafe(file, { at: new Date().toISOString(), targets: targets.map((t) => t.path) })
  } catch {}
  const deadline = Date.now() + CLEANUP_WAIT_MS
  const tick = () => {
    let gone = false
    try {
      const editor = ctx.get('configEditor')
      const list = editor && typeof editor.entries === 'function' ? editor.entries() : null
      const back = Array.isArray(list) && list.length > 0 && listedIn(list)
      gone = !back && !pnpmBusy() && !existsSync(PKG_DIR)
    } catch {
      gone = false
    }
    if (!gone) {
      if (Date.now() < deadline) setTimeout(tick, CLEANUP_POLL_MS).unref()
      else cleanupStamp('延时复核超时（' + Math.round(CLEANUP_WAIT_MS / 60000) + ' 分钟），保留依赖不删：' + file)
      return
    }
    for (const t of targets) {
      try {
        if (existsSync(t.path)) {
          rmSync(t.path, { recursive: true, force: true })
          cleanupStamp('已删 ' + t.label + '：' + t.path)
        }
      } catch (err) {
        cleanupStamp('删除失败 ' + t.path + '：' + String(err?.message || err))
      }
    }
    try {
      if (existsSync(file)) unlinkSync(file)
    } catch {}
    cleanupStamp('复核确认已卸载，依赖清理完成')
  }
  cleanupStamp('判定为已卸载，转入延时复核（' + CLEANUP_POLL_MS / 1000 + 's 一次，上限 ' + Math.round(CLEANUP_WAIT_MS / 60000) + ' 分钟）：' + targets.map((t) => t.path).join(' | '))
  setTimeout(tick, CLEANUP_POLL_MS).unref()
}
// spawn worker 的环境（dsh_worker.py 全 env 驱动：embed/venv 两种形态都钉死路径，不猜）。
function ttsEngineEnv(cfg, p) {
  const env = { ...process.env }
  delete env.PYTHONPATH // 剥宿主泄漏（paths.worker_env 同款理由：pyd 版本串味）
  delete env.PYTHONHOME
  env.QWEN3_TTS_BASE_DIR = p.base
  env.QWEN3_TTS_REGISTRY = p.registry
  env.QWEN3_TTS_VENDOR = p.vendor
  env.VA_VOICE_JSON = JSON.stringify(ttsVoiceSpec(cfg, p))
  // 显存闸门对齐 Hermes：Q4 档 400MiB（Hermes paths.py:296 TIER_MIN_FREE_MIB 1.7b-q4=400，
  // 2026-11-11 A/B 实测 ~480MiB 空闲 Q8 CUDA 仍能跑 RTF 0.25，3800 是当年 WDDM 误诊的过保守值）。
  // strata 聊天模型吃显存时空闲会掉到几百 MiB，闸门太高会把 DSH 误判落 CPU 变慢。
  // 量化档位仍由 worker 按 free>=3800 选 Q8/Q4；这里只决定「够不够上 CUDA」。
  env.VA_TTS_MIN_FREE_MIB = '400'
  // 模型常驻时长：Q8_0 重载要 ~3~6s，
  // 用户间隔常超 1 分钟，句句话重载最难受；300s = 静默 5 分钟才释放把显存还给主模型/别的应用，连聊五分钟零重载。
  // **下限 15 → 0**：0 = worker 那句一念完立刻 release_model()，
  // 一秒都不占显存，绝不跟本地大模型 strata 抢（代价：隔一会儿再念要先重载 3~6 秒）。
  // 注意用 `??` 不用 `||`：`||` 会把用户选的 **0（即时退）** 当成没填又兜回 300。
  // NaN（配置被写坏）也兜回 300，别让 Math.max/min 把 NaN 塞进 env。
  const residentRaw = Number(cfgNow(cfg?.ttsResidentSec, 300))
  const resident = Math.min(3600, Math.max(0, Math.round(Number.isFinite(residentRaw) ? residentRaw : 300)))
  env.QWEN3_TTS_SESSION_TIMEOUT = String(resident)
  // 念读采样温度。
  // 越小越贴模型最可能的发音 → 音色越不飘但语调越平；越大越活泼但越容易一句换一个嗓子。
  const temp = Math.min(1, Math.max(0.05, Number(cfgNow(cfg?.ttsTemperature, 0.3)) || 0.3))
  env.QWEN3_TTS_TEMPERATURE = String(temp)
  const cudaFull = ['qwen.dll', 'ggml-cuda.dll', 'cublas64_12.dll'].every((f) => existsSync(join(p.cudaDir, f)))
  // 关键：binding 的 find_library 只认 QWENTTS_CPP_LIBRARY / QWEN_LIBRARY_PATH，【不读 QWEN3_TTS_DLL_DIR】。
  // 不设它，binding 永远从 vendor\qwentts_cpp\lib 加载 CPU 版 qwen.dll（那目录没 ggml-cuda.dll）→ CUDA 后端注册不了。
  // GPU 包齐时把 qwen.dll 指到 cuda 包目录，binding 就从那里加载并连带预加载 ggml-cuda.dll → CUDA0 注册、上卡。
  if (cudaFull) env.QWENTTS_CPP_LIBRARY = join(p.cudaDir, 'qwen.dll')
  if (p.pyMode === 'embed') {
    env.QWEN3_TTS_SITE_PACKAGES = p.sitePkgs
    env.QWEN3_TTS_DLL_DIR = cudaFull ? p.cudaDir : join(p.vendor, 'qwentts_cpp', 'lib') // GPU 包齐→切过去；否则 vendor 的 CPU 四件套
  } else {
    // venv 形态：dll 优先 venv 里那套（Hermes 开发档带全套 CUDA），缺再 vendor CPU 件
    env.QWEN3_TTS_DLL_DIR = cudaFull ? p.cudaDir : join(p.sitePkgs, 'qwentts_cpp', 'lib')
  }
  return env
}
// 音色 spec（VA_VOICE_JSON）：ttsVoice 空 = 音色库 default；quant/device auto = 不填，让引擎显存闸门自己挑。
function ttsVoiceSpec(cfg, p) {
  const reg = readJsonSafe(p.registry) || {}
  const q = String(cfg?.ttsQuant || '').trim().toLowerCase()
  const d = String(cfg?.ttsDevice || '').trim().toLowerCase()
  const quant = q && q !== 'auto' ? q : null
  const device = d && d !== 'auto' ? d : null
  const size = String(cfg?.ttsVoiceModelSize || '').trim() || null
  const vt = String(cfg?.ttsVoiceVariant || 'base').trim().toLowerCase()
  // 三音色：CustomVoice→内置音色 speaker、VoiceDesign→文字 instruct、Base→克隆嗓 voice。
  if (vt === 'customvoice') {
    return { kind: 'speaker', variant: 'customvoice', model_size: size, speaker: String(cfg?.ttsSpeaker || '').trim() || null, quant, device }
  }
  if (vt === 'voicedesign') {
    return { kind: 'design', variant: 'voicedesign', model_size: size, instruct: String(cfg?.ttsInstruct || '').trim() || '', quant, device }
  }
  const name = String(cfg?.ttsVoice || '').trim() || String(reg.default || '').trim()
  return { kind: 'clone', variant: 'base', model_size: size, voice: name || null, quant, device }
}
// 空闲显存探测（nvidia-smi，缓存 5s）+ 按显存推荐量化/后端。无 N 卡→hasNvidia false。
let _vramCache = { at: 0, hasNvidia: false, freeVram: null }
function probeVram() {
  const now = Date.now()
  if (now - _vramCache.at < 5000) return _vramCache
  _vramCache.at = now
  try {
    const r = spawnSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { timeout: 4000, windowsHide: true, encoding: 'utf8' })
    const vals = String(r.stdout || '').split(/\r?\n/).map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n))
    _vramCache.hasNvidia = vals.length > 0
    _vramCache.freeVram = vals.length ? Math.max(...vals) : null
  } catch {
    _vramCache.hasNvidia = false
    _vramCache.freeVram = null
  }
  return _vramCache
}
// 1.7b-base 各量化所需显存（MiB）+ 余量，用来挑档位/后端。
const VRAM_Q8 = 2448
const VRAM_Q4 = 1490
const VRAM_MARGIN = 512
function ttsRecommend(vram) {
  const { hasNvidia, freeVram } = vram
  if (!hasNvidia) return { quant: 'q4_k_m', device: 'cpu', text: th('settings.tts.recommend.cpu'), reason: th('settings.tts.recommend.reason-cpu') }
  const quant = freeVram != null && freeVram >= VRAM_Q8 + VRAM_MARGIN ? 'q8_0' : 'q4_k_m'
  const qLabel = quant === 'q8_0' ? th('settings.tts.recommend.q8-label') : th('settings.tts.recommend.q4-label')
  const reason = quant === 'q8_0' ? th('settings.tts.recommend.reason-q8', { vram: freeVram }) : freeVram != null ? th('settings.tts.recommend.reason-q4', { vram: freeVram }) : th('settings.tts.recommend.reason-unknown')
  return { quant, device: 'cuda', text: qLabel + ' · GPU（CUDA）', reason }
}
// 按设置+显存算引擎实际会走的后端（auto=GPU 优先，跟 Hermes 一致；真 OOM 由引擎显存闸门运行时回落）。
function ttsSelected(cfg, vram) {
  const d = String(cfg?.ttsDevice || 'auto').trim().toLowerCase()
  if (d === 'cpu') return th('settings.tts.selected.cpu')
  if (d === 'cuda') return vram.hasNvidia ? th('settings.tts.selected.gpu') : th('settings.tts.selected.cpu-fallback')
  return vram.hasNvidia ? th('settings.tts.selected.gpu') : th('settings.tts.selected.cpu')
}
// 验证签名：试听/保存出声通过才写，TTS 灯按它点亮。三个都是纯函数（只吃 spec/p），
// 提到顶层供顶层 ttsStatus 与 apply 内路由共用——原先嵌在 apply 里，顶层 ttsStatus 调不到 → /tts/status 500。
function voiceSig(spec) {
  return [spec.kind, spec.variant, spec.model_size || '', spec.voice || '', spec.speaker || '', spec.instruct || ''].join('|')
}
function readVerifiedSig(p) {
  try {
    const reg = JSON.parse(readFileSync(p.dataFile, 'utf8'))
    return typeof reg.tts_verified_sig === 'string' ? reg.tts_verified_sig : ''
  } catch {
    return ''
  }
}
function writeVerifiedSig(p, sig) {
  try {
    const reg = JSON.parse(readFileSync(p.dataFile, 'utf8'))
    reg.tts_verified_sig = sig
    writeFileSync(p.dataFile, JSON.stringify(reg, null, 2))
  } catch {
    try {
      writeFileSync(p.dataFile, JSON.stringify({ tts_verified_sig: sig }, null, 2))
    } catch {}
  }
}
// 引擎体检：设置页状态行用（python/worker/模型/CUDA包/音色表），不 spawn。
function ttsStatus(cfg) {
  const p = ttsPaths(cfg)
  const reg = readJsonSafe(p.registry) || {}
  const spec = ttsVoiceSpec(cfg, p)
  let models = []
  try {
    models = readdirSync(join(p.base, 'models')).filter((f) => f.endsWith('.gguf'))
  } catch {
    /* 模型目录不存在 = 下面 missing 会报 */
  }
  const cudaDir = join(p.home, 'yache-cuda')
  const cudaPack = ['qwen.dll', 'ggml-cuda.dll', 'cublas64_12.dll'].every((f) => existsSync(join(cudaDir, f)))
  const missing = !existsSync(p.py)
    ? th('tts.status.missing-py', { py: p.py })
    : !existsSync(p.worker)
      ? th('tts.status.missing-worker', { worker: p.worker })
      : models.length === 0
        ? th('tts.status.missing-models', { dir: join(p.base, 'models') })
        : ''
  return {
    enabled: cfg?.ttsCloneEnabled !== false,
    home: p.home,
    src: p.src,
    base: p.base,
    pyMode: p.pyMode,
    embed: existsSync(join(p.home, 'python', 'python.exe')),
    pipOk: pipDepsOk(p.sitePkgs),
    hermes: !!hermesHome(),
    engineOk: existsSync(p.py) && existsSync(p.worker) && models.length > 0,
    missing,
    cudaPack,
    modelFiles: models.length,
    voices: Object.keys(reg.voices || {}),
    defaultVoice: reg.default || '',
    voice: spec.voice || '',
    quant: String(cfg?.ttsQuant || 'auto'),
    device: String(cfg?.ttsDevice || 'auto'),
    // 面板要显示引擎实际会用的温度/常驻（跟 ttsEngineEnv 同一套夹取规则，别两边写歪）
    temperature: Math.min(1, Math.max(0.05, Number(cfgNow(cfg?.ttsTemperature, 0.3)) || 0.3)),
    // 跟 ttsEngineEnv 里的 `resident` 完全同一套算法（下限已放到 0＝即时退，别再写 || 300 把 0 顶回 300）
    residentSec: (() => { const v = Number(cfgNow(cfg?.ttsResidentSec, 300)); return Math.min(3600, Math.max(0, Math.round(Number.isFinite(v) ? v : 300))) })(),
    hasNvidia: probeVram().hasNvidia,
    freeVram: probeVram().freeVram,
    recommend: ttsRecommend(probeVram()),
    selected: ttsSelected(cfg, probeVram()),
    variant: String(cfg?.ttsVoiceVariant || 'base'),
    verified: !!readVerifiedSig(p) && readVerifiedSig(p) === voiceSig(spec),
  }
}
// 引擎吐的是裸 int16 PCM 分片（逐句），拼完补个 WAV 头就是浏览器 Audio 能直接播的 24k 单声道。
function wavFromPcm(chunks, rate) {
  const pcm = Buffer.concat(chunks)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

// 把任意 PCM/float WAV（立体声 / 任意采样率 / data 前有 LIST·INFO 等块）解码 → 合单声道 → 重采样 16k →
// 重写成 SenseVoice 认的规范 16kHz 单声道 PCM16（44 字节纯头、data 紧跟、无额外块）。
// 只给「自动识别台词」喂 STT 用，绝不碰克隆用的原始文件。纯 Node 零依赖。
function toCanonical16kMono(buf) {
  const d = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  if (d.length < 44 || d.toString('ascii', 0, 4) !== 'RIFF' || d.toString('ascii', 8, 12) !== 'WAVE') throw new Error(th('tts.wave-not-wave'))
  // 按 size 逐块走找 fmt 与 data（容忍 data 前的 LIST/INFO）；size 不可信时退回按字面量扫。
  let fmt = null, dataOff = -1, dataSize = 0
  for (let o = 12; o + 8 <= d.length; ) {
    const id = d.toString('ascii', o, o + 4)
    const sz = d.readUInt32LE(o + 4)
    const body = o + 8
    if (id === 'fmt ') fmt = { body, sz }
    else if (id === 'data') { dataOff = body; dataSize = Math.max(0, Math.min(sz, d.length - body)) }
    const next = body + sz + (sz & 1)
    if (next <= o) break
    o = next
  }
  if (!fmt) { const i = d.indexOf('fmt '); if (i >= 0) fmt = { body: i + 8, sz: d.readUInt32LE(i + 4) } }
  if (dataOff < 0) { const i = d.indexOf('data'); if (i >= 0) { dataOff = i + 4; dataSize = Math.max(0, Math.min(d.readUInt32LE(i + 4), d.length - i - 4)) } }
  if (!fmt || dataOff < 0) throw new Error(th('tts.wave-no-fmt-data'))
  let format = d.readUInt16LE(fmt.body)
  const channels = d.readUInt16LE(fmt.body + 2) || 1
  const rate = d.readUInt32LE(fmt.body + 4)
  const bits = d.readUInt16LE(fmt.body + 14)
  if (format === 0xfffe && fmt.sz >= 40) format = d.readUInt16LE(fmt.body + 24) // extensible → SubFormat
  const ch = Math.max(1, channels)
  const bytesPer = Math.max(1, bits >> 3)
  const frameBytes = bytesPer * ch
  const frames = Math.floor(dataSize / frameBytes)
  if (frames <= 0 || !rate) throw new Error(th('tts.wave-no-pcm'))
  const isFloat = format === 3
  const readSample = (base, c) => {
    const off = base + c * bytesPer
    if (isFloat) return bits === 64 ? d.readDoubleLE(off) : d.readFloatLE(off)
    if (bits === 16) return d.readInt16LE(off) / 32768
    if (bits === 8) return (d.readUInt8(off) - 128) / 128
    if (bits === 24) { const v = d.readUIntLE(off, 3) | ((d.readUInt8(off + 2) & 0x80) ? 0xff000000 : 0); return v / 8388608 }
    if (bits === 32) return d.readInt32LE(off) / 2147483648
    return 0
  }
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let acc = 0
    const base = dataOff + i * frameBytes
    for (let c = 0; c < ch; c++) acc += readSample(base, c)
    mono[i] = acc / ch
  }
  const outRate = 16000
  const same = rate === outRate
  const outFrames = same ? frames : Math.max(1, Math.round((frames * outRate) / rate))
  const pcm = Buffer.alloc(44 + outFrames * 2)
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + outFrames * 2, 4); pcm.write('WAVE', 8)
  pcm.write('fmt ', 12); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(outRate, 24); pcm.writeUInt32LE(outRate * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36); pcm.writeUInt32LE(outFrames * 2, 40)
  const step = rate / outRate
  for (let i = 0; i < outFrames; i++) {
    let v
    if (same) v = mono[i]
    else { const pos = i * step; const i0 = Math.floor(pos); const i1 = Math.min(frames - 1, i0 + 1); const fr = pos - i0; v = mono[i0] * (1 - fr) + mono[i1] * fr }
    if (v > 1) v = 1; else if (v < -1) v = -1
    pcm.writeInt16LE((v * 32767) | 0, 44 + i * 2)
  }
  return pcm
}

// —— 下载中心——
// 照 Hermes download.py 的骨架自己写：Range 断点续传（.part 台账）、多源择优、SHA256 钉死校验、可取消。
// 不抄它的代码（那是它 dashboard 技术栈），只抄经验：官网优先镜像备胎、大文件必须能续、校验值源码钉死。
function hermesHome() {
  const h = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'hermes')
  return existsSync(join(h, 'yache-voice.json')) || existsSync(join(h, 'voices', 'registry.json')) ? h : ''
}
function runTool(cmd, args, cwd, timeoutMs = 600000) {
  return new Promise((resolveP, rejectP) => {
    const proc = spawn(cmd, args, { cwd, windowsHide: true })
    let err = ''
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (c) => {
      err = (err + c).slice(-8000)
    })
    proc.on('error', rejectP)
    proc.on('exit', (code) => (code === 0 ? resolveP(err) : rejectP(new Error(cmd + ' 退出码 ' + code + '：' + err.split('\n').filter(Boolean).slice(-3).join(' / ')))))
    if (timeoutMs) {
      const t = setTimeout(() => {
        try {
          proc.kill()
        } catch {}
      }, timeoutMs)
      t.unref?.()
    }
  })
}
// 单文件下载：dest.part 续传、进度回调 (done,total)、cancel() 置真就中断（.part 留着下次续）。
async function httpDownload(url, dest, onProgress, cancelRef, timeoutMs = 0, expectedBytes = 0) {
  const part = dest + '.part'
  // 已有完整 dest（大小对得上）= 上次其实下好了，跳过不重下；大小不对=坏残留，删掉重下。
  if (expectedBytes && existsSync(dest)) {
    try {
      const sz = statSync(dest).size
      if (sz === expectedBytes) {
        onProgress?.(sz, expectedBytes)
        return sz
      }
      unlinkSync(dest)
    } catch {}
  }
  let done = 0
  try {
    done = existsSync(part) ? readFileSync(part).length : 0
  } catch {
    done = 0
  }
  const headers = done > 0 ? { range: 'bytes=' + done + '-' } : {}
  const ctrl = new AbortController()
  let timer = null
  if (timeoutMs) {
    timer = setTimeout(() => ctrl.abort(), timeoutMs)
    timer.unref?.()
  }
  let res
  try {
    res = await fetch(url, { headers, signal: ctrl.signal })
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (done > 0 && res.status === 416) {
    // .part 比远端大（远端换文件了）：扔掉重下
    try {
      writeFileSync(part, Buffer.alloc(0))
    } catch {}
    done = 0
    return httpDownload(url, dest, onProgress, cancelRef, timeoutMs)
  }
  if (res.status === 404) throw new Error(th('download.not-found', { url }))
  if (!res.ok && res.status !== 206) throw new Error(th('download.http-error', { status: res.status, url }))
  const total = res.status === 206
    ? Number(res.headers.get('content-range')?.split('/')[1] || 0) // 206：content-range 的总长就是全长
    : Number(res.headers.get('content-length') || 0) // 200：远端回全量，done 下面清零
  // 跨源续传的保险：这个源报的总长跟钉死的预期值对不上＝不是同一个文件，
  // 别把两边的字节拼到一起，直接报错让 downloadFirst 换下一个源。
  if (expectedBytes && total && total !== expectedBytes) throw new Error('这个源总长 ' + total + ' 与预期 ' + expectedBytes + ' 不符：' + url)
  const { createWriteStream } = await import('node:fs')
  const ws = createWriteStream(part, { flags: res.status === 206 ? 'a' : 'w' })
  if (res.status !== 206) done = 0 // 远端不认 Range 回全量：从头计
  // 慢速看门狗：
  // 连续 SLOW_WINDOW×SLOW_ROUNDS 毫秒都低于 SLOW_MIN_BPS 就掐掉这个源（.part 留着，下个源接着下）。
  const SLOW_MIN_BPS = 30 * 1024, SLOW_WINDOW = 5000, SLOW_ROUNDS = 4
  let winStart = Date.now(), winBytes = 0, slowRun = 0, slowTrip = ''
  try {
    const reader = res.body.getReader()
    for (;;) {
      if (cancelRef?.current) {
        try {
          reader.cancel()
        } catch {}
        ws.close()
        throw new Error('__cancelled__')
      }
      const readP = reader.read()
      let stallT = null
      let r
      try {
        r = await (timeoutMs
          ? Promise.race([
              readP,
              new Promise((_, rej) => {
                stallT = setTimeout(() => rej(new Error(th('download.stalled'))), 60000)
                stallT.unref?.()
              }),
            ]).finally(() => stallT && clearTimeout(stallT))
          : readP)
      } catch (e) {
        if (slowTrip) throw new Error(slowTrip)
        throw e
      }
      if (r.done) break
      const chunk = Buffer.from(r.value)
      await new Promise((ok, bad) => ws.write(chunk, (e) => (e ? bad(e) : ok())))
      done += chunk.length
      winBytes += chunk.length
      onProgress?.(done, total)
      const wms = Date.now() - winStart
      if (wms >= SLOW_WINDOW) {
        const bps = winBytes / (wms / 1000)
        slowRun = bps < SLOW_MIN_BPS ? slowRun + 1 : 0
        winStart = Date.now()
        winBytes = 0
        if (slowRun >= SLOW_ROUNDS) {
          slowTrip = th('download.slow', { kb: Math.round(bps / 1024), secs: (SLOW_WINDOW * SLOW_ROUNDS) / 1000, url })
          try {
            reader.cancel()
          } catch {}
          ctrl.abort()
          break
        }
      }
    }
  } finally {
    await new Promise((ok) => ws.close(ok))
  }
  if (slowTrip) throw new Error(slowTrip)
  if (done === 0) throw new Error(th('download.zero-bytes', { url }))
  if (expectedBytes && done < expectedBytes) throw new Error(th('download.incomplete', { done, total: expectedBytes, url }))
  if (total && done < total) throw new Error(th('download.interrupted', { done, total, url }))
  try {
    if (existsSync(dest)) {
      const { unlinkSync } = await import('node:fs')
      unlinkSync(dest)
    }
  } catch {}
  const { renameSync } = await import('node:fs')
  renameSync(part, dest)
  return done
}
// 多源下载：官网/镜像逐个试，一个成即返回；全败把最后一个真实原因抛出去（绝不假成功）。
async function downloadFirst(urls, dest, expectedBytes, onProgress, cancelRef, timeoutMs = 0, onLog) {
  let lastErr
  for (let i = 0; i < urls.length; i++) {
    const u = urls[i]
    try {
      // 跨源续传：换源不再删 .part——httpDownload 只在新源认 Range 回 206 时才续写，
      // 新源不认（回 200）会自动清空重写；总长对不上会在 httpDownload 里报错换下一个源。
      return await httpDownload(u, dest, onProgress, cancelRef, timeoutMs, expectedBytes)
    } catch (e) {
      lastErr = e
      if (String(e?.message) === '__cancelled__') throw e
      onLog?.(th('download.source-switch', { error: e?.message || e }))
    }
  }
  throw lastErr || new Error(th('download.all-failed', { urls: urls.join(' , ') }))
}
async function sha256File(p, onProgress) {
  const { createHash } = await import('node:crypto')
  const { statSync } = await import('node:fs')
  const hash = createHash('sha256')
  const size = statSync(p).size
  await new Promise((ok, bad) => {
    const rs = createReadStream(p)
    let done = 0
    rs.on('data', (c) => {
      hash.update(c)
      done += c.length
      if (onProgress && size) onProgress(done, size)
    })
    rs.on('end', ok)
    rs.on('error', bad)
  })
  return hash.digest('hex')
}

// 需要的 host 服务：webServer（喂帧 + 事件流）、sessionController（把转写发进会话 + 查会话当前模型）、llm（转述通道那次辅助调用）。
// speechToText 刻意不写进 inject（2026-12-01 与用户定案：STT 的依赖和模型归 DSH 官方「语音输入」bundle 管，我们不自带）：
// 用户没开那个 bundle 时服务根本不存在，一旦写进 inject，整个桌宠会挂不上——连设置面板都出不来，更没法引导他去开。
// 所以取用走 apply() 里的 getStt()（官方旁路 ctx.get），下面每个转写点先判它在不在，不在就回明确引导（/stt/status 负责把话说清楚）。
// ===== 独立窗口模式=====
// 做法照本机已跑通的 dsh-pet：另起一个 Electron 进程（不借 DSH 自己的窗口），加载 runtime/desktop/pet.html，
// 画面数据仍从本插件的 HTTP 路由取。运行时优先用 DSH_PET_ELECTRON_PATH / 本机 ~/.dsh/electron/electron.exe。
const DESKTOP_MAIN = join(HERE, '..', 'runtime', 'desktop', 'main.cjs')
const DESKTOP_POS = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'dsh-yache-pet', 'desktop-pos.json')
const DESKTOP_LOG = join(process.env.TEMP || join(homedir(), 'AppData', 'Local', 'Temp'), 'yache-desktop.log') // 调试日志落系统临时目录（通用，不写死盘符）
function findElectron() {
  const cands = [process.env.DSH_YACHE_ELECTRON, process.env.DSH_PET_ELECTRON_PATH]
  const up = homedir()
  if (up) cands.push(join(up, '.dsh', 'electron', process.platform === 'win32' ? 'electron.exe' : 'electron'))
  return cands.map((p) => (p ? String(p).trim() : '')).find((p) => p && existsSync(p)) || ''
}

// —— 自足化：只装本插件、本机没有 DSH electron 运行时的用户，首次开小窗自动下载一份到 ~/.dsh/electron ——
// 全部复用现成件：downloadFirst（多镜像逐个试/断点续传/慢速看门狗）+ tar 解压（Win10+ 自带 bsdtar 认 zip，
// 跟 python-embed / GPU 资源同款），不引任何新依赖。版本钉死 43.3.0＝本机实测能跑的那版；总长钉死做跨源完整性校验。
const ELECTRON_VER = '43.3.0'
const ELECTRON_ZIP = 'electron-v' + ELECTRON_VER + '-win32-x64.zip'
const ELECTRON_BYTES = 144396349 // npmmirror 与 GitHub releases 两个源实测总长一致
const ELECTRON_URLS = [
  'https://registry.npmmirror.com/-/binary/electron/' + ELECTRON_VER + '/' + ELECTRON_ZIP,
  'https://github.com/electron/electron/releases/download/v' + ELECTRON_VER + '/' + ELECTRON_ZIP,
]
let electronState = { phase: 'idle', completedBytes: 0, totalBytes: ELECTRON_BYTES, error: '' }
async function ensureElectron(log) {
  let exe = findElectron()
  if (exe) { electronState.phase = 'ready'; return exe }
  if (electronState.phase === 'downloading') return '' // 已在下，别重复触发
  const dir = join(homedir(), '.dsh', 'electron')
  const zip = join(process.env.TEMP || join(homedir(), 'AppData', 'Local', 'Temp'), 'yache-electron-' + ELECTRON_VER + '.zip')
  electronState = { phase: 'downloading', completedBytes: 0, totalBytes: ELECTRON_BYTES, error: '' }
  try {
    log?.(th('electron.log.start', { ver: ELECTRON_VER }))
    await downloadFirst(ELECTRON_URLS, zip, ELECTRON_BYTES, (done, total) => { electronState.completedBytes = done; if (total) electronState.totalBytes = total }, null, 20 * 60 * 1000, log)
    mkdirSync(dir, { recursive: true }) // tar -C 不自建目标目录，先建好
    log?.(th('electron.log.unzip', { dir }))
    await runTool('tar', ['-xf', zip, '-C', dir], dir, 5 * 60 * 1000)
    exe = findElectron()
    electronState = { phase: exe ? 'ready' : 'error', completedBytes: 0, totalBytes: ELECTRON_BYTES, error: exe ? '' : '解压后仍找不到 electron.exe' }
    log?.(exe ? th('electron.log.ready', { exe }) : electronState.error)
  } catch (e) {
    electronState = { phase: 'error', completedBytes: 0, totalBytes: ELECTRON_BYTES, error: String(e?.message || e) }
    log?.(th('desktop.electron-download-failed', { error: electronState.error }))
  }
  try { unlinkSync(zip) } catch {}
  return exe
}

export const inject = ['webServer', 'sessionController', 'llm', 'connection', 'systemPrompt']

// STT 服务没挂载时的统一文案（只这一条路，别各写各的）：ctx.speechToText 不在 = 用户没开 DSH 官方「语音输入」bundle。
const STT_OFF = () => th('stt.off')

export function apply(ctx, config) {
  if (config?.enabled === false) return
  // 回复念读语言闸门：模块级 speakLang() 经这个引用实时读 cordis config。
  configRef = config
  // 插件能跑起来就说明没被卸载：把上一轮 dispose 留下的待清理标记抹掉（更新场景每次都走到）。
  clearPendingCleanup(config)

  // 静默执行总闸：注册官方系统提示段（语义见上方 SILENT_TEXT 注释）。order 300 排在人格段(0/260)之后。
  ctx.effect(() => {
    try {
      return ctx.systemPrompt?.section?.({
        name: 'yache:silent-mode',
        order: 300,
        text: () => (silentOn ? SILENT_TEXT : ''),
      })
    } catch {
      return undefined
    }
  })

  // 人设注入（插件自带）：每轮现读 AGENT.md 注入全局人格，设置页保存下轮即生效、免重启；
  // AGENT.md 空/读不到 → 回空串，官方自动撤段。order 260 排在静默段之前；用户若另装
  // 了别的人设注入插件，人设会重复注入一遍（无害，或卸掉那个）。
  ctx.effect(() => {
    try {
      return ctx.systemPrompt?.section?.({
        name: 'yache:persona',
        order: 260,
        text: () => composePersonaInject(),
      })
    } catch {
      return undefined
    }
  })

  // 一次性迁移：老版本的壁纸/头像把整张图存成 data URI 塞进配置（cordis.patch.yml 实测被撑到 2.2MB，
  // GET /config 每次回 2.3MB）。这里把它们落成 ~/.dsh/yache-pet/images/ 下的文件、配置只留文件名。
  // 改完值就不再是 data:，下次启动不重复触发；落盘走 configEditor，它会重启插件（异步，不卡这次 apply）。
  const migrateImages = () => {
    const keys = { deskWallpaperImage: 'wallpaper', deskAvatarMe: 'avatar-me', deskAvatarAssistant: 'avatar-assistant' }
    const patch = {}
    for (const [k, slot] of Object.entries(keys)) {
      const v = String(cfgNow(config?.[k], '') || '')
      if (!v.startsWith('data:image/')) continue
      const b = Buffer.from(v.slice(v.indexOf(',') + 1), 'base64')
      const name = saveUserImage(slot, b)
      if (name) patch[k] = name
    }
    if (!Object.keys(patch).length) return
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || !entry) return
    Promise.resolve(editor.edit(entry, (cur) => ({ ...cur, ...patch }))).catch(() => {})
  }
  try {
    migrateImages()
  } catch {}

  // STT 是「可选依赖」，取用只走这一条路：
  // ① 不写进 inject——写进去而用户没开官方「语音输入」时，cordis 对缺失的必需服务是「等」，整个桌宠会 pending 挂不上；
  // ② 也不能直接读 `ctx.speechToText`——cordis 的 context proxy 对没声明的服务直接抛
  //    「cannot get property "speechToText" without inject」（vendor/cordis src/reflect.ts handler.get），
  //    所以这里用官方旁路 ctx.get(name)：不做 inject 校验，服务没提供时给 undefined（本插件取 configEditor 同款写法）。
  const getStt = () => {
    try {
      return ctx.get('speechToText')
    } catch {
      return undefined
    }
  }

  // 事件环：host 把回复压进来，client 用 since 游标增量取走。
  const events = []
  let seq = 0
  // 最近活跃的会话 id：client 是全局 overlay 拿不到会话 id，用它兜底当「当前会话」。
  // 落盘持久化：桌面版/插件一重启内存里就归零，而官方无参 resolveAgent()
  // 在桌面版会把 undefined 当会话名，报一串英文。
  // 存进插件自己的数据目录（与 desktop-pos.json 同处），开机读回当兜底。
  const SESSION_FILE = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'dsh-yache-pet', 'last-session.txt')
  let lastActiveSessionId = (() => {
    try {
      const s = String(readFileSync(SESSION_FILE, 'utf8') || '').trim()
      return /^session-[\w-]+$/.test(s) ? s : null
    } catch {
      return null
    }
  })()
  function noteActiveSession(id) {
    if (!id || id === lastActiveSessionId) return
    lastActiveSessionId = id
    try {
      writeFileSync(SESSION_FILE, id)
    } catch {}
  }
  // 当前活动标题（live 状态，不是事件）：tool/call 时设上、turn/end 清空，/state 直接带出去。
  // 用状态同步而不是事件流——client 组件被宿主频繁重挂，事件流会因重挂时机/turn_end 清掉而看不见标题。
  let currentActivity = null
  // 当前工作状态：turn/start→thinking、tool/call→按工具名分
  // working / working_search / working_command、ask_user→waiting、turn/end→success / error / waiting。
  // 跟 currentActivity 一样是 **live 状态**（不是事件流）：client 组件被宿主频繁重挂，
  // 走事件流会因重挂时机漏掉某一档而永远卡在上一档（同一来历见上面那行注释）。
  let currentStatus = null
  // 唤醒触发冷却起点（/wakeword 用）：上次命中唤醒词的时刻。
  let lastWakeAt = 0
  // —— 行为引擎状态——
  // lastUserAt：用户上次开口（话被送进会话 / 命中唤醒词）的时刻——「空闲多久」从这里算。
  let lastUserAt = Date.now()
  // lastPushAt / lastPushKind：她上次把话推给 client（回复、搭话）的时刻——防止刚说完又自己接一句。
  let lastPushAt = 0
  let lastPushKind = ''
  // 主动搭话：上次开口的时刻 + 最近一小时的记录（时刻与那句原文，用来卡预算和防重复）。
  let lastProactiveAt = 0
  const proactiveLines = []
  // 客户端上报「那边麦克风正开着录」（输入框转写模式，含唤醒后开麦的连续对话）：
  // 这种模式下她绝不主动搭话，免得跟用户的录音抢话。
  let micActiveAt = 0
  // 客户端上报「那边正在念读」（克隆嗓开播 / 系统嗓开念）：我正常念读时桌宠别搭话，
  // 两轨语音会串在一起听不清。念读有多长客户端知道，服务端只记最近时刻。
  let speakingAt = 0
  // 独立小窗上报的念读振幅：正文回复、主动搭话、语音转写
  // 共用 **同一条波、同一个地方、同一套样式**——都在 DSH 窗口的聊天输入框里，吃「录音声纹样式」。
  // 小窗在她念读时每 100ms POST /speak-amp 报一瞬振幅；这边只存最近一瞬 + 时刻，1.2 秒没心跳算停。
  let remoteAmp = 0
  let remoteAmpAt = 0
  // 把一段文本以用户消息发进指定会话；成功回 null，失败回错误文案（/transcribe 和 /wakeword 共用）。
  // 失败文案一律中文：它会直接进桌宠打字机气泡，用户不该看到宿主的英文堆栈。
  const FOLLOW_NO_SESSION = () => th('follow.no-session')
  const FOLLOW_BAD_SESSION = () => th('follow.bad-session')
  async function sendFollowup(targetSession, sent) {
    try {
      // resolveAgent 返回的是 ApiSessionAgentResult 判别联合：{ agent } 或 { error }，不是 Agent 本身。
      // 没会话 id 时**别再无参调用**：桌面版宿主会把 undefined 当会话名，报一串英文
      // `SessionQueryError: failed to observe session "undefined"`——
      // 现在 id 已落盘（见 SESSION_FILE），走到这里还是空就是真没会话可发，直接回人话让用户点一下交流框。
      if (!targetSession) return FOLLOW_NO_SESSION()
      const resolved = await ctx.sessionController.resolveAgent(targetSession)
      if ('error' in resolved) {
        const raw = resolved.error?.message || 'session resolve failed'
        if (DEBUG_LOG) try { appendFileSync('E:/tmp/yache-follow.log', `${Date.now()} 解析失败 sid=${targetSession}：${raw}\n`) } catch {}
        return FOLLOW_BAD_SESSION()
      }
      // content 必须是 content block 数组；source.kind='user' 才会被会话事件流当作用户消息广播。
      resolved.agent.followup(createUserMessage({ content: [{ type: 'text', text: sent }], source: { kind: 'user' } }))
      lastUserAt = Date.now() // 用户开口了：主动搭话的「空闲」计时从这一刻重算（三条送话路共用这一个点）
      return null
    } catch (err) {
      const raw = err?.message || String(err)
      if (DEBUG_LOG) try { appendFileSync('E:/tmp/yache-follow.log', `${Date.now()} 发送异常 sid=${targetSession || '-'}：${raw}\n`) } catch {}
      // 桌面版宿主的内部报错全是英文长串，直接进气泡等于把堆脸演给用户看。
      return /session|resume|observe/i.test(raw) ? FOLLOW_BAD_SESSION() : raw
    }
  }
  const push = (e) => {
    events.push({ seq: ++seq, at: Date.now(), ...e })
    if (events.length > 60) events.shift()
    lastPushAt = Date.now()
    lastPushKind = String(e.type || '')
  }

  // —— 克隆嗓子子进程（每次 apply 一份；插件重启/停用时 dispose 掐掉，防孤儿 python）——
  // 懒启动：第一次要念才 spawn；worker 闲置自己退（_TTS_IDLE_TIMEOUT），下次再拉。
  // 换音色/档位 = 重启 worker（spec 走 env VA_VOICE_JSON，进程内改不了；模型懒载，代价就几秒）。
  let ttsProc = null
  let ttsLineBuf = ''
  let ttsReqId = 0
  let ttsReady = null // Promise：等 worker 打出 READY
  const ttsPending = new Map() // id -> { pcm: [], rate, resolve, reject, timer }
  const ttsLog = [] // stderr 尾巴，/tts/status 带出去排障用
  function ttsRejectAll(why) {
    for (const [, w] of ttsPending) {
      clearTimeout(w.timer)
      w.reject(new Error(why))
    }
    ttsPending.clear()
  }
  function ttsKill() {
    const proc = ttsProc
    ttsProc = null
    ttsReady = null
    ttsLineBuf = ''
    ttsRejectAll('tts worker stopped')
    try {
      proc?.kill()
    } catch {
      /* 已经死了 */
    }
  }
  function ttsSpawn(cfg) {
    const p = ttsPaths(cfg)
    const env = ttsEngineEnv(cfg, p)
    const proc = spawn(p.py, [p.worker, '--server'], { env, cwd: p.src, windowsHide: true })
    let markReady = null
    ttsReady = new Promise((res, rej) => {
      markReady = res
      proc.once('error', (err) => rej(new Error(th('tts.spawn-failed', { error: err?.message || err }))))
    })
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (c) => {
      ttsLineBuf += c
      let nl
      while ((nl = ttsLineBuf.indexOf('\n')) >= 0) {
        const line = ttsLineBuf.slice(0, nl).trim()
        ttsLineBuf = ttsLineBuf.slice(nl + 1)
        if (!line) continue
        if (line === 'READY') {
          markReady?.()
          continue
        }
        if (!line.startsWith('{')) continue // 引擎偶尔往 stdout 打的杂音
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        const w = ttsPending.get(msg.id)
        if (!w) continue
        if (msg.type === 'pcm') {
          w.pcm.push(Buffer.from(String(msg.data || ''), 'base64'))
          if (msg.sample_rate) w.rate = Number(msg.sample_rate) || w.rate
        } else if (msg.type === 'done') {
          ttsPending.delete(msg.id)
          clearTimeout(w.timer)
          w.resolve(wavFromPcm(w.pcm, w.rate))
        } else if (msg.type === 'error') {
          ttsPending.delete(msg.id)
          clearTimeout(w.timer)
          w.reject(new Error(msg.msg || 'tts error'))
        }
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (c) => {
      for (const l of String(c).split('\n')) {
        if (!l.trim()) continue
        ttsLog.push(l.trim())
        if (ttsLog.length > 60) ttsLog.shift()
      }
    })
    proc.on('exit', () => {
      if (ttsProc === proc) {
        ttsProc = null
        ttsReady = null
        ttsRejectAll('tts worker exited')
      }
    })
    ttsProc = proc
    // READY 限时 20s（模型是懒加载，READY 本身很快；起不来多半是路径/环境坏了）。
    return Promise.race([
      ttsReady,
      new Promise((_, rej) => setTimeout(() => rej(new Error(th('tts.not-ready'))), 20000).unref?.()),
    ])
  }
  function ttsEnsure(cfg) {
    if (ttsProc && !ttsProc.killed && ttsProc.exitCode == null) return ttsReady || Promise.resolve()
    return ttsSpawn(cfg)
  }
  // 合成一段话 → WAV Buffer。CPU 档长文本可能念得比实时慢，给 3 分钟上限。
  // opts.release=1→ 引擎念完当场退显存，不等 SESSION_TIMEOUT 常驻。
  async function ttsSpeakWav(text, cfg, opts) {
    await ttsEnsure(cfg)
    const proc = ttsProc
    if (!proc || proc.killed || proc.exitCode != null) throw new Error('tts worker not running')
    const id = ++ttsReqId
    const release = opts && opts.release ? 1 : 0
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ttsPending.delete(id)
        reject(new Error(th('tts.speak.timeout')))
      }, 180000)
      timer.unref?.()
      ttsPending.set(id, { pcm: [], rate: 24000, resolve, reject, timer })
      // lang 捎给引擎当语言标：走回复念读语言闸门 speakLang()（worker 没收到时按文字检测——日文汉字全 CJK，不捎会被标成 Chinese 用中文嗓念）
      proc.stdin.write(JSON.stringify({ text, id, release, lang: speakLang() }) + '\n')
    })
  }
  // 一次性试听/探针（--preview 模式：内存出 wav 不落盘，见 worker.py:1015）。克隆保存前的「能不能响」验证就走它。
  function ttsPreviewWav(specDraft, text, cfg) {
    const p = ttsPaths(cfg)
    const env = ttsEngineEnv(cfg, p)
    env.VA_VOICE_JSON = JSON.stringify(specDraft) // 探针用草稿 spec，不动设置
    return new Promise((resolve, reject) => {
      const proc = spawn(p.py, [p.worker, '--preview'], { env, cwd: p.src, windowsHide: true })
      let out = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          proc.kill()
        } catch {}
        reject(new Error(th('tts.preview.timeout')))
      }, 240000)
      timer.unref?.()
      proc.stdout.setEncoding('utf8')
      proc.stdout.on('data', (c) => {
        out += c
      })
      proc.stderr.setEncoding('utf8')
      let errTail = ''
      proc.stderr.on('data', (c) => {
        errTail = (errTail + c).slice(-4000)
      })
      proc.on('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(th('tts.spawn-failed', { error: err?.message || err })))
      })
      proc.on('exit', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        let j = null
        for (const line of out.split('\n')) {
          const t = line.trim()
          if (t.startsWith('{')) {
            try {
              j = JSON.parse(t)
              break
            } catch {}
          }
        }
        if (j && j.ok && j.wav_b64) return resolve(Buffer.from(j.wav_b64, 'base64'))
        const why = (j && j.error) || errTail.split('\n').filter((l) => l.includes('Error') || l.includes('错误')).pop() || th('tts.no-audio')
        reject(new Error(String(why).slice(0, 300)))
      })
      proc.stdin.write(JSON.stringify({ text, lang: speakLang() }) + '\n')
      proc.stdin.end()
    })
  }
  // voiceSig / readVerifiedSig / writeVerifiedSig 已提到顶层（见 ttsStatus 上方），apply 内路由直接共用顶层版本。
  // 内置音色名单（CustomVoice）：spawn worker --list-speakers，照 ttsPreviewWav 的路子。
  function ttsListSpeakers(cfg) {
    const p = ttsPaths(cfg)
    if (!p.py || !existsSync(p.worker)) return Promise.resolve({ ok: false, error: th('tts.engine-not-installed') })
    const spec = { kind: 'speaker', variant: 'customvoice', model_size: String(cfg?.ttsVoiceModelSize || '').trim() || null, quant: null, device: null }
    const env = ttsEngineEnv(cfg, p)
    env.VA_VOICE_JSON = JSON.stringify(spec)
    return new Promise((resolve) => {
      let out = ''
      let settled = false
      let child
      const finish = (v) => {
        if (!settled) {
          settled = true
          resolve(v)
        }
      }
      try {
        child = spawn(p.py, [p.worker, '--list-speakers'], { env, cwd: p.src, windowsHide: true })
      } catch (e) {
        return finish({ ok: false, error: String(e?.message || e) })
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {}
        finish({ ok: false, error: th('tts.list-speakers-timeout') })
      }, 180000)
      child.stdout.on('data', (d) => {
        out += d
      })
      child.stderr.on('data', () => {})
      child.on('error', (e) => {
        clearTimeout(timer)
        finish({ ok: false, error: String(e?.message || e) })
      })
      child.on('close', () => {
        clearTimeout(timer)
        const line = out.split('\n').map((s) => s.trim()).filter(Boolean).pop()
        if (!line) return finish({ ok: false, error: th('tts.list-speakers-empty') })
        try {
          const j = JSON.parse(line)
          finish(j && j.ok ? { ok: true, speakers: j.speakers || [] } : { ok: false, error: String(j?.error || '未知') })
        } catch {
          finish({ ok: false, error: line.slice(0, 300) })
        }
      })
    })
  }
  // 音色写库：registry.json（引擎读）+ yache-voice.json 的 clones 台账（Hermes 面板读），两份都维护才互通。
  function ttsVoiceAdd(name, rec, p) {
    const reg = readJsonSafe(p.registry) || { default: '', voices: {} }
    reg.voices = reg.voices || {}
    reg.voices[name] = { engine: 'qwen3-tts', ...rec }
    if (!reg.default) reg.default = name
    mkdirSync(join(p.home, 'voices'), { recursive: true })
    writeJsonSafe(p.registry, reg)
    const data = readJsonSafe(p.dataFile) || {}
    data.clones = data.clones || {}
    data.clones[name] = { ref_audio: rec.ref_audio, ref_text: rec.ref_text, description: rec.description || '', saved_at: rec.created_at }
    writeJsonSafe(p.dataFile, data)
  }
  function ttsVoiceRemove(name, p) {
    const reg = readJsonSafe(p.registry) || {}
    if (reg.voices) delete reg.voices[name]
    if (reg.default === name) reg.default = Object.keys(reg.voices || {})[0] || ''
    writeJsonSafe(p.registry, reg)
    const data = readJsonSafe(p.dataFile) || {}
    if (data.clones) delete data.clones[name]
    writeJsonSafe(p.dataFile, data)
    return reg.default
  }
  ctx.effect(
    () => () => {
      ttsKill()
      // 卸载清理：dispose 在停用/重启/卸载都会触发，只有配置里本插件条目
      // 整条没了（=卸载）才清理插件自己装的依赖；停用只把 enabled 改 false、条目还在，重启条目也在→都跳过。
      // 拿不到 configEditor 或读不动→不确定→宁可漏删也不误删。只删 python 环境/GPU 包/引擎 venv。
      // 事故修正一：整机重启时 entries() 已经读不到/为空，旧写法把「读不到」当成「条目没了」，
      // 21:41:18 一把 rmSync 掉用户 tts-lab 里的 qwen3-tts-1.7b\.venv，克隆嗓当场回退机器人嗓。
      // 规则①②：条目比对放宽（id / name / moduleName / patchId，兼容 include: 前缀）；
      // 读不到、抛错、或 entries() 返回空数组——一律不删，只有明确读到非空清单且里面确实没有本插件才动手。
      // 事故修正二（2026-12-10 查官方源码定案）：官方市场「更新」在有 hmr 时走**先卸后装**
      // （dsh-plugin-manager src\index.ts:785-789 removeBundle → installBundle），removeBundle 里
      // :1159-1161 先 selectBundle(false) + reload，那一刻 dispose 触发、清单里也没有本插件——
      // 当场删会把 python 环境 + GPU 加速包（1.5GB）+ 引擎 venv 一起删掉，用户更新完必须回设置页重下。
      // 规则③：判定为卸载后不当场删，交给 watchUninstall 延时复核（慢网/断网/回滚都不误删）。
      try {
        const editor = ctx.get('configEditor')
        if (!editor || typeof editor.entries !== 'function') return
        const list = editor.entries()
        if (!Array.isArray(list) || list.length === 0) return // 读不到/时序空表：不确定，别删
        if (listedIn(list)) return
        watchUninstall(ctx, config)
      } catch {}
    },
    'dsh-yache-pet: tts child + uninstall cleanup',
  )

  // —— 下载中心 job 管理器（同一时刻只跑一个；client 轮询 /tts-setup/job 拿进度，可取消续传）——
  let setupJob = null // { kind, label, phase, pct, done, total, speed, error, doneAt, log[] }
  let setupCancel = { current: false }
  const setupLog = (msg) => {
    if (!setupJob) return
    setupJob.log.push(String(msg).slice(0, 300))
    if (setupJob.log.length > 40) setupJob.log.shift()
  }
  function setupStart(kind, label, fn) {
    if (setupJob && !setupJob.doneAt) return false
    setupCancel = { current: false }
    const job = (setupJob = { kind, label, phase: 'running', pct: 0, done: 0, total: 0, speed: 0, error: '', doneAt: 0, log: [] })
    const cancel = setupCancel
    const t0 = Date.now()
    const prog = (done, total) => {
      job.done = done
      if (total) job.total = total
      const secs = (Date.now() - t0) / 1000
      job.speed = secs > 1 ? Math.round(done / secs) : 0
      job.pct = job.total ? Math.min(99, Math.round((done / job.total) * 100)) : 0
    }
    Promise.resolve()
      .then(() => fn(prog, cancel))
      .then(() => {
        job.pct = 100
        job.doneAt = Date.now()
      })
      .catch((err) => {
        const m = String(err?.message || err)
        // 取消不是错误：打个 cancelled 标记，让前端说「已取消」而不是「完成」。
        if (m === '__cancelled__') {
          job.cancelled = true
          setupLog(th('tts.setup.log.cancelled'))
        } else {
          job.error = m.slice(0, 300)
          setupLog(th('tts.setup.log.error', { error: m.slice(0, 200) }))
        }
        job.doneAt = Date.now()
      })
    return true
  }
  // 装 python 环境：embeddable zip（python.org）→ tar 解压（Win10+ 自带 bsdtar 认 zip）→ 开 import site → get-pip → pip 装三件。
  async function setupPython(prog, cancel) {
    const p = ttsPaths(config)
    mkdirSync(p.home, { recursive: true })
    const pyDir = join(p.home, 'python')
    if (!existsSync(join(pyDir, 'python.exe'))) {
      const zip = join(p.home, 'py-embed.zip')
      setupLog(th('tts.setup.log.py-embed'))
      await downloadFirst(PY_EMBED_URLS, zip, PY_EMBED_BYTES, prog, cancel, 15 * 60 * 1000, setupLog)
      setupLog(th('tts.setup.log.unzip'))
      mkdirSync(pyDir, { recursive: true }) // tar -C 不会自建目标目录，先建好否则 chdir 失败退出码 1
      await runTool('tar', ['-xf', zip, '-C', pyDir], p.home, 120000)
      try {
        unlinkSync(zip)
      } catch {}
    }
    const pth = join(pyDir, 'python312._pth') // embeddable 默认注释了 import site，pip 装不进去，必须打开
    if (existsSync(pth)) {
      const txt = readFileSync(pth, 'utf8')
      if (/#\s*import site/.test(txt)) writeFileSync(pth, txt.replace(/#\s*import site/, 'import site'), 'utf8')
    }
    const py = join(pyDir, 'python.exe')
    if (!existsSync(join(pyDir, 'Scripts', 'pip.exe'))) {
      const gp = join(p.home, 'get-pip.py')
      setupLog(th('tts.setup.log.get-pip'))
      await downloadFirst(GET_PIP_URLS, gp, GET_PIP_BYTES, prog, cancel, 120000, setupLog)
      setupLog(th('tts.setup.log.pip-install'))
      await runTool(py, [gp, '--no-warn-script-location'], pyDir, 300000)
      try {
        unlinkSync(gp)
      } catch {}
    }
    setupLog(th('tts.setup.log.pip-packages', { pkgs: PIP_PACKAGES.join(' ') }))
    try {
      await runTool(py, ['-m', 'pip', 'install', '--no-warn-script-location', '-i', PIP_INDEX, ...PIP_PACKAGES], pyDir, 15 * 60 * 1000)
    } catch (e) {
      setupLog(th('tts.setup.log.pip-fallback', { error: e?.message || e }))
      await runTool(py, ['-m', 'pip', 'install', '--no-warn-script-location', ...PIP_PACKAGES], pyDir, 15 * 60 * 1000)
    }
    setupLog(th('tts.setup.log.verify-import'))
    await runTool(py, ['-c', 'import numpy, soundfile'], pyDir, 120000)
    setupLog(th('tts.setup.log.python-ready', { dir: pyDir }))
  }
  // 下模型：HF 官网优先、镜像备胎；.part 续传；总进度按目录表 mb 估。
  async function setupModel(combo, quant, prog, cancel, baseDir) {
    const p = ttsPaths(config)
    const files = comboFiles(combo, quant)
    if (!files) throw new Error(th('settings.tts.job-bad-combo', { combo: combo + ' ' + quant }))
    const mdir = join(baseDir || p.base, 'models')
    mkdirSync(mdir, { recursive: true })
    const cat = MODEL_CATALOG.find((m) => m.combo === combo && m.quant === String(quant).toLowerCase())
    const totalBytes = (cat ? cat.mb : 2400) * 1024 * 1024
    let acc = 0
    for (const f of files) {
      const dest = join(mdir, f)
      if (existsSync(dest)) {
        acc += statSync(dest).size
        continue
      }
      let lastErr = null
      for (const ep of HF_ENDPOINTS) {
        try {
          setupLog(th('tts.setup.log.model-download', { file: f, endpoint: ep.replace(/^https?:\/\//, '') }))
          acc += await httpDownload(ep + '/' + HF_REPO + '/resolve/main/' + f, dest, (d) => prog(acc + d, totalBytes), cancel, 0)
          lastErr = null
          break
        } catch (err) {
          const m = String(err?.message || err)
          if (m === '__cancelled__') throw err
          lastErr = err
          setupLog(ep + ' 失败：' + m.slice(0, 120) + ' → 换备胎源')
        }
      }
      if (lastErr) throw lastErr
    }
    const missing = files.filter((f) => !existsSync(join(mdir, f)))
    if (missing.length) throw new Error(th('tts.setup.log.model-missing', { files: missing.join(' , ') }))
    prog(totalBytes, totalBytes)
    setupLog(th('tts.setup.log.model-ready', { dir: mdir }))
  }
  // GPU 加速包：GitHub release 资产，SHA256 源码钉死校验，解压自动找 dll 落点。
  async function setupGpu(prog, cancel) {
    const p = ttsPaths(config)
    mkdirSync(p.home, { recursive: true })
    const zip = join(p.home, GPU_ASSET)
    setupLog(th('tts.setup.log.gpu-download', { mb: Math.round(GPU_BYTES / 1048576) }))
    const ghDirect = 'https://github.com/' + GPU_REPO + '/releases/download/' + GPU_TAG + '/' + GPU_ASSET
    await downloadFirst(GH_PROXIES.map((x) => x + ghDirect).concat([ghDirect]), zip, GPU_BYTES, prog, cancel, 0, setupLog)
    setupLog(th('tts.setup.log.gpu-sha'))
    const sum = await sha256File(zip)
    if (sum !== GPU_SHA256) {
      try {
        unlinkSync(zip)
      } catch {}
      throw new Error(th('tts.setup.log.gpu-sha-bad', { sum: sum.slice(0, 16) + '…' }))
    }
    setupLog(th('tts.setup.log.unzip'))
    const tmp = join(p.home, 'yache-cuda-tmp')
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    await runTool('tar', ['-xf', zip, '-C', tmp], p.home, 10 * 60 * 1000)
    let srcDir = tmp
    if (!existsSync(join(srcDir, 'qwen.dll'))) {
      const subs = readdirSync(tmp, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(tmp, d.name))
      srcDir = subs.find((s) => existsSync(join(s, 'qwen.dll'))) || tmp
    }
    mkdirSync(p.cudaDir, { recursive: true })
    for (const f of readdirSync(srcDir)) {
      try {
        rmSync(join(p.cudaDir, f), { recursive: true, force: true })
        copyFileSync(join(srcDir, f), join(p.cudaDir, f))
      } catch {}
    }
    rmSync(tmp, { recursive: true, force: true })
    try {
      unlinkSync(zip)
    } catch {}
    if (!['qwen.dll', 'ggml-cuda.dll', 'cublas64_12.dll'].every((f) => existsSync(join(p.cudaDir, f)))) {
      throw new Error(th('tts.setup.log.gpu-incomplete', { dir: p.cudaDir }))
    }
    setupLog(th('tts.setup.log.gpu-ready', { dir: p.cudaDir }))
  }
  // 导入 Hermes：音色库 + 参考音频 + 引擎目录指针搬进插件数据目录（复制不挪用，Hermes 坏了不心疼）。
  async function setupImport(prog, cancel) {
    const p = ttsPaths(config)
    const hh = hermesHome()
    if (!hh) throw new Error(th('tts.setup.log.hermes-missing'))
    const hReg = readJsonSafe(join(hh, 'voices', 'registry.json'))
    const names = Object.keys(hReg?.voices || {})
    if (!names.length) throw new Error(th('tts.setup.log.hermes-empty'))
    const hData = readJsonSafe(join(hh, 'yache-voice.json')) || {}
    mkdirSync(join(p.home, 'voices'), { recursive: true })
    const reg = { default: hReg.default && hReg.voices[hReg.default] ? hReg.default : names[0], voices: {} }
    let i = 0
    for (const name of names) {
      const rec = { ...hReg.voices[name] }
      const srcWav = String(rec.ref_audio || '')
      if (srcWav && existsSync(srcWav)) {
        const dst = join(p.home, 'voices', name + '.wav')
        copyFileSync(srcWav, dst)
        rec.ref_audio = dst
      }
      reg.voices[name] = rec
      prog(++i, names.length + 1)
    }
    writeJsonSafe(p.registry, reg)
    const data = readJsonSafe(p.dataFile) || {}
    if (hData.tts_base_dir && existsSync(join(hData.tts_base_dir, 'models'))) data.tts_base_dir = hData.tts_base_dir
    data.clones = data.clones || {}
    for (const name of names) {
      const r = reg.voices[name]
      data.clones[name] = { ref_audio: r.ref_audio, ref_text: r.ref_text || '', description: r.description || '', saved_at: r.created_at || '' }
    }
    writeJsonSafe(p.dataFile, data)
    prog(names.length + 1, names.length + 1)
    setupLog(th('tts.setup.log.import-voices', { n: names.length, dir: data.tts_base_dir || '(没找到现成模型，去下模型)' }))
  }
  function setupEngines() {
    const p = ttsPaths(config)
    const hh = hermesHome()
    const hData = hh ? readJsonSafe(join(hh, 'yache-voice.json')) : null
    const hBase = hData?.tts_base_dir && existsSync(join(hData.tts_base_dir, 'models')) ? hData.tts_base_dir : ''
    const scan = (mdir) => {
      try {
        return readdirSync(mdir).filter((f) => f.endsWith('.gguf')).length
      } catch {
        return 0
      }
    }
    const hReg = hh ? readJsonSafe(join(hh, 'voices', 'registry.json')) : null
    return {
      embed: existsSync(join(p.home, 'python', 'python.exe')),
      pipOk: pipDepsOk(p.sitePkgs),
      cudaPack: ['qwen.dll', 'ggml-cuda.dll', 'cublas64_12.dll'].every((f) => existsSync(join(p.cudaDir, f))),
      cudaDir: p.cudaDir, // 手动下载的用户要知道往哪个文件夹拷
      localModels: scan(join(p.base, 'models')),
      hermes: hh ? { found: true, base: hBase, models: scan(join(hBase, 'models')), voices: Object.keys(hReg?.voices || {}) } : { found: false },
      catalog: MODEL_CATALOG,
    }
  }

  // ===== 独立小窗的起停=====
  // 一个进程就够：deskChild 非空即已起来；重复 start 直接回「已经在」。宿主 reload/dispose 时回收，
  // 小窗自己也盯着 DSH_PID（父进程没了自退），两边都不会留僵尸。
  let deskChild = null
  let deskErr = ''
  const deskOrigin = () => {
    try {
      const o = ctx.webServer?.getOrigin?.()
      if (typeof o === 'string' && o) return o.replace(/\/+$/, '')
    } catch {
      /* 端口还没就绪，下面按空串处理 */
    }
    const p = Number(ctx.webServer?.port) || 0
    return p > 0 ? `http://127.0.0.1:${p}` : ''
  }
  // 0.3.0 适配：connection.authenticatedUrl 已移除；带 ?token= 的认证入口地址改由
  // host-authentication-token 经 webserver/entry-url 事件发布（remote-connection 的 loginUrl 同路）。
  // 依次试各已知 emit/get 路径，都拿不到返回 ''（小窗主进程回退 loadFile，不崩）。
  function deskAuthUrl(ctx, base) {
    // ① 0.2.x 旧路（留着兜底，0.3.0 恒空）
    try { const f = ctx.connection && ctx.connection.authenticatedUrl; if (typeof f === 'function') { const u = f.call(ctx.connection, base); if (u) return String(u) } } catch { /* 落空继续 */ }
    // ② 0.3.0：emit webserver/entry-url，收集带 ?token= 的入口
    let root = null
    try { root = new URL(base) } catch { /* ignore */ }
    const pick = (entries) => {
      for (const e of (entries || [])) {
        try { const u = new URL(e.url); if (u.searchParams.get('token') && (!root || (u.origin === root.origin && u.pathname === root.pathname))) return String(e.url) } catch { /* ignore */ }
      }
      return ''
    }
    const emitters = []
    try { if (typeof ctx.emit === 'function') emitters.push((en) => ctx.emit('webserver/entry-url', base, en)) } catch { /* ignore */ }
    try { const ws = ctx.webServer || (ctx.get && ctx.get('webServer')); if (ws && typeof ws.emit === 'function') emitters.push((en) => ws.emit('webserver/entry-url', base, en)) } catch { /* ignore */ }
    for (const em of emitters) { try { const en = []; em(en); const u = pick(en); if (u) return u } catch { /* ignore */ } }
    // ③ remote-connection 服务 loginUrl()（owner-only，可能抛，接住）
    try { const rc = (ctx.get && ctx.get('remote-connection')) || ctx.remoteConnection; if (rc && typeof rc.loginUrl === 'function') { const u = rc.loginUrl(); if (u) return String(u) } } catch { /* ignore */ }
    return ''
  }
  function deskStart() {
    if (deskChild && !deskChild.killed && deskChild.exitCode === null) return { ok: true, already: true, pid: deskChild.pid }
    const exe = findElectron()
    if (!exe) {
      // 自足化：没装 Electron 就后台自动下载（首次约138MB），下完自动重开小窗——
      // 不让只装了本插件的用户卡在「找不到 Electron 运行时」。下载进度落 DESKTOP_LOG，electronState 供前端轮询。
      if (electronState.phase !== 'downloading') {
        const elog = (m) => { try { if (DEBUG_LOG) appendFileSync(DESKTOP_LOG, `${new Date().toISOString()} [electron] ${m}\n`) } catch {} }
        ensureElectron(elog).then((got) => { if (got) { try { deskStart() } catch {} } })
      }
      return { ok: false, downloading: electronState.phase === 'downloading', error: electronState.phase === 'error' ? th('desktop.electron-download-failed', { error: electronState.error }) : th('desktop.electron-downloading') }
    }
    if (!existsSync(DESKTOP_MAIN)) return { ok: false, error: th('desktop.main-missing', { file: DESKTOP_MAIN }) }
    const base = deskOrigin()
    if (!base) return { ok: false, error: th('desktop.port-not-ready') }
    const env = { ...process.env }
    // 必须删干净：留着 ELECTRON_RUN_AS_NODE，Electron 会变纯 Node，内置 electron 模块都不注册（dsh-pet 同款坑）。
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_NO_ATTACH_CONSOLE
    env.DSH_YACHE_BASE = base + PREFIX
    // 小窗换 cookie 用：本进程 launch token 拼出的认证地址（0.3.0 走 entry-url 事件，见 deskAuthUrl）；
    // 小窗主进程拿它预热 cookie 后才能进准入 fence（换不到就回退 loadFile 老路）
    try { env.DSH_YACHE_AUTH_URL = deskAuthUrl(ctx, base) } catch { env.DSH_YACHE_AUTH_URL = '' }
    try { ctx.logger?.info?.('[yache-pet] deskStart AUTH_URL ' + (env.DSH_YACHE_AUTH_URL ? 'ok(len=' + env.DSH_YACHE_AUTH_URL.length + ')' : 'EMPTY→loadFile 回退')) } catch {}
    env.DSH_YACHE_SCALE = String(Number(cfgNow(config.petScale, 0.4)) || 0.4)
    env.DSH_YACHE_POS = DESKTOP_POS
    // 初始位置四角 + 置顶：小窗主进程自己不开口问设置，只在 spawn 时吃这两个初值
    env.DSH_YACHE_ANCHOR = String(cfgNow(config.windowPosition, 'bottom-right') || 'bottom-right')
    env.DSH_YACHE_ONTOP = cfgNow(config.alwaysOnTop, true) === false ? '0' : '1'
    // 气泡宽高也带初值：不带的话小窗先按 280x240 开窗、渲染端报到真尺寸再缩一次窗，
    // 按脚底锚定那就会把顶边往下推一截，落点跟着漂。开窗就用设置里的真尺寸，一步到位。
    env.DSH_YACHE_BUB = Math.min(520, Math.max(160, Math.round(cfgNow(config.bubbleWidth, 280)))) + 'x' + Math.min(600, Math.max(100, Math.round(cfgNow(config.bubbleHeight, 240))))
    env.DSH_YACHE_HOST_PID = String(process.pid)
    if (DEBUG_LOG) env.DSH_YACHE_LOG = DESKTOP_LOG // 小窗主进程自己的日志也跟总闸走
    try {
      // spawn 结果先进局部变量：旧进程的 exit 事件可能迟到（切换开关时先 kill 旧的再立刻 spawn 新的），
      // 回调里不认「退出的是不是当前这个」就会把刚起来的 deskChild 抹成 null，
      // 于是 /desktop 报 running=false、点「收窗」kill 不到活窗、还会重复 spawn 双开。
      const child = spawn(exe, [DESKTOP_MAIN], { env, stdio: ['ignore', 'ignore', 'ignore'], detached: false, windowsHide: true })
      deskChild = child
      deskErr = ''
      child.on('exit', (code, signal) => {
        deskErr = th('desktop.exited', { code, signal: signal || '-' })
        if (deskChild === child) deskChild = null
        try {
          if (DEBUG_LOG) appendFileSync(DESKTOP_LOG, `${new Date().toISOString()} ${deskErr}\n`)
        } catch {
          /* 日志写不动不影响桌宠 */
        }
      })
      child.on('error', (e) => {
        deskErr = th('desktop.spawn-failed', { error: e?.message || e })
        if (deskChild === child) deskChild = null
      })
      return { ok: true, pid: child.pid, base: base + PREFIX, exe }
    } catch (e) {
      deskChild = null
      deskErr = e?.message || String(e)
      return { ok: false, error: deskErr }
    }
  }
  function deskStop() {
    const child = deskChild
    if (!child) return { ok: true, none: true }
    if (deskChild === child) deskChild = null
    try {
      child.kill()
    } catch {
      /* 已经没了 */
    }
    return { ok: true }
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: PREFIX,
        // 宿主原生鉴权（回应 #1061 fail-closed）：0.3.0 的 WebRoute 自带 auth 策略字段，
        // 不写时宿主缺省即 'required'（app.asar：`auth ?? "required"`）。WebServer 经 connection
        // 的 webserver/authorize 逐请求查 Host/Origin＋登录凭证，未认证/不可信直接 401/403/503，
        // credential 服务不可用返 503——原生 fail-closed。旧手动门禁（ctx.connection.admit/
        // requestRejection）在 0.3.0 下空转：connection 没注入到请求级 ctx，属性访问抛
        // 「cannot get property "connection.authentication" without inject」，永远取不到 admit
        // 只能 fail-open。此处摘除它，把鉴权归一到宿主这一条原生路径（多条兜底链统一成一条）。
        auth: 'required',
        handler: async (req, res) => {
          try {
            const url = new URL(req.url || '/', 'http://localhost')
            const rest = decodeURIComponent(url.pathname.slice(PREFIX.length + 1))
            if (rest === 'manifest') {
              const f = join(ASSETS, 'pet-manifest.json')
              return existsSync(f) ? sendFile(res, f, 'application/json', req) : (res.writeHead(404), res.end())
            }
            if (rest === 'icon') {
              // 关于卡头像：与插件开关列表同款 icon.svg（发布后 DSH 用同一份文件画插件卡）。
              const f = join(HERE, '..', 'icon.svg')
              return existsSync(f) ? sendFile(res, f, 'image/svg+xml', req) : (res.writeHead(404), res.end())
            }
            if (rest === 'page') {
              // 小窗页面改由本路由服务（与 API 同源）：宿主准入 fence 上线后，
              // file:// 页的 fetch 带 Origin: null 会被整片拒掉；从 webServer 服务页面
              // 后页面与 API 同源，换到 cookie 的请求就都能进 fence
              const f = join(HERE, '..', 'runtime', 'desktop', 'pet.html')
              return existsSync(f) ? sendFile(res, f, 'text/html; charset=utf-8', req) : (res.writeHead(404), res.end())
            }
            if (rest === 'pet.js') {
              // 小窗页面改由 http 服务后，pet.html 里 <script src="pet.js"> 的相对引用落到这条路由；
              // 不补它脚本就 404，透明窗一片空（窗在、人不出来）
              const f = join(HERE, '..', 'runtime', 'desktop', 'pet.js')
              return existsSync(f) ? sendFile(res, f, 'text/javascript; charset=utf-8', req) : (res.writeHead(404), res.end())
            }
            if (rest === 'state') {
              const since = Number(url.searchParams.get('since') || 0)
              // 客户端每 1.2 秒来一轮，顺手把「那边麦克风正开着录」捎上来（&mic=1）：
              // 录音转写模式（含唤醒后开麦的连续对话）期间她不主动搭话，免得跟用户抢话。
              if (url.searchParams.get('mic') === '1') micActiveAt = Date.now()
              // 同理顺手记「她正在念读」的时刻：念读期间不派桌宠台词，
              // 免得两条语音轨叠在一起听不清。念读多长只有客户端知道，服务端只记最近报上来的时刻。
              if (url.searchParams.get('speaking') === '1') speakingAt = Date.now()
              // 独立小窗在念读时，把她嘴里量出的振幅原样转给网页侧（正文回复的声纹
              // 要跟主动搭话出现在同一个地方）。1.2 秒收不到心跳就当她已经念完。
              const ampFresh = Date.now() - remoteAmpAt < 1200
              return sendJson(res, {
                cursor: seq,
                events: events.filter((e) => e.seq > since),
                activity: currentActivity,
                status: currentStatus,
                remoteAmp: ampFresh ? remoteAmp : 0,
                remoteSpeaking: ampFresh,
              })
            }
            if (rest === 'speak-amp' && req.method === 'GET') {
              // 网页侧输入框那条波 200ms 来取一次（比塞进 /state 勤，波才跟得上她的嘴）。
              const fresh = Date.now() - remoteAmpAt < 1200
              return sendJson(res, { amp: fresh ? remoteAmp : 0, live: fresh })
            }
            if (rest === 'speak-amp' && req.method === 'POST') {
              // 独立小窗念读时每 100ms 报一瞬振幅（来历见上面 remoteAmp 那段注释）。只认数字，别的一律当 0。
              try {
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
                const amp = Number(body.amp)
                remoteAmp = Number.isFinite(amp) && amp > 0 ? Math.min(1, amp) : 0
                remoteAmpAt = Date.now()
              } catch {}
              res.writeHead(204)
              return res.end()
            }
            // i18n：八语字典分发。?lang= 走白名单校验，缺省/非法回落 uiLang。
            if (rest === 'i18n') {
              const q = url.searchParams.get('lang') || ''
              const lang = I18N_LANGS.includes(q) ? q : uiLang
              const f = join(I18N_DIR, lang + '.json')
              return existsSync(f) ? sendFile(res, f, 'application/json; charset=utf-8', req) : (res.writeHead(404), res.end())
            }
            // locale：client/小窗推当前界面语言 → 内存 + 落盘（小窗冷启动用）。只认白名单值。
            if (rest === 'locale' && req.method === 'POST') {
              try {
                const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
                const lang = String(body.lang || '').trim()
                if (I18N_LANGS.includes(lang)) {
                  uiLang = lang
                  mkdirSync(join(DSH_HOME, 'yache-pet'), { recursive: true })
                  writeFileSync(LOCALE_FILE, lang, 'utf8')
                }
              } catch {}
              res.writeHead(204)
              return res.end()
            }
            if (rest === 'config') {
              // client 每几秒轮询这里：顺手把静默段回调的内存态跟当前开关对齐（幂等，覆盖配置漂移）
              silentOn = cfgNow(config?.silentMode, false) === true
              // client 读不到的那半：把设置页里 client 需要的子集透出去（host 改动需重启 DSH 生效）。
              return sendJson(res, {
                // 界面语言：POST /locale 推来的最后值，client/小窗冷启动读它。
                lang: uiLang,
                petScale: config?.petScale ?? 0.4,
                windowPosition: config?.windowPosition || 'bottom-right',
                micEnabled: config?.micEnabled !== false,
                vadMaxSec: config?.vadMaxSec ?? 60,
                vadSilenceSec: config?.vadSilenceSec ?? 3,
                vadNovoiceSec: config?.vadNovoiceSec ?? 8,
                waveStyle: cfgNow(config?.waveStyle, 'official'),
                wakeMode: cfgNow(config?.wakeMode, 'once'),
                stopWords: cfgNow(config?.stopWords, ''),
                chatIdleSec: cfgNow(config?.chatIdleSec, 30),
                wakeVadLevel: cfgNow(config?.wakeVadLevel, 0.004),
                wakeWordEnabled: config?.wakeWordEnabled !== false,
                wakeWord: String(config?.wakeWord || '').trim(),
                wakeWordVariants: config?.wakeWordVariants || '',
                speakReplies: config?.speakReplies !== false,
                speakProactive: config?.speakProactive !== false,
                bubbleEnabled: config?.bubbleEnabled !== false,
                bubbleTyping: config?.bubbleTyping !== false,
                // 念读声纹开关：client 里 Mic 组件要拿这个真值决定念读时喂不喂她那一路振幅。
                speakWave: cfgNow(config?.speakWave, true) !== false,
                ttsEnabled: config?.ttsEnabled !== false,
                silentMode: config?.silentMode === true,
                ttsCloneEnabled: config?.ttsCloneEnabled !== false,
                // 回复念读语言（m03543）：网页设置页下拉与桌宠菜单 ✓ 都读这个真值回显。
                ttsReplyLang: cfgNow(config?.ttsReplyLang, 'auto'),
                // 合成卡面板要拿这些真值回显（ 实测：白名单漏了 ttsQuant/ttsDevice，
                // 面板重开时量化下拉跳回「智能」，可引擎其实一直在跑 Q8_0 —— 显示骗人）。
                ttsQuant: cfgNow(config?.ttsQuant, 'auto'),
                ttsDevice: cfgNow(config?.ttsDevice, 'auto'),
                ttsTemperature: cfgNow(config?.ttsTemperature, 0.3),
                ttsResidentSec: cfgNow(config?.ttsResidentSec, 300),
                ttsSpeed: cfgNow(config?.ttsSpeed, 1),
                // 正文晚点亮秒数：client 那边认领助手消息显示要用它当延时，
                // 0 = 完全不接管。标了 volatile，拖滑块即时生效免重启。
                replyRevealDelaySec: cfgNow(config?.replyRevealDelaySec, 0),
                // 含子代理会话：client 的 reveal match 要用它决定交流框那边认不认领子代理消息（桌宠气泡那条路不受影响）。
                includeSubagents: cfgNow(config?.includeSubagents, false) === true,
                bubbleFontFamily: config?.bubbleFontFamily || '',
                bubbleFontSize: config?.bubbleFontSize ?? 14,
                bubbleFontWeight: config?.bubbleFontWeight || '500',
                bubbleFontColor: config?.bubbleFontColor || '#222222',
      bubbleBgColor: config?.bubbleBgColor || '#ffffff',
      bubbleBgOpacity: config?.bubbleBgOpacity ?? 94,
                bubbleWidth: config?.bubbleWidth ?? 280,
                bubbleHeight: config?.bubbleHeight ?? 240,
                // 待机动作：client 里的调度器要用这三个真值——总开关、频率档、要不要把想法念出来。
                behaviorEngineEnabled: config?.behaviorEngineEnabled !== false,
                activityLevel: cfgNow(config?.activityLevel, 'normal'),
                idleSpeakLines: cfgNow(config?.idleSpeakLines, true) !== false,
                quietHours: cfgNow(config?.quietHours, ''),
                // 右键菜单四模块（网页 client.js 与独立小窗 pet.js 都要）拿这几个真值打 ✓。
                activityStyle: cfgNow(config?.activityStyle, 'persona'),
                // 称呼：唤醒词应答语/小窗问候按设置里填的名字叫（client.js:2939、pet.js:1086 读这键），
                // 白名单与 /settings 都有、唯独 /config 漏透——空串时前端各自兜底成「主人」。
                personaUserName: String(config?.personaUserName || '').trim(),
                // 默认 false 对齐 settings.js 的 schema 缺省（原来代码给 true，菜单 ✓ 和设置页开关会对不上）。
                llmLinesEnabled: cfgNow(config?.llmLinesEnabled, false) !== false,
                weatherEnabled: cfgNow(config?.weatherEnabled, true) !== false,
                balanceEnabled: cfgNow(config?.balanceEnabled, false) === true,
                // 本机到底配没配 DeepSeek 钥匙（环境变量/凭据文件两路，见 deepseekApiKey）。
                // 菜单/设置页的余额项拿它决定灰不灰：从没配过钥匙，余额功能整排灰掉不能点（m00720）。
                // 每次现算——配好钥匙后 5 秒巡检自动解禁，不用重启。
                hasDeepseekKey: deepseekApiKey() !== '',
                // 小窗「⚙️ 设置…」开门信号时间戳（POST /settings-open 写的）：网页侧巡检见新就弹设置窗。
                settingsAt: settingsOpenAt,
                // 鼠标互动：client 那边要点落点分区反馈，得拿到勾了哪几项。
                interactionFlags: cfgNow(config?.interactionFlags, 'drag,release,throw,bounce,head,body,tail,double'),
                // 独立窗口模式：开着时网页里那只不再画形象，只留语音和事件循环在这边跑。
                desktopWindowEnabled: config?.desktopWindowEnabled === true,
                // 桌面外观三模块：client 的 DeskStyle/DeskCard 用这些真值渲染对话界面。
                deskWallpaperEnabled: config?.deskWallpaperEnabled === true,
                deskWallpaperImage: String(config?.deskWallpaperImage || ''),
                deskWallpaperFit: String(config?.deskWallpaperFit || 'cover'),
                deskWallpaperBlur: cfgNow(config?.deskWallpaperBlur, 0),
                deskWallpaperScrim: cfgNow(config?.deskWallpaperScrim, 20),
                deskGlassEnabled: config?.deskGlassEnabled === true,
                deskGlassBlur: cfgNow(config?.deskGlassBlur, 14),
                deskGlassOpacity: cfgNow(config?.deskGlassOpacity, 55),
                deskGlassTint: String(config?.deskGlassTint || '#0a0d16'),
                // 消息 3D 磨砂四处独立参数
                deskBubbleEnabled: config?.deskBubbleEnabled === true,
                deskBubbleBlur: cfgNow(config?.deskBubbleBlur, 16),
                deskBubbleDepth: cfgNow(config?.deskBubbleDepth, 14),
                deskBubbleBorder: cfgNow(config?.deskBubbleBorder, 1),
                deskBubbleComposerOpacity: cfgNow(config?.deskBubbleComposerOpacity, 18),
                deskBubbleComposerTint: String(config?.deskBubbleComposerTint || '#ffffff'),
                deskBubbleMeOpacity: cfgNow(config?.deskBubbleMeOpacity, 25),
                deskBubbleMeTint: String(config?.deskBubbleMeTint || '#ffffff'),
                deskBubbleAiOpacity: cfgNow(config?.deskBubbleAiOpacity, 12),
                deskBubbleAiTint: String(config?.deskBubbleAiTint || '#ffffff'),
                // 侧栏模糊独立（主人 m01205 定案）：没设置过就跟共用的磨砂强度一致，老用户外观不变
                deskBubbleSideBlur: cfgNow(config?.deskBubbleSideBlur, cfgNow(config?.deskBubbleBlur, 16)),
                deskBubbleSideOpacity: cfgNow(config?.deskBubbleSideOpacity, 30),
                deskBubbleSideTint: String(config?.deskBubbleSideTint || '#ffffff'),
                deskBubbleNewOpacity: cfgNow(config?.deskBubbleNewOpacity, 30),
                deskBubbleNewTint: String(config?.deskBubbleNewTint || '#ffffff'),
                deskAvatarEnabled: config?.deskAvatarEnabled === true,
                deskAvatarMe: String(config?.deskAvatarMe || ''),
                deskAvatarAssistant: String(config?.deskAvatarAssistant || ''),
                deskAvatarSize: cfgNow(config?.deskAvatarSize, 36),
                deskAvatarRadius: cfgNow(config?.deskAvatarRadius, 18),
                deskAvatarFit: String(config?.deskAvatarFit || 'cover'),
              })
            }
            if (rest === 'persona') {
              // 设置页「人设」区用：当前来源 + 正文 + 系统人设文件状态，给状态行和「导入系统人设」按钮用。
              // 只走本机 webServer（127.0.0.1），不出公网；人设正文是本机内容。
              const p = resolvePersona(config)
              const sys = readSystemPersona()
              return sendJson(res, {
                mode: p.mode,
                source: p.source,
                text: p.text,
                chars: p.text.length,
                userName: (config && config.personaUserName) || th('common.fallback-username'),
                replyMode: String((config && config.replyPersonaMode) || 'speak'),
                system: {
                  file: SYSTEM_PERSONA_FILE,
                  exists: !!sys,
                  chars: sys.length,
                  maxChars: PERSONA_MAX_CHARS,
                  text: sys,
                  hasBackup: existsSync(PERSONA_BACKUP_FILE),
                },
              })
            }
            if (rest === 'persona/save' && req.method === 'POST') {
              // 保存桌宠人设＝覆盖写回 DSH 系统人设 AGENT.md（单一真源）。先备份旧内容再原子写。
              const raw = await readBody(req)
              let text = ''
              try {
                text = String(JSON.parse(raw.toString('utf8') || '{}').text || '')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const trimmed = text.trim()
              // 备份：旧 AGENT.md 存在【且非空】才备份。
              // 只判断存在会出大事：用户清空保存一次之后再点一次保存，第二次的「旧内容」已经是空的，
              // 会把唯一那份好人设备份覆盖成空文件，「恢复系统人设」就永远回不去了。
              // 非空才覆盖 = 备份里永远存着最后一次真正有人设的版本。
              let backedUp = false
              try {
                if (existsSync(SYSTEM_PERSONA_FILE) && readSystemPersona()) {
                  copyFileSync(SYSTEM_PERSONA_FILE, PERSONA_BACKUP_FILE)
                  backedUp = true
                }
              } catch {
                /* 备份失败不阻断保存，只是恢复会没料 */
              }
              try {
                writeSystemPersona(trimmed)
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'write: ' + (err?.message || String(err)) }))
              }
              return sendJson(res, { ok: true, chars: trimmed.length, backedUp })
            }
            if (rest === 'persona/restore' && req.method === 'POST') {
              // 恢复系统人设＝把上次保存前的备份写回 AGENT.md。没备份就 409。
              if (!existsSync(PERSONA_BACKUP_FILE)) {
                res.writeHead(409, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'no backup' }))
              }
              try {
                writeSystemPersona(readFileSync(PERSONA_BACKUP_FILE, 'utf8'))
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'restore: ' + (err?.message || String(err)) }))
              }
              return sendJson(res, { ok: true })
            }
            if (rest === 'image' && req.method === 'POST') {
              // 上传自定图：body = 原始图字节，?slot=wallpaper|avatar-me|avatar-assistant。
              // 落到 <DSH_HOME>/yache-pet/images/，只把文件名回给前端存进配置（图不进 cordis、更不进插件包）。
              const slot = new URL(req.url, 'http://localhost').searchParams.get('slot') || ''
              const raw = await readBody(req)
              const name = saveUserImage(slot, raw)
              if (!name) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.image.bad-format') }))
              }
              return sendJson(res, { ok: true, file: name, bytes: raw.length })
            }
            if (rest.startsWith('image/')) {
              // 读图：<slot>.<ext>，文件在宿主数据目录。带 ETag（sendFile 自带），改图立刻换 hash 不缓存旧图。
              const rel = rest.slice('image/'.length)
              if (!/^[a-z0-9-]+\.(png|jpg|gif|webp)$/.test(rel)) {
                res.writeHead(400)
                return res.end()
              }
              const file = join(IMG_DIR, rel)
              if (!existsSync(file)) {
                res.writeHead(404)
                return res.end()
              }
              return sendFile(res, file, IMG_EXT_MIME[rel.split('.').pop()] || 'application/octet-stream', req)
            }
            if (rest === 'balance') {
              // 右键菜单「💰 查一次余额」（m00683）：主人手动点一下，绕开 10 分钟缓存现拉一次，
              // 结果当一条 proactive 台词 push 进事件流——网页侧与小窗都已轮询 /state 吃这条通道，
              // 气泡 + 念读自动跟上，两边渲染零新增。失败也 push（人要看到为什么没报数）。
              // 设置页的「立即查」带 quiet=1：就地刷新面板数字即可，别弹气泡念读打扰（m00826 定案）。
              balanceCache = { at: 0, text: '' }
              const t = await balanceFacts()
              const text = t || th('settings.balance.no-facts')
              if (url.searchParams.get('quiet') !== '1') push({ type: 'proactive', text })
              return sendJson(res, { ok: !!t, text })
            }
            if (rest === 'settings') {
              // 设置面板专用读写。GET 回全量 config；PUT 白名单过滤后走 configEditor 落盘。
              if (req.method === 'GET') {
                // 面板打开时再试一次迁移：apply 那一刻 configEditor 可能还没就绪，这里必定就绪。
                try {
                  migrateImages()
                } catch {}
                // volatile 字段（settings.js .volatile()）经 spread 会变成引用对象，逐个归一成裸值再给设置页。
                return sendJson(res, {
                  ...(config || {}),
                  waveStyle: cfgNow(config?.waveStyle, 'official'),
                  wakeMode: cfgNow(config?.wakeMode, 'once'),
                  stopWords: cfgNow(config?.stopWords, ''),
                  chatIdleSec: cfgNow(config?.chatIdleSec, 30),
                  wakeVadLevel: cfgNow(config?.wakeVadLevel, 0.004),
                  // 设置页余额两项的灰显判据（m00720）：本机从没配过钥匙 → 面板里灰掉。
                  hasDeepseekKey: deepseekApiKey() !== '',
                  // 设置页「DeepSeek 余额」行（m00822）：开面板先亮缓存的最近数字，点「立即查」再走 /balance?quiet=1。
                  balanceText: balanceCache.text || '',
                  _version: PKG.version,
                })
              }
              if (req.method === 'PUT') {
                const raw = await readBody(req)
                let patch
                try {
                  patch = JSON.parse(raw.toString('utf8') || '{}')
                } catch {
                  res.writeHead(400, { 'content-type': 'application/json' })
                  return res.end(JSON.stringify({ error: 'bad json' }))
                }
                const clean = {}
                for (const k of SETTINGS_KEYS) if (k in patch) clean[k] = patch[k]
                // 静默执行开关：翻内存态，官方 systemPrompt 段下轮装配即生效（同步快，直接做；其余字段照旧异步落盘）
                if ('silentMode' in clean) silentOn = clean.silentMode === true
                const editor = ctx.get('configEditor')
                const entry = ctx.fiber?.entry
                if (!editor || !entry) {
                  res.writeHead(503, { 'content-type': 'application/json' })
                  return res.end(JSON.stringify({ error: 'config editor unavailable' }))
                }
                // 先响应再落盘：configEditor.edit 会重启插件（apply 重建），await 会把响应掐断。
                sendJson(res, { ok: true, keys: Object.keys(clean) })
                Promise.resolve()
                  .then(() => editor.edit(entry, (cur) => ({ ...cur, ...clean })))
                  .catch(() => {})
                return
              }
              res.writeHead(405)
              return res.end()
            }
            if (rest === 'fonts') {
              if (!FONTS_CACHE) FONTS_CACHE = listFonts()
              return sendJson(res, { fonts: FONTS_CACHE })
            }
            if (rest === 'update-check') {
              // 「关于」页的检查更新：拉 GitHub 上的 version.json 比版本号。
              // 只出公网查公开数据，不带任何本机信息；仓库没发布就回 note。
              const cur = PKG.version
              try {
                const ctrl = new AbortController()
                const timer = setTimeout(() => ctrl.abort(), 6000)
                const r = await fetch(UPDATE_URL, { signal: ctrl.signal, cache: 'no-store' })
                clearTimeout(timer)
                if (!r.ok) throw new Error(String(r.status))
                const j = await r.json()
                const latest = String(j?.version || '')
                const cmp = latest && latest !== cur
                sendJson(res, { current: cur, latest: latest || null, notes: j?.notes || '', url: String(j?.url || ''), hasUpdate: cmp, checkedAt: Date.now() })
              } catch {
                sendJson(res, { current: cur, latest: null, notes: '', hasUpdate: false, note: th('settings.about.upd-note-unpublished'), checkedAt: Date.now() })
              }
              return
            }
            if (rest === 'transcribe') {
              // client 发来 16k 单声道 16bit WAV 字节 → SenseVoice 转写 → 发进最近活跃会话。
              const body = await readBody(req)
              if (!body || body.length < 64) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'empty audio' }))
              }
              let text = ''
              // 服务没挂载（用户没开官方「语音输入」）→ 503 + 引导，别让它掉进下面 catch 报成「stt: undefined」。
              const stt = getStt()
              if (!stt) {
                res.writeHead(503, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: STT_OFF() }))
              }
              try {
                const spec = stt.resolve({ audio: new Uint8Array(body) })
                const t = await stt.transcribe(spec, new AbortController().signal)
                text = (t?.text || '').trim()
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'stt: ' + (err?.message || String(err)) }))
              }
              // 槽位会带 ?session=<当前会话>；没带就退回最近活跃会话，再空就交给 sendFollowup 无参解析当前会话。
              const targetSession = url.searchParams.get('session') || lastActiveSessionId || null
              // ?raw=1 = 只转写不发（连续对话先探测停止词；设置页克隆参考音频自动识别台词也用它）。
              const raw = url.searchParams.get('raw') === '1'
              // 连续对话：?wake=1 = 这段是唤醒交接后开的麦录的。SenseVoice 常把
              // 「助手，帮我开门」整句一字不差转下来，直接发会连称呼一起进会话——这里用唤醒词
              // 匹配剥掉称呼，命中带话只发指令；命中只有词（她应一声）发「她在听」提示。
              const wakeMode = url.searchParams.get('wake') === '1' && !raw
              let wakeHandled = false
              if (wakeMode && text) {
                const wakeWordNow = String(config?.wakeWord || '').trim()
                const wk = wakeWordNow ? matchWake(text, wakeWordNow, config?.wakeWordVariants) : null
                if (wk) {
                  if (wk.command) text = wk.command
                  else text = '（主人只喊了唤醒词没跟话：请只回一句简短应答，表示你在听，别做别的）' + (speakLang() === 'zh' ? '' : ' ' + langRule('general'))
                  wakeHandled = true
                }
              }
              // 发进会话的那份带人设包装（见 wrapVoice）；回给 client 的 text 仍是转写原文。
              const sent = text ? wrapVoice(text, config) : text
              let followError = null
              if (text && !raw) followError = await sendFollowup(targetSession, sent)
              return sendJson(res, { text, session: targetSession, followError, wakeHandled })
            }
            if (rest === 'follow') {
              // 连续对话专用：client 先用 /transcribe?raw=1 只转写探测，
              // 不是停止词才 POST 到这里发送——停止词那句就不会当提问发进会话。body={text, session?}。
              // 与 /transcribe、/wakeword 共用 sendFollowup 这一条发送路；同样带 wrapVoice 人设包装。
              const body = await readBody(req)
              let j = {}
              try {
                j = JSON.parse((body ? body.toString('utf8') : '') || '{}')
              } catch {}
              const text = String(j.text || '').trim()
              if (!text) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'empty text' }))
              }
              const targetSession = url.searchParams.get('session') || j.session || lastActiveSessionId || null
              const followError = await sendFollowup(targetSession, wrapVoice(text, config))
              return sendJson(res, { sent: !followError, session: targetSession, followError })
            }
            if (rest === 'wakeword') {
              // 唤醒耳（方案A）POST 一段 VAD 切好的 16k WAV：转写 → 匹配唤醒词 →
              // 命中且词后带话 = 剥词当指令发进会话；只喊词没带话 = 回 hit 让 client 本地应一声。
              const body = await readBody(req)
              if (!body || body.length < 64) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'empty audio' }))
              }
              //  点头的取证落盘：两侧送来的这段原样留一份，转写回空串时才有东西可验。
              // 固定覆盖同一个文件不堆份（一段最多 120 秒 ≈ 4MB）；写失败绝不影响唤醒主路。
              try {
                if (DEBUG_LOG) writeFileSync('E:/tmp/wake/last.wav', body)
              } catch {}
              let text = ''
              // 唤醒耳同理：没开「语音输入」就直接回引导，client 那边灯会跟着变红。
              const stt = getStt()
              if (!stt) {
                res.writeHead(503, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: STT_OFF() }))
              }
              try {
                const spec = stt.resolve({ audio: new Uint8Array(body) })
                const t = await stt.transcribe(spec, new AbortController().signal)
                text = (t?.text || '').trim()
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'stt: ' + (err?.message || String(err)) }))
              }
              // 唤醒词全权用户手填：留空=不听唤（不再回落人设名字；变体只是别名不算主词）。
              const wakeWordNow = String(config?.wakeWord || '').trim()
              const hit = wakeWordNow ? matchWake(text, wakeWordNow, config?.wakeWordVariants) : null
              // 假名垃圾过滤：SenseVoice 在轻声/纯噪声段会幻觉日文假名（连喊的「妈妈」
              // 被听成「まま。ま妈。まあまあ。も婆。」）；剥词后余下不足 4 个汉字就
              // 当「只喊了词」——不当带话发送，交客户端应声开麦，喊声不污染交流框。
              if (hit && hit.command && (hit.command.match(/[㐀-鿿]/g) || []).length < 4) hit.command = ''
              if (DEBUG_LOG) { try { appendFileSync(DESKTOP_LOG, `${new Date().toISOString()} wake text="${text}" word="${wakeWordNow}" variants="${config?.wakeWordVariants || ''}" hit=${hit ? hit.via + ' ' + JSON.stringify(hit.command) : 'null'}\n`) } catch {} }
              if (!hit) return sendJson(res, { hit: false, text })
              const now = Date.now()
              // 防重：原 8 秒硬冷却会吞掉「她答完话用户紧接着再喊」的接话——
              // 改成只防切段重发：命中后 1.5 秒内同段重复不算新触发，1.5 秒外一律照触发照发送。
              if (now - lastWakeAt < WAKE_DEDUPE_MS) return sendJson(res, { hit: false, text, reason: 'cooldown' })
              lastWakeAt = now
              push({ type: 'wake', text, command: hit.command })
              let sent = false
              let followError = null
              if (hit.command) {
                const targetSession = url.searchParams.get('session') || lastActiveSessionId || null
                // 打断标记：她念读中被唤醒词抢下——消息流里带一行打断说明，
                // 模型也看得见，答话会对上「刚被打断」这个现场。
                const interrupted = url.searchParams.get('interrupted') === '1'
                const note = interrupted ? '（说明：你刚才正在念读，被主人这句话打断，答话时先自然认一句被打断。）' + (speakLang() === 'zh' ? '' : ' ' + langRule('general')) : ''
                followError = await sendFollowup(targetSession, wrapVoice(note + hit.command, config))
                sent = !followError
              }
              return sendJson(res, { hit: true, text, command: hit.command, sent, followError })
            }
            if (rest === 'stt/status') {
              // STT 体检灯用：DSH 自带 SenseVoice 转写装没装、装到哪一步。
              // 权威信号=DSH 自己的 provider.preparation 状态（unprepared/downloading/ready/failed…）；模型文件存在作兜底。
              const sd = join(homedir(), '.dsh', 'speech-to-text', 'sensevoice', 'models')
              const svDir = join(sd, 'sensevoice-onnx')
              let fileOk = false
              try {
                fileOk = existsSync(svDir) && existsSync(join(svDir, 'tokens.txt')) && readdirSync(svDir).some((f) => f.endsWith('.onnx')) && existsSync(join(sd, 'silero', 'silero_vad.onnx'))
              } catch {
                /* 目录读不到 = 没装 */
              }
              let phase = 'unknown'
              let providerId = ''
              let completedBytes = 0
              let totalBytes = 0
              let resource = ''
              let message = ''
              // 先分「服务在不在」：服务不在 = 用户没开 DSH 官方「语音输入」bundle（我们不自带 STT 了），
              // 这时候光看模型文件在不在没意义（本机就留着 228MB 老模型），必须回 phase=no-service 让面板指路。
              const stt = getStt()
              if (!stt) {
                return sendJson(res, { ok: false, service: false, phase: 'no-service', providerId: '', completedBytes: 0, totalBytes: 0, resource: '', message: '', missing: STT_OFF })
              }
              try {
                const snap = stt.snapshot()
                const pv = (snap.providers || []).find((v) => v.id === 'sensevoice-local') || (snap.providers || []).find((v) => v.location === 'host-local') || (snap.providers || [])[0]
                if (pv) {
                  providerId = String(pv.id || '')
                  const pr = pv.preparation || {}
                  phase = String(pr.phase || 'unknown')
                  if (phase === 'downloading') {
                    completedBytes = Number(pr.completedBytes) || 0
                    totalBytes = Number(pr.totalBytes) || 0
                    resource = String(pr.resource || '')
                  }
                  if (phase === 'failed') message = String(pr.message || '')
                }
              } catch {
                /* snapshot 读失败：多半服务刚被关掉/正在重启，按没就绪报，下一轮轮询自己纠正（服务不在已在上面单独回过 no-service） */
              }
              const ready = phase === 'ready' || phase === 'standby'
              const ok = ready || fileOk // DSH 说就绪、或模型文件确实在，都算装好
              return sendJson(res, { ok, service: true, phase, providerId, completedBytes, totalBytes, resource, message, missing: ok ? '' : th('settings.stt.status-missing') })
            }
            if (rest === 'stt/install' && req.method === 'POST') {
              // 一键装官方 SenseVoice 转写模型：调 DSH 自带 prepare()，DSH 自己下载+校验，
              // client 轮 /stt/status 看 phase 进度；装好 phase 变 ready。DSH 转写只有 CPU（无 GPU 选项）。
              // 服务没挂载时没什么可装：prepare() 是 DSH 转写服务的方法，得先让它挂上（面板这时给的是「去开语音输入」）。
              const stt = getStt()
              if (!stt) return sendJson(res, { ok: false, error: STT_OFF() })
              try {
                const snap = stt.snapshot()
                const pv = (snap.providers || []).find((v) => v.id === 'sensevoice-local') || (snap.providers || []).find((v) => v.location === 'host-local') || (snap.providers || [])[0]
                if (!pv) return sendJson(res, { ok: false, error: th('settings.stt.install-no-provider') })
                stt.prepare(pv.id)
                return sendJson(res, { ok: true, providerId: String(pv.id) })
              } catch (err) {
                return sendJson(res, { ok: false, error: 'stt install: ' + (err?.message || String(err)) })
              }
            }
            if (rest === 'pinyin/status') {
              // 谐音拼音库（pinyin-pro）装没装、当前会话有没有成功加载。client 据此显示「已下载 / 未下载」。
              const dest = join(HERE, '..', 'node_modules', 'pinyin-pro')
              return sendJson(res, { ok: true, installed: existsSync(join(dest, 'package.json')), loaded: !!pinyinFn })
            }
            if (rest === 'pinyin/install' && req.method === 'POST') {
              // 下载 pinyin-pro（谐音兜底的可选依赖）：npm 源 .tgz → tar 解压进 node_modules/pinyin-pro → loadPinyin() 即生效，无需重启。
              // 没下它的用户不受影响：拼音兜底自动退避成「只认精确唤醒词 + 变体」。
              try {
                const nm = join(HERE, '..', 'node_modules')
                const dest = join(nm, 'pinyin-pro')
                if (existsSync(join(dest, 'package.json'))) {
                  const loaded = await loadPinyin()
                  return sendJson(res, { ok: true, already: true, loaded })
                }
                mkdirSync(nm, { recursive: true })
                const tgz = join(nm, '.pinyin-pro.tgz')
                await downloadFirst(PINYIN_TGZ_URLS, tgz, 0, null, null, 120000)
                const tmp = join(nm, '.pinyin-pro-tmp')
                rmSync(tmp, { recursive: true, force: true })
                mkdirSync(tmp, { recursive: true })
                await runTool('tar', ['-xf', tgz, '-C', tmp], HERE, 120000)
                if (!existsSync(join(tmp, 'package'))) throw new Error(th('settings.pinyin.install-no-package'))
                rmSync(dest, { recursive: true, force: true })
                renameSync(join(tmp, 'package'), dest)
                rmSync(tmp, { recursive: true, force: true })
                unlinkSync(tgz)
                if (!existsSync(join(dest, 'package.json'))) throw new Error(th('settings.pinyin.install-no-json'))
                const loaded = await loadPinyin()
                return sendJson(res, { ok: true, already: false, loaded })
              } catch (err) {
                return sendJson(res, { ok: false, error: 'pinyin install: ' + (err?.message || String(err)) })
              }
            }
            if (rest === 'tts/status') {
              return sendJson(res, {
                ...ttsStatus(config),
                running: !!ttsProc && !ttsProc.killed && ttsProc.exitCode == null,
                log: ttsLog.slice(-10),
              })
            }
            if (rest === 'tts/speak' && req.method === 'POST') {
              // client 念读改道：{text} → 克隆嗓子合成 → 整段 WAV（audio/wav）。失败 502，client 回落系统嗓子。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const text = String(body.text || '').trim()
              if (!text) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'empty text' }))
              }
              const t0 = Date.now()
              try {
                // 客户端捎来 release=1（主动搭话）→ 引擎念完当场退显存
                const wav = await ttsSpeakWav(text, config, { release: body.release ? 1 : 0 })
                res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' })
                return res.end(wav)
              } catch (err) {
                // 持久日志：念读失败/超时落盘。内存 ttsLog 只留 10 行会滚掉、重启也没，
                // 这份文件留着才能事后查「那次 2 分钟回退机器人」到底是超时还是引擎崩。
                try {
                  const lg = join(ttsPaths(config).home, 'tts-speak-errors.log')
                  appendFileSync(lg, new Date().toISOString() + '  ' + ((Date.now() - t0) / 1000).toFixed(1) + 's  len=' + text.length + '  ' + String(err?.message || err).slice(0, 300) + '\n')
                } catch {}
                res.writeHead(502, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: String(err?.message || err).slice(0, 300) }))
              }
            }
            if (rest === 'tts/preview' && req.method === 'POST') {
              // 试听：{text, voice?} 或 {text, refAudio, refText}（克隆未入库前的草稿试听）。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const text = String(body.text || '').trim() || TTS_PREVIEW_TEXT(config)
              const p = ttsPaths(config)
              const q = String(body.quant || config?.ttsQuant || '').trim().toLowerCase()
              const dv = String(body.device || config?.ttsDevice || '').trim().toLowerCase()
              const vt = String(body.variant || 'base').trim().toLowerCase()
              const kind = vt === 'customvoice' ? 'speaker' : vt === 'voicedesign' ? 'design' : 'clone'
              const spec = {
                kind,
                variant: vt,
                model_size: String(body.model_size || '').trim() || null,
                voice: kind === 'clone' ? String(body.voice || '').trim() || null : null,
                speaker: kind === 'speaker' ? String(body.speaker || '').trim() || null : null,
                instruct: kind === 'design' ? String(body.instruct || '').trim() || '' : '',
                ref_audio: String(body.refAudio || '').trim() || null,
                ref_text: String(body.refText || '').trim() || '',
                quant: q && q !== 'auto' ? q : null,
                device: dv && dv !== 'auto' ? dv : null,
              }
              if (spec.ref_audio && !existsSync(spec.ref_audio)) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.ref-audio-missing', { path: spec.ref_audio }) }))
              }
              try {
                const wav = await ttsPreviewWav(spec, text, config)
                // 非克隆草稿（没带 refAudio）= 试听当前已保存的选中嗓 → 写验证签名，上面 TTS 灯点亮。
                if (!spec.ref_audio) writeVerifiedSig(p, voiceSig(ttsVoiceSpec(config, p)))
                res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' })
                return res.end(wav)
              } catch (err) {
                res.writeHead(502, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: String(err?.message || err).slice(0, 300) }))
              }
            }
            if (rest === 'tts/clone' && req.method === 'POST') {
              // 保存克隆（照 Hermes 的规矩）：先建一次性引擎探针验证词能响，**通过才落盘**，错误原文回显。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const name = String(body.name || '').trim()
              const refAudio = String(body.refAudio || '').trim()
              const refText = String(body.refText || '').trim()
              if (!name || name.length > TTS_NAME_MAX || /[<>:"/\\|?*]/.test(name)) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.name-invalid', { max: TTS_NAME_MAX }) }))
              }
              if (!refAudio || !existsSync(refAudio)) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th(refAudio ? 'settings.tts.ref-audio-missing' : 'settings.tts.ref-audio-missing-empty', { path: refAudio }) }))
              }
              if (!refText) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.ref-text-missing') }))
              }
              const p = ttsPaths(config)
              const q = String(body.quant || config?.ttsQuant || '').trim().toLowerCase()
              const dv = String(body.device || config?.ttsDevice || '').trim().toLowerCase()
              const spec = {
                kind: 'clone',
                variant: 'base',
                voice: name,
                ref_audio: refAudio,
                ref_text: refText,
                quant: q && q !== 'auto' ? q : null,
                device: dv && dv !== 'auto' ? dv : null,
              }
              try {
                await ttsPreviewWav(spec, TTS_PREVIEW_TEXT(config), config)
              } catch (err) {
                res.writeHead(502, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.verify-failed', { error: String(err?.message || err).slice(0, 300) }) }))
              }
              const now = new Date()
              const stamp = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') + 'T' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0')
              ttsVoiceAdd(name, { description: String(body.description || '').trim(), ref_audio: refAudio, ref_text: refText, created_at: stamp, kind: 'clone', variant: 'base', models_dir: null, quant: spec.quant, device: spec.device }, p)
              // 保存即证明这嗓能出声（上面 ttsPreviewWav 已现合成验证过）→ 写验证签名点亮 TTS 灯（
              // 试听草稿带 refAudio 不写签名、保存又不写 → 存好克隆后灯一直红叉）。client 保存后会 set('ttsVoice',name)，
              // ttsStatus 算出的指纹 = clone|base|<size>|<name>||，与此处一致。
              writeVerifiedSig(p, voiceSig({ kind: 'clone', variant: 'base', model_size: String(config?.ttsVoiceModelSize || '').trim() || null, voice: name, speaker: '', instruct: '' }))
              return sendJson(res, { ok: true, name })
            }
            if (rest === 'tts/design/export' && req.method === 'POST') {
              // VoiceDesign 造的嗓每次合成都随机重造：
              // 你听到那段 wav 是它的唯一实体，导出落盘才能当克隆参考音频喂回 tts/clone 登记成永久音色。
              // {wavB64, path?} → 落 %LOCALAPPDATA%\dsh-yache-pet\voices\design\designed-<戳>.wav（或指定路径）→ {path}。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const blob = String(body.wavB64 || '').trim()
              if (!blob) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.export-no-audio') }))
              }
              let buf
              try {
                buf = Buffer.from(blob, 'base64')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.export-corrupt') }))
              }
              if (buf.length < 1024 || buf.length > 20 * 1024 * 1024) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.export-size') }))
              }
              const p = ttsPaths(config)
              let dest = String(body.path || '').trim()
              if (dest) {
                const parent = dest.replace(/[\\/][^\\/]*$/, '')
                if (parent && !existsSync(parent)) {
                  res.writeHead(400, { 'content-type': 'application/json' })
                  return res.end(JSON.stringify({ error: th('settings.tts.export-dir-missing', { dir: parent }) }))
                }
                if (!/\.wav$/i.test(dest)) dest += '.wav'
              } else {
                const dir = join(p.home, 'voices', 'design')
                mkdirSync(dir, { recursive: true })
                const now = new Date()
                const d = (n) => String(n).padStart(2, '0')
                const stamp = now.getFullYear() + d(now.getMonth() + 1) + d(now.getDate()) + '-' + d(now.getHours()) + d(now.getMinutes()) + d(now.getSeconds())
                dest = join(dir, 'designed-' + stamp + '.wav')
                let n = 1
                while (existsSync(dest)) { dest = join(dir, 'designed-' + stamp + '-' + n + '.wav'); n++ }
              }
              try {
                writeFileSync(dest, buf)
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.export-write-failed', { error: err?.message || err }) }))
              }
              return sendJson(res, { ok: true, path: dest })
            }
            if (rest === 'tts/ref-text' && req.method === 'POST') {
              // 克隆参考台词自动识别：{path} → 读盘上 WAV → SenseVoice 转写 → {text}。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const path = String(body.path || '').trim()
              if (!path || !existsSync(path)) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th(path ? 'settings.tts.ref-audio-missing' : 'settings.tts.ref-audio-missing-empty', { path }) }))
              }
              let buf
              try {
                buf = readFileSync(path)
              } catch (err) {
                res.writeHead(500, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.ref-read-failed', { error: err?.message || err }) }))
              }
              try {
                const mono = toCanonical16kMono(buf)
                const stt = getStt()
                if (!stt) {
                  res.writeHead(503, { 'content-type': 'application/json' })
                  return res.end(JSON.stringify({ error: STT_OFF() }))
                }
                const spec = stt.resolve({ audio: new Uint8Array(mono) })
                const t = await stt.transcribe(spec, new AbortController().signal)
                return sendJson(res, { text: (t?.text || '').trim() })
              } catch (err) {
                res.writeHead(502, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.ref-transcribe-failed', { error: String(err?.message || err).slice(0, 300) }) }))
              }
            }
            if (rest === 'tts/voice-delete' && req.method === 'POST') {
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const name = String(body.name || '').trim()
              if (!name) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.voice-delete-no-name') }))
              }
              const p = ttsPaths(config)
              const newDefault = ttsVoiceRemove(name, p)
              if (String(config?.ttsVoice || '').trim() === name) ttsKill() // 当前音色被删，重启 worker 换 default
              return sendJson(res, { ok: true, default: newDefault })
            }
            if (rest === 'tts-setup/drives') {
              const out = []
              for (let c = 65; c <= 90; c++) {
                const root = String.fromCharCode(c) + ':\\'
                try {
                  if (!existsSync(root)) continue
                  const s = statfsSync(root)
                  out.push({ root, free: s.bsize * s.bavail, total: s.bsize * s.blocks })
                } catch {}
              }
              return sendJson(res, { drives: out })
            }
            if (rest === 'tts-setup/load-model' && req.method === 'POST') {
              // 读取模型目录并装载：{dir} → 扫 .gguf 认档位 → {ok,base,tiers}；client 拿 base 写 ttsEngineDir。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const r = scanModelDir(body.dir)
              if (r.error) {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: r.error }))
              }
              return sendJson(res, { ok: true, base: r.base, tiers: r.tiers })
            }
            if (rest === 'tts-setup/speakers' && req.method === 'POST') {
              // 内置音色名单（CustomVoice）：{size} 选哪个尺寸的 CustomVoice 模型读名单。
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                body = {}
              }
              const size = String(body.size || '').trim()
              if (size) config.ttsVoiceModelSize = size
              const r = await ttsListSpeakers(config)
              return sendJson(res, r)
            }
            if (rest === 'tts-setup/gpu-uninstall' && req.method === 'POST') {
              // 卸载 GPU 加速包：杀引擎→**等进程真退出**（cuda dll 被扣着删不掉）→删 cudaDir（带重试防 AV 瞬占）。主人 2026-12-07 实测卸载失败定的修法。
              const proc = ttsProc
              ttsKill()
              if (proc && proc.exitCode === null) {
                await new Promise((r) => {
                  const t = setTimeout(() => {
                    try { proc.kill('SIGKILL') } catch { /* 竞态下已退 */ }
                    setTimeout(r, 300)
                  }, 2000)
                  proc.once('exit', () => { clearTimeout(t); r() })
                })
              }
              const cd = ttsPaths(config).cudaDir
              for (let i = 0; ; i++) {
                try {
                  rmSync(cd, { recursive: true, force: true })
                  return sendJson(res, { ok: true, removed: cd })
                } catch (e) {
                  if (i >= 2) {
                    res.writeHead(500, { 'content-type': 'application/json' })
                    return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }))
                  }
                  await new Promise((r) => setTimeout(r, 500))
                }
              }
            }
            if (rest === 'tts-setup/engines') {
              return sendJson(res, setupEngines())
            }
            if (rest === 'tts-setup/job') {
              return sendJson(res, setupJob || { idle: true })
            }
            if (rest === 'tts-setup/cancel' && req.method === 'POST') {
              setupCancel.current = true
              return sendJson(res, { ok: true })
            }
            if (rest === 'tts-setup/start' && req.method === 'POST') {
              let body
              try {
                body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
              } catch {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: 'bad json' }))
              }
              const kind = String(body.kind || '')
              let started
              if (kind === 'python') started = setupStart(kind, th('settings.tts.job-python'), (prog, cancel) => setupPython(prog, cancel))
              else if (kind === 'model') {
                const combo = String(body.combo || '')
                const quant = String(body.quant || '')
                if (!comboFiles(combo, quant)) {
                  res.writeHead(400, { 'content-type': 'application/json' })
                  return res.end(JSON.stringify({ error: th('settings.tts.job-bad-combo', { combo: combo + ' ' + quant }) }))
                }
                const mdir = String(body.dir || '').trim()
                started = setupStart(kind, th('settings.tts.job-model', { combo, quant }), (prog, cancel) => setupModel(combo, quant, prog, cancel, mdir || undefined))
              } else if (kind === 'gpu') started = setupStart(kind, th('settings.tts.job-gpu'), (prog, cancel) => setupGpu(prog, cancel))
              else if (kind === 'import') started = setupStart(kind, th('settings.tts.job-import'), (prog, cancel) => setupImport(prog, cancel))
              else {
                res.writeHead(400, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.job-unknown-kind', { kind }) }))
              }
              if (!started) {
                res.writeHead(409, { 'content-type': 'application/json' })
                return res.end(JSON.stringify({ error: th('settings.tts.job-busy') }))
              }
              return sendJson(res, { ok: true })
            }
            // 待机动作清单 + 动作想法台词：host 只把 assets\actions.json 原样吐给
            // client 播放调度器用，不做任何判断——数据和播放在一处，避免出现第二套 fallback。
            if (rest === 'desktop') {
              // 独立小窗：GET 看状态，POST ?op=start|stop 起停（设置页那个开关走这条路）。
              const op = (url.searchParams.get('op') || '').toLowerCase()
              if (req.method === 'POST' && op === 'start') return sendJson(res, deskStart())
              if (req.method === 'POST' && op === 'stop') return sendJson(res, deskStop())
              // 设置页「⬇ 下载 Electron 运行时」按钮（主人 m01482 拍板）：手动触发跟首次开小窗同一条 ensureElectron
              // （国内镜像 npmmirror 优先、官方源备用、断点续传）。进度靠 GET /desktop 的 dl 字段给前端轮询；
              // 下完 findElectron() 验证，找到 electron.exe 才置 ready——前端灯翻绿＝安装成功。
              if (req.method === 'POST' && op === 'download') {
                const got = findElectron()
                if (got) return sendJson(res, { ok: true, ready: true, exe: got })
                if (electronState.phase !== 'downloading') {
                  const elog = (m) => { try { if (DEBUG_LOG) appendFileSync(DESKTOP_LOG, `${new Date().toISOString()} [electron] ${m}\n`) } catch {} }
                  ensureElectron(elog).catch(() => {})
                }
                return sendJson(res, { ok: true, downloading: true })
              }
              return sendJson(res, { running: !!deskChild, pid: deskChild ? deskChild.pid : 0, error: deskErr, main: DESKTOP_MAIN, pos: DESKTOP_POS, exe: findElectron(), dl: { phase: electronState.phase, completedBytes: electronState.completedBytes, totalBytes: electronState.totalBytes, error: electronState.error } })
            }
            if (rest === 'settings-open' && req.method === 'POST') {
              // 独立小窗「⚙️ 设置…」（m00913 定案）：一个请求两件事——
              // ①记时间戳，网页侧 5 秒巡检见新就弹 SettingsModal；②顺手唤 DSH 主窗到前台，保证看得见。
              settingsOpenAt = Date.now()
              return sendJson(res, { ok: true, at: settingsOpenAt, ...focusHostNow() })
            }
            if (rest === 'focus-host' && req.method === 'POST') {
              // 独立小窗唤窗老口子（m002794）：现在小窗改走 /settings-open 一条路，这里留着不删，行为不变。
              return sendJson(res, focusHostNow())
            }
            if (rest === 'actions') {
              const a = readJsonSafe(join(ASSETS, 'actions.json'))
              if (!a) {
                res.writeHead(404)
                return res.end()
              }
              return sendJson(res, a)
            }
            if (rest.startsWith('frames/')) {
              const rel = rest.slice('frames/'.length) // 'idle' 或 'idle/0001.webp'
              const file = resolve(PET, rel)
              if (!file.startsWith(PET + sep)) {
                res.writeHead(400)
                return res.end()
              }
              if (rel.endsWith('.webp')) {
                return existsSync(file) ? sendFile(res, file, 'image/webp', req) : (res.writeHead(404), res.end())
              }
              // 动作目录 → 返回帧文件名清单（client 据此按序播）
              if (!existsSync(file)) {
                res.writeHead(404)
                return res.end()
              }
              const frames = readdirSync(file)
                .filter((f) => f.endsWith('.webp'))
                .sort()
              return sendJson(res, { action: rel, frames })
            }
            res.writeHead(404)
            res.end()
          } catch {
            if (!res.writableEnded) {
              res.writeHead(500)
              res.end()
            }
          }
        },
      }),
    'dsh-yache-pet: asset + state route',
  )

  // 订阅会话事件：只在 turn 结束时把**最终回复正文**压一个 reply（client 取走做气泡 + 念）。
  // assistant/message 每个 step 都发（中间步骤常是英文过场文本），所以只记最新一条，turn/end 时才弹。
  // 官方事件信封是 { type, data }：消息正文在 e.data（session/event 监听器签名 (session, event)，正文=event.data.content）。
  // 工具调用标记（Anthropic XML 与 <|tool_call|> 两式都认）：见下面 assistant/message 处的过滤说明。
  const TOOLCALL_MARK_RE = /<\|?tool(?:_call|s?)\|?>|<\/tool(?:_call|s?)\|?>|<function=|<\/function>|<parameter=|<\/parameter>|<invoke\s+name=/i
  let pendingReply = ''
  ctx.on('session/event', (s, e) => {
    // 子代理会话（Session.header.origin==='subagent'）只为主会话干活，它的产出不是「对主人说的话」：
    // **整段跳过**——不进气泡、不念读、不抢她的活动/状态、不抢 lastActiveSessionId。
    // 「含子代理会话」开关只管**交流框**那边的显示（见 src/client.js 的 reveal match），这条桌宠链路一律不受它影响。
    // 普通 fork 没有这个 origin，照常走。实测：当前 host 的 session/event 只喂主会话（2026-12-07 探针验证），
    // 这段是宿主哪天开始转发子代理事件时的护栏。
    if (s?.header?.origin === 'subagent') return
    if (s?.id) noteActiveSession(s.id)
    const type = e?.type
    const d = e?.data ?? e
    if (type === 'assistant/message') {
      const text = textOf(d).trim()
      // 工具调用片段不当正文：模型发起工具调用前会先吐一截流式半成品，
      // 正文就是 <tool_call><function=…><pa… 这种 XML；它没有后续收尾，一旦占了 pendingReply，
      // turn/end 就把 XML 当最终正文推给气泡，还会再被人设转述「翻译」成中文旁白。
      // 这截一律跳过：保留上一条真正的正文；一条真的都没有就这次不弹气泡，绝不把标签上台词。
      if (text && !TOOLCALL_MARK_RE.test(text)) pendingReply = text
    } else if (type === 'turn/start') {
      currentStatus = 'thinking'
    } else if (type === 'tool/call') {
      // 工具调用 → 更新 live 活动标题（/state 带出去，client 直接覆盖显示）。
      currentActivity = activityTitle(d?.name, d?.arguments ?? d, String(cfgNow(config.activityStyle, 'persona')))
      // 同一刀里顺手分她的动作档。提问类直接进 waiting。
      currentStatus = String(d?.name || '').startsWith('ask_user') ? 'waiting' : workStatusOf(d?.name)
    } else if (type === 'approval/asked') {
      currentStatus = 'waiting'
    } else if (type === 'turn/end') {
      const out = stripUi(pendingReply)
      pendingReply = ''
      currentActivity = null
      // 收尾档位：completed→success 庆祝，error/max-tokens/timeout→error 垂头叹气，
      // blocked→waiting；aborted 等其它收尾清回 null（残留上一档会让她永远卡在干活）。
      const kind = String(d?.reason?.kind ?? d?.kind ?? '')
      currentStatus = kind === 'completed' ? 'success'
        : (kind === 'error' || kind === 'max-tokens' || kind === 'timeout') ? 'error'
          : kind === 'blocked' ? 'waiting' : null
      // 回复怎么「说」出去只有两档：
      //   official = 气泡和念读都用原文（字跟音逐字同步，跟官方语音输入同一条已验证链路）；
      //   speak    = 眼睛看原文、耳朵听人设话：交流框仍是 DSH 官方原文（我们一个字不碰官方会话日志），
      //              打字机气泡只写人设转述那段，念读照气泡这段逐字出—— 的算法：
      //              原文 100 字转成人设 50 字，就只按这 50 字念、字跟这 50 字的音走，不参考原文长度。
      // 事件协议只此一条路：reply 带 { text, spoken } —— 气泡打 text、嘴里念 spoken，两者同一份文本才逐字同步。
      //   转述是额外一次 LLM：拿不到模型 / 超时（预算按字数放宽，见 paraphraseReply）/ 报错一律回退原文，绝不哑。
      // 配置字段可能给的是引用对象（见 :188 cfgNow 的来历），取值一律走 cfgNow 归一，别裸读。
      const mode = String(cfgNow(config.replyPersonaMode, 'speak'))
      if (out) {
        if (mode === 'official') {
          push({ type: 'reply', text: out, spoken: out })
        } else {
          // speak：不推中间态——人设话出来才一起出（气泡 = 念读 = 同一份文本，逐字同步天然成立）。
          // 长回复转述最长要等 40 秒，而活动标题在 turn/end 已置空 → 会空场，所以先挂一句「整理中」顶着；
          // 出结果（成功或退原文）时清空，赋值与 push 在同一个回调里，/state 快照不会自相矛盾。
          // 老配置里可能还存着 'persona'（第三档：气泡不打字只念人设话）—— 判定它必须改写
          // 官方会话日志（会话日志是唯一真相，不能破坏）所以砍掉；存着老值的就按 speak 走，不会哑。
          currentActivity = th('activity.paraphrasing')
          paraphraseReply(ctx, out, config, lastActiveSessionId)
            .then((said) => {
              currentActivity = null
              push({ type: 'reply', text: said || out, spoken: said || out })
            })
            .catch(() => {
              currentActivity = null
              push({ type: 'reply', text: out, spoken: out })
            })
        }
      }
      push({ type: 'turn_end' })
    }
  })

  // ===== 主动搭话的心跳 =====
  // 一条路：ctx.effect 心跳 10 秒一跳 + 单条 setTimeout 链，不另起常驻 setInterval（照大肥鱼
  // helper.py:503-505 singleShot 的思路）。停用/重启/卸载都会走 dispose（照 :1271 那套清理写法）。
  // 台词只进事件环，绝不写官方会话日志。
  ctx.effect(() => {
    const clampNum = (v, lo, hi, dflt) => {
      const n = Number(cfgNow(v, dflt))
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
    }
    const idleSec = () => clampNum(config.proactiveIdleSec, 30, 1800, 180)
    const cooldownSec = () => clampNum(config.proactiveCooldownSec, 10, 600, 120)
    const budget = () => Math.round(clampNum(config.llmLineBudgetPerHour, 1, 30, 6))
    let timer = null
    let inFlight = false
    // 天气播报的私有节拍：上次播/上次试的时刻、连挂计数、当天收兵的日子（主人定案：
    // 到点失败安静跳过、退避 10 分钟再试、连挂 3 次当天不再试，明天自动恢复）。
    let lastWeatherAt = 0
    let lastWeatherTryAt = 0
    let weatherFails = 0
    let weatherOffDay = ''
    const weatherWant = () => {
      if (!cfgNow(config.weatherEnabled, true)) return false
      const every = clampNum(config.weatherIntervalMin, 0, 1440, 180)
      if (every <= 0) return false
      if (!String(cfgNow(config.weatherCity, '') || '').trim()) return false
      if (weatherOffDay === new Date().toDateString()) return false
      const now = Date.now()
      return now - lastWeatherAt >= every * 60000 && now - lastWeatherTryAt >= 600000
    }
    // 余额播报的私有节拍：跟天气同款（到点失败安静跳过、退避 10 分钟、连挂三次当天收兵）。
    let lastBalanceAt = 0
    let lastBalanceTryAt = 0
    let balanceFails = 0
    let balanceOffDay = ''
    const balanceWant = () => {
      if (!cfgNow(config.balanceEnabled, false)) return false
      const every = clampNum(config.balanceIntervalMin, 0, 1440, 360)
      if (every <= 0) return false
      if (balanceOffDay === new Date().toDateString()) return false
      const now = Date.now()
      return now - lastBalanceAt >= every * 60000 && now - lastBalanceTryAt >= 600000
    }
    // 哪条 guard 把搭话挡下来了，只在原因**变化**时记一行（10 秒一跳，否则刷屏）。
    let lastGuard = ''
    const guardSkip = (why) => {
      if (lastGuard !== why) {
        proactiveLog('本轮跳过：' + why)
        lastGuard = why
      }
      return false
    }
    const tick = async () => {
      timer = setTimeout(tick, 10000)
      if (inFlight) return
      if (!cfgNow(config.behaviorEngineEnabled, true)) return guardSkip('behaviorEngineEnabled 关')
      if (!cfgNow(config.llmLinesEnabled, false)) return guardSkip('llmLinesEnabled 关')
      lastGuard = ''
      const now = Date.now()
      if (inQuietHours(cfgNow(config.quietHours, ''))) return guardSkip('勿扰时段')
      if (currentActivity) return guardSkip('正在干活：' + currentActivity.slice(0, 30))
      if (now - micActiveAt < 45000) return guardSkip('转写麦开着')
      // 客户端报「她正在念读」后 10 秒内不派台词：念读发生在浏览器，
      // 服务端只有这个上报才知道我在念；念完最后一报过期 10 秒即恢复。
      // 避让窗 10 秒→30 秒：正文回复普遍念超过 10 秒，某一跳没报上就撞成串门
      if (now - speakingAt < 30000) return guardSkip(petNameOf(config) + '正在念读，避让')
      // 到点的天气/余额播报只豁免「搭话冷却」一闸（不然会被随机搭话的节拍永远挤掉）；
      // 「空闲未满」闸照吃——主人 2026-12-19 反馈：连续语音对话时天气/余额照样挤进来插话。
      // 对话里 lastUserAt 一直是新的，收掉豁免后这两样被挡到对话结束 idleSec 秒之后才报。
      // 勿扰、正在干活、念读避让、错峰、预算这些照旧——到点撞上也要排队。
      const weatherDue = weatherWant()
      const balanceDue = balanceWant()
      if (now - lastUserAt < idleSec() * 1000) return guardSkip('空闲未满（' + Math.round((now - lastUserAt) / 1000) + '/' + idleSec() + 's）')
      if (now - lastPushAt < 20000) return guardSkip('刚念过回复，错峰')
      if (!weatherDue && !balanceDue && now - lastProactiveAt < cooldownSec() * 1000) return guardSkip('搭话冷却中')
      if (events.filter((e) => e.type === 'proactive' && e.at > now - 3600000).length >= budget()) return guardSkip('一小时台词预算用完')
      if (!lastActiveSessionId) return guardSkip('还没有活动会话 id')
      lastGuard = ''
      let weather = ''
      if (weatherDue) {
        lastWeatherTryAt = Date.now()
        weather = await weatherFacts(String(cfgNow(config.weatherCity, '') || '').trim())
        if (!weather) proactiveLog('天气抓取失败，本轮安静跳过')
      }
      let balance = ''
      if (balanceDue) {
        lastBalanceTryAt = Date.now()
        balance = await balanceFacts()
        if (!balance) proactiveLog('余额抓取失败（没钥匙/断网/接口不通），本轮安静跳过')
      }
      if (probeAgent('beat-first-pass')) proactiveLog('guard 全过，准备搭话：sid=' + String(lastActiveSessionId).slice(0, 8) + ' 空闲 ' + Math.round((now - lastUserAt) / 1000) + 's' + (weatherDue ? ' +报天气' : '') + (balanceDue ? ' +报余额' : ''))
      inFlight = true
      lastProactiveAt = now // 先占坑：模型慢也不会连着进
      try {
        const line = await proactiveLine(ctx, config, lastActiveSessionId, proactiveLines[proactiveLines.length - 1] || '', weather, balance)
        if (line) {
          proactiveLines.push(line)
          if (proactiveLines.length > 3) proactiveLines.shift()
          push({ type: 'proactive', text: line })
          if (weatherDue) {
            if (weather) {
              lastWeatherAt = now
              weatherFails = 0
            } else if (++weatherFails >= 3) {
              weatherOffDay = new Date().toDateString()
              proactiveLog('天气连续失败 3 次，今天收兵')
            }
          }
          if (balanceDue) {
            if (balance) {
              lastBalanceAt = now
              balanceFails = 0
            } else if (++balanceFails >= 3) {
              balanceOffDay = new Date().toDateString()
              proactiveLog('余额连续失败 3 次，今天收兵')
            }
          }
        } else {
          // 失败不再清冷却坑，
          // 直接吃 proactiveCooldownSec 这条已有的退避，一条路就够。
        }
      } finally {
        inFlight = false
      }
    }
    timer = setTimeout(tick, 10000)
    return () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
  }, '主动搭话心跳')

  // 开机自动起独立小窗：开着就等 webServer 端口就绪后拉起，
  // 关开关 / 重载插件 / 卸载都会走 dispose 把小窗收掉，不留僵尸进程。
  ctx.effect(
    () => {
      if (cfgNow(config?.desktopWindowEnabled, false) !== true) return
      let tries = 0
      let timer = null
      const go = () => {
        const r = deskStart()
        if (r.ok || r.already) return
        if (tries++ < 20) timer = setTimeout(go, 500) // 端口没就绪这类可重试失败：最多等 10 秒
      }
      timer = setTimeout(go, 500)
      return () => {
        if (timer) clearTimeout(timer)
        deskStop()
      }
    },
    '独立小窗',
  )
}
