# Courier 应用图标

`courier-orbit-master.png` 为使用内置 imagegen 生成的原创图标母版。青紫色发光星核与金属星轨表达灵感生成和交付，不包含文字或第三方商标。

运行资源为 AppScope 和 entry 的 `app_icon.png`，统一从母版缩放至 216×216，不预裁圆角；系统桌面负责图标遮罩。跨模块资产工具 `src/public/devtools/assets/generate_logos.py` 的 `make_courier()` 读取此母版，重新执行不会恢复旧闪电图标。

生成方式：内置 imagegen；不使用 API Key 或 CLI 生图。仅进行运行资源所需的尺寸缩放，保留母版。

生成提示词：

> Use case: logo-brand. Create ONE final production-ready app icon for Courier (快递员), an open-source AI-powered personal app factory and app discovery companion. Primary request: a striking, premium futuristic logo, more exciting than a generic delivery box. A single bold crystalline four-point star / ignition core wrapped by one elegant orbital ribbon; the flowing orbit subtly evokes delivery and making ideas real. Luminous cyan and electric violet with a small warm-magenta accent on deep midnight-indigo. Sculpted polished glass and brushed titanium, precise beveled edges, controlled neon edge lighting, strong contrast. Clean iconic silhouette legible at 48px. Straight-on centered composition, symbol contained within central 66% of square for mobile OS circular masking. Full-bleed opaque midnight gradient background to all four edges, square canvas 1024x1024 or larger. No lettering, no Chinese text, no watermark, no mockup, no outer app tile, no extra logos, no tiny decorative particles, no character, no busy scenery. One coherent distinctive symbol, extremely polished graphic design.
