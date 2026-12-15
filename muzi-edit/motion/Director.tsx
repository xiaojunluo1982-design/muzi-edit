import React from "react";
import { AbsoluteFill, Audio, OffthreadVideo, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";
import { ShotRenderer } from "./Shots";
import { FontStyles, useFontsReady } from "../fonts";

/**
 * Director.tsx —— 数据驱动的主合成
 *
 * 输入：director_plan.json 的 timeline（全片连续、无空档）
 * 行为：
 *   full        → 人物铺满 720×1280；若有 shot 且 weight=light，动效**漂浮在画面上**
 *   pip_round   → 人物缩成右下圆窗，大面积内容占据主画面
 *   pip_square  → 人物缩成右下圆角方形
 *   版式切换一律 0.35s 平滑过渡（不硬切）
 *
 * 🔴 输入的 body.mp4 必须是**无字幕版**：人物缩小时字幕不能跟着缩。
 *    字幕在这之后由 ffmpeg 烧 ASS，位置永远是全屏坐标。
 *
 * 🔴🔴 过渡**以切点为中心、全片每处只算一次**：
 *    旧版把「出段最后 0.35s」和「进段开头 0.35s」各写一遍，同一个过渡被执行两次
 *    —— 收缩→在 t1 处弹回全屏→再收缩一遍，成片上看就是「缩两次、闪两次」（11-02 实测）。
 *    现在只保留一套边界表，每个版式变化处插值一次，区间是 [切点-0.175s, 切点+0.175s]。
 */
const FPS = 30;
const TRANS = 0.35; // 版式过渡总时长（秒）
const HALF = TRANS / 2; // 切点前后各占一半，避免跨段重复计算

type Seg = { t0: number; t1: number; layout: string; weight?: string; shot: any; from?: number; durFrames?: number };

type PersonState = { x: number; y: number; w: number; h: number; r: number };

/**
 * 三种版式的人物框（720×1280 画布）
 *  · full：铺满
 *  · pip_round：右下 ⌀240 圆窗（避开底部字幕区 y>1000）
 *  · pip_square：右下 250×330 圆角方形
 */
const LAYOUTS: Record<string, PersonState> = {
  full: { x: 0, y: 0, w: 720, h: 1280, r: 0 },
  pip_round: { x: 452, y: 930, w: 240, h: 240, r: 120 },
  pip_square: { x: 440, y: 900, w: 250, h: 333, r: 30 },
};

/** 缩小态下的取景：把人脸对到圆心（源片 720×1280，脸部约在 0.53 / 0.34） */
const ZOOM = 1.35;
const FOCUS_X = 0.53;
const FOCUS_Y = 0.34;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

function mixRaw(a: PersonState, b: PersonState, k: number): PersonState {
  return {
    x: lerp(a.x, b.x, k),
    y: lerp(a.y, b.y, k),
    w: lerp(a.w, b.w, k),
    h: lerp(a.h, b.h, k),
    r: lerp(a.r, b.r, k),
  };
}

const layoutOf = (s: Seg): string => (s && s.layout) || "full";
/** 0 = 全屏，1 = 缩人。用连续值才能让缩放/描边一起平滑，不能再用 st.w > 700 这种布尔开关 */
const pipOf = (layout: string): number => (layout && layout !== "full" ? 1 : 0);

type State = { st: PersonState; pip: number };

/**
 * 当前帧的人物框 + 缩人程度。
 * 边界表只做一次：每个 layout 发生变化的 seg 起点 = 一个过渡中心点。
 */
function stateAt(frame: number, timeline: Seg[]): State {
  const t = frame / FPS;

  for (let i = 1; i < timeline.length; i++) {
    const a = layoutOf(timeline[i - 1]);
    const b = layoutOf(timeline[i]);
    if (a === b) continue;
    const at = timeline[i].t0;
    if (t < at - HALF || t > at + HALF) continue;
    const k = ease(clamp01((t - (at - HALF)) / TRANS));
    return {
      st: mixRaw(LAYOUTS[a] || LAYOUTS.full, LAYOUTS[b] || LAYOUTS.full, k),
      pip: lerp(pipOf(a), pipOf(b), k),
    };
  }

  let idx = 0;
  for (let i = 0; i < timeline.length; i++) if (t >= timeline[i].t0 - 1e-6) idx = i;
  const curL = layoutOf(timeline[idx]);
  return { st: LAYOUTS[curL] || LAYOUTS.full, pip: pipOf(curL) };
}

/** 背景层：人物缩小时才需要（heavy 镜头的深色底），与版式用同一个 pip 值同步 */
const Backdrop: React.FC<{ timeline: Seg[] }> = ({ timeline }) => {
  const frame = useCurrentFrame();
  const { pip } = stateAt(frame, timeline);
  const drift = 6 * Math.sin(frame / 90);

  return (
    <AbsoluteFill
      style={{
        opacity: pip,
        background: `radial-gradient(120% 80% at ${50 + drift}% 24%, #171331 0%, #0C0A19 58%, #07060E 100%)`,
      }}
    />
  );
};

/** 人物层：一块会被裁圆/切角的视频，位置尺寸随版式变化 */
const Person: React.FC<{ src: string; timeline: Seg[] }> = ({ src, timeline }) => {
  const frame = useCurrentFrame();
  const { st, pip } = stateAt(frame, timeline);

  /**
   * 内层视频几何**全部用 pip 连续插值**，不留任何布尔分支：
   *   pip=0 → 内层正好等于窗口（1:1 铺满）
   *   pip=1 → 内层放大 1.35 倍并把人脸推到窗口中心
   * 之前 isFull 那一版会在过渡中途（w 越过 700 的第一帧）把缩放比从 1 直接跳到 1.35，
   * 位置也跟着跳，成片上就是一次突兀的「抖一下」。
   */
  const vw = st.w * (1 + (ZOOM - 1) * pip);
  const vh = vw * (1280 / 720);
  const left = pip * (st.w / 2 - FOCUS_X * vw);
  const top = pip * (st.h / 2 - FOCUS_Y * vh);

  return (
    <div
      style={{
        position: "absolute",
        left: st.x,
        top: st.y,
        width: st.w,
        height: st.h,
        borderRadius: st.r,
        overflow: "hidden",
        boxShadow: `0 20px 56px rgba(0,0,0,${0.66 * pip})`,
      }}
    >
      <OffthreadVideo
        src={staticFile(src)}
        style={{
          position: "absolute",
          left,
          top,
          width: vw,
          height: vh,
          objectFit: "cover",
        }}
      />
      {/* 圆窗外圈：随 pip 淡入淡出（原来是无过渡地整块出现，也是「闪」的一部分） */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: st.r,
          border: "3px solid rgba(139,124,255,0.72)",
          opacity: pip,
          pointerEvents: "none",
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: st.r,
          boxShadow: "inset 0 0 36px rgba(0,0,0,0.5)",
          opacity: pip,
          pointerEvents: "none",
        }}
      />
    </div>
  );
};

/**
 * 镜头层：只在当前段是 shot 时渲染。
 * 🔴 必须用 <Sequence> 包住：Remotion 里 useCurrentFrame() 返回的是**全局绝对帧**，
 *   而 shot 内部所有动画（入场、淡出）都按「段内相对帧」写。不包 Sequence 就会
 *   拿 495 去和「段长 210 帧」比较 → 一律判成已结束 → 整屏空（第一版实测就是这个坑）。
 */
const ShotLayer: React.FC<{ timeline: Seg[] }> = ({ timeline }) => {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const seg = timeline.find((s) => t >= s.t0 - 1e-6 && t < s.t1 + 1e-6);
  if (!seg || !seg.shot) return null;
  const durF = Math.max(1, Math.round((seg.t1 - seg.t0) * FPS));
  return (
    <Sequence from={Math.round(seg.t0 * FPS)} durationInFrames={durF} layout="none" name={`shot-${seg.shot.type}`}>
      <ShotRenderer shot={seg.shot} dur={durF} weight={seg.weight || "light"} />
    </Sequence>
  );
};

/** 顶部进度条：极细，收住整片节奏 */
const Progress: React.FC<{ total: number }> = ({ total }) => {
  const frame = useCurrentFrame();
  const w = interpolate(frame, [0, Math.max(1, total)], [0, 720], { extrapolateRight: "clamp" });
  return <div style={{ position: "absolute", left: 0, top: 0, width: w, height: 3, background: "#5046E5", opacity: 0.9 }} />;
};

export type DirectorProps = {
  timeline: Seg[];
  videoSrc: string;
  audioSrc?: string;
  total: number;
};

export const Director: React.FC<DirectorProps> = ({ timeline, videoSrc, audioSrc, total }) => {
  useFontsReady();
  return (
    <AbsoluteFill style={{ background: "#07060E" }}>
      <FontStyles />
      <Backdrop timeline={timeline} />
      <Person src={videoSrc} timeline={timeline} />
      <ShotLayer timeline={timeline} />
      <Progress total={total} />
      {audioSrc ? <Audio src={staticFile(audioSrc)} /> : null}
    </AbsoluteFill>
  );
};
