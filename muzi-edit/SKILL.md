---
name: muzi-edit
description: 牧子剪辑 —— 「已有素材 → 干净成片」的通用文本驱动剪辑链路。用 ASR 逐字时间戳定剪点，删口误/重复/废话 → 段尾垫回气口 → 统一倍速 → 导演层画面编排（漂浮动效 / 人物缩圆窗 / 上素材）→ 上字幕 → 出封面，再对成片反向校验（重复/半句/口水/要点/字体）。当需要「剪一条口播视频」「把这段录制素材剪干净」「去掉口误和停顿」「给口播加字幕」「加动效」「人物缩成圆窗」「上画面」「导演层」「粗剪」「精剪」「垫气口」「统一倍速」「检查剪干净没有」时使用。不生成视频、不写文案、不发布。
version: 1.5.0
display_name: 牧子剪辑
display_name_en: Muzi Edit
description_zh: "已有素材到成片的通用剪辑链路：素材体检 → 抽音频 → ASR（长素材自动分段）→ 逐字定界 → 拼接垫气口 → 去静音/统一倍速 → 导演层（三档版式 + 9 类镜头 + 素材匹配）→ 字幕重映射 → 烧字幕 → 封面 → 成片反向校验。剪点可审计 + 成片五条判据 + 版式过渡单调性，三个必踩坑做成机器闸门。"
description_en: "A generic, text-driven editing pipeline that turns existing footage into a clean cut: probe, audio extract, chunked ASR, word-level cut planning with a machine fingerprint, join-with-breath-padding, silence trim and speed normalization, an optional director layer (three layout tiers, nine shot types, asset matching), subtitle remap, burn-in, cover, and a reverse check on the finished cut (V1-V5) plus transition monotonicity."
agent_created: true
---

# 牧子剪辑 —— 已有素材 → 成片（通用剪辑链路）

> **一句话**：手里**已经有**录好的口播素材（真人出镜 / 手机拍 / 录屏），用「逐字时间戳」而不是「人手估秒数」把它剪干净，**再用成片反向校验证明真的剪干净了**；需要「看得下去」时加**导演层**。

## 零、标准执行顺序（2026-11-02 定 · 新任务默认按这条走）

> 这一节是**默认路径**，不需要每次重新商量、也不需要再问「要不要做动效」。
> 任一步闸门 FAIL ⇒ **停在那一步修完再往下**，⛔ 不降级、不跳过、不带着已知缺陷往下游走。

### 两条路线

| 路线 | 什么时候走 | 步骤 |
|---|---|---|
| **A 纯剪辑** | 素材本来就是「说清楚一件事」，不需要画面辅助（会议记录、纯叙事） | 1→2→3→4→5→6→7→8→**10**→11→12 |
| **B 带导演层**（**默认**） | 口播片里出现：要点、对比、数字、清单、证据（客户反馈/后台/录屏） | 1→2→3→4→5→6→7→8→**9**→10→11→12 |

判据只有一句：**这条片子有没有「值得上画面」的内容**。有就走 B —— 上画面不是为了炫技，是为了让人在一堆同类口播里**停下来**。

### 九步实打（路线 B）

| # | 动作 | 命令 | 过什么闸 | 产物 |
|---|---|---|---|---|
| 1 | 素材体检 | `probe.js` | 有音轨才往下（无音轨直接停） | 时长/分辨率 |
| 2 | 抽音频 | `extract_audio.js` | 16k 单声道 PCM | `audio.wav` |
| 3 | ASR | `asr_full.js`（>150s 必用） | 末句 `end_time` ≈ 素材时长 | `raw_asr.json` |
| 4 | 字级定剪点 | `plan_cut_by_words.js` | 看清 `--suggest` 再写 remove.json | `segments.json` + **`cut_plan_meta.json`** |
| 5 | 拼接垫气口 | `build_join.js` | 无气口 WARN | `joined.mp4` |
| 6 | 去静音/倍速 | `trim_silence.py` | 成片时长 ≈ 拼接 ÷ 倍速（±1s） | `body.mp4` + `keeps.json` |
| 7 | 字幕重映射 | `remap_asr_by_keeps.js` | ⛔ 不给下游传 `--slice` | `asr_new.json` |
| 8 | 生成字幕 | `asr_to_ass.js` | 无单字落行、无拆词 | `subtitles.ass` |
| **9a** | **出编排** | `plan_director.js --dry` | 分镜表**人看过一遍** | 屏上表 |
| **9b** | **改写文案 + 过闸** | `validate_director.js` | **D0–D9 全 PASS**（缺一即停） | `director_plan.json` + `director_validate.json` |
| **9c** | **渲染** | `render_director.js --seg` → 整片 | 预览帧：漂浮条不压脸、圆窗不裁脸 | `director.mp4` |
| **9d** | **过渡自检** | `check_transition.js` | **每个切点 PASS**（不许「亮→暗→亮」） | 控制台 |
| 10 | 烧字幕 | `subs_avoid_pip.js` → `burn_subs.js` | 缩人段字幕抬到 896 | **成片** |
| 11 | 封面 | `make_cover.py` | 文件名带日期 | `cover_*.jpg` |
| 12 | 反向校验 | `cut_verify.js` | **V1–V5 全过**、时长差 ≤3s | `cut_verify.json` |

### 三条不动摇的红线

1. **改过 `director_plan.json` 就必须重跑 `validate_director.js`** —— 校验产物带 `planMd5` 指纹，plan 一改指纹即失效，下游预检的 H3 会拒收。
2. **渲完必须跑 `check_transition.js`** —— 「缩两次、闪两次」肉眼在 100 秒成片上很难稳定发现，机器一量就露。**8 处切点 8 个 PASS** 才叫过渡做对了。
3. **字幕永远最后烧**，且缩人段先过 `subs_avoid_pip.js`。人物缩小的时候字幕**不能**跟着缩 —— 所以导演层的输入必须是**无字幕 body**。

### 时间预算（本机实测 720×1280 / 30fps / 100 秒片）

| 环节 | 耗时 | 备注 |
|---|---|---|
| 1–8 剪辑 + 字幕 | 10–20 分钟 | ASR 单次约 2 分钟 |
| 9c 导演层渲染（整片） | **单项约 40 分钟 / 并发约 14 分钟** | 约 2 秒/帧；并发取决于内存，**排期按 40 分钟算** |
| 9c 单段重渲（`--seg`） | 1–3 分钟 | 所以「改一段」永远优于「重渲整片」 |
| 10 烧字幕 | 3–6 分钟 | |
| 12 反向校验（重跑 ASR） | 4–5 分钟 | |

🔴 **排期按最慢的算**：`--seg` 预览 8 秒（约 30 秒）能省掉 40 分钟白渲，这一步**不是可选项**。

## 一、这个 skill 干什么、不干什么

| | 内容 |
|---|---|
| **干** | 删口误 / 重复 / 废话 → **段尾垫回气口** → 统一倍速 → **导演层画面编排** → 字幕（重映射 + 烧录）→ 封面 → **成片反向校验** |
| **不干** | ⛔ **不生成视频**（文生视频 / 图生视频）｜⛔ 不写文案（文案是素材里那个人**自己说的话**）｜⛔ 不发布（上传/多平台发布属发布链路） |

**适用素材**：真人出镜口播、手机随手拍、录屏讲解、会议发言 —— 任何「有人说话、需要剪干净」的素材。
**不适用**：需要从零生成画面的场景（那是生成式视频产线的事）。

## 二、设计原则：为什么不是「手敲时间点」

核心只有一条 —— **逐字定界**：剪点一律由 ASR 的**字级时间戳**生成，保留区间 = `第 i 字起点 → 第 j 字终点`，边界天生落在字缝上，**不可能切进字里**。

手敲秒数区间有三个必踩的坑（都已固化成机器检查，不靠人记得）：

| # | 坑 | 后果 | 被谁拦下 |
|---|---|---|---|
| 1 | 区间画粗 | 把「呃 / 嗯 / 诶」这类口水词一起包进去 | `plan_cut_by_words.js --suggest` 先列候选 |
| 2 | 边界落在半个词组上 | 切掉「但是 / 发布到」这种半截话 | 逐字定界（边界只在字缝） |
| 3 | **气口加在段首** | 段尾正好落在 ASR 的 `word.end` 上，而**字级时间戳与真实音频有 0.05–0.38s 误差** → 字尾收音/换气被剃掉，听起来像「正常语气被剪了」 | 气口改为**段尾**垫；`build_join.js` 自检气口是否真的存在 |

🔴 **第 3 条是本 skill 最值钱的一条**：气口必须在**拼接**那一步就垫进去。
硬切的 joined 里段间静音 = 0，**之后再怎么调 trim 的 gap 参数都留不出气口 —— 没有静音可留**。

## 三、三道硬闸（本 skill 的核心防线）

> **「100% 不出错」的真实含义**：不是保证一次剪对，是**保证错的东西发不出去**。

| 闸 | 拦什么 | 判据 | 逃逸 |
|---|---|---|---|
| **H1 剪点可审计** | `segments.json` 被人手改 | `plan_cut_by_words.js` 落 `cut_plan_meta.json`（`_source` + segments 的 **md5**）；改一个数 md5 就对不上 | 无。**必须**由脚本生成 |
| **H2 成片反向校验** | 剪了但没剪干净（口误 / 重复 / 半句还在） | 对**成片**重跑 ASR → `cut_verify.js` 五条判据全过；记录时长与成片差 ≤3s | 无。FAIL 就是不能交付 |
| **H3 动效 / 导演层** | 该做的画面没做，或做了但文案是半句 | 下游发布流程比对 `director_validate.json`（`status=PASS` + `planMd5` 与当前 plan 一致）或旧的 `motion_entry.json` + `fx*.webm` | 场景确实不适合做时写 `skipReason` 留证 |

### `cut_verify.js` 五条判据

| # | 判据 | 抓什么 |
|---|---|---|
| **V1** | 重复 | 字级滑动扫描：叠字 / 短语重复 / 改口重说（两遍间隔 ≥0.20s 气口 + 中间最多夹 6 字 + n≤8 字） |
| **V2** | 半句 | 句末落在连词/副词上，如「……确实」「……然后」 |
| **V3** | 口水词 | 呃 / 嗯 / 额 残留 |
| **V4** | 要点覆盖 | `--keep-list keep.json`：该保留的必须保留，缺一条 FAIL（防「剪干净了但也把话剪没了」） |
| **V5** | 字体样式 | 比对 ASS `Style:` 行的字体 / 颜色 / 倾斜 / 描边 / 阴影；**权威值来自 `--profile`，不传则只 WARN 不 FAIL**（本 skill 不含任何账号数据） |

🔴 **为什么闸门放在成片出口而不是剪辑入口**：剪辑是「正向」操作 —— 我说删了就是删了，没人复核。V1–V5 只看**剪完还剩什么**，与我怎么剪的无关。实测在两条已发出的问题片上跑：**8 条 FAIL，零误报**。

## 四、导演层：内容驱动的画面编排

> 剪辑只解决「话说干净了」。这一段解决「看得下去」——通读文案，自己判断哪句值得上画面，
> 该浮的浮、该铺开的铺开、该上证据的上证据。**规则对任何一条口播片都成立，不是给某条片定制的。**

### 4.1 三档版式（主理人 2026-11-01 定调）

| 档 | 判据 | 人物 | 典型镜头 |
|---|---|---|---|
| **漂浮**（`full`） | 只是「强调一句」 | **保持全屏**，动效浮在上层 | 关键词大字、金句、单个数字、CTA |
| **大面积**（`pip_round` / `pip_square`） | 需要「整块画布才讲得清」 | 缩成右下圆窗 / 圆角方形 | 对比两栏、清单 3–4 条、序号卡、素材图、录屏 |
| **无**（`full` 无 lens） | 纯口播 | 全屏 | — |

🔴 **不是「有动效就缩人」**。第一版做成「有画面就缩」是错的：一句关键词也把人缩掉，
人物露脸时长被腰斩，片子的「人味」就没了。判据只有一条 —— **这块内容占不占得住整屏**。

### 4.2 编排器怎么判断（`plan_director.js`）

识别单位是**语义块**不是单句 —— 口播天然跨句（「你说不回吧对客户不尊重 / 你说回吧那很多时间确实就消耗」），
按单句匹配抓不到对比和并列。识别优先级：

| 类型 | 触发 | 档 |
|---|---|---|
| `cta` | 评论区 / 留言 / 打 XXX | 漂浮 |
| `asset_image` / `asset_video` | 命中**已登记产品线**的素材（客户好评、后台截图、录屏…） | 大面积 |
| `compare` | 不是A而是B / 以前…现在 / A吧…B吧 / 要么…要么 | 大面积 |
| `num` | 口径数字（**含中文口语**：百分之六七十 → 60–70%） | 漂浮 |
| `index` | 第一个切入点 / 第二点 | 大面积 |
| `list` | 3–4 项并列 | 大面积 |
| `quote` | 短断言句 | 漂浮 |
| `kw` | 兜底：够长的陈述句 | 漂浮 |

🔴 **规则引擎而不是调大模型**：这条链要无人值守跑，LLM 会引入超时 / 限流 / 格式漂移三种失败。
规则给的是「下限」；要更讲究时，**人可以按 schema 改 `director_plan.json` 的文案字段**，结构别动。

**节流**（防止画面太碎或人一直不露脸）：单镜 2.2–6.5s、有画面占比 35–72%（默认 58%）、
素材类每 22s 最多 1 条且全片 ≤3 条、同一素材全片只用一次。分镜表会打印「漂浮 Xs + 缩人 Ys」，缩人超过 60% 会告警。

### 4.3 素材匹配

只从**已登记产品线**的目录里取（跨线不得顶替），命中方式是「文件名语义 + 目录业务词」双路。

⚠️ 目录业务词只能放**实质词**：「跟进」「回访」可以，「持续」「主动」不行 ——
后者会让「持续生产内容」配出一张「自动跟进」截图（实测踩过）。

### 4.4 上屏文案：草稿归脚本，定稿归人

🔴 **分工写死**：`plan_director.js` 负责「**哪一段值得上画面 + 用哪种版式 + 配哪个素材**」，
`shot.text / left / right / label` 只能算**草稿**，必须由 agent/人通读那句话改写成**完整短语**（≤16 字、不悬空、不带标点）。

实测草稿的两种典型坏法：

| 坏法 | 真实输出 | 为什么 |
|---|---|---|
| 把词砍断 | 「**人力下帮我们去干更多的事**」 | 早先 `slice()` 硬截断，把「下降」拦腰砍断；已改 `cutSmart()` 按词边界收 |
| 悬空无宾语 | 「**去思考怎么样用AI帮我们去持续**」 | 句子本身跨段，取窗口末尾落在虚词上 |

判据：**读出来是一句能独立听懂的话**。改完立刻过 D4，不要留着到渲完再发现。

### 4.5 镜头清单（`motion/Shots.tsx`）

| 档 | 组件 | 视觉 |
|---|---|---|
| 漂浮 | `FloatKeyword` | 深色半透明胶囊 + 白字，吸附在 y≈158（避开脸和字幕） |
| 漂浮 | `FloatNumber` | 132px 金色大数 + 一道扫光 + 说明条 |
| 漂浮 | `FloatQuote` | 竖线开引号，逐字上浮 |
| 漂浮 | `FloatCta` | 金色胶囊脉冲「评论区打 XXX」 |
| 大面积 | `StageIndex` | 226px 序号 + 标题（字号按字数自适应，防单字落行） |
| 大面积 | `StageList` | 逐条滑入的卡片 + 序号圆点 |
| 大面积 | `StageCompare` | 左右双栏（红＝现状 / 紫＝换成 AI） |
| 大面积 | `StageImage` | 圆角卡片 + 缓慢推拉（Ken Burns） |
| 大面积 | `StageVideo` | 同比例内嵌，不裁不拉 |

🔴 **Remotion 组件层序**：背景 → 人物 → 镜头内容。背景由 `Director.tsx` 的 `Backdrop` 统一画，
**不能**在镜头组件里铺全屏渐变 —— 那会把缩到右下角的人物一起盖掉。

🔴 **`useCurrentFrame()` 返回全局绝对帧**。镜头内部动画按「段内相对帧」写，
所以 `ShotLayer` 必须用 `<Sequence>` 包住，否则淡出判断会拿 495 去比 210，一律判成已结束 → 整屏空。

### 4.6 版式过渡：一个切点只许算一次（1.4.0 补 · 成片「缩两次、闪两次」换来）

🔴🔴 **过渡必须「以切点为中心、全片每处只算一次」**，区间 `[切点-0.175s, 切点+0.175s]`（总长 0.35s）。

`Director.tsx` 第一版把同一个过渡写了两遍 —— 出段「自己最后 0.35s 向下一版式插值」+ 进段「自己开头 0.35s 从上一版式插值」：

```ts
// ❌ 旧写法：两条规则描述的是同一个过渡，于是在 t1 走完、到 t0 又从 0 重来
if (next && next.layout !== cur.layout && t > cur.t1 - TRANS) ...   // 出段
if (prev && prev.layout !== cur.layout && t < cur.t0 + TRANS) ...   // 进段
```

实测后果：`20.43s` 人物已放大到接近全屏（亮度 134），`20.47s` **弹回圆窗**（17），再放大一遍（148）；
进段方向同样先缩到位再弹回全屏。视觉就是「缩两次、闪两次」。

🔴 **缩人程度必须是连续标量 `pip ∈ [0,1]`，不许用宽度做布尔阈值**。旧代码 `isFull = st.w > 700`
在过渡中途第一帧就越过阈值，内层视频缩放比从 1 直接跳到 1.35、位置跟着跳 —— 又是一次「抖一下」。
内层几何一律按 `pip` 插值：`vw = st.w * (1 + (ZOOM-1)*pip)`、`left = pip * (st.w/2 - FOCUS_X*vw)`，
`pip=0` 时精确等于窗口（1:1 铺满），`pip=1` 时才是缩人取景，全程无跳变。圆环描边、投影同样用 `pip` 淡入淡出。

🔴 **自检不是肉眼，是 `check_transition.js`**：

```bash
node scripts/check_transition.js --video director.mp4 --plan director_plan.json
```

原理：全屏时画面最左边缘是房间（亮），缩人时是深色背景（暗）。沿最左边缘取窄带压成 1px 灰度曲线，
跨一个切点必须**单调**；总变差（TV）超出「净变化 ×1.6 + 45」就是出现了「亮→暗→亮」回头。

| 版本 | 结果 |
|---|---|
| 修好的 `director_v4` | 8/8 PASS（TV ≈ 200–218，净变化 ≈ 194–201） |
| 有 bug 的 `director_v2` | 8/8 FAIL（TV ≈ 580–617，约为净变化 3 倍） |

⚠️ **采样区必须避开镜头卡片**：默认 `crop=20:600:2:340`（画面最左边缘）。
第一版采左上角 200×200，被 66.72s 的聊天截图素材盖住，误报 2 处 FAIL。

### 4.7 垂直安全线（1.3.0 补 · 被字幕盖过才知道）

t11 两行字幕固定占 **y≈896–1020**（52px × 2 行 + MarginV 260）。所以画面元素的位置必须按这条线让位：

| 元素 | 安全位置 | 踩过的坑 |
|---|---|---|
| 漂浮关键词 / 数字 / 金句 | 顶部带上（顶边 90–300） | — |
| **CTA 块（金条 + 说明）** | 底边 **≤850**（组件里 `bottom:430`） | 原来 `bottom:300` → 整块落在 846–980，**「两份落地笔记 免费发你」被字幕整行盖住** |
| 大面积舞台内容 | STAGE 区 y 116–906 | 底部留 30px 缓冲 |
| 人物圆窗 / 圆角窗 | 右下 `(452,930,240,240)` | 与字幕 896–1020 重叠 ⇒ 缩人段字幕**抬到 896**（`subs_avoid_pip.js`） |

判据一句话：**除了右下人物窗（靠字幕避让解决），任何元素都不许进 y>860**。
渲完抽帧必须同时看「人物 + 漂浮层 + 字幕」三层叠在一起的效果 —— 只看无字幕的渲染结果（`director*.mp4`）
是看不出这个冲突的，v2 就是这么漏过去的。

### 4.8 字幕：按语义换行 / 换页，不断字

| 规则 | 实现 |
|---|---|
| 单行上限 | 按可用宽度算（`AVAIL_W / 字号`），不写死 |
| 折两行 | `wrapTwoLines` 语义评分：数字/英文词不拆 > 标点后 > 连词前 > 长度均衡 |
| **兜底不许硬切** | 走不到语义切点时，在目标位 ±3 字内找**满足断行禁则**的位置：行首不许是标点/右括号，行尾不许是虚词（的/了/很/不/在/和…） |
| **判词边界看字间停顿** | 用 ASR 字级 `gap` 判词边界（词内 gap≈0、词间才有停顿）。只靠禁则管不住实词内部 |
| **品牌词/术语不许断** | `PROTECT_WORDS`：落地笔记 / 客户跟进 / 私域 / 智能体 / 朋友圈 … |
| **每行至少 3 字** | 防「啊」独占一行（单字落行和拆词一样是缺陷） |
| 超一屏 | 按上述切点分屏，一屏最多两行 |

踩过的三档：`生｜产内容`（只看禁则）→ 加 gap 判据修掉；`啊` 单独一行 → 加最少 3 字修掉；
`落地｜笔记` → 加 PROTECT_WORDS 修掉。

### 4.9 缩人段字幕避让

圆窗在 `(452, 930, 240, 240)`，t11 两行字幕占 y≈896–1020 ⇒ 第二行字尾必然压到圆窗弧边。

```bash
node scripts/subs_avoid_pip.js --ass subtitles.ass --plan director_plan.json --out subtitles_pip.ass
```

- 只在**人物缩小段**把字幕抬到 y=896（圆窗顶 930 之上），其余时段不动；
- 跨边界的字幕事件从边界切开，避免一句话中途跳位；
- 只加**行内 `\pos`**，不动 `Style:` 行 ⇒ V5 字体校验照旧通过。

### 4.10 导演层四步命令

```bash
# 9a 通读文案 → 出编排（--dry 只打印分镜表，不渲染不花钱）
"$NODE" scripts/plan_director.js --asr body_asr.json --body body.mp4 \
  --assets "<素材根目录>" --line private-domain --out director_plan.json --dry

# 9b 改写上屏文案（铁律见 4.4）→ 过闸门（必做，不许省）
"$NODE" scripts/validate_director.js --plan director_plan.json --body body.mp4
#    PASS 会落 director_validate.json（带 planMd5 指纹，下游发布流程 H3 认它）

# 9c 先渲一段验版式，再渲整片
"$NODE" motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4 --seg 12,20
"$NODE" motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4

# 9d 过渡自检（8 个切点必须 8 个 PASS）
"$NODE" scripts/check_transition.js --video out/director.mp4 --plan director_plan.json

# 10 字幕避让 → 烧字幕
"$NODE" scripts/subs_avoid_pip.js --ass subtitles.ass --plan director_plan.json --out subtitles_pip.ass
"$NODE" scripts/burn_subs.js --in out/director.mp4 --ass subtitles_pip.ass --out final.mp4
```

### 4.11 `validate_director.js` 的十项判据（D0–D9）

| 项 | 查什么 | 严重度 |
|---|---|---|
| **D0** | 结构：`_meta.duration` / timeline 非空 / fps | FAIL |
| **D1** | 覆盖：全片无空档、无重叠、末段到片尾 | FAIL（首段慢起为 WARN） |
| **D2** | 段时长：<1.6s 太快看不清 / >9s 该拆 | WARN |
| **D3** | 版式匹配：漂浮必须 `full`、大面积必须 `pip_*`；`weight` 与类型一致 | FAIL |
| **D4** | 上屏文案：≤16 字、不悬空收尾、不带标点 | FAIL |
| **D5** | 素材：文件存在、同素材不重复、不跨线 | FAIL |
| **D6** | 覆盖率：有画面占比 ≥ 下限（默认 35%） | FAIL（偏高 WARN） |
| **D7** | 人物在画面：缩人占比 ≤ 上限（默认 45%）、不连续 3 段缩人 | WARN |
| **D8** | 钩子：首段有没有镜头 | WARN |
| **D9** | 版式过渡：相邻两切点间距 ≥ 0.35s（否则两段过渡会叠在一起） | FAIL |

> D9 是 1.5.0 新增。它拦的是「两处版式切换挨得太近」—— 那时就算过渡公式写对了，
> 前一个还没走完后一个已经开始，成片上仍然是连闪两下。

## 五、环境依赖

| 依赖 | 说明 |
|---|---|
| **ffmpeg / ffprobe** | 放进 PATH，或设 `VP_FFMPEG` / `VP_FFPROBE` 指向可执行文件。都没配会在调用时报错（不静默出空文件） |
| **字体目录** | 设 `VP_FONTS_DIR`，或把字体放到 `<本skill>/fonts/`。烧字幕与封面都用它 |
| **Node ≥ 18** | 脚本用 `execFileSync` / `--check` |
| **Python 3 + Pillow** | `make_cover.py` 出封面 |
| **Python 3 + opencv** | `verify_cuts.py` 质检（可选） |
| **ASR 通道** | **任选一个**（见 5.1，任意通道只要产出带字级时间戳的 `raw_asr.json` 就能对接本链路）。长素材用 `asr_full.js` 自动分段 |
| **Remotion 工程** | 只有走导演层才需要。按 `REMOTION_HOME` → `../remotion-motion` → `./remotion-motion` 找工程；**本 skill 包内不装 node_modules** |

```bash
export VP_FFMPEG=/path/to/ffmpeg        # 或直接放 PATH
export VP_FONTS_DIR=/path/to/fonts      # 字体目录（也可放 <skill>/fonts/）
export REMOTION_HOME=/path/to/remotion-motion   # 只走导演层时
```

### 5.1 ASR 通道任选（不绑定某一家）

本链路**只认一个契约**：拿到一份带**字级时间戳**的 `raw_asr.json`（结构 `{result:{utterances:[{start_time,end_time,text,words}]}}`），后面的剪辑步骤全部与用谁家无关。

常用通道，按需挑一个：

| 通道 | 说明 |
|---|---|
| **apiz**（参考实现） | 本包 `asr_full.js` 默认接入的就是它：密钥放 `~/.config/apiz/config.toml` 的 `api_key`，或传 `--apiz` 指定 CLI。识别 2 积分/分钟，余额 ≥10 元 |
| **OpenAI Whisper** | 本地跑（无网时兜底）或调用 OpenAI 兼容 API |
| **火山引擎（Volcengine）** | 云 ASR，输出结构与 `apiz tasks get` 一致（本脚本的边界去重按这个口径写的） |
| **其他云 ASR** | 讯飞、腾讯云、阿里云等任意带字级时间戳的服务；自行把返回转成上面的 JSON 结构即可 |

> 如果你用的不是 apiz：`asr_full.js` 里 `apizCli` / `postJson('api.apiz.ai', ...)` 那几处换成你自己通道的调用即可，改完输出仍是那个 `raw_asr.json`，下游一行不用动。
> 长素材（>150s）走 `asr_full.js` 自动分段（默认每段 ≤130s），不管哪个通道都建议沿用这个分段逻辑。

```bash
# apiz 通道（最省事，脚本默认）
node scripts/asr_full.js --in sample_clip.MP4 --out raw_asr.json --dry-run   # 先看分段计划，不花钱
node scripts/asr_full.js --in sample_clip.MP4 --out raw_asr.json            # 再正式转写

# 其他通道：用该通道自己的命令出 raw_asr.json，再进第 4 步（plan_cut_by_words.js）
```

### 5.2 导演层的一次性准备（第一次用必看）

`motion/` 里那几个文件**放 skill 目录里是不会生效的**，要摆进你自己的 Remotion 工程：

| 本包文件 | 放到工程 | 作用 |
|---|---|---|
| `motion/Director.tsx` | `src/director/Director.tsx` | 人物层 + 版式过渡 + 镜头调度 |
| `motion/Shots.tsx` | `src/director/Shots.tsx` | 9 类镜头组件 |
| `motion/fonts.tsx` | `src/fonts.tsx` | 字体加载（最简实现）。**工程里已有自己的字体方案就删掉它**，改成引入工程那份；`Director.tsx` 只用到 `FontStyles` 和 `useFontsReady` 两个导出 |

再注册一个 Composition——**id 必须是 `Director`**，`render_director.js` 按这个名字找：

```tsx
// src/Root.tsx
import { Composition } from "remotion";
import { DirectorVideo } from "./director/Director";

<Composition
  id="Director"
  component={DirectorVideo}
  durationInFrames={1}       // 实际时长由运行时 props 覆盖
  fps={30}
  width={720}
  height={1280}
  defaultProps={{ plan: null, bodySrc: "" }}
/>
```

真正的时间轴、素材、body 路径由 `render_director.js` 写到 props 文件后传进去，所以 `defaultProps` 给个空壳就行。

## 六、链路：14 步（第 9 步导演层可选，默认走）

| # | 步骤 | 脚本 | 输入 → 输出 |
|---|---|---|---|
| 1 | 素材体检 | `probe.js` | 素材 → 时长/分辨率/有无音轨（**先确认有音轨再往下走**） |
| 2 | 抽音频 | `extract_audio.js` | 素材 → `audio.wav`（16k 单声道 PCM） |
| 3 | ASR 转写 | 任选通道（见 5.1：apiz / Whisper / 火山 / 其他云 ASR） | `audio.wav` → `raw_asr.json`（**必须带字级时间戳**） |
| 3b | 长素材分段转写 | `asr_full.js` | **>150s 的素材走这条**：自动按 ≤130s 切段 → 逐段转写 → 偏移重映射 → 边界去重 |
| 4 | 逐字定界出剪点 | `plan_cut_by_words.js` | `raw_asr.json` + `remove.json` → `semantic.json` / `segments.json` / `cut_report.md` / **`cut_plan_meta.json`（指纹）** |
| 5 | 拼接 + 段尾气口 | `build_join.js` | 素材 + `segments.json` → `joined.mp4` |
| 6 | 去静音 + 统一倍速 | `trim_silence.py` | `joined.mp4` → `body.mp4` + `keeps.json` |
| 7 | 字幕时间轴重映射 | `remap_asr_by_keeps.js` | `raw_asr.json` + `keeps` + `segments` + `semantic` → 新轴 ASR |
| 8 | 生成字幕文件 | `asr_to_ass.js` | 新轴 ASR → `subtitles.ass`（+ 纯文本稿） |
| 9 | **导演层**（默认 · 四步） | `plan_director.js` → `validate_director.js` → `render_director.js` → `check_transition.js` | 无字幕 `body.mp4` → `director.mp4`（人物全屏↔圆窗 + 动效 + 素材）；**改完文案必须过 D0–D9 再渲，渲完必须过过渡自检** |
| 10 | 烧字幕出成片 | `subs_avoid_pip.js` + `burn_subs.js` | `director.mp4`（无导演层时用 `body.mp4`）+ `subtitles.ass` → **成片** |
| 11 | 封面 | `make_cover.py` | 底图 + 两行字 → 封面 jpg/png |
| 12 | 成片反向校验（**必做**） | `cut_verify.js` | 成片重跑 ASR + `subtitles.ass` + `keep.json` → `cut_verify.json` |
| 13 | 画质抽检（可选） | `verify_cuts.py` | 成片/字幕 → 抽查报告（黑帧/静音断点/字幕越界） |

> 6 之后再上 7：**时间轴变了，旧字幕就作废**。用 `remap_asr_by_keeps.js` 做**确定性重映射**，等价于「重跑一次 ASR」但零成本零等待 —— ⛔ 不要重花钱跑云 ASR，也 ⛔ 不要给 `asr_to_ass.js` 传 `--slice`（新轴已经是对的）。
> **导演层（第 9 步）必须在烧字幕之前** —— 人物缩小的时候，字幕不能跟着缩。
> 旧式「漂浮动效」若单独使用，位置固定在 **10 之后 / 12 之前**（叠在烧完字幕的成片上）；但走导演层时动效由 `Director.tsx` 在无字幕层内完成，不要再叠一遍。

## 七、命令速查

```bash
# 1 素材体检（确认有音轨）
node scripts/probe.js --in sample_clip.MP4

# 2 抽音频
node scripts/extract_audio.js --in sample_clip.MP4 --out audio.wav

# 3 ASR（用你手头的通道；产出字级 start_time/end_time 的 json）
#   ⚠️ 云 ASR 一般按分钟计费，先确认余额/额度

# 3b 长素材（>150s）分段转写 —— 先 dry-run 看分段计划，不花钱
node scripts/asr_full.js --in sample_clip.MP4 --out raw_asr.json --dry-run
node scripts/asr_full.js --in sample_clip.MP4 --out raw_asr.json

# 4a 先看有哪些候选（口水词 + 重复句块），人工确认后写 remove.json
node scripts/plan_cut_by_words.js --in raw_asr.json --suggest
# 4b 出定剪点（同时落 cut_plan_meta.json 指纹）
node scripts/plan_cut_by_words.js --in raw_asr.json --remove remove.json \
  --out-semantic semantic.json --out-segments segments.json --report cut_report.md

# 5 拼接（气口由 segments 带进来）
node scripts/build_join.js --in sample_clip.MP4 --segments segments.json --out joined.mp4

# 6 去静音 + 统一倍速（气口语义：段尾留 0.30~0.50s）
python scripts/trim_silence.py joined.mp4 body.mp4 \
  --gap-min 0.30 --gap-max 0.50 --speed 1.1 --dump-keeps keeps.json

# 7 字幕重映射（时间轴变了，旧字幕作废）
node scripts/remap_asr_by_keeps.js --in raw_asr.json --keeps keeps.json \
  --segments segments.json --semantic semantic.json --out asr_new.json

# 8 生成字幕
node scripts/asr_to_ass.js --in asr_new.json --out subtitles.ass --style t11 --resx 720 --resy 1280

# 9 导演层（默认）：编排 → 校验 → 渲染 → 过渡自检
node scripts/plan_director.js --asr body_asr.json --body body.mp4 --out director_plan.json --dry
node scripts/validate_director.js --plan director_plan.json --body body.mp4
node motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4 --seg 12,20
node motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4
node scripts/check_transition.js --video out/director.mp4 --plan director_plan.json

# 10 字幕避让 + 烧字幕 → 成片
node scripts/subs_avoid_pip.js --ass subtitles.ass --plan director_plan.json --out subtitles_pip.ass
node scripts/burn_subs.js --in out/director.mp4 --ass subtitles_pip.ass --out final.mp4

# 11 封面
python scripts/make_cover.py --base part1_frame.jpg \
  --line1 "一句话钩子" --line2 "第二行" --style s1 --out-png cover.png --out-jpg cover.jpg

# 12 成片反向校验（必做；--profile 可选，不传只 WARN 字体项）
node scripts/cut_verify.js --asr final_asr.json --ass subtitles.ass \
  --keep-list keep.json --out cut_verify.json

# 13 画质抽检（可选）
python scripts/verify_cuts.py --help
```

## 八、当前默认口径（改了要同步文档）

| 参数 | 默认 | 说明 |
|---|---|---|
| **段尾气口** | `0.30 ~ 0.50s` | `--gap-min / --gap-max`。字尾留足，句间静音长度 = 气口本身 |
| **整体倍速** | `1.1x` | `--speed 1.1`。真人实拍素材口径；**生成式素材保持 1.0** |
| **长停顿断段** | `0.60s` | `--split-gap`。相邻保留字静音 ≥ 此值就断开，否则长停顿会被吞进段内 |
| 同比例 | 等比缩放 | `build_join.js --scale 720:1280` 默认**等比 + 黑边填充**；要精确拉伸须显式 `--stretch` |
| **ASR 分段长度** | `130s` | `asr_full.js --chunk`。云 ASR 的 `output_params` 有 64KB 截断（≈210s），留足余量不赌截断点 |
| **字幕样式** | `t11` | 思源粗宋 / 白 / 不倾斜 / 描边 2 / **阴影 0** / 52px / Bold=0。权威值由消费方 profile 提供 |
| **有画面占比** | `0.58` | `plan_director.js --coverage`。低于 35% 太素、高于 72% 人不露脸 |
| **单镜头时长** | `2.2 ~ 6.5s` | `--min-beat / --max-beat` |
| **素材密度** | 每 22s ≤1 条、全片 ≤3 条 | `--asset-gap / --max-assets`，同一素材全片只用一次 |
| **版式过渡** | `0.35s`（切点前后各 0.175s） | 一个切点**只算一次** |

## 九、目录结构

```
muzi-edit/
├── SKILL.md
├── references/
│   └── pitfalls.md            # 坑清单与排错（含实测数据）
├── scripts/
    ├── _ff.js                 # ffmpeg/ffprobe 定位（环境变量 → PATH）
    ├── probe.js               # 1 素材体检
    ├── extract_audio.js       # 2 抽音频
    ├── asr_full.js            # 3b 长素材分段 ASR（64KB 截断的解药）
    ├── plan_cut_by_words.js   # 4 逐字定界出剪点 + cut_plan_meta 指纹
    ├── build_join.js          # 5 拼接 + 段尾气口（含气口自检）
    ├── trim_silence.py        # 6 去静音 + 倍速（--dump-keeps）
    ├── remap_asr_by_keeps.js  # 7 字幕时间轴确定性重映射
    ├── asr_to_ass.js          # 8 生成 ass 字幕（语义换行，不断字）
    ├── _sub_styles.js         #    字幕样式表（asr_to_ass 依赖，t1–t11）
    ├── plan_director.js       # 9a 导演层：通读文案出分镜编排
    ├── validate_director.js   # 9b 编排表闸门 D0–D9
    ├── subs_avoid_pip.js      # 10 缩人段字幕避让圆窗
    ├── burn_subs.js           # 10 烧字幕
    ├── make_cover.py          # 11 封面（12 种风格）
    ├── cut_verify.js          # 12 成片反向校验（V1–V5）
    ├── check_transition.js    # 9d 版式过渡单调性自检（抓「缩两次」）
    ├── verify_cuts.py         # 13 画质抽检
    └── check_kernel_sync.js   # 内核双副本一致性核验（改脚本后必跑）
└── motion/
    ├── render_director.js     # 9c 渲染整片（人物全屏↔圆窗 + 动效 + 素材）
    ├── Director.tsx           #    Remotion 主合成（层序：背景→人物→镜头）
    └── Shots.tsx              #    镜头组件库（漂浮 4 类 + 大面积 5 类）
```

⚠️ `motion/*.tsx` 是 **组件源码模板**：Remotion 工程需要把这三个文件放到工程的
`src/director/`（`render_director.js` 会自动找 `REMOTION_HOME` / `../remotion-motion`）。
本 skill 包**不装 node_modules**（skill 规范只允许两级目录），所以 Remotion 依赖放在包外的工程里。

## 十、交付前自检清单

- [ ] `probe.js` 报过有音轨（不是看到「⛔ 无音轨」还往下跑）
- [ ] **>150s 的素材用了 `asr_full.js`**，且转写覆盖到素材**末尾**（看末句 `end_time` ≈ 素材时长，不要只看「跑完了」）
- [ ] `plan_cut_by_words.js --report` 的对照表**人看过一遍**：删的每一段都认同
- [ ] `cut_plan_meta.json` 存在，且其中的 `_segmentsMd5` 与 `segments.json` 实际 md5 一致（手改过就是不一致）
- [ ] `build_join.js` 打印的「语音 + 气口 = 预期时长」与最终成片时长相符
- [ ] `build_join.js` **没有**打出气口 WARN
- [ ] 成片时长 ≈ 拼接时长 ÷ 倍速（`--speed 1.1` 时误差应在 ±1s）
- [ ] 字幕是重映射后的（⛔ 没给 `asr_to_ass.js` 传 `--slice`）
- [ ] 烧字幕日志里**没有**字体回落 WARN
- [ ] 成片画面**没有被拉伸**（等比缩放 + 黑边，而不是压扁）
- [ ] 封面文件名**含日期**（同名文件在 CDN/对象存储上会互相顶掉，见 pitfalls）
- [ ] **`cut_verify.json` 的 `status = PASS`**，且其中记录的时长与成片相差 ≤3s
- [ ] 走了导演层的话：**`director_validate.json` 的 `status = PASS`**，且里面 `planMd5` 与当前 `director_plan.json` 一致（改过 plan 没重跑校验＝渲完才发现文案是半句）
- [ ] 走了导演层的话：分镜表**人看过一遍**（每个镜头讲的东西对得上那句话）；`--seg` 预览帧里**漂浮条没压脸、圆窗里脸没被裁**
- [ ] 导演层渲染的输入是**无字幕 body**（⛔ 拿烧过字幕的成片去渲，人物缩小时字幕会跟着缩）
- [ ] 导演层渲染完**才**烧字幕；最终成片里字幕位置不随人物缩放变化
- [ ] 字幕折行**没有单字落行**（如「…去持 / 续」）、**没有把词拆开**（如「客 / 户跟进」「落地 / 笔记」）
- [ ] `check_transition.js` **全部切点 PASS** —— 抽帧量左上角灰度曲线单调、没有「亮→暗→亮」回头（缩两次/闪两次就是重复过渡）
- [ ] `check_kernel_sync.js` 跑过 PASS（改过任何脚本之后）

> **发布不在本 skill 范围**：上传、封面 key 命名、多平台发布、发布前预检属于发布链路。本 skill 的终点是「一条可信的成片 + 封面 + 字幕稿 + 校验报告」。

## 十一、多副本同步（可选）

> 如果你只在**一个地方**维护这份 skill，这一节可以跳过。

同一份剪辑脚本如果存在**两个副本**（例如「团队共享版」和「个人定制版」、或「通用版」和「某个垂类产线版」），
最贵的故障不是写错代码，而是**改了一边忘了另一边** —— 表面都正常，行为却不一样，而且能悄悄分叉好几天。

```bash
# 两副本逐字节核对（退出码 2 = 有分叉）
node scripts/check_kernel_sync.js --a /path/to/copyA/scripts --b /path/to/copyB/scripts

# 以一边覆盖另一边（先确认哪边是新版！）
node scripts/check_kernel_sync.js --a /path/to/copyA/scripts --b /path/to/copyB/scripts --fix
```

**内核件（必须逐字节一致）**：
`_ff.js` · `probe.js` · `extract_audio.js` · `asr_full.js` · `plan_cut_by_words.js` · `build_join.js` · `remap_asr_by_keeps.js` · `asr_to_ass.js` · `_sub_styles.js` · `burn_subs.js` · `cut_verify.js` · `plan_director.js` · `validate_director.js` · `subs_avoid_pip.js` · `check_transition.js` · `../motion/render_director.js` · `../motion/Director.tsx` · `../motion/Shots.tsx`

**允许分叉的件（账号/机器绑定差异）**：
`make_cover.py` · `trim_silence.py` · `verify_cuts.py`

> 📌 **这条规则来自一次真实事故**：一轮改进（字级切点 / 机器指纹 / 反向后校验 / 长素材分段 ASR / 字幕样式）
> 只进了一个副本，另一个副本里 `plan_cut_by_words` 还是**没有指纹的老版本** —— 对外发出去的那份，
> 「剪点可审计」这件事根本不存在。更早也犯过同一个病（改一边没同步，两边悄悄分叉三天）。
> ⇒ 把口头约定变成一条**会 exit 2 的检查**，比「我记得要同步」可靠得多。

## 十二、故障对照表（现象 → 根因 → 修法）

> 只收「已经出过成片事故」的条目。遇到新问题先查这里，再查 `references/pitfalls.md`。

| 现象 | 根因 | 修法 |
|---|---|---|
| 人物缩成圆窗时**缩两次、闪两次** | 同一个过渡被「出段尾」和「进段头」各算一遍 | 过渡改以切点为中心 ±0.175s，全片只算一次；跑 `check_transition.js` 验 |
| 缩人瞬间**画面抖一下** | `isFull = st.w > 700` 布尔阈值在过渡中途被跨过，内层缩放从 1 跳到 1.35 | 改连续标量 `pip∈[0,1]`，内层几何全部按 `pip` 插值 |
| 缩人段**字尾压住圆窗** | 圆窗 930–1170 与 t11 字幕 896–1020 重叠 | 过 `subs_avoid_pip.js`，只在缩人段抬到 y=896，只加行内 `\pos` |
| **CTA 那行说明被字幕盖住** | CTA 块 `bottom:300` 落在 846–980，正好是字幕区 | 改 `bottom:430`；`check` 判据：任何元素底边 ≤860 |
| 上屏文案**是半句**（「人力下帮我们去干更多的事」） | 编排器 `slice()` 硬截断，把「下降」砍断 | 编排器改 `cutSmart()`；且文案定稿**必须人改写**并过 D4 |
| 字幕把词**拆开**（「生 / 产内容」「落地 / 笔记」） | 只按「行首行尾禁则」找切点，不看字间停顿 | 用 ASR 字级 `gap` 判词边界 + `PROTECT_WORDS` + 每行 ≥3 字 |
| 渲染**比预估慢一倍** | 按 1.1 秒/帧估，实测约 2 秒/帧（首帧 webpack 打包后才有帧产出） | 排期按 40 分钟/100 秒片算；单段改动用 `--seg` 只重渲那一段 |
| 镜头**整屏空白** | `useCurrentFrame()` 是全局绝对帧，镜头内动画用了绝对帧 → 淡出条件永远成立 | 用 `<Sequence>` 包住 `ShotLayer`，镜头内一律按段内相对帧 |
| 下游预检报 **H3 缺导演层**，但明明渲了 | `director_validate.json` 缺失，或 `planMd5` 与当前 plan 不一致（改过 plan 没重跑校验） | 重跑 `validate_director.js`，不要手改校验产物 |
| 抽帧看不出冲突，成片上却打架 | 只验了无字幕的 `director.mp4` | 验收必须抽**烧完字幕的成片**帧，看「人物 + 漂浮 + 字幕」三层 |
