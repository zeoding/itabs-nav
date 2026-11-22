<script setup>
/**
 * 周报统计 widget（移植自 work-online 的 views/weekReport.vue）
 *
 * 功能：
 *  - 上传周报 .xlsx（读第 2 个工作表，需含「申请人 / ECR申请部门 / 变更类型」列）
 *    支持「选择文件」与拖拽到面板两种导入方式
 *  - 汇总表：变更类型 × 部门矩阵 + 百分比；明细表：申请人 × 部门矩阵
 *  - 饼图（按变更类型）+ 柱状图（按申请人，可缩放）
 *  - 导出 Excel：汇总页签 = 汇总表 + 明细表，数据页签 = 导入文件原始数据
 *  - 数据与生成时间持久化到 settings 表（weekReport.data / weekReport.savedAt）
 *
 * 相比原版的适配（行为差异见 detailRows）：
 *  - echarts 按需引入（core + Pie/Bar），实例挂 ref、卸载 dispose、
 *    ResizeObserver 跟随弹窗/全屏尺寸变化自动 resize
 *  - element-plus 按钮换本地样式；dayjs 换原生格式化；uniqBy 手写
 *  - localStorage 改走 IndexedDB settings 表（进备份）
 *  - 明细表部门列按「申请人 × 部门」逐格计数（原版把该申请人全部条数
 *    记在首次出现的部门列，跨部门申请时其余部门恒为 0）；每行总数与
 *    合计行数值不变
 *  - UI 文案走 i18n；「申请人/ECR申请部门/变更类型」是上传 xlsx 的表头约定
 *    （数据键），保持中文原样，仅在列头/合计行展示层经 colLabel/cellText 翻译
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import * as echarts from 'echarts/core'
import { BarChart, PieChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import * as XLSX from 'xlsx'
import { getSetting, setSetting } from '@/db'
import { formatDateTime as formatDate, formatYMD } from '@/utils/datetime'
import { downloadBlob } from '@/utils/download'
import { useMessage } from '@/composables/useMessage'
import { useConfirm } from '@/composables/useConfirm'
import { useFileDrop } from '@/composables/useFileDrop'
import { useSettingsStore } from '@/stores/settings'
import { $t } from '@/composables/useI18n'
import { RiFileUploadLine, RiDeleteBinLine, RiFileExcel2Line } from '@remixicon/vue'

echarts.use([
  BarChart,
  PieChart,
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  DataZoomComponent,
  CanvasRenderer,
])

const message = useMessage()
const { confirm } = useConfirm()
const settingsStore = useSettingsStore()
const { isDark } = storeToRefs(settingsStore)

const DATA_KEY = 'weekReport.data'
const SAVED_AT_KEY = 'weekReport.savedAt'

const rows = ref([])
const savedAt = ref(null)
const fileRef = ref(null)
/** 拖拽导入：机制收口在 useFileDrop（详见该文件注释） */
const { isDragging, onDragEnter, onDragLeave, onDrop } = useFileDrop(readFile)

/* ---------------- 表格（computed 派生，选完文件即更新） ---------------- */

const deptList = computed(() =>
  [...new Set(rows.value.map((r) => r['ECR申请部门']).filter(Boolean))]
)
const typeList = computed(() =>
  [...new Set(rows.value.map((r) => r['变更类型']).filter(Boolean))]
)

const detailColumns = computed(() => ['申请人', ...deptList.value, '总数'])
const totalColumns = computed(() => ['变更类型', ...deptList.value, '总数', '百分比'])

/* ---------- 表头/单元格展示翻译 ----------
 * 「申请人/ECR申请部门/变更类型」等是上传 xlsx 的表头约定（数据键），
 * 内部一律用中文键存取；仅在渲染层经 colLabel/cellText 翻译为当前语言。
 * 动态部门列（来自文件数据）原样展示。 */
const FIXED_COL_KEYS = {
  申请人: 'applicant',
  ECR申请部门: 'dept',
  变更类型: 'type',
  总数: 'total',
  百分比: 'percent',
}

/** 列头展示：固定列走 i18n，动态部门名原样 */
function colLabel(col) {
  const k = FIXED_COL_KEYS[col]
  return k ? $t(`weekReport.cols.${k}`) : col
}

/** 单元格展示：合计行首列的「总数」行标识翻译为当前语言，其余原样 */
function cellText(col, value) {
  if ((col === '申请人' || col === '变更类型') && value === '总数') return $t('weekReport.total')
  return value
}

const detailRows = computed(() => {
  const list = rows.value
  if (!list.length) return []
  const depts = deptList.value
  const seen = new Set()
  const perApplicant = []
  for (const item of list) {
    const name = item['申请人']
    if (seen.has(name)) continue
    seen.add(name)
    const row = { '申请人': name }
    for (const d of depts) {
      row[d] = list.filter((u) => u['申请人'] === name && u['ECR申请部门'] === d).length
    }
    row['总数'] = list.filter((u) => u['申请人'] === name).length
    perApplicant.push(row)
  }
  const totalRow = { '申请人': '总数' }
  for (const d of depts) {
    totalRow[d] = perApplicant.reduce((s, r) => s + (r[d] || 0), 0)
  }
  totalRow['总数'] = perApplicant.reduce((s, r) => s + r['总数'], 0)
  return [...perApplicant, totalRow]
})

const totalRows = computed(() => {
  const list = rows.value
  if (!list.length) return []
  const depts = deptList.value
  const perType = typeList.value.map((t) => {
    const row = { '变更类型': t }
    for (const d of depts) {
      row[d] = list.filter((u) => u['变更类型'] === t && u['ECR申请部门'] === d).length
    }
    row['总数'] = list.filter((u) => u['变更类型'] === t).length
    return row
  })
  const totalRow = { '变更类型': '总数' }
  for (const d of depts) {
    totalRow[d] = perType.reduce((s, r) => s + (r[d] || 0), 0)
  }
  totalRow['总数'] = perType.reduce((s, r) => s + r['总数'], 0)
  const grand = totalRow['总数']
  return [...perType, totalRow].map((r) => ({
    ...r,
    '百分比': grand ? `${((r['总数'] / grand) * 100).toFixed(2)}%` : '0.00%',
  }))
})

/* ---------------- 图表（echarts 按需，实例随组件销毁） ---------------- */

const overviewEl = ref(null)
const detailEl = ref(null)
let overviewChart = null
let detailChart = null
let resizeObserver = null

/** 图表文字色随深浅色切换（echarts 默认深灰，暗色下不可读） */
const chartText = computed(() => (isDark.value ? '#cbd5e1' : '#334155'))
const chartSubText = computed(() => (isDark.value ? '#94a3b8' : '#64748b'))

function renderCharts() {
  if (!rows.value.length) return
  renderOverview()
  renderDetail()
}

function renderOverview() {
  if (!overviewEl.value) return
  if (!overviewChart) overviewChart = echarts.init(overviewEl.value)
  overviewChart.setOption(
    {
      title: { text: $t('weekReport.sumChart'), left: 'left', textStyle: { color: chartText.value, fontSize: 14 } },
      tooltip: { trigger: 'item' },
      legend: { bottom: 'bottom', textStyle: { color: chartSubText.value } },
      series: [
        {
          type: 'pie',
          radius: '50%',
          label: { show: true, formatter: '{b}: {c} ({d}%)', color: chartText.value },
          data: totalRows.value
            .filter((r) => r['变更类型'] !== '总数')
            .map((r) => ({ value: r['总数'], name: r['变更类型'] })),
          emphasis: {
            itemStyle: {
              shadowBlur: 10,
              shadowOffsetX: 0,
              shadowColor: 'rgba(0, 0, 0, 0.5)',
            },
          },
        },
      ],
    },
    { notMerge: true }
  )
}

function renderDetail() {
  if (!detailEl.value) return
  if (!detailChart) detailChart = echarts.init(detailEl.value)
  // 副本排序（原版在渲染函数里原地 sort 改了表格数据源）
  const sorted = [...detailRows.value.filter((r) => r['申请人'] !== '总数')].sort(
    (a, b) => a['总数'] - b['总数']
  )
  detailChart.setOption(
    {
      title: { text: $t('weekReport.detailChart'), left: 'left', textStyle: { color: chartText.value, fontSize: 14 } },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: {},
      grid: { left: '0%', right: '2%', bottom: '8%', containLabel: true },
      xAxis: {
        type: 'category',
        data: sorted.map((r) => r['申请人']),
        axisLabel: { color: chartSubText.value },
      },
      yAxis: { type: 'value', axisLabel: { color: chartSubText.value } },
      dataZoom: [{ show: true, bottom: 0, start: 0, xAxisIndex: [0] }],
      series: [
        {
          type: 'bar',
          label: { show: true, position: 'top', color: chartText.value },
          barWidth: 12,
          data: sorted.map((r) => r['总数']),
        },
      ],
    },
    { notMerge: true }
  )
}

watch(rows, () => nextTick(renderCharts))
watch(isDark, () => nextTick(renderCharts))

/* ---------------- 文件读取 + 持久化 ---------------- */

function handleFile(e) {
  const file = e.target.files?.[0]
  e.target.value = '' // 允许重复选择同一文件
  readFile(file)
}

function readFile(file) {
  if (!file) return
  if (!/\.xlsx$/i.test(file.name)) {
    message.error($t('weekReport.onlyXlsx'))
    return
  }
  const reader = new FileReader()
    reader.onerror = () => message.error($t('weekReport.readFail'))
  reader.onload = (ev) => {
    try {
      const workbook = XLSX.read(new Uint8Array(ev.target.result), { type: 'array' })
      const sheet = workbook.Sheets[workbook.SheetNames[1]]
      if (!sheet) throw new Error('missing sheet')
      // 键清洗（沿用原版）：表头含换行符时去掉
      const parsed = XLSX.utils.sheet_to_json(sheet).map((item) => {
        const out = {}
        for (const key in item) out[key.replace(/[\r\n]/g, '')] = item[key]
        return out
      })
      const required = ['申请人', 'ECR申请部门', '变更类型']
      if (!parsed.length || !required.every((k) => k in parsed[0])) {
        message.error($t('weekReport.parseFailCols'))
        return
      }
      rows.value = parsed
      savedAt.value = formatDate(new Date())
      persist()
    } catch {
      message.error($t('weekReport.parseFail'))
    }
  }
  reader.readAsArrayBuffer(file)
}

async function persist() {
  try {
    await Promise.all([
      setSetting(DATA_KEY, rows.value),
      setSetting(SAVED_AT_KEY, savedAt.value),
    ])
  } catch {
    /* 持久化失败不阻塞本次展示 */
  }
}

/** 清空已生成的统计数据（表格 + 图表 + 持久化记录） */
async function clearData() {
  const ok = await confirm({
    title: $t('weekReport.clearTitle'),
    message: $t('weekReport.clearMsg'),
    okText: $t('weekReport.clear'),
    danger: true,
  })
  if (!ok) return
  rows.value = []
  savedAt.value = null
  await persist()
  message.success($t('weekReport.cleared'))
}

/* ---------------- 导出 Excel ---------------- */

const exporting = ref(false)

/** CJK 按双宽计的列宽自适应（封顶 40，最小 8） */
function aoaColWidths(aoa) {
  const widths = []
  for (const row of aoa) {
    row.forEach((cell, i) => {
      let w = 0
      for (const ch of String(cell == null ? '' : cell)) w += ch.charCodeAt(0) > 127 ? 2 : 1
      widths[i] = Math.max(widths[i] || 0, w)
    })
  }
  return widths.map((w) => Math.min(40, Math.max(8, w + 2)))
}

/**
 * 导出 Excel（两个页签，用已有 SheetJS 写入）：
 *  - 汇总：汇总表（变更类型 × 部门矩阵 + 百分比）+ 明细表（申请人 × 部门矩阵）
 *  - 数据：导入文件第 2 个工作表的原始数据
 */
async function exportExcel() {
  if (!rows.value.length || exporting.value) return
  exporting.value = true
  try {
    const wb = XLSX.utils.book_new()

    /* 页签一：汇总（汇总表 + 明细表） */
    const sumAoA = [
      [$t('weekReport.sumTitle')],
      [`${$t('weekReport.genTimePrefix')}${savedAt.value || $t('weekReport.noTime')}`],
      [],
      [$t('weekReport.sumTable')],
      totalColumns.value.map((c) => colLabel(c)),
      ...totalRows.value.map((r) => totalColumns.value.map((c) => r[c])),
      [],
      [$t('weekReport.detailTable')],
      detailColumns.value.map((c) => colLabel(c)),
      ...detailRows.value.map((r) => detailColumns.value.map((c) => r[c])),
    ]
    const wsSum = XLSX.utils.aoa_to_sheet(sumAoA)
    wsSum['!cols'] = aoaColWidths(sumAoA)
    XLSX.utils.book_append_sheet(wb, wsSum, $t('weekReport.sumSheet'))

    /* 页签二：数据（导入文件的原始行） */
    const wsData = XLSX.utils.json_to_sheet(rows.value)
    wsData['!cols'] = aoaColWidths([
      Object.keys(rows.value[0]),
      ...rows.value.map((r) => Object.values(r)),
    ])
    XLSX.utils.book_append_sheet(wb, wsData, $t('weekReport.dataSheet'))

    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
    downloadBlob(
      new Blob([buf], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      `${$t('weekReport.filePrefix')}_${formatYMD(new Date())}.xlsx`
    )
    message.success($t('weekReport.exported'))
  } catch (e) {
    console.error('[weekReport] 导出失败', e)
    message.error($t('weekReport.exportFail', { msg: e?.message || $t('weekReport.unknownError') }))
  } finally {
    exporting.value = false
  }
}

/** 原版 dayjs().format('YYYY-MM-DD HH:mm:ss') 的原生等价 */
onMounted(async () => {
  resizeObserver = new ResizeObserver(() => {
    overviewChart?.resize()
    detailChart?.resize()
  })
  if (overviewEl.value) resizeObserver.observe(overviewEl.value)
  if (detailEl.value) resizeObserver.observe(detailEl.value)
  // 上次的数据与生成时间（settings 表，进备份）
  const [data, at] = await Promise.all([
    getSetting(DATA_KEY, null),
    getSetting(SAVED_AT_KEY, null),
  ])
  if (Array.isArray(data) && data.length) {
    rows.value = data
    savedAt.value = at || null
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  overviewChart?.dispose()
  detailChart?.dispose()
  overviewChart = null
  detailChart = null
})
</script>

<template>
  <div
    class="week-report"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent
    @dragleave.prevent="onDragLeave"
    @drop.prevent="onDrop"
  >
    <transition name="wr-fade">
      <div v-if="isDragging" class="drop-overlay">
        <RiFileUploadLine size="40" aria-hidden="true" />
        <p>{{ $t('weekReport.dropToImport') }}</p>
      </div>
    </transition>
    <div class="toolbar">
      <input
        ref="fileRef"
        type="file"
        accept=".xlsx"
        class="file-input"
        @change="handleFile"
      />
      <button class="wr-btn" type="button" @click="fileRef?.click()">
        <RiFileUploadLine size="16" aria-hidden="true" />
        {{ $t('weekReport.pickFile') }}
      </button>
      <button
        v-if="rows.length"
        class="wr-btn ghost"
        type="button"
        :disabled="exporting"
        @click="exportExcel"
      >
        <RiFileExcel2Line size="16" aria-hidden="true" />
        {{ exporting ? $t('weekReport.exporting') : $t('weekReport.export') }}
      </button>
      <button
        v-if="rows.length"
        class="wr-btn danger"
        type="button"
        @click="clearData"
      >
        <RiDeleteBinLine size="16" aria-hidden="true" />
        {{ $t('weekReport.clear') }}
      </button>
      <span v-show="savedAt" class="gen-tag">{{ $t('weekReport.genAt', { t: savedAt }) }}</span>
    </div>

    <div class="panels">
      <div class="tables">
        <div v-if="!rows.length" class="empty-hint">
          <RiFileUploadLine size="34" aria-hidden="true" />
          <p>{{ $t('weekReport.emptyHint1') }}<br />{{ $t('weekReport.emptyHint2') }}</p>
        </div>
        <template v-else>
          <table class="wr-table">
            <thead>
              <tr>
                <td :colspan="totalColumns.length" class="table-title">{{ $t('weekReport.sumTable') }}</td>
              </tr>
              <tr>
                <th v-for="c in totalColumns" :key="c">{{ colLabel(c) }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, i) in totalRows"
                :key="i"
                :class="{ sum: i === totalRows.length - 1 }"
              >
                <td v-for="c in totalColumns" :key="c">{{ cellText(c, row[c]) }}</td>
              </tr>
            </tbody>
          </table>
          <table class="wr-table">
            <thead>
              <tr>
                <td :colspan="detailColumns.length" class="table-title">{{ $t('weekReport.detailTable') }}</td>
              </tr>
              <tr>
                <th v-for="c in detailColumns" :key="c">{{ colLabel(c) }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, i) in detailRows"
                :key="i"
                :class="{ sum: i === detailRows.length - 1 }"
              >
                <td v-for="c in detailColumns" :key="c">{{ cellText(c, row[c]) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </div>

      <div class="charts">
        <div ref="overviewEl" v-show="rows.length" class="chart overview"></div>
        <div ref="detailEl" v-show="rows.length" class="chart detail"></div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="less">
.week-report {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  position: relative;
}

.drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 2px dashed @accent;
  border-radius: @radius-card;
  color: @accent;
  font-size: 14px;
  font-weight: 600;
  background: color-mix(in srgb, @accent 10%, transparent);
  .glass-blur(2px);
  pointer-events: none;

  p {
    margin: 0;
  }
}

.wr-fade-enter-active,
.wr-fade-leave-active {
  transition: opacity @tr;
}

.wr-fade-enter-from,
.wr-fade-leave-to {
  opacity: 0;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.file-input {
  display: none;
}

.wr-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 16px;
  border: none;
  border-radius: @radius-pill;
  cursor: pointer;
  font-size: 13px;
  color: #fff;
  background: @accent-gradient;
  transition: transform @tr, box-shadow @tr;

  &:hover {
    box-shadow: 0 4px 14px color-mix(in srgb, @accent 40%, transparent);
  }

  &:active {
    transform: scale(0.96);
  }

  /* 导出按钮：非主操作，软色调 + 生成中禁用 */
  &.ghost {
    color: @accent;
    background: @accent-soft;

    &:hover:not(:disabled) {
      background: color-mix(in srgb, @accent 0.22%, transparent);
    }

    &:disabled {
      opacity: 0.6;
      cursor: wait;
    }
  }

  /* 清空按钮：危险色 */
  &.danger {
    background: @danger;

    &:hover {
      box-shadow: 0 4px 14px fade(@danger, 40%);
    }
  }
}

.gen-tag {
  padding: 3px 10px;
  border-radius: @radius-pill;
  font-size: 12px;
  color: @text-soft;
  background: @icon-bg;
}

.panels {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 14px;
  min-height: 0;
  /* 滚动区：工具栏固定在外；矩阵表列多时横向滚动，纵向滚动时表头吸顶。
     滚动条视觉隐藏，滚轮/触摸滚动不受影响 */
  flex: 1;
  overflow: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.tables {
  flex: 1.2;
  min-width: 320px;

  /* 空数据时 charts 区为空，表格区占满整行，空态提示才能在整个内容区居中 */
  &:has(.empty-hint) {
    flex: 1 1 100%;
  }
}

.charts {
  flex: 1;
  min-width: 300px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chart {
  width: 100%;

  &.overview {
    height: 280px;
  }

  &.detail {
    height: 340px;
  }
}

.wr-table {
  width: 100%;
  /* 矩阵列多时不压缩单元格，撑开 panels 横向滚动 */
  min-width: max-content;
  border-collapse: collapse;
  font-size: 12px;
  margin-bottom: 16px;

  th,
  td {
    border: 1px solid color-mix(in srgb, @text 16%, transparent);
    padding: 6px 10px;
    text-align: center;
  }

  th {
    background: @icon-bg;
    font-weight: 600;
  }

  /* 列头吸顶：毛玻璃垫底防透字；collapse 边框随 sticky 丢失，内阴影补右/下边 */
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    backdrop-filter: blur(8px);
    box-shadow: inset -1px -1px 0 color-mix(in srgb, @text 16%, transparent);
  }

  .table-title {
    background: @accent-gradient;
    color: #fff;
    font-size: 13px;
    font-weight: 600;
    padding: 8px;
  }

  tr.sum td {
    font-weight: 600;
    background: @icon-bg;
  }
}

.empty-hint {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 60px 12px;
  color: @text-soft;
  font-size: 13px;
  text-align: center;

  p {
    margin: 0;
    line-height: 1.6;
  }
}
</style>
