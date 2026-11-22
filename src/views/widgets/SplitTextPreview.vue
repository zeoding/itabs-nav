<script setup>
/**
 * 文本分割 widget 预览(单文件融合版)
 * - 由原 src/views/split/ 下 5 个组件融合而来:
 *   SplitTextPanel(状态/逻辑) + SplitInputPanel + SplitOptionsPanel
 *   + SplitActions + SplitOutputPanel
 * - 功能保持不变:拆分 / 去重 / 分组 / 重复统计 / 复制 / 清空 / 导出(xlsx 优先,CSV 兜底)
 * - 新增数据配置:填充行数 / 填充编码 / 每条值单独行数,支持「导出配置后数据」
 * - 不再依赖 element-plus / lodash / @vueuse;xlsx 按需动态加载(仅导出时)
 */
import { ref, computed, onMounted, watch } from 'vue'
import { setSetting, migrateSetting } from '@/db'
import { copyText } from '@/utils/clipboard'
import { $t } from '@/composables/useI18n'

const STORAGE_KEY = 'splitText.inputValue'
const DRAFT_KEY = 'splitDraft'

const SPLIT_OPTIONS = [
  { labelKey: 'splitText.sepComma', value: '1', map: ',' },
  { labelKey: 'splitText.sepSemicolon', value: '2', map: ';' },
  { labelKey: 'splitText.sepSlash', value: '3', map: '/' },
  { labelKey: 'splitText.sepNewline', value: '4', map: '\n' },
  { labelKey: 'splitText.sepCustom', value: '5', map: null },
]

// === 状态 ===
const inputValue = ref('')
const splitType = ref('1')
const customSplit = ref('')
const groupCount = ref('200')
const removeDuplicate = ref(false)
const showRepeatCount = ref(false)
const customInputEl = ref(null)

// 数据配置:填充行数(全局默认,1-200) / 填充编码(填充行写入值本身) / 每条值单独行数
const fillLines = ref(1)
const fillCode = ref(false)
const configRows = ref([])

// === 派生 ===
const formatValue = computed(() => {
  return inputValue.value
    .replace(/\n/g, ',')
    .replace(/\//g, ',')
    .replace(/;/g, ',')
    .replace(/,/g, ',')
    .split(',')
    .filter(Boolean)
})

function resolveSeparator() {
  // 「自定义」分割：直接采用自定义输入（留空兜底逗号，避免空串把内容粘连）
  if (splitType.value === '5') return customSplit.value || ','
  if (customSplit.value) return customSplit.value
  return SPLIT_OPTIONS.find((s) => s.value === splitType.value)?.map ?? ','
}

/** 切换分割方式；选中「自定义」时聚焦自定义输入框引导填写 */
function onSplitTypeChange(v) {
  splitType.value = v
  if (v === '5') customInputEl.value?.focus()
}

function joinGroup(arr) {
  return arr.join(resolveSeparator())
}

function chunkArray(arr, size) {
  if (!size || size < 1) return [arr]
  const out = []
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size))
  }
  return out
}

const outValue = computed(() => {
  const arr = removeDuplicate.value
    ? Array.from(new Set(formatValue.value))
    : formatValue.value
  const size = Number(groupCount.value)
  if (size > 0) {
    const chunks = chunkArray(arr, size)
    return chunks.map((c) => joinGroup(c)).join('\n===================================================\n')
  }
  return joinGroup(arr)
})

const repeatValue = computed(() => {
  const counts = {}
  for (const item of formatValue.value) {
    counts[item] = (counts[item] || 0) + 1
  }
  return Object.entries(counts)
    .map(([k, v]) => `${k} : ${v}`)
    .join('\n')
})

const outputCount = computed(() => {
  if (!removeDuplicate.value) return formatValue.value.length
  return Array.from(new Set(formatValue.value)).length
})

// 数据配置表的值列表：与主输出口径一致（开启去重则去重）
const configValues = computed(() =>
  removeDuplicate.value ? Array.from(new Set(formatValue.value)) : formatValue.value
)

// 值列表变化时重建配置表，保留已有值此前手动设置的行数
watch(configValues, (vals) => {
  const prev = new Map(configRows.value.map((r) => [r.value, r.line]))
  configRows.value = vals.map((v) => ({ value: v, line: prev.get(v) ?? fillLines.value }))
})

// 填充行数变化 → 同步作用于配置表每一行（对齐参考实现）
watch(fillLines, (v) => {
  const n = Math.min(200, Math.max(1, Math.floor(Number(v) || 1)))
  configRows.value.forEach((r) => {
    r.line = n
  })
})

/** 单行行数钳位（0-200），导出前兜底 */
function clampLine(v) {
  return Math.min(200, Math.max(0, Math.floor(Number(v) || 0)))
}

// === 操作 ===
async function handleCopy() {
  const ok = await copyText(outValue.value)
  notify(ok ? 'success' : 'error', ok ? $t('splitText.copyOk') : $t('splitText.copyFail'))
}

function handleClear() {
  inputValue.value = ''
  setSetting(DRAFT_KEY, '').catch(() => {})
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
}

/**
 * 统一导出：aoa 行数组 → xlsx（动态 import，仅点击导出时加载）→ 失败降级 CSV
 */
async function downloadSheet(wsData, filename, sheetName = 'Sheet1', cols = null) {
  let XLSX = null
  try {
    XLSX = await import('xlsx')
  } catch {
    /* 降级 CSV */
  }
  if (XLSX?.utils) {
    const ws = XLSX.utils.aoa_to_sheet(wsData)
    if (cols) ws['!cols'] = cols
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, sheetName)
    XLSX.writeFile(wb, `${filename}.xlsx`)
    return
  }

  // CSV 兜底
  const csv = wsData
    .map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n')
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${filename}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function handleExport() {
  const sep = resolveSeparator()
  const size = Number(groupCount.value)
  const groups = size > 0 ? chunkArray(formatValue.value, size) : [formatValue.value]
  const rows = [[$t('splitText.colIndex'), $t('splitText.colValue')]].concat(
    groups.map((g, i) => [i + 1, g.join(sep)])
  )
  downloadSheet(rows, `split-${Date.now()}`, 'Sheet1', [{ wpx: 100 }, { wpx: 1000 }])
}

/**
 * 导出配置后数据：每条值一行，随后按该值的「行数」追加填充行
 * （填充编码开启时填充行写入值本身，否则留空；第二列固定「填充的值」标记）
 */
function handleExportConfig() {
  const wsData = [[$t('splitText.thValue'), '']]
  configRows.value.forEach((row) => {
    wsData.push([row.value])
    for (let i = 0; i < clampLine(row.line); i++) {
      wsData.push([fillCode.value ? row.value : '', $t('splitText.fillMarker')])
    }
  })
  downloadSheet(wsData, `split-config-${Date.now()}`, $t('splitText.sheetConfig'))
}

/**
 * 轻量通知:派发 CustomEvent,由 MessageHost(若已挂载)统一消费;
 * 未挂载时降级为 console
 */
function notify(type, message) {
  window.dispatchEvent(new CustomEvent('app:message', { detail: { type, text: message } }))
  if (type === 'error') console.warn('[SplitTextPreview]', message)
}

// === 持久化（IndexedDB `settings` 表，含 localStorage 遗留迁移；写防抖 300ms） ===
let draftTimer = null
onMounted(async () => {
  try {
    const saved = await migrateSetting(DRAFT_KEY, STORAGE_KEY, '')
    if (saved) inputValue.value = saved
  } catch {
    /* ignore */
  }
})

watch(inputValue, (v) => {
  clearTimeout(draftTimer)
  draftTimer = setTimeout(() => {
    setSetting(DRAFT_KEY, v).catch(() => {})
  }, 300)
})
</script>

<template>
  <div class="split-preview">
    <div class="split-panel">
      <!-- 输入 -->
      <section class="panel-section">
        <h4 class="section-title">{{ $t('splitText.input') }}</h4>
        <div class="split-input">
          <textarea
            v-model="inputValue"
            class="split-textarea"
            :rows="6"
            placeholder=""
          />
        </div>
      </section>

      <!-- 选项 -->
      <section class="panel-section">
        <div class="split-options">
          <!-- 分隔方式：方式单选 + 自定义分隔符同行 -->
          <div class="opt-row">
            <label class="opt-label">{{ $t('splitText.splitMethod') }}</label>
            <div class="sep-row">
              <div class="radio-group">
                <label
                  v-for="item in SPLIT_OPTIONS"
                  :key="item.value"
                  :class="['radio-opt', { active: splitType === item.value }]"
                >
                  <input
                    type="radio"
                    :value="item.value"
                    :checked="splitType === item.value"
                    @change="onSplitTypeChange(item.value)"
                  />
                <span>{{ $t(item.labelKey) }}</span>
              </label>
            </div>
              <input
                ref="customInputEl"
                v-model="customSplit"
                class="text-input sep-input"
                :placeholder="$t('splitText.customPlaceholder')"
              />
            </div>
          </div>

          <!-- 其余配置 -->
          <div class="opt-grid">
            <div class="opt-cell">
              <label class="opt-label">{{ $t('splitText.groupCount') }}</label>
              <input
                v-model="groupCount"
                class="text-input"
                :placeholder="$t('splitText.groupCountPlaceholder')"
              />
              <p class="opt-hint">{{ $t('splitText.groupCountHint') }}</p>
            </div>

            <div class="opt-cell opt-cell-check">
              <label class="checkbox-opt">
                <input v-model="removeDuplicate" type="checkbox" />
                <span>{{ $t('splitText.dedupe') }}</span>
              </label>
            </div>

            <div class="opt-cell opt-cell-check">
              <label class="checkbox-opt">
                <input v-model="showRepeatCount" type="checkbox" />
                <span>{{ $t('splitText.showRepeats') }}</span>
              </label>
            </div>
          </div>
        </div>
      </section>

      <!-- 操作 -->
      <section class="panel-section">
        <h4 class="section-title">{{ $t('splitText.actions') }}</h4>
        <div class="split-actions">
          <button
            type="button"
            class="act-btn primary"
            :disabled="!formatValue.length"
            @click="handleExport"
          >
            {{ $t('splitText.export') }}
          </button>
          <button
            type="button"
            class="act-btn success"
            :disabled="!configRows.length"
            @click="handleExportConfig"
          >
            {{ $t('splitText.exportConfig') }}
          </button>
          <button
            type="button"
            class="act-btn ghost"
            :disabled="!outValue"
            @click="handleCopy"
          >
            {{ $t('splitText.copy') }}
          </button>
          <button
            type="button"
            class="act-btn ghost"
            :disabled="!inputValue"
            @click="handleClear"
          >
            {{ $t('splitText.clear') }}
          </button>
        </div>
      </section>

      <!-- 输出 -->
      <section class="panel-section">
        <h4 class="section-title">{{ $t('splitText.output') }}</h4>
        <div class="split-output">
          <!-- 顶部统计 -->
          <div class="stats">
            <span>{{ $t('splitText.inputCount', { n: formatValue.length }) }}</span>
            <span>{{ $t('splitText.outputCount', { n: outputCount }) }}</span>
          </div>

          <!-- 输出区 -->
          <div class="out-grid" :class="{ 'two-col': showRepeatCount }">
            <textarea
              class="out-textarea"
              :rows="14"
              :value="outValue"
              readonly
            />
            <template v-if="showRepeatCount">
              <div class="repeat-label">{{ $t('splitText.valueAndCount') }}</div>
              <textarea
                class="out-textarea"
                :rows="14"
                :value="repeatValue"
                readonly
              />
            </template>
          </div>
        </div>
      </section>

      <!-- 数据配置：填充行数 / 填充编码 / 每条值单独行数（供「导出配置后数据」使用） -->
      <section class="panel-section">
        <h4 class="section-title">{{ $t('splitText.dataConfig') }}</h4>
        <div class="config-bar">
          <div class="config-field">
            <label class="opt-label">{{ $t('splitText.fillLines') }}</label>
            <input
              v-model.number="fillLines"
              class="text-input num-input"
              type="number"
              min="1"
              max="200"
            />
            <p class="opt-hint">{{ $t('splitText.fillLinesHint') }}</p>
          </div>
          <div class="config-field config-field-check">
            <label class="opt-label">{{ $t('splitText.fillCode') }}</label>
            <label class="checkbox-opt">
              <input v-model="fillCode" type="checkbox" />
              <span>{{ $t('splitText.fillCodeLabel') }}</span>
            </label>
            <p class="opt-hint">{{ $t('splitText.fillCodeHint') }}</p>
          </div>
        </div>

        <div class="config-table-wrap">
          <table class="config-table">
            <thead>
              <tr>
                <th>{{ $t('splitText.thValue') }}</th>
                <th class="col-line">{{ $t('splitText.thLines') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, idx) in configRows" :key="idx">
                <td class="cfg-value" :title="row.value">{{ row.value }}</td>
                <td class="col-line">
                  <input
                    v-model.number="row.line"
                    class="line-input"
                    type="number"
                    min="0"
                    max="200"
                  />
                </td>
              </tr>
              <tr v-if="!configRows.length">
                <td colspan="2" class="cfg-empty">{{ $t('splitText.emptyHint') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped lang="less">
.split-preview {
  width: 100%;
}

.split-panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: @text;
}

.panel-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: @text-soft;
  letter-spacing: 0.4px;
  text-transform: uppercase;
}

/* ---- 输入 ---- */
.split-input {
  width: 100%;
}

.split-textarea {
  width: 100%;
  resize: vertical;
  border: 1px solid color-mix(in srgb, @accent 0.18%, transparent);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.6);
  color: @text;
  padding: 10px 14px;
  font-size: 13px;
  line-height: 1.6;
  font-family: inherit;
  outline: none;
  transition: border-color 0.15s ease;

  &:focus {
    border-color: @accent;
  }

  [data-theme='dark'] & {
    background: rgba(255, 255, 255, 0.07);
  }
}

/* ---- 选项 ---- */
.split-options {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.opt-label {
  display: block;
  font-size: 12px;
  font-weight: 500;
  color: @text-soft;
  margin-bottom: 6px;
}

.opt-hint {
  margin: 4px 0 0;
  font-size: 11px;
  color: @text-soft;
}

.radio-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 分割方式行：radio 组 + 自定义分隔符输入同行 */
.sep-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.sep-input {
  flex: 1;
  min-width: 170px;
  /* 高度对齐 radio 圆片 */
  padding: 7px 12px;
}

.radio-opt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-radius: @radius-pill;
  background: rgba(31, 41, 55, 0.06);
  color: @text;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
  user-select: none;

  input {
    display: none;
  }

  &:hover {
    background: color-mix(in srgb, @accent 0.1%, transparent);
  }

  &.active {
    background: @accent-gradient;
    color: #fff;
  }
}

.opt-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
}

.opt-cell-check {
  display: flex;
  align-items: center;
  /* 网格行内垂直居中，与左侧输入框观感对齐 */
  align-self: center;
}

.text-input {
  width: 100%;
  border: 1px solid color-mix(in srgb, @accent 0.18%, transparent);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.6);
  color: @text;
  padding: 9px 12px;
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s ease;

  &:focus {
    border-color: @accent;
  }

  [data-theme='dark'] & {
    background: rgba(255, 255, 255, 0.07);
  }
}

.checkbox-opt {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: @text;
  cursor: pointer;
  user-select: none;

  input {
    width: 16px;
    height: 16px;
    accent-color: @accent;
  }
}

/* ---- 操作栏 ---- */
.act-variant(@bg, @shadow) {
  background: @bg;

  &:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: 0 4px 12px @shadow;
  }
}

.split-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.act-btn {
  height: 36px;
  padding: 0 18px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
  border: none;
  color: #fff;
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  &.primary {
    .act-variant(
      @accent-gradient,
      color-mix(in srgb, @accent 0.35%, transparent)
    );
  }

  &.success {
    .act-variant(#22c55e, rgba(34, 197, 94, 0.35));
  }

  /* 次要操作：中性底色，避免多枚实色按钮并排过吵 */
  &.ghost {
    background: @icon-bg;
    color: @text-soft;

    &:hover:not(:disabled) {
      transform: translateY(-1px);
      background: @icon-bg-hover;
    }
  }
}

/* ---- 输出 ---- */
.split-output {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.stats {
  display: flex;
  gap: 20px;
  font-size: 12px;
  color: @text-soft;
}

.out-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;

  &.two-col {
    grid-template-columns: 1fr auto 1fr;
    align-items: stretch;
  }
}

.repeat-label {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  font-size: 12px;
  color: @text-soft;
  padding-right: 8px;
}

.out-textarea {
  width: 100%;
  resize: vertical;
  border: 1px solid color-mix(in srgb, @accent 0.18%, transparent);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.6);
  color: @text;
  padding: 10px 14px;
  font-size: 13px;
  line-height: 1.6;
  font-family: inherit;
  outline: none;

  [data-theme='dark'] & {
    background: rgba(255, 255, 255, 0.07);
  }
}

/* ---- 数据配置 ---- */
.config-bar {
  display: flex;
  align-items: flex-start;
  gap: 28px;
  flex-wrap: wrap;
}

.config-field {
  min-width: 170px;
}

.num-input {
  width: 140px;
}

/* 行数数字输入：复用文本输入的观感，尺寸收窄 */
.line-input {
  width: 90px;
  border: 1px solid color-mix(in srgb, @accent 0.18%, transparent);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.6);
  color: @text;
  padding: 5px 8px;
  font-size: 12px;
  outline: none;
  transition: border-color 0.15s ease;

  &:focus {
    border-color: @accent;
  }

  [data-theme='dark'] & {
    background: rgba(255, 255, 255, 0.07);
  }
}

.config-table-wrap {
  max-height: 260px;
  overflow: auto;
  border: 1px solid color-mix(in srgb, @accent 0.18%, transparent);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.6);
  .thin-scrollbar();

  [data-theme='dark'] & {
    background: rgba(255, 255, 255, 0.07);
  }
}

.config-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;

  th,
  td {
    padding: 7px 12px;
    text-align: left;
    border-bottom: 1px solid color-mix(in srgb, @text 12%, transparent);
  }

  /* 表头吸顶：毛玻璃垫底防透字；collapse 边框随 sticky 丢失，内阴影补下边（同周报表） */
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: @icon-bg;
    backdrop-filter: blur(8px);
    font-size: 12px;
    font-weight: 600;
    color: @text-soft;
    box-shadow: inset 0 -1px 0 color-mix(in srgb, @text 16%, transparent);
  }

  .col-line {
    width: 110px;
  }

  /* 值列占满剩余宽度，超长省略 */
  .cfg-value {
    max-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .cfg-empty {
    text-align: center;
    color: @text-soft;
    font-size: 12px;
    padding: 18px 12px;
  }
}

/* ---- 窄屏适配 ---- */
@media (max-width: 640px) {
  .sep-input {
    flex-basis: 100%;
  }

  .opt-grid {
    grid-template-columns: repeat(2, 1fr);
  }

  .config-bar {
    gap: 16px;
  }
}
</style>
