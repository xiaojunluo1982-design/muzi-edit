/**
 * fonts.tsx —— 字体加载（最简实现）
 *
 * 放置位置：拷进你的 Remotion 工程 `src/fonts.tsx`
 *   src/director/Director.tsx
 *   src/director/Shots.tsx
 *   src/fonts.tsx          ← 本文件
 *
 * 这里给的是「能编译、能跑」的最小实现：不做异步字体加载，直接用系统已装字体。
 * 如果你的工程已经有自己的字体方案（推荐 @remotion/google-fonts 或 @remotion/fonts），
 * **删掉本文件**，改为引入你工程里的那一份即可 —— Director.tsx 只用到两个导出：
 *   FontStyles      一个渲染 <style> 的组件
 *   useFontsReady() 返回 boolean，true 表示字体已就绪可以开渲
 */
import React from "react";

/** 标题/正文字体族。想换字体只改这三行 */
export const FONT_TITLE = '"Source Han Serif SC", "Noto Serif SC", serif';
export const FONT_BODY = '"Source Han Sans SC", "Noto Sans SC", sans-serif';
export const FONT_SERIF = '"Source Han Serif SC", "Noto Serif SC", serif';

/** 注入一段全局样式，保证组件里 fontFamily 生效 */
export const FontStyles: React.FC = () => (
  <style>{`
    * { -webkit-font-smoothing: antialiased; }
  `}</style>
);

/** 最小实现：认为系统字体始终就绪 */
export const useFontsReady = (): boolean => true;
