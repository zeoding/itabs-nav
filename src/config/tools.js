/**
 * 内置工具卡统一配置（唯一真相源）
 *
 * 原先「工具卡」元数据散落在 4 处、各自维护、极易漂移：
 *   1. App.vue            TOOL_PRESETS（name/url/icon）+ TOOL_TITLE_KEYS（任务栏标题 key）
 *   2. stores/sites.js    seedIfEmpty 的默认首页工具 + ensureWallpaperCard
 *   3. views/sites/SiteEditor.vue         WIDGETS + FALLBACK_WIDGET_TEXT
 *   4. views/dialogs/WidgetPreviewDialog.vue  FALLBACK_WIDGET_TEXT
 *
 * 现统一收口到本文件；新增一个工具只需在此追加一条，并在
 * WidgetPreviewDialog 里补一行对应的预览组件映射即可。
 *
 * 字段约定：
 *   - kind        工具类型，同时是站点 url 的 action 后缀（action:<kind>）
 *   - icon        emoji 图标
 *   - titleKey    展示名（卡片/任务栏/预览标题）的 i18n key
 *   - descKey     一句话描述的 i18n key
 *   - categoryKey 分类标签的 i18n key
 *   - category    逻辑分类（当前恒为 'tool'，供 widget 对象透传）
 */

/** 站点 url 约定：工具卡用 action: 协议前缀 */
export const TOOL_ACTION_PREFIX = 'action:'

/** 工具 action url 构造 */
export function toolActionUrl(kind) {
  return `${TOOL_ACTION_PREFIX}${kind}`
}

export const TOOLS = [
  {
    kind: 'split-text',
    icon: '✂️',
    titleKey: 'widgets.splitText',
    descKey: 'widgets.descs.splitText',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'free-email',
    icon: '📫',
    titleKey: 'widgets.freeEmail',
    descKey: 'widgets.descs.freeEmail',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'wallpaper',
    icon: '🖼️',
    titleKey: 'widgets.wallpaper',
    descKey: 'widgets.descs.wallpaper',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'week-report',
    icon: '📊',
    titleKey: 'widgets.weekReport',
    descKey: 'widgets.descs.weekReport',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'encode-decode',
    icon: '🔐',
    titleKey: 'widgets.encodeDecode',
    descKey: 'widgets.descs.encodeDecode',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'qr-code',
    icon: '🏁',
    titleKey: 'widgets.qrCode',
    descKey: 'widgets.descs.qrCode',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'content-diff',
    icon: '🔀',
    titleKey: 'widgets.contentDiff',
    descKey: 'widgets.descs.contentDiff',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
  {
    kind: 'pdf-merge',
    icon: '📄',
    titleKey: 'widgets.pdfMerge',
    descKey: 'widgets.descs.pdfMerge',
    categoryKey: 'siteEditor.widgetCats.tool',
    category: 'tool',
  },
]

/** kind → 工具定义 */
export const TOOLS_BY_KIND = Object.fromEntries(TOOLS.map((t) => [t.kind, t]))

/** 全部工具 kind（与 TOOLS 同源，供 db 校验派生） */
export const TOOL_KINDS = TOOLS.map((t) => t.kind)

/** 工具卡判定：kind 是否属于内置工具（单一真相源在此，db 不再重复定义） */
export function isToolKind(kind) {
  return TOOL_KINDS.includes(kind)
}

/** 新用户默认首页除「百度」外附带的工具卡（顺序即卡片顺序） */
export const SEED_TOOL_KINDS = ['split-text', 'free-email', 'wallpaper', 'week-report']
