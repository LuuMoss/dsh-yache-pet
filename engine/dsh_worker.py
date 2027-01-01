# -*- coding: utf-8 -*-
r"""dsh_worker.py — 雅澈桌宠 DSH 版 TTS 引擎 worker（DSH 原生重写，非 Hermes worker.py 搬运）。

一条链路：文本 → 归一化 → 逐句切分 → GGML 克隆合成 → 流式 PCM 出 stdout。
零落盘（全程内存）、每请求释放显存（把 VRAM 还给聊天主模型）、闲置看门狗自动退。

跟 Hermes worker.py 的关系：切句/守门/闸门的**经验**全部继承（时间密集切句 11-20、
复读循环守门、质量闸门、显存闸门 3800MiB、nvidia-smi CREATE_NO_WINDOW 坑），
但代码按 DSH 环境重构：单文件、只依赖 stdlib+numpy+vendor 的 faster_qwen3_tts，
不 import 任何 Hermes 模块（paths/yache_voice/i18n/hermes_constants 都不要了），
一切路径靠环境变量喂：

  QWEN3_TTS_BASE_DIR     模型根（<base>\models\*.gguf；venv 形态还认 <base>\.venv）
  QWEN3_TTS_SITE_PACKAGES 引擎依赖 site-packages（缺省按 base\.venv 推）
  QWEN3_TTS_DLL_DIR      qwen.dll 所在目录（缺省 site-packages\qwentts_cpp\lib，再回落 vendor）
  QWEN3_TTS_VENDOR       插件自带 vendor 目录（faster_qwen3_tts + qwentts_cpp CPU dll）
  QWEN3_TTS_REGISTRY     音色库 registry.json 路径
  VA_VOICE_JSON          本次音色 spec（kind/variant/voice/ref_audio/ref_text/quant/device）
  QWEN3_TTS_TEMPERATURE  采样温度（默认 0.3）
  VA_TTS_BACKEND         cuda|cpu 强制覆盖显存闸门；VA_TTS_MIN_FREE_MIB 调闸门（默认 3800）

协议（换行分隔 JSON，跟 DSH host index.js 一对）：
  --server:  stdout "READY" → stdin {"text","id"} →
             stdout {"type":"pcm","id","sample_rate","data":"<b64 int16>"}（逐句一条，到达序=播放序）
             + {"type":"done","id"}；错 {"type":"error","id","msg"}
  --preview: stdin 一行 {"text"} → stdout 一行 {"ok":true,"wav_b64",...} 或 {"ok":false,"error"}
"""
import base64
import gc
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import wave

TEMPERATURE = float(os.environ.get("QWEN3_TTS_TEMPERATURE", "0.3"))
BASE_DIR = os.environ.get("QWEN3_TTS_BASE_DIR", "").strip()
IDLE_TIMEOUT = float(os.environ.get("QWEN3_TTS_IDLE_TIMEOUT", "300"))
# 会话常驻：连发念读时模型常驻不重载，静默超过此秒数才释放显存（对齐 Hermes tts.py _SESSION_TIMEOUT=15s）。
# 治「每句重载模型」：聊天连发时 DSH 不再每念一句都重载+跟 strata 抢显存（主人 m03167/m03168）。
SESSION_TIMEOUT = float(os.environ.get("QWEN3_TTS_SESSION_TIMEOUT", "15"))
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
# uiLang → 引擎语言标（GGUF codec_language_id 的键，引擎查表不区分大小写）。
# m03310：日文汉字假名全算 CJK，旧检测把日文标成 Chinese 用中文嗓念；host 捎来 lang 就照用，
# 没捎回落文字检测——假名→日语、CJK→中文、其余→英语。
_LANG_TAG = {"zh": "Chinese", "en": "English", "ja": "Japanese", "es": "Spanish",
             "fr": "French", "de": "German", "ru": "Russian", "pt": "Portuguese"}


def _log(msg):
    print("[dsh-tts] " + msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# 环境解析：site-packages / dll 目录 / vendor 回落（全 env 驱动，无 paths.py）
# ---------------------------------------------------------------------------

def _site_packages():
    sp = os.environ.get("QWEN3_TTS_SITE_PACKAGES", "").strip()
    if sp:
        return sp
    if BASE_DIR:
        win = os.name == "nt"
        cand = os.path.join(BASE_DIR, ".venv", "Lib" if win else "lib", "site-packages")
        if os.path.isdir(cand):
            return cand
    return ""


def _dll_dir():
    d = os.environ.get("QWEN3_TTS_DLL_DIR", "").strip()
    if d:
        return d
    sp = _site_packages()
    if sp:
        cand = os.path.join(sp, "qwentts_cpp", "lib")
        if os.path.isfile(os.path.join(cand, "qwen.dll")):
            return cand
    vend = os.environ.get("QWEN3_TTS_VENDOR", "").strip()
    if vend:
        return os.path.join(vend, "qwentts_cpp", "lib")
    return sp


def _bootstrap_path():
    """把引擎依赖塞进 sys.path：site-packages 优先，vendor 兜底（embed python 里 vendor 就是包仓库）。"""
    for p in (_site_packages(), os.environ.get("QWEN3_TTS_VENDOR", "").strip()):
        if p and os.path.isdir(p) and p not in sys.path:
            sys.path.insert(0, p)


# 2026-12-31 18:42 事故（yache-cuda WinError 206）：常驻进程每轮载模型都 add_dll_directory 一次，
# CPython 从不摘除，OS DLL 目录列表溢出后 AddDllDirectory 抛 206；而 "yache-cuda" 路径自带
# "cuda" 字样被 _GPU_FAIL_MARKERS 误判 GPU 失败 → 钉 CPU → CPU 重载同炸 → 上抛 502。
# 修复：①绝对路径预载整条依赖链（一次），DLL 按名已加载、loader 直接复用，不再依赖目录列表；
# ②add_dll_directory 每目录只加一次；③_is_gpu_failure 排除 206。
_DLL_DIRS_ADDED = set()
_DLLS_PRELOADED = False
_DLL_PRELOAD = ("ggml.dll", "ggml-base.dll", "ggml-cpu.dll", "ggml-cuda.dll",
                "cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll", "qwen.dll")


def _preload_dlls(dd):
    """绝对路径 + LOAD_WITH_ALTERED_SEARCH_PATH 预载依赖链，整个进程只做一次。"""
    global _DLLS_PRELOADED
    if _DLLS_PRELOADED:
        return
    import ctypes
    n = 0
    for name in _DLL_PRELOAD:
        p = os.path.join(dd, name)
        if os.path.isfile(p):
            try:
                ctypes.WinDLL(p, mode=0x00000008)  # LOAD_WITH_ALTERED_SEARCH_PATH
                n += 1
            except OSError:
                pass
    _DLLS_PRELOADED = True
    _log("dll preload %d/%d from %s" % (n, len(_DLL_PRELOAD), dd))


# ---------------------------------------------------------------------------
# 文本归一化（Hermes 实战经验原样继承：CJK 邻接门、英文时间拼词、孤代理剥离）
# ---------------------------------------------------------------------------

_CN_DIGITS = "零一二三四五六七八九"


def _int_to_cn(n):
    if n == 0: return "零"
    if n < 10: return _CN_DIGITS[n]
    if n < 20: return "十" + (_CN_DIGITS[n % 10] if n % 10 else "")
    if n < 100: return _CN_DIGITS[n // 10] + "十" + (_CN_DIGITS[n % 10] if n % 10 else "")
    if n < 1000:
        s = _CN_DIGITS[n // 100] + "百"
        rem = n % 100
        if rem == 0: return s
        if rem < 10: return s + "零" + _CN_DIGITS[rem]
        return s + _int_to_cn(rem)
    if n < 10000: return _CN_DIGITS[n // 1000] + "千" + (_int_to_cn(n % 1000) if n % 1000 else "")
    if n < 100000000:
        wan = n // 10000
        return _CN_DIGITS[wan // 1000] + "千" + _int_to_cn(wan % 1000) + "万" + (_int_to_cn(n % 10000) if n % 10000 else "") if wan >= 1000 else _int_to_cn(wan) + "万" + (_int_to_cn(n % 10000) if n % 10000 else "")
    return _int_to_cn(n // 100000000) + "亿" + _int_to_cn(n % 100000000)


def _per_digit(s):
    return "".join(_CN_DIGITS[int(c)] for c in s)


_NUM_RE = re.compile(r"\d+(?:\.\d+)?")


def _cjk_adjacent(text, start, end):
    left = text[:start].rstrip()
    right = text[end:].lstrip()
    return bool((left and _CJK_RE.match(left[-1])) or (right and _CJK_RE.match(right[0])))


# 千分位（37,652）：汉字语境下当整数值读成「三万七千六百五十二」，
# 别让它退化成「三十七,六百五十二」——逗号必须先在这里吃掉。
_GROUPED_RE = re.compile(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?")


def normalize_numbers(text):
    def grouped(m):
        if not _cjk_adjacent(text, m.start(), m.end()):
            return m.group(0)  # 英文语境保留 37,652 原样，模型自己念
        tok = m.group(0).replace(",", "")
        if "." in tok:
            a, b = tok.split(".", 1)
            return _int_to_cn(int(a)) + "点" + _per_digit(b)
        return _int_to_cn(int(tok))

    text = _GROUPED_RE.sub(grouped, text)

    def repl(m):
        if not _cjk_adjacent(text, m.start(), m.end()):
            return m.group(0)  # 拉丁语境：模型自己会念英文数字，别注入汉字
        tok = m.group(0)
        if "." in tok:
            int_part, dec_part = tok.split(".", 1)
            return _int_to_cn(int(int_part)) + "点" + _per_digit(dec_part)
        n = int(tok)
        digits = tok.lstrip("0") or "0"
        if 1900 <= n <= 2099 and len(digits) == 4: return _per_digit(digits)
        if re.fullmatch(r"[1-9]0{4,}", digits): return _int_to_cn(n)
        if len(digits) >= 5: return _per_digit(digits)
        return _int_to_cn(n)
    return _NUM_RE.sub(repl, text)


_UNIT_MAP = {"ms": "毫秒", "min": "分钟", "s": "秒", "h": "小时",
             "km": "公里", "kg": "千克", "m": "米",
             "ml": "毫升", "l": "升"}
# g/t 故意不收：「5G 网络」「3T 硬盘」会被读成 5 克 / 3 吨，得不偿失。
_UNIT_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|min|ml|km|kg|m|l|s|h)(?![a-zA-Z])", re.I)
# 百分号：中文读法是「百分之三点七」，得把百分号挪到数字前面；
# 这里只挪不换算，数字由后面的 normalize_numbers 变汉字。
_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")


def normalize_units(text):
    def repl(m):
        if not _cjk_adjacent(text, m.start(), m.end()):
            return m.group(0)
        return m.group(1) + _UNIT_MAP[m.group(2).lower()]

    def pct(m):
        if not _cjk_adjacent(text, m.start(), m.end()):
            return m.group(0)
        return "百分之" + m.group(1)

    text = _PCT_RE.sub(pct, text)
    return _UNIT_RE.sub(repl, text)


# 不用 \b：Python 的 \w 含汉字，「在9:05」这种紧贴中文的写法 \\b 直接不匹配，
# 时间点就漏成「九:05」。改成前后非数字/冒号的断言。
_TIME_RE = re.compile(r"(?<![\d:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\d:])")


def _hour_cn(h):
    if h < 10: return _CN_DIGITS[h]
    if h < 20: return "十" + (_CN_DIGITS[h % 10] if h % 10 else "")
    return _CN_DIGITS[h // 10] + "十" + (_CN_DIGITS[h % 10] if h % 10 else "")


_EN_ONES = ("zero one two three four five six seven eight nine ten eleven "
            "twelve thirteen fourteen fifteen sixteen seventeen eighteen "
            "nineteen").split()
_EN_TENS = {2: "twenty", 3: "thirty", 4: "forty", 5: "fifty"}


def _en_num59(n):
    if n < 20:
        return _EN_ONES[n]
    t, r = divmod(n, 10)
    return _EN_TENS[t] + ("-" + _EN_ONES[r] if r else "")


def _time_en(h, mm, ss):
    if mm == 0 and ss in (None, 0):
        return _en_num59(h) + " o'clock"
    s = _en_num59(h) + (" o " if 0 < mm < 10 else " ") + _en_num59(mm)
    if ss:
        s += " " + _en_num59(ss)
    return s


def normalize_times(text):
    def repl(m):
        h, mm = int(m.group(1)), int(m.group(2))
        ss = int(m.group(3)) if m.group(3) else None
        if not (0 <= h <= 23 and 0 <= mm <= 59) or (ss is not None and not 0 <= ss <= 59):
            return m.group(0)
        if not _cjk_adjacent(text, m.start(), m.end()):
            return _time_en(h, mm, ss)
        s = _hour_cn(h) + "点"
        if mm == 0:
            s += "零分" if ss else "整"
        else:
            s += ("零" if mm < 10 else "") + _int_to_cn(mm) + "分"
        if ss is not None and ss != 0:
            s += ("零" if ss < 10 else "") + _int_to_cn(ss) + "秒"
        return s
    return _TIME_RE.sub(repl, text)


_LONE_SURROGATE_RE = re.compile('[\ud800-\udfff]')


def normalize_symbols(text):
    text = _LONE_SURROGATE_RE.sub("", text)  # 孤代理编不成 UTF-8，会在编码步炸
    text = re.sub(r"—{2,}", "，", text)
    text = re.sub(r"–{2,}", "，", text)
    text = re.sub(r"[~～]+", "", text)
    text = re.sub(r"[/|]+", "，", text)
    text = re.sub(r"[（(【\[]", "，", text)
    text = re.sub(r"[）)】\]]", "，", text)
    text = re.sub(r"[*_`#+>]+", "", text)
    text = re.sub(r'["""\u2018\u2019\u300c\u300d\u300e\u300f]', "", text)
    text = re.sub(r"，{2,}", "，", text)
    text = re.sub(r"^[，\s]+", "", text)
    return text.strip()


# ---------------------------------------------------------------------------
# 多音字纠音（196 条，承自小米 OmniVoice 时代主人逐条纠正的库；载体从
# 「大写拼音+调号」换成 Qwen3-TTS 实测认的「小写带调拼音」——12-10 E:\tmp\poly_probe
# 实测：大写 CHONG2 被当字母念（时长 +56%），小写 chóng 正常）。
# 顺序敏感：必须排在 normalize_numbers 之后——数字归一化会造出「三十八行」这类词，
# 先成形再纠音。表内长词在前、单字兜底在后（自上而下 replace）。
# ---------------------------------------------------------------------------

_POLYPHONES = [
        ("三十八行", "三十八háng"),
        ("长上下文", "cháng上下文"),
        ("代码行", "代码háng"),
        ("第三行", "第三háng"),
        ("第二行", "第二háng"),
        ("长任务", "cháng任务"),
        ("长文件", "cháng文件"),
        ("长直", "cháng直"),
        ("一行", "一háng"),
        ("三行", "三háng"),
        ("两行", "两háng"),
        ("进行", "进xíng"),
        ("并行", "并xíng"),
        ("行为", "xíng为"),
        ("行动", "xíng动"),
        ("重估", "chóng估"),
        ("重做", "chóng做"),
        ("重写", "chóng写"),
        ("重放", "chóng放"),
        ("重来", "chóng来"),
        ("重构", "chóng构"),
        ("重样", "chóng样"),
        ("重算", "chóng算"),
        ("重编译", "chóng编译"),
        ("重编", "chóng编"),
        # 重装二声只保留具体组合(重装系统/重装软件等,见下方"重装"区);
        # 裸"重装"(军事重装旅/重装合成旅)须落到 ZHONG4 四声兜底, 故不在此加裸"重装"
        ("重核", "chóng核"),
        ("重试", "chóng试"),
        ("重跑", "chóng跑"),
        ("重拉", "chóng拉"),
        ("这行", "这háng"),
        # 口语里"行"读 xíng(可以/能干/动作)的常用短语,须排在通用"行→HANG2"之前优先匹配;
        # 写法:把"行"字本身替换成 XING2(别保留裸"行"字,否则被通用规则二次读成 háng)
        ("行不行", "xíng不xíng"),
        ("就行", "就xíng"),
        ("不行", "不xíng"),
        ("得行", "得xíng"),
        ("都行", "都xíng"),
        ("行吧", "xíng吧"),
        ("行吗", "xíng吗"),
        ("不太行", "不太xíng"),  # 09-21 主人纠正: 不太行(=不太可以)的"行"=xíng二声
        ("行不", "xíng不"),  # 09-30 主人纠正: "行不?"(=行不行,可以/能干)的"行"=xíng二声
        # 补充(09-17 主人纠正): 去重=chóng、运行=xíng; 须排在通用"行→HANG2"兜底之前
        ("去重", "去chóng"),
        ("运行", "运xíng"),
        # 补充(09-18 主人纠正): 上行/下行=xíng(股市涨跌方向), 须排在通用"行→HANG2"兜底之前
        ("上行", "上xíng"),
        ("下行", "下xíng"),
        # 补充(09-20 主人纠正): 可行/执行=xíng(可行性/执行=动作义), 须排在通用"行→HANG2"兜底之前
        ("可行", "可xíng"),
        ("执行", "执xíng"),
        # 补充(09-20 排查高频多音字,OmniVoice 易错):
        #   应用=应yìng四声 / 处理=处chǔ三声 / 调试·调整·调节=调tiáo二声
        #   更新·更换=更gēng一声 / 间隔=间jiàn四声
        ("应用", "yìng用"),
        ("处理", "chǔ理"),
        ("调试", "tiáo试"),
        ("调整", "tiáo整"),
        ("调节", "tiáo节"),
        ("更新", "gēng新"),
        ("更换", "gēng换"),
        ("间隔", "jiàn隔"),
        ("重新", "chóng新"),
        ("重建", "chóng建"),  # 09-21 主人纠正: 重建(再建一次)=chóng二声
        ("重测", "chóng测"),  # 09-21 主人纠正: 重测(再测一次)=chóng二声
        ("重组", "chóng组"),  # 09-22 主人纠正: 重组(重新组合)=chóng二声
        ("重启", "chóng启"),
        ("重编译", "chóng编译"),  # 09-22 主人纠正: 重编译(再编译一次)=chóng二声
        ("重下", "chóng下"),  # 09-22 主人纠正: 重下(重新下载)=chóng二声
        ("重进", "chóng进"),
        ("重考", "chóng考"),
        ("重庆", "chóng庆"),
        ("重温", "chóng温"),
        ("重燃", "chóng燃"),
        ("重头", "chóng头"),
        ("重配", "chóng配"),
        ("重拍", "chóng拍"),
        ("重安", "chóng安"),
        ("重生", "chóng生"),
        ("重设", "chóng设"),
        ("重叠", "chóng叠"),
        ("双重", "双chóng"),
        ("多重", "多chóng"),
        ("重读", "chóng读"),
        ("重返", "chóng返"),
        ("重逢", "chóng逢"),
        ("重合", "chóng合"),
        ("重回", "chóng回"),
        ("重了", "chóng了"),
        ("重练", "chóng练"),
        ("重置", "chóng置"),
        ("重弄", "chóng弄"),
        ("重名", "chóng名"),
        ("重买", "chóng买"),
        ("重播", "chóng播"),
        ("重报", "chóng报"),
        ("重打", "chóng打"),  # 12-21 主人纠正: 重打(再打/重打一遍)=chóng二声
        ("重汉化", "chóng汉化"),  # 12-21 主人纠正: 重汉化(重新汉化)=chóng二声
        ("重说", "chóng说"),  # 12-21 主人纠正: 重说(再说一遍)=chóng二声

        ("重复", "chóng复"),
        ("调研", "diào研"),
        # 量: 成交量/放量/量能/缩量 = liàng四声(股票高频,OmniVoice 易读 liáng);
        # 播报里 liáng(测量/量体温)极少, 单字兜底安全
        ("量", "liàng"),
        # 重装: 词级歧义——"重装系统/重装软件"(重新安装)= chóng二声, 须排在单字兜底之前;
        # 军事"重装旅/重装合成旅"等无专门条目 → 落到下面"重"ZHONG4兜底 = 四声, 正确
        ("重装系统", "chóng装系统"),
        ("重装软件", "chóng装软件"),
        ("重装驱动", "chóng装驱动"),
        ("重装电脑", "chóng装电脑"),
        # 09-23 主人纠正: 军事"重装旅/重装合成旅"=重型装备旅, "重"读 zhòng四声,
        # 必须排在裸"重装"二声之前(顺序replace长词先吃), 否则被裸"重装"吃成二声。
        ("重装合成旅", "zhòng装合成旅"),
        ("重装旅", "zhòng装旅"),
        # 09-23 主人纠正: 裸"重装/重抓/重定向"读 chóng二声(重新安装/重新抓取/重新定向),
        # 编程/股票语境里"重装"几乎都是 reinstall。
        ("重装", "chóng装"),
        ("重抓", "chóng抓"),
        ("重定向", "chóng定向"),
        # 重: zhòng 四声 = 重要/重量/严重/尊重/重装部队 (OmniVoice 易误读 zhǒng 三声)
        ("重发", "chóng发"),
        ("重连", "chóng连"),
        ("重开", "chóng开"),
        # 补充(09-21 主人纠正): 重开=chóng二声(重新开启)
        ("重载", "chóng载"),
        # ===== 09-22 主人补充: "行/形/刑"读 xing 二声的常见词(91个) =====
        ("穿行", "穿xíng"),
        ("践行", "践xíng"),
        ("实行", "实xíng"),
        ("试行", "试xíng"),
        ("施行", "施xíng"),
        ("直行", "直xíng"),
        ("之行", "之xíng"),
        ("无形", "无xíng"),
        ("强行", "强xíng"),
        ("情形", "情xíng"),
        ("恶行", "恶xíng"),
        ("同行", "同xíng"),
        ("通行", "通xíng"),
        ("推行", "推xíng"),
        ("也行", "也xíng"),
        ("隐形", "隐xíng"),
        ("圆形", "圆xíng"),
        ("我行", "我xíng"),
        ("平行", "平xíng"),
        ("品行", "品xíng"),
        ("爬行", "爬xíng"),
        ("阿行", "阿xíng"),
        ("飞行", "飞xíng"),
        ("发型", "发xíng"),
        ("方形", "方xíng"),
        ("发行", "发xíng"),
        ("放行", "放xíng"),
        ("风行", "风xíng"),
        ("奉行", "奉xíng"),
        ("更行", "更xíng"),
        ("还行", "还xíng"),
        ("弧形", "弧xíng"),
        ("环形", "环xíng"),
        ("航行", "航xíng"),
        ("横行", "横xíng"),
        ("举行", "举xíng"),
        ("矩形", "矩xíng"),
        ("畸形", "畸xíng"),
        ("看行", "看xíng"),
        ("开行", "开xíng"),
        ("廓形", "廓xíng"),
        ("苦行", "苦xíng"),
        ("快行", "快xíng"),
        ("刊行", "刊xíng"),
        ("流行", "流xíng"),
        ("旅行", "旅xíng"),
        ("履行", "履xíng"),
        ("另行", "另xíng"),
        ("例行", "例xíng"),
        ("力行", "力xíng"),
        ("乐行", "乐xíng"),
        ("陆行", "陆xíng"),
        ("龙行", "龙xíng"),
        ("立行", "立xíng"),
        ("厉行", "厉xíng"),
        ("朗行", "朗xíng"),
        ("侣行", "侣xíng"),
        ("真行", "真xíng"),
        ("罪行", "罪xíng"),
        ("暂行", "暂xíng"),
        ("再行", "再xíng"),
        ("字形", "字xíng"),
        ("智行", "智xíng"),
        ("知行", "知xíng"),
        ("现行", "现xíng"),
        ("先行", "先xíng"),
        ("限行", "限xíng"),
        ("修行", "修xíng"),
        ("行行", "xíngxíng"),
        ("行星", "xíng星"),
        ("西行", "西xíng"),
        ("行刑", "xíngxíng"),
        ("才行", "才xíng"),
        ("出行", "出xíng"),
        ("成行", "成xíng"),
        ("操行", "操xíng"),
        ("畅行", "畅xíng"),
        ("串行", "串xíng"),
        ("步行", "步xíng"),
        ("必行", "必xíng"),
        ("北行", "北xíng"),
        ("暴行", "暴xíng"),
        ("跛行", "跛xíng"),
        ("你行", "你xíng"),
        ("能行", "能xíng"),
        ("逆行", "逆xíng"),
        ("难行", "难xíng"),
        ("拟行", "拟xíng"),
        ("年行", "年xíng"),
        ("慢行", "慢xíng"),
        ("迷行", "迷xíng"),
        ("行", "háng"),
        ("重", "zhòng"),  # 09-23: 裸"重"兜底四声(重要/重量/严重/重装旅); 二声组合词已在上方
]


def normalize_polyphones(text):
    for _w, _p in _POLYPHONES:
        text = text.replace(_w, _p)
    return text


# ---------------------------------------------------------------------------
# 念读硬闸（2026-12-24 移植自 yache worker.py 的 strip_english @4302288）：
# 语义=主人 12-23 批准「中文为主」——英文字母/单词（GPU、Python、API）照念，
# 网址、文件路径、代码块、命令原文剥掉，防克隆嗓念到它们时串成英文嗓。
# 位置：normalize_all 内最先跑——下方 normalize_symbols 会把 / 和 | 换成逗号，
# 不在它之前剥，URL 的 :// 与路径的 / 全被吃掉，下面两条正则全部失明。
# ---------------------------------------------------------------------------

_ZH_STRIP_URL = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_ZH_STRIP_PATH = re.compile(
    r"[^\s\uff0c\u3002\uff1b\uff1a\u3001\uff01\uff1f\u2026\uff08\uff09\u300a\u300b\"'\u201c\u201d\u2018\u2019]*[\\/][^\s\uff0c\u3002\uff1b\uff1a\u3001\uff01\uff1f\u2026\uff08\uff09\u300a\u300b\"'\u201c\u201d\u2018\u2019]*")
_ZH_STRIP_FILE = re.compile(r"[A-Za-z][A-Za-z0-9_\-]*\.[A-Za-z][A-Za-z0-9_\-]*")
# 2027-01-01 补 12-23「命令原文剥掉」的欠账：--flag 不带斜杠不带点，上面三条全漏
# （01-01 16:07 实锤：--spec 2 等参数整串进嗓串音）。值只吃 = 后串或空格后的 ASCII 串。
_ZH_STRIP_FLAG = re.compile(
    r"--[A-Za-z][A-Za-z0-9_-]*(?:=[^\s\uff0c\u3002\uff1b\uff1a\u3001\uff01\uff1f\u2026]+| (?=[A-Za-z0-9])[A-Za-z0-9][A-Za-z0-9_./-]*)?")
_ZH_EMPTY_BRACKETS = re.compile(
    r"[\uff08(\[\{\u3010\u300a][\s\uff0c\u3001\u00b7\u2026\-]*[\)\uff09\]\}\u3011\u300b]")
_ZH_DUP_PUNCT = re.compile(
    r"([\uff0c\u3002\uff1b\uff1a\u3001\uff01\uff1f\u2026])[\uff0c\u3002\uff1b\uff1a\u3001\uff01\uff1f\u2026\s]*\1")


def strip_english(text):
    out = _ZH_STRIP_URL.sub(" ", text or "")
    out = _ZH_STRIP_PATH.sub(" ", out)
    out = _ZH_STRIP_FILE.sub(" ", out)
    out = _ZH_STRIP_FLAG.sub(" ", out)
    # 放宽版（yache 12-23）：英文单词不再剥、照念；只剥网址/路径/文件名。
    # 2027-01-01 起还剥命令行参数（_ZH_STRIP_FLAG）。
    out = _ZH_EMPTY_BRACKETS.sub("", out)
    out = re.sub(r"[ \t]{2,}", " ", out)
    out = _ZH_DUP_PUNCT.sub(r"\1", out)
    return out.strip()


def normalize_all(text):
    text = strip_english(text)  # 念读硬闸，必须先于 normalize_symbols 吃斜杠
    return normalize_polyphones(normalize_numbers(normalize_units(normalize_times(normalize_symbols(text)))))


# ---------------------------------------------------------------------------
# 切句（时间密集门：两个钟点绝不进同一次生成——1.7B talker 实测会漂）
# ---------------------------------------------------------------------------

_SENT_RE = re.compile(r'(?<=[。！？；…])\s*|(?<=[.!?\;])(?<!\.[a-z]\.)(?=\s|$)')

_TIMEY_RE = re.compile(
    r"\d{1,2}[:：]\d{2}"
    r"|[〇零一二两三四五六七八九十百]{1,4}点"
    r"|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|"
    r"thirty|forty|fifty|o'clock|o)\b", re.I)


def split_sentences(text):
    MAX_LEN = 60
    parts = _SENT_RE.split(text)
    out = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        if len(p) <= MAX_LEN and len(_TIMEY_RE.findall(p)) < 2:
            out.append(p)
            continue
        sub = re.split(r"(?<=[，,、：:;\n])", p)
        buf = ""
        for s in sub:
            if buf and (len(buf) + len(s) > MAX_LEN or
                        (_TIMEY_RE.search(buf) and _TIMEY_RE.search(s))):
                out.append(buf)
                buf = ""
            buf += s
        if buf.strip():
            out.append(buf.strip())
    return [s for s in out if s.strip()]


# ---------------------------------------------------------------------------
# 显存闸门（nvidia-smi 纯 stdlib；Windows GUI 子进程 CREATE_NO_WINDOW 坑实测保留）
# ---------------------------------------------------------------------------

def cuda_free_mib():
    cmd = ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"]
    err = None
    for _ in range(2):
        try:
            flags = 0x08000000 if os.name == "nt" else 0
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=5, creationflags=flags)
            if r.returncode == 0:
                line = r.stdout.strip().splitlines()[0] if r.stdout.strip() else ""
                if line:
                    return int(line)
            else:
                err = (r.stderr or "").strip()[:120] or "exit %s" % r.returncode
        except FileNotFoundError:
            return None
        except Exception as exc:
            err = str(exc)[:120]
    if err:
        _log("nvidia-smi unavailable: " + err)
    return None


def _has_cuda_dlls():
    d = _dll_dir()
    return os.path.isfile(os.path.join(d, "ggml-cuda.dll")) and os.path.isfile(os.path.join(d, "cublas64_12.dll"))


def resolve_backend(device=None):
    """auto 档的 backend 判定：没 CUDA dll 一律 CPU（硬闸）；显存 < 闸门也 CPU（静默爬行比诚实 CPU 糟）；
    VA_TTS_BACKEND 可硬覆盖。3800MiB 闸门 = 1528MiB 模型实测 + 激活 + 余量。
    11-28 实测教训：闸门只量瞬时空闲，会被「刚释放还没回收」的瞬时值骗到（释放后 0.5s 内测出 2.2G
    判 CPU）——所以 CPU 判定要过确认期：连续两次、隔 1.5s 都低才落 CPU，一次低一次高按 GPU 走。"""
    if device == "cpu":
        return "cpu"
    if not _has_cuda_dlls():
        return "cpu"
    if device == "cuda":
        return "cuda"
    forced = os.environ.get("VA_TTS_BACKEND", "").strip().lower()
    if forced == "cpu":
        return "cpu"
    if forced == "cuda":
        return "cuda"
    gate = int(os.environ.get("VA_TTS_MIN_FREE_MIB", "3800"))
    free = cuda_free_mib()
    if free is None:
        return "auto"
    if free >= gate:
        return "cuda"
    time.sleep(1.5)
    free2 = cuda_free_mib()
    if free2 is None or free2 >= gate:
        return "cuda"
    _log("VRAM low twice (%d/%d MiB < %d)，落 CPU" % (free, free2, gate))
    return "cpu"


# ---------------------------------------------------------------------------
# 模型文件解析（DSH 版按 HF 命名约定扫文件名，不做 GGUF 元数据扫描——下载命名我们自己钉死）
# ---------------------------------------------------------------------------

_TALKER_RE = re.compile(r"^qwen-talker-(0\.6b|1\.7b)-(base|customvoice|voicedesign)-(Q4_K_M|Q8_0)\.gguf$", re.I)
_QUANT_PREF = ["Q8_0", "Q4_K_M"]


def resolve_files(spec):
    """(talker, tokenizer, quant)。spec.quant 空 = 按空闲显存自动挑（够闸门 Q8_0，否则 Q4_K_M）。"""
    mdir = os.path.join(BASE_DIR, "models") if BASE_DIR else ""
    if not mdir or not os.path.isdir(mdir):
        raise ValueError("模型目录不存在：%s" % (mdir or "(QWEN3_TTS_BASE_DIR 没设)"))
    variant = str(spec.get("variant") or "base").lower()
    want_q = str(spec.get("quant") or "").strip().upper() or None
    # 主人 m01087/m02174：面板可选「变体·尺寸」，spec.model_size 指定就只认那个尺寸（0.6b/1.7b），空=优先 1.7b。
    want_size = str(spec.get("model_size") or "").strip().lower() or None
    found = {}
    for f in os.listdir(mdir):
        m = _TALKER_RE.match(f)
        if m and m.group(2).lower() == variant and (not want_size or m.group(1).lower() == want_size):
            size, quant = m.group(1).lower(), m.group(3).upper()
            found.setdefault((size, quant), f)
    if not found:
        raise ValueError("模型目录里没有 %s%s 变体的 .gguf（放进 %s 再来）"
                         % (variant, ("·" + want_size) if want_size else "", mdir))
    if want_q is None:
        free = cuda_free_mib()
        backend = resolve_backend(spec.get("device"))
        want_q = "Q8_0" if (backend != "cpu" and free and free >= 3800) else ("Q8_0" if backend == "cpu" else "Q4_K_M")
        # CPU 档 Q8 也不小但 CPU 内存通常够；GPU 档显存不足时挑 Q4 保流畅
        if backend != "cpu" and free and free < 3800:
            want_q = "Q4_K_M"
    for size in ([want_size] if want_size else ("1.7b", "0.6b")):
        for q in ([want_q] + [x for x in _QUANT_PREF if x != want_q]):
            f = found.get((size, q))
            if f:
                tok = "qwen-tokenizer-12hz-%s.gguf" % q
                if not os.path.isfile(os.path.join(mdir, tok)):
                    continue
                return os.path.join(mdir, f), os.path.join(mdir, tok), q
    raise ValueError("没有 %s 量化可用的 talker+tokenizer 对（目录里有: %s）"
                     % (want_q, ", ".join(sorted("%s·%s" % k for k in found))))


# ---------------------------------------------------------------------------
# 音色 spec（VA_VOICE_JSON 优先；裸名字按 QWEN3_TTS_REGISTRY 解析）
# ---------------------------------------------------------------------------

def load_spec():
    raw = os.environ.get("VA_VOICE_JSON", "").strip()
    spec = {}
    if raw:
        try:
            spec = json.loads(raw)
        except ValueError as exc:
            raise ValueError("VA_VOICE_JSON 不是合法 JSON: %s" % exc)
        if not isinstance(spec, dict):
            raise ValueError("VA_VOICE_JSON 必须是 JSON 对象")
    kind = str(spec.get("kind") or "clone").lower()
    spec["kind"] = kind if kind in ("clone", "speaker", "design") else "clone"
    spec.setdefault("variant", "base")
    spec.setdefault("quant", None)
    spec.setdefault("device", None)
    if spec["kind"] == "clone" and not str(spec.get("ref_audio") or "").strip():
        reg_path = os.environ.get("QWEN3_TTS_REGISTRY", "").strip()
        reg = {}
        if reg_path and os.path.exists(reg_path):
            try:
                with open(reg_path, encoding="utf-8") as rf:
                    reg = json.load(rf)
            except Exception as exc:
                raise ValueError("音色库读不动：%s（%s）" % (exc, reg_path))
        voices = reg.get("voices") if isinstance(reg.get("voices"), dict) else {}
        vid = str(spec.get("voice") or "").strip() or str(reg.get("default") or "")
        entry = voices.get(vid)
        if not isinstance(entry, dict):
            avail = ", ".join(sorted(voices)) or "（空）"
            raise ValueError("音色 '%s' 不在库里 — 可用: %s（%s）" % (vid or "(未设)", avail, reg_path or "(registry 未设)"))
        spec["voice"] = vid
        spec["ref_audio"] = os.path.expanduser(str(entry.get("ref_audio") or ""))
        spec["ref_text"] = str(entry.get("ref_text") or "").strip()
    if spec["kind"] == "clone":
        ra = str(spec.get("ref_audio") or "")
        if not ra or not os.path.isfile(ra):
            raise ValueError("克隆音色参考音频不存在：%s" % (ra or "(未设)"))
        spec["ref_audio"] = ra
    return spec


# ---------------------------------------------------------------------------
# 模型装载/释放（懒载、每请求后放显存；换 spec 换载）
# ---------------------------------------------------------------------------

_model = None
_model_key = None
_LAST_BACKEND = None
_CPU_STICKY = False
# 常驻模型对应的「逻辑音色」身份与量化：连发时只要音色没换（variant/size/voice/speaker/instruct 不变），
# 就沿用常驻模型，不因 strata 瞬时吃显存让 resolve_files 改挑 Q4/Q8 而反复重载（主人 m03167/m03168）。
_model_spec_id = None
_model_quant = None
_model_lock = threading.Lock()


def get_model(spec):
    global _model, _model_key, _LAST_BACKEND, _model_spec_id, _model_quant
    spec_id = (str(spec.get("variant") or "base").lower(), str(spec.get("model_size") or "").lower(),
               spec.get("voice"), spec.get("speaker"), spec.get("instruct"))
    with _model_lock:
        # 会话常驻：音色没换就沿用常驻模型（连其量化/后端一起），strata 瞬时吃显存不再触发 CUDA↔CPU 抖动重载。
        # 真 OOM 由 gen_with_fallback 置 _CPU_STICKY 后才走下面重判；换音色/尺寸才重载（主人 m03167/m03168）。
        if _model is not None and not _CPU_STICKY and _model_spec_id == spec_id:
            return _model, _model_quant
    talker, tokenizer, quant = resolve_files(spec)
    backend = "cpu" if _CPU_STICKY else resolve_backend(spec.get("device"))
    key = (talker, tokenizer, backend)
    with _model_lock:
        if _model is not None and _model_key != key:
            _release_locked()
        if _model is None:
            t = time.time()
            _bootstrap_path()
            dd = _dll_dir()
            if os.path.isdir(dd):
                _preload_dlls(dd)
                if hasattr(os, "add_dll_directory") and dd not in _DLL_DIRS_ADDED:
                    try:
                        os.add_dll_directory(dd)
                        _DLL_DIRS_ADDED.add(dd)
                    except OSError:
                        pass
            from faster_qwen3_tts import FasterQwen3TTS
            if backend == "cpu":
                os.environ["GGML_BACKEND"] = "CPU"
            elif backend == "cuda":
                os.environ["GGML_BACKEND"] = "CUDA0"
            else:
                os.environ.pop("GGML_BACKEND", None)
            _log("backend=%s quant=%s dll=%s" % (backend, quant, dd))
            _model = FasterQwen3TTS.from_pretrained(
                os.path.dirname(talker) or ".",
                backend="ggml",
                gguf_talker_path=talker,
                gguf_codec_path=tokenizer,
                local_files_only=True,
            )
            _model_key = key
            _model_spec_id = spec_id
            _model_quant = quant
            _LAST_BACKEND = backend
            _log("model loaded %.1fs" % (time.time() - t))
    return _model, quant


def _release_locked():
    global _model, _model_key
    if _model is None:
        return
    t = time.time()
    try:
        rt = getattr(_model, "runtime", None)
        if rt is not None and hasattr(rt, "close"):
            rt.close()  # C 层 qt_free，显存真还给系统
    except Exception as e:
        _log("close warn: %s" % e)
    _model = None
    _model_key = None
    gc.collect()
    _log("model released %.1fs" % (time.time() - t))


def release_model():
    with _model_lock:
        _release_locked()


# ---------------------------------------------------------------------------
# 合成（质量闸门 + 复读守门 + GPU 失败 CPU 阶梯，经验全继承）
# ---------------------------------------------------------------------------

def quality_ok(audio, sr):
    import numpy as np
    if len(audio) == 0:
        return False
    if len(audio) < sr * 0.05:
        return False
    if float(np.mean(np.abs(audio) < 0.005)) > 0.85:
        return False
    rms = float(np.sqrt(np.mean(audio ** 2)))
    if rms < 0.003 or rms > 0.8:
        return False
    if float(np.mean(np.abs(audio) > 0.95)) > 0.3:
        return False
    return True


def trim_leading_silence(audio, sr):
    import numpy as np
    if len(audio) > sr * 0.5:
        rms_win = int(sr * 0.05)
        rms = np.array([np.abs(audio[i:i + rms_win]).mean() for i in range(0, len(audio) - rms_win, rms_win)])
        voiced = np.where(rms > 0.005)[0]
        if len(voiced) > 0:
            start = int(voiced[0] * rms_win)
            if start > 0:
                return audio[start:]
    return audio


def gen_sentence(spec, sent, lang_hint=""):
    import numpy as np  # noqa: F401  (engine path warm; keep parity)
    temp = float(spec.get("temperature") or TEMPERATURE)
    # 语言标随 host 捎来的 uiLang 走；没捎才按句子文字检测
    lang = _LANG_TAG.get(str(lang_hint or "").strip().lower())
    if not lang:
        if _KANA_RE.search(sent):
            lang = "Japanese"
        else:
            lang = "Chinese" if _CJK_RE.search(sent) else "English"  # 语言标随句子文字走（11-20 国际化实锤）
    # DSH 实测教训（11-28 CPU 档）：EOS 漏发时固定 480 token 会一路循环到顶（22 字句吐 38.4s 废话）。
    # 按句子长度给生成封顶：est*2.2 秒的帧数，最少 48 帧最多 480——EOS 正常时提前停，漏发时截断废话。
    cap_tokens = int(min(480, max(48, est_speech_seconds(sent) * 12.5 * 2.2)))
    common = dict(language=lang, temperature=temp, do_sample=True,
                  top_p=0.85, max_new_tokens=cap_tokens, repetition_penalty=1.05)
    kind = spec.get("kind")
    if kind == "speaker":
        return _model_gen(kind="speaker", sent=sent, spec=spec, common=common)
    if kind == "design":
        return _model_gen(kind="design", sent=sent, spec=spec, common=common)
    ref_text = (spec.get("ref_text") or "").strip() or None
    M, _ = get_model(spec)
    result = M.generate_voice_clone(text=sent, ref_audio=spec["ref_audio"], ref_text=ref_text, **common)
    return result[0][0], result[1]


def _model_gen(kind, sent, spec, common):
    M, _ = get_model(spec)
    if kind == "speaker":
        result = M.generate_custom_voice(text=sent, speaker=(spec.get("speaker") or "").strip(), **common)
    else:
        result = M.generate_voice_design(text=sent, instruct=(spec.get("instruct") or "").strip(), **common)
    return result[0][0], result[1]


# 2026-12-12（主人批准修复三，与 Hermes 侧同款）：阶梯转 CPU 只认显存/
# 后端可用性错误——OOM、cuda 错误、backend 初始化失败。文件锁、模型小
# 毛病等瞬时异常直接上抛，不再把整个进程永久钉在 CPU 上。
_GPU_FAIL_MARKERS = (
    "out of memory",
    "cuda",
    "alloc",
    "no ggml backend",
    "backend_init failed",
)


def _is_gpu_failure(exc):
    """True only for GPU resource/availability errors (see _GPU_FAIL_MARKERS)."""
    if isinstance(exc, MemoryError):
        return True
    # WinError 206（文件名/扩展名太长）是 DLL 目录列表溢出的路径类错误，不是 GPU 失败——
    # 哪怕报错路径里恰好带着 "cuda" 字样（yache-cuda），12-31 事故实锤。
    if isinstance(exc, OSError) and getattr(exc, "winerror", None) == 206:
        return False
    msg = str(exc).lower()
    return any(m in msg for m in _GPU_FAIL_MARKERS)


def gen_with_fallback(spec, sent, lang_hint=""):
    """GPU 生成失败 → 本进程落 CPU 阶梯（不来回抖）；数据错直接抛。

    2026-12-12（主人批准修复三，与 Hermes worker 逐字对齐）：转 CPU
    只认 _is_gpu_failure 判定的显存/后端可用性错误；瞬时非 GPU 异常
    直接上抛；首载失败（_LAST_BACKEND 为 None）也进阶梯。
    """
    global _CPU_STICKY
    for attempt in (1, 2):
        try:
            return gen_sentence(spec, sent, lang_hint)
        except ValueError:
            raise
        except Exception as exc:
            if (attempt == 1 and (_LAST_BACKEND or "") != "cpu"
                    and _is_gpu_failure(exc)):
                _CPU_STICKY = True
                with _model_lock:
                    _release_locked()
                import traceback
                _log("GPU 生成失败(%s)，本进程转 CPU 重试\n%s环境: cwd=%s PATHlen=%d DLL=%s"
                     % (exc, traceback.format_exc(), os.getcwd(),
                        len(os.environ.get("PATH", "")), _dll_dir()))
                continue
            import traceback
            _log("gen 失败上抛(%s)\n%s环境: cwd=%s PATHlen=%d DLL=%s"
                 % (exc, traceback.format_exc(), os.getcwd(),
                    len(os.environ.get("PATH", "")), _dll_dir()))
            raise


def est_speech_seconds(sent):
    han = sum(1 for ch in sent if "\u4e00" <= ch <= "\u9fff")
    return max(1.5, han * 0.30 + (len(sent) - han) * 0.07)


def gen_guarded(spec, sent, lang_hint=""):
    """复读守门：超预算 2 倍+1.5s 判循环，重抽一次取较短者（正常念读永远碰不到，零误杀）。
    两次都超（EOS 漏发被封顶截断）时裁到预算内——留废话尾巴不如干脆剪掉。"""
    import numpy as np
    audio, sr = gen_with_fallback(spec, sent, lang_hint)
    dur = np.asarray(audio).size / max(sr, 1)
    cap = est_speech_seconds(sent) * 2.0 + 1.5
    if dur > cap:
        _log("loop-guard: %.1fs 超预算 cap %.1fs，重抽: %r" % (dur, cap, sent[:50]))
        a2, sr2 = gen_with_fallback(spec, sent, lang_hint)
        if np.asarray(a2).size / max(sr2, 1) < dur:
            audio, sr = a2, sr2
        dur = np.asarray(audio).size / max(sr, 1)
        if dur > cap:
            keep = int(cap * sr)
            _log("loop-guard: 重抽仍 %.1fs，裁到 cap %.1fs" % (dur, cap))
            audio = audio[:keep]
    return audio, sr


def gen_safe(spec, sent, lang_hint=""):
    """正式合成：复读守门 + 质量闸门重抽一次 + 掐头静音。server/preview 都走这一个口。"""
    audio, sr = gen_guarded(spec, sent, lang_hint)
    audio = trim_leading_silence(audio, sr)
    if not quality_ok(audio, sr):
        _log("质量闸门没过，重抽一次: %r" % sent[:50])
        audio, sr = gen_guarded(spec, sent, lang_hint)
        audio = trim_leading_silence(audio, sr)
    return audio, sr


# ---------------------------------------------------------------------------
# --server：常驻流式服务
# ---------------------------------------------------------------------------

def server_loop():
    import numpy as np
    try:
        import librosa
    except ModuleNotFoundError:
        librosa = None  # 0.95x 拉缓是锦上添花，缺了绝不杀链路（11-19 新机审计）

    print("READY", flush=True)  # 模型懒载：READY 快，坏 spec 也只回 error 不杀进程

    last_activity = [time.time()]
    # 会话常驻定时器（对齐 Hermes）：每请求结束排一个 SESSION_TIMEOUT 秒后释放模型的一次性定时器；
    # 下一请求进来就取消它（模型留着复用）。定时器只在主线程空闲时触发，绝不在合成中途放显存。
    _release_timer = [None]
    _busy = [False]

    def _do_release():
        if _busy[0]:
            return  # 还在合成：别放显存，本请求结束时会重新排程
        release_model()

    def schedule_release():
        if _release_timer[0] is not None:
            _release_timer[0].cancel()
        t = threading.Timer(SESSION_TIMEOUT, _do_release)
        t.daemon = True
        t.start()
        _release_timer[0] = t

    def cancel_release():
        if _release_timer[0] is not None:
            _release_timer[0].cancel()
            _release_timer[0] = None

    def idle_watchdog():
        while True:
            time.sleep(10)
            if time.time() - last_activity[0] > IDLE_TIMEOUT:
                _log("idle timeout, exiting")
                os._exit(0)

    threading.Thread(target=idle_watchdog, daemon=True).start()

    for raw_line in sys.stdin.buffer:
        last_activity[0] = time.time()
        cancel_release()  # 新请求进来：取消待释放定时器，模型留着复用（连发不重载）
        try:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError:
                print(json.dumps({"type": "error", "msg": "bad json"}), flush=True)
                continue
            text = normalize_all(req.get("text", ""))
            req_id = req.get("id", 0)
            lang_hint = str(req.get("lang") or "")
            # 主人 m02795 定案：念「主动搭话」这种一句话的场景带 release=1，本请求结束当场退显存，
            # 不等 SESSION_TIMEOUT 常驻（300 秒常驻是正常回话用的，别混）。
            release_now = bool(req.get("release"))
            vram_before = cuda_free_mib()
            if not text:
                print(json.dumps({"type": "done", "id": req_id}), flush=True)
                continue
            try:
                spec = load_spec()  # 每请求重读：面板换音色/档位下一句就生效，不用重开 worker
            except Exception as exc:
                print(json.dumps({"type": "error", "id": req_id, "msg": str(exc)}), flush=True)
                continue
            _busy[0] = True
            sentences = split_sentences(text) or [text]
            for si, sent in enumerate(sentences):
                try:
                    audio, sr = gen_safe(spec, sent, lang_hint)
                    if librosa is not None and len(audio) > sr * 0.1:
                        audio = librosa.effects.time_stretch(audio, rate=0.95)
                    pcm16 = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
                    del audio
                    b64 = base64.b64encode(pcm16.tobytes()).decode("ascii")
                    del pcm16
                    print(json.dumps({"type": "pcm", "id": req_id, "sample_rate": int(sr), "data": b64}), flush=True)
                    del b64
                except Exception as e:
                    print(json.dumps({"type": "error", "id": req_id, "msg": str(e)}), flush=True)
            print(json.dumps({"type": "done", "id": req_id}), flush=True)
        finally:
            # 会话常驻（对齐 Hermes）：本请求结束排 SESSION_TIMEOUT 秒定时器，静默到点才释放显存；
            # 连发时下一句进来会 cancel_release 取消它，模型常驻复用，不再每句重载跟 strata 抢显存。
            _busy[0] = False
            # 主人 m02795：带 release=1 的请求（主动搭话）念完当场退，不排常驻定时器；
            # 主人 m02800 还要真实显存数：合成前后各测一次 nvidia-smi，差值就是这一句的开销。
            if release_now:
                release_model()
                schedule_release()
            else:
                schedule_release()
            try:
                vram_after = cuda_free_mib()
                if vram_before is not None and vram_after is not None:
                    _log("vram %d -> %d MiB (used %d) release=%s"
                         % (vram_before, vram_after, max(0, vram_before - vram_after),
                            "now" if release_now else "after %.0fs" % SESSION_TIMEOUT))
            except Exception:
                pass


# ---------------------------------------------------------------------------
# --preview：一次性试听（草稿 spec 内存出 wav，不落盘）
# ---------------------------------------------------------------------------

def preview_loop():
    print("READY", flush=True)
    raw = sys.stdin.buffer.readline().decode("utf-8", errors="replace")
    if not raw.strip():
        print(json.dumps({"ok": False, "error": "stdin 空：没收到 {\"text\"} 请求行"}), flush=True)
        return
    try:
        req = json.loads(raw) or {}
        text = normalize_all((req.get("text") or "").strip())
        lang_hint = str(req.get("lang") or "")
        if not text:
            raise ValueError("empty text")
        spec = load_spec()
        t0 = time.time()
        audio, sr = gen_safe(spec, text, lang_hint)
        import numpy as np
        a = np.asarray(audio, dtype=np.float32)
        peak = float(np.max(np.abs(a))) if a.size else 0.0
        if peak > 0:
            a = a * (0.95 / peak)
        pcm16 = np.clip(a * 32767.0, -32768, 32767).astype(np.int16)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(int(sr))
            wf.writeframes(pcm16.tobytes())
        print(json.dumps({"ok": True,
                          "wav_b64": base64.b64encode(buf.getvalue()).decode("ascii"),
                          "sample_rate": int(sr),
                          "seconds": round(len(a) / float(sr), 2),
                          "elapsed": round(time.time() - t0, 1)},
                         ensure_ascii=False), flush=True)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), flush=True)
    finally:
        release_model()


# ---------------------------------------------------------------------------
# --list-speakers：载 CustomVoice 模型，吐内置音色名单（主人 m01087/m02174）
# ---------------------------------------------------------------------------

def list_speakers():
    try:
        raw = os.environ.get("VA_VOICE_JSON", "").strip()
        spec = {}
        if raw:
            try:
                spec = json.loads(raw)
            except ValueError:
                spec = {}
        if not isinstance(spec, dict):
            spec = {}
        spec["variant"] = "customvoice"  # 内置音色只有 CustomVoice 模型带
        M, _ = get_model(spec)
        fn = getattr(M, "get_supported_speakers", None)
        if fn is None:
            inner = getattr(M, "model", None)
            fn = getattr(inner, "get_supported_speakers", None) if inner is not None else None
        speakers = list(fn()) if fn is not None else []
        print(json.dumps({"ok": True, "speakers": [str(s) for s in speakers]}, ensure_ascii=False), flush=True)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), flush=True)
    finally:
        release_model()


if __name__ == "__main__":
    if "--server" in sys.argv:
        server_loop()
    elif "--preview" in sys.argv:
        preview_loop()
    elif "--list-speakers" in sys.argv:
        list_speakers()
    else:
        print("Usage: dsh_worker.py [--server | --preview | --list-speakers]")
        sys.exit(1)
