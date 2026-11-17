/**
 * 文字与版面的共用取值：悬浮操作条与右侧属性面板读同一份，
 * 免得两处色板 / 字体列表各写一遍、慢慢走形。
 */

/** 文字色板：黑白灰 + 一种点缀色，够覆盖影集排版，又不至于让人挑花眼。 */
export const TEXT_COLORS = ['#111111', '#666666', '#FFFFFF', '#B08D2A'] as const

/**
 * 通用字体族由系统解析到实际字体；画布与 PDF 复用同一份可嵌入字形。
 * labelKey 走 i18n，值本身同时是 CSS font-family 与 PDF 字体名。
 */
export const FONT_FAMILIES = [
  { value: 'serif', labelKey: 'admin.zine_font_serif' },
  { value: 'sans-serif', labelKey: 'admin.zine_font_sans' },
  { value: 'monospace', labelKey: 'admin.zine_font_mono' },
  { value: 'Arial', labelKey: 'admin.zine_font_arial' },
  { value: 'Georgia', labelKey: 'admin.zine_font_georgia' },
  { value: 'Courier New', labelKey: 'admin.zine_font_courier' },
  { value: 'SimSun', labelKey: 'admin.zine_font_song' },
  { value: 'SimHei', labelKey: 'admin.zine_font_heiti' },
  { value: 'KaiTi', labelKey: 'admin.zine_font_kaiti' },
  { value: 'FangSong', labelKey: 'admin.zine_font_fangsong' },
] as const

/** 字号范围（pt）。悬浮条与属性面板的步进按钮都受这两条边界约束。 */
export const MIN_FONT_SIZE = 8
export const MAX_FONT_SIZE = 72
/** 行高范围：小于 1 会叠字，大于 3 在影集版面上已经没有意义。 */
export const MIN_LINE_HEIGHT = 1
export const MAX_LINE_HEIGHT = 3
