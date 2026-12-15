#!/usr/bin/env node
/**
 * render_director.js —— 按 director_plan.json 渲染「导演层」整片（2026-11-01 立）
 *
 * 做的事：把无字幕 body 成片 + 编排表 → 720×1280 成片（人物全屏↔圆窗 + 动效 + 素材）。
 * 之后再用 ffmpeg 烧 ASS 字幕（字幕永远全屏坐标，不随人物缩放）。
 *
 * 用法：
 *   node motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4
 *   node motion/render_director.js ... --seg 12,20        # 只渲 12–20s，用于快速校验版式
 *   node motion/render_director.js ... --dry              # 只出 props，不渲染
 *
 * 环境：
 *   REMOTION_HOME 指向已装 remotion 的工程（本包不装 node_modules，按 skill 规范）
 *   默认回退 ../remotion-motion 或 cwd/remotion-motion
 *   MOTION_BROWSER 浏览器内核，默认本机 Edge（Chrome 未装时可用）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : d;
};
const has = (k) => argv.includes('--' + k);

// ---- 定位 remotion 工程 ----
let ROOT = path.resolve(__dirname);
if (!fs.existsSync(path.join(ROOT, 'node_modules/@remotion/cli/remotion-cli.js'))) {
  const cands = [
    process.env.REMOTION_HOME,
    path.resolve(__dirname, '..', '..', 'remotion-motion'),
    path.resolve(process.cwd(), 'remotion-motion'),
    '../remotion-motion',
  ].filter(Boolean);
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'node_modules/@remotion/cli/remotion-cli.js'))) {
      ROOT = c;
      break;
    }
  }
}
const CLI = path.join(ROOT, 'node_modules/@remotion/cli/remotion-cli.js');
if (!fs.existsSync(CLI)) {
  console.error('FAIL 找不到 remotion CLI。请设 REMOTION_HOME 指向已 npm install 的 remotion 工程。');
  process.exit(1);
}
const ENTRY = fs.existsSync(path.join(ROOT, 'index.ts')) ? 'index.ts' : 'src/index.ts';
const BROWSER = process.env.MOTION_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const NODE = process.execPath;
const FPS = 30;

// ---- 参数 ----
const planPath = arg('plan');
const bodyPath = arg('body');
const outPath = arg('out', path.join(ROOT, 'out', 'director.mp4'));
const assetsRoot = arg('assets', './assets');
const crf = arg('crf', '18');
const seg = arg('seg'); // "12,20"
const dry = has('dry');

if (!planPath || !bodyPath) {
  console.error('用法: node motion/render_director.js --plan director_plan.json --body body.mp4 --out out/director.mp4');
  process.exit(2);
}
if (!fs.existsSync(planPath)) {
  console.error('FAIL 找不到 plan：' + planPath);
  process.exit(1);
}
if (!fs.existsSync(bodyPath)) {
  console.error('FAIL 找不到 body 成片：' + bodyPath);
  process.exit(1);
}

const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const timeline = plan.timeline || [];
if (!timeline.length) {
  console.error('FAIL plan.timeline 为空');
  process.exit(1);
}
const duration = plan._meta && plan._meta.duration ? Number(plan._meta.duration) : 0;
if (!duration) {
  console.error('FAIL plan._meta.duration 缺失');
  process.exit(1);
}

// ---- 素材映射：中文名 → public 下的 ASCII 短名（staticFile 走 URL，中文名容易出编码问题）----
const publicDir = path.join(ROOT, 'public');
fs.mkdirSync(publicDir, { recursive: true });
const mapFile = path.join(publicDir, '_assets', '_map.json');
let assetMap = {};
try {
  assetMap = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
} catch (e) {
  assetMap = {};
}

function ensureAsset(rel) {
  if (!rel) return null;
  if (assetMap[rel] && fs.existsSync(path.join(publicDir, assetMap[rel]))) return assetMap[rel];
  const abs = path.isAbsolute(rel) ? rel : path.join(assetsRoot, rel);
  if (!fs.existsSync(abs)) {
    console.warn('[WARN] 素材不存在，跳过：' + rel);
    return null;
  }
  const ext = path.extname(abs).toLowerCase();
  const hash = crypto.createHash('md5').update(rel).digest('hex').slice(0, 10);
  const name = `_assets/${hash}${ext}`;
  const dst = path.join(publicDir, name);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const same = fs.existsSync(dst) && fs.statSync(dst).size === fs.statSync(abs).size;
  if (!same) fs.copyFileSync(abs, dst);
  assetMap[rel] = name;
  return name;
}

// ---- body 拷进 public ----
const bodyDst = path.join(publicDir, 'director_body.mp4');
const bodySrcStat = fs.statSync(bodyPath);
const needCopy = !fs.existsSync(bodyDst) || fs.statSync(bodyDst).size !== bodySrcStat.size;
if (needCopy) {
  console.log('拷贝 body 到 public（一次性）…');
  fs.copyFileSync(bodyPath, bodyDst);
} else {
  console.log('body 已在 public，跳过拷贝');
}

// ---- 生成 props ----
let dropped = 0;
const propsTimeline = timeline.map((s) => {
  const shot = s.shot ? { ...s.shot } : null;
  if (shot && (shot.type === 'asset_image' || shot.type === 'asset_video')) {
    const mapped = ensureAsset(shot.src);
    if (!mapped) {
      dropped++;
      return { ...s, layout: 'full', weight: 'light', shot: null };
    }
    shot.src = mapped;
  }
  return { ...s, shot };
});

const total = Math.round(duration * FPS);
const props = { timeline: propsTimeline, videoSrc: 'director_body.mp4', total };

const propsDir = path.join(ROOT, 'out');
fs.mkdirSync(propsDir, { recursive: true });
const propsFile = path.join(propsDir, '_props_director.json');
fs.writeFileSync(propsFile, JSON.stringify(props), 'utf8');

try {
  fs.writeFileSync(mapFile, JSON.stringify(assetMap, null, 1), 'utf8');
} catch (e) {
  /* ignore */
}

const pipCount = propsTimeline.filter((x) => x.layout !== 'full').length;
const floatCount = propsTimeline.filter((x) => x.layout === 'full' && x.shot).length;
console.log(`时间轴 ${propsTimeline.length} 段（漂浮 ${floatCount} / 缩人 ${pipCount}）· 总 ${total} 帧 = ${duration.toFixed(1)}s`);
if (dropped) console.warn(`[WARN] ${dropped} 段素材缺失，已降级为纯口播段`);

if (dry) {
  console.log('\n--dry：props 已写到 ' + propsFile + '，未渲染');
  process.exit(0);
}

// ---- 渲染 ----
const args = [
  CLI,
  'render',
  ENTRY,
  'Director',
  outPath,
  '--codec=h264',
  `--crf=${crf}`,
  '--pixel-format=yuv420p',
  `--props=${propsFile}`,
  `--browser-executable=${BROWSER}`,
];
if (seg) {
  const [a, b] = seg.split(',').map(Number);
  if (Number.isFinite(a) && Number.isFinite(b)) {
    args.push(`--frames=${Math.round(a * FPS)}-${Math.round(b * FPS)}`);
    console.log(`只渲染 ${a}s–${b}s（帧 ${Math.round(a * FPS)}–${Math.round(b * FPS)}）`);
  }
}
args.push('--log=error');

fs.mkdirSync(path.dirname(outPath), { recursive: true });
console.log('开始渲染（首次会先打包 webpack，约 1–2 分钟）…');
const t0 = Date.now();
const r = spawnSync(NODE, args, { cwd: ROOT, stdio: 'inherit' });
try {
  fs.unlinkSync(propsFile);
} catch (e) {
  /* ignore */
}
if (r.status !== 0) {
  console.error('渲染失败，exit=' + r.status);
  process.exit(r.status || 1);
}
const st = fs.statSync(outPath);
console.log(`OK ${outPath}  ${(st.size / 1024 / 1024).toFixed(1)} MB  用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
