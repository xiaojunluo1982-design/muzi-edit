# 牧子剪辑（muzi-edit）

「已有素材 → 干净成片」的通用文本驱动剪辑链路。

用 ASR 逐字时间戳定剪点，删口误 / 重复 / 废话 → 段尾垫回气口 → 统一倍速 → 导演层画面编排 → 上字幕 → 出封面，再对成片反向校验。

## 目录结构

```
muzi-edit/
├── SKILL.md                 # 主文档：链路、规则、参数
├── references/
│   └── pitfalls.md          # 实测踩坑与兜底
├── scripts/                 # 剪辑脚本（node / python）
└── motion/                  # 导演层（Remotion 组件）
```

## 环境依赖

| 依赖 | 说明 |
|---|---|
| ffmpeg / ffprobe | 放进 PATH，或设 `VP_FFMPEG` / `VP_FFPROBE` |
| 字体目录 | 设 `VP_FONTS_DIR`，或放到 `<本skill>/fonts/` |
| Node ≥ 18 | 脚本基于 Node 运行 |
| Python 3 + Pillow | 出封面 |
| ASR 通道 | 云 ASR 或本地 whisper（按 SKILL.md 说明配置） |
| Remotion 工程 | 只有走导演层才需要，包内不装 node_modules |

## 使用

把这个 skill 装进你的 agent skill 目录即可。完整流程、参数和规则见 `muzi-edit/SKILL.md`。

## License

MIT
