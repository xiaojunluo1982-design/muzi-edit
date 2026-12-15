import React from "react";
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

/**
 * Shots.tsx —— 导演层的「镜头」组件库（数据驱动）
 *
 * 与 v3/V3Scenes.tsx 的区别：v3 是**手工写死**的四个场景（换一天口播要改帧号），
 * 这里是**按 director_plan.json 的 shot 描述渲染**，同一个组件吃不同数据。
 *
 * 两类镜头（主理人 2026-11-01 指令）：
 *  · FLOAT（light）：普通动效，**漂浮在原视频上面**，人物保持全屏 —— 关键词 / 金句 / 数字 / CTA
 *  · STAGE（heavy）：需要大面积展示或表达，人物缩小到角落 —— 对比 / 清单 / 序号 / 素材
 */
const BRAND = {
  purple: "#5046E5",
  purpleLight: "#8B7CFF",
  white: "#FFFFFF",
  gold: "#E8C15A",
  ink70: "rgba(255,255,255,0.72)",
  ink45: "rgba(255,255,255,0.45)",
  panel: "rgba(12,10,24,0.82)",
  border: "rgba(139,124,255,0.42)",
};

const FONT_TITLE = "MZDisplay"; // 优设标题黑
const FONT_BODY = "MZBody"; // 阿里普惠体 Heavy
const FONT_SERIF = "MZZhenYan"; // 锐字真言体

const clamp = { extrapolateLeft: "clamp" as const, extrapolateRight: "clamp" as const };

// ------------------------------------------------------------------
// 入场原语
// ------------------------------------------------------------------
const Slam: React.FC<{ at?: number; dur?: number; children: React.ReactNode; style?: React.CSSProperties }> = ({
  at = 0,
  dur = 9,
  children,
  style,
}) => {
  const f = useCurrentFrame();
  const p = interpolate(f, [at, at + dur], [0, 1], clamp);
  const s = interpolate(p, [0, 0.62, 1], [1.34, 0.97, 1]);
  const o = interpolate(f, [at, at + 4], [0, 1], clamp);
  return (
    <div style={{ opacity: o, transform: `scale(${s})`, transformOrigin: "center", ...style }}>{children}</div>
  );
};

const Rise: React.FC<{ at?: number; y?: number; dur?: number; children: React.ReactNode; style?: React.CSSProperties }> = ({
  at = 0,
  y = 26,
  dur = 12,
  children,
  style,
}) => {
  const f = useCurrentFrame();
  const p = spring({ frame: f - at, fps: 30, config: { damping: 18, mass: 0.6 } });
  return (
    <div style={{ opacity: Math.min(1, Math.max(0, p)), transform: `translateY(${(1 - p) * y}px)`, ...style }}>
      {children}
    </div>
  );
};

/** 整体出画：段末淡出，避免硬切 */
const OutWrap: React.FC<{ dur: number; children: React.ReactNode }> = ({ dur, children }) => {
  const f = useCurrentFrame();
  const o = interpolate(f, [Math.max(0, dur - 9), dur], [1, 0], clamp);
  return <AbsoluteFill style={{ opacity: o }}>{children}</AbsoluteFill>;
};

// ------------------------------------------------------------------
// FLOAT · 漂浮类（人物保持全屏）
// ------------------------------------------------------------------
/** 漂浮条的位置：默认在上方（避开脸 y330–700 与底部字幕 y>900） */
const FLOAT_TOP = 158;

const FloatShell: React.FC<{ children: React.ReactNode; tone?: "dark" | "gold"; style?: React.CSSProperties }> = ({
  children,
  tone = "dark",
  style,
}) => (
  <div
    style={{
      display: "inline-flex",
      alignItems: "center",
      gap: 16,
      padding: "20px 34px",
      borderRadius: 22,
      background: tone === "gold" ? "rgba(232,193,90,0.94)" : BRAND.panel,
      border: `2px solid ${tone === "gold" ? "rgba(255,255,255,0.30)" : BRAND.border}`,
      boxShadow: "0 18px 48px rgba(0,0,0,0.46)",
      backdropFilter: "blur(6px)",
      ...style,
    }}
  >
    {children}
  </div>
);

/** 漂浮：关键词大字 */
export const FloatKeyword: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const text = String(shot.text || "");
  const size = text.length > 14 ? 40 : text.length > 10 ? 46 : 54;
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: 0, right: 0, top: FLOAT_TOP, display: "flex", justifyContent: "center" }}>
        <Slam at={2}>
          <FloatShell>
            <div
              style={{
                fontFamily: FONT_TITLE,
                fontSize: size,
                lineHeight: 1.24,
                color: BRAND.white,
                letterSpacing: 1,
                whiteSpace: "nowrap",
              }}
            >
              {text}
            </div>
          </FloatShell>
        </Slam>
      </div>
    </OutWrap>
  );
};

/** 漂浮：数字（一个数砸出来） */
export const FloatNumber: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - 2, fps, config: { damping: 12, mass: 0.85 } });
  const scale = interpolate(p, [0, 1], [1.6, 1]);
  const shine = interpolate(frame, [8, 40], [-40, 140], clamp);
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: 0, right: 0, top: FLOAT_TOP - 30, display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
        <div style={{ transform: `scale(${scale})`, opacity: Math.min(1, p * 1.4) }}>
          <div
            style={{
              position: "relative",
              fontFamily: FONT_TITLE,
              fontSize: 132,
              lineHeight: 1,
              color: BRAND.gold,
              WebkitTextStroke: "3px rgba(0,0,0,0.55)",
              textShadow: "0 10px 36px rgba(0,0,0,0.62)",
              overflow: "hidden",
            }}
          >
            {String(shot.value || "")}
            <div
              style={{
                position: "absolute",
                top: 0,
                left: `${shine}%`,
                width: 46,
                height: "100%",
                background: "linear-gradient(100deg, transparent, rgba(255,255,255,0.72), transparent)",
                filter: "blur(3px)",
              }}
            />
          </div>
        </div>
        {shot.label ? (
          <Rise at={12}>
            <div
              style={{
                fontFamily: FONT_BODY,
                fontSize: 28,
                color: BRAND.white,
                background: "rgba(12,10,24,0.78)",
                padding: "8px 20px",
                borderRadius: 12,
                border: `1px solid ${BRAND.border}`,
              }}
            >
              {String(shot.label)}
            </div>
          </Rise>
        ) : null}
      </div>
    </OutWrap>
  );
};

/** 漂浮：金句 —— 竖线开引号，逐字上浮 */
export const FloatQuote: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const text = String(shot.text || "");
  const words = [...text];
  const frame = useCurrentFrame();
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: 48, right: 48, top: FLOAT_TOP - 10 }}>
        <FloatShell style={{ alignItems: "flex-start", padding: "24px 30px" }}>
          <div style={{ width: 6, alignSelf: "stretch", borderRadius: 3, background: BRAND.gold, flexShrink: 0 }} />
          <div style={{ display: "flex", flexWrap: "wrap", fontFamily: FONT_SERIF, fontSize: 44, lineHeight: 1.42, color: BRAND.white }}>
            {words.map((c, i) => {
              const p = interpolate(frame, [4 + i * 0.9, 12 + i * 0.9], [0, 1], clamp);
              return (
                <span key={i} style={{ opacity: p, transform: `translateY(${(1 - p) * 12}px)` }}>
                  {c}
                </span>
              );
            })}
          </div>
        </FloatShell>
      </div>
    </OutWrap>
  );
};

/** 漂浮：CTA —— 关键词高亮，做「去评论区」的动作感 */
export const FloatCta: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const frame = useCurrentFrame();
  const pulse = 1 + 0.03 * Math.sin(frame / 7);
  const kw = shot.keyword ? String(shot.keyword) : "";
  return (
    <OutWrap dur={dur}>
      {/* bottom:430 —— 不是 300。300 时整块 CTA 落在 y≈846–980，正好压进 t11 两行字幕区（896–1020），
          实测「两份落地笔记 免费发你」被字幕整行盖住。430 后 CTA 底边到 850，与字幕留 46px。 */}
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 430, display: "flex", flexDirection: "column", alignItems: "center", gap: 14 }}>
        <Rise at={2}>
          <FloatShell tone="gold" style={{ transform: `scale(${pulse})` }}>
            <div style={{ fontFamily: FONT_TITLE, fontSize: 46, color: "#1A1526", whiteSpace: "nowrap" }}>
              评论区打 {kw || "111"}
            </div>
          </FloatShell>
        </Rise>
        {shot.text ? (
          <Rise at={14}>
            <div style={{ fontFamily: FONT_BODY, fontSize: 26, color: BRAND.white, background: "rgba(12,10,24,0.80)", padding: "8px 20px", borderRadius: 12, border: `1px solid ${BRAND.border}` }}>
              {String(shot.text)}
            </div>
          </Rise>
        ) : null}
      </div>
    </OutWrap>
  );
};

// ------------------------------------------------------------------
// STAGE · 大面积类（人物缩到右下角）
// ------------------------------------------------------------------
/** 舞台安全区：人物圆窗固定右下 (452,930,240,240)，内容避开这块 */
const STAGE = { x: 28, y: 116, w: 664, h: 790 };

/**
 * 🔴 舞台背景不在这里画 —— 由 Director 的 Backdrop 层统一提供。
 *   原因：heavy 镜头的内容层在人物**上层**，如果这里铺一层全屏渐变，
 *   会把缩到右下角的人物一起盖掉（第一版就是这个问题）。层序必须是：
 *   背景 → 人物 → 镜头内容。
 */

const StageEyebrow: React.FC<{ text: string }> = ({ text }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
    <div style={{ width: 42, height: 4, background: BRAND.gold, borderRadius: 2 }} />
    <span style={{ fontFamily: FONT_BODY, fontSize: 21, color: BRAND.ink45, letterSpacing: 3 }}>{text}</span>
  </div>
);

/** 序号卡：01 / 02 + 一句话 */
export const StageIndex: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const n = String(shot.n || 1).padStart(2, "0");
  const text = String(shot.text || "");
  // 字号自适应：保证 15 字以内单行放得下（第一版固定 50px，折出「…去持 / 续」单字落行）
  const size = text.length <= 10 ? 58 : text.length <= 14 ? 50 : text.length <= 18 ? 44 : 40;
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: STAGE.x, top: STAGE.y + 110, width: STAGE.w }}>
        <StageEyebrow text="切入点" />
        <Slam at={3} dur={11} style={{ marginTop: 18 }}>
          <div style={{ fontFamily: FONT_TITLE, fontSize: 226, lineHeight: 0.86, color: BRAND.purpleLight, opacity: 0.92 }}>{n}</div>
        </Slam>
        <Rise at={14} y={30}>
          <div style={{ fontFamily: FONT_TITLE, fontSize: size, lineHeight: 1.32, color: BRAND.white, marginTop: 10 }}>
            {text}
          </div>
        </Rise>
      </div>
    </OutWrap>
  );
};

/** 清单：逐条上浮 + 序号点 */
export const StageList: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const items: string[] = (shot.items || []).slice(0, 4);
  const frame = useCurrentFrame();
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: STAGE.x, top: STAGE.y + 30, width: STAGE.w, display: "flex", flexDirection: "column", gap: 26 }}>
        <StageEyebrow text="都在里面" />
        {items.map((it, i) => {
          const p = interpolate(frame, [6 + i * 8, 20 + i * 8], [0, 1], clamp);
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 20,
                opacity: p,
                transform: `translateX(${(1 - p) * -28}px)`,
                background: "rgba(255,255,255,0.05)",
                border: "1px solid rgba(255,255,255,0.10)",
                borderRadius: 16,
                padding: "20px 24px",
              }}
            >
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  background: BRAND.purple,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontFamily: FONT_TITLE,
                  fontSize: 24,
                  color: BRAND.white,
                  flexShrink: 0,
                }}
              >
                {i + 1}
              </div>
              <div style={{ fontFamily: FONT_TITLE, fontSize: 40, color: BRAND.white, lineHeight: 1.2 }}>{it}</div>
            </div>
          );
        })}
      </div>
    </OutWrap>
  );
};

/** 对比：左右两栏，中间一道分割 */
export const StageCompare: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const frame = useCurrentFrame();
  const pL = interpolate(frame, [4, 18], [0, 1], clamp);
  const pR = interpolate(frame, [12, 26], [0, 1], clamp);
  // 显式换行：文案里写 \n 或 | 就在那断行（编排侧给的是完整短语，不许让渲染器按宽度硬折）
  // 字号按**最长那一行**自适应，保证 7 字以内单行放得下，不会折出「干更 / 多的事」这种断词
  const lines = (text: string) => String(text || "").split(/\\n|\n|\|/).map((s) => s.trim()).filter(Boolean);
  const fitSize = (ls: string[]) => {
    const m = Math.max(...ls.map((s) => s.length), 1);
    return m <= 5 ? 42 : m <= 6 ? 38 : m <= 7 ? 34 : m <= 9 ? 30 : 27;
  };
  const card = (text: string, tone: "a" | "b", p: number) => {
    const ls = lines(text);
    const size = fitSize(ls.length ? ls : [""]);
    return (
      <div
        style={{
          flex: 1,
          opacity: p,
          transform: `translateY(${(1 - p) * 24}px)`,
          background: tone === "a" ? "rgba(255,92,122,0.12)" : "rgba(80,70,229,0.18)",
          border: `2px solid ${tone === "a" ? "rgba(255,92,122,0.45)" : "rgba(139,124,255,0.55)"}`,
          borderRadius: 20,
          padding: "28px 22px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          minHeight: 210,
        }}
      >
        <div style={{ fontFamily: FONT_BODY, fontSize: 20, letterSpacing: 3, color: tone === "a" ? "#FF8AA0" : BRAND.purpleLight }}>
          {tone === "a" ? "现在" : "换成 AI"}
        </div>
        <div style={{ fontFamily: FONT_TITLE, fontSize: size, lineHeight: 1.34, color: BRAND.white }}>
          {ls.map((s, i) => (
            <div key={i}>{s}</div>
          ))}
        </div>
      </div>
    );
  };
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: STAGE.x, top: STAGE.y + 60, width: STAGE.w }}>
        <StageEyebrow text="一对比就明白" />
        <div style={{ display: "flex", gap: 18, marginTop: 30, alignItems: "stretch" }}>
          {card(String(shot.left || ""), "a", pL)}
          <div style={{ width: 2, background: "rgba(255,255,255,0.14)", borderRadius: 1 }} />
          {card(String(shot.right || ""), "b", pR)}
        </div>
      </div>
    </OutWrap>
  );
};

/** 素材图：缓慢推拉（Ken Burns），圆角卡片 */
export const StageImage: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const frame = useCurrentFrame();
  const p = interpolate(frame, [0, Math.max(20, dur)], [1.0, 1.08], clamp);
  const o = interpolate(frame, [0, 10], [0, 1], clamp);
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: STAGE.x, top: STAGE.y + 10, width: STAGE.w, height: STAGE.h - 30, opacity: o }}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 22,
            overflow: "hidden",
            border: "2px solid rgba(139,124,255,0.35)",
            boxShadow: "0 26px 70px rgba(0,0,0,0.6)",
          }}
        >
          <Img
            src={staticFile(String(shot.src || ""))}
            style={{ width: "100%", height: "100%", objectFit: "contain", background: "#0A0814", transform: `scale(${p})` }}
          />
        </div>
        {shot.tags && shot.tags.length ? (
          <Rise at={16}>
            <div style={{ position: "absolute", bottom: -18, left: 18, fontFamily: FONT_BODY, fontSize: 22, color: BRAND.white, background: "rgba(12,10,24,0.9)", border: `1px solid ${BRAND.border}`, borderRadius: 14, padding: "6px 16px" }}>
              {shot.tags.slice(0, 2).join(" · ")}
            </div>
          </Rise>
        ) : null}
      </div>
    </OutWrap>
  );
};

/** 素材视频：同比例内嵌，不裁不拉，带边缘压暗 */
export const StageVideo: React.FC<{ shot: any; dur: number }> = ({ shot, dur }) => {
  const o = interpolate(useCurrentFrame(), [0, 10], [0, 1], clamp);
  return (
    <OutWrap dur={dur}>
      <div style={{ position: "absolute", left: STAGE.x, top: STAGE.y + 10, width: STAGE.w, height: STAGE.h - 30, opacity: o }}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 22,
            overflow: "hidden",
            border: "2px solid rgba(139,124,255,0.35)",
            boxShadow: "0 26px 70px rgba(0,0,0,0.6)",
            background: "#0A0814",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <OffthreadVideo
            src={staticFile(String(shot.src || ""))}
            muted
            style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
          />
        </div>
      </div>
    </OutWrap>
  );
};

// ------------------------------------------------------------------
export const ShotRenderer: React.FC<{ shot: any; dur: number; weight: string }> = ({ shot, dur, weight }) => {
  if (!shot) return null;
  if (weight === "light") {
    switch (shot.type) {
      case "num":
        return <FloatNumber shot={shot} dur={dur} />;
      case "quote":
        return <FloatQuote shot={shot} dur={dur} />;
      case "cta":
        return <FloatCta shot={shot} dur={dur} />;
      default:
        return <FloatKeyword shot={shot} dur={dur} />;
    }
  }
  switch (shot.type) {
    case "index":
      return <StageIndex shot={shot} dur={dur} />;
    case "list":
      return <StageList shot={shot} dur={dur} />;
    case "compare":
      return <StageCompare shot={shot} dur={dur} />;
    case "asset_image":
      return <StageImage shot={shot} dur={dur} />;
    case "asset_video":
      return <StageVideo shot={shot} dur={dur} />;
    default:
      return <FloatKeyword shot={shot} dur={dur} />;
  }
};
