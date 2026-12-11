<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button class="btn" type="button" @click="batchConfirm">
          批量提交确认
        </button>
        <button class="btn" type="button" @click="resetCurrentModule">
          重置本模块
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
      <article v-if="domainStats" class="stat-card">
        <span class="stat-label">性能等级</span>
        <strong class="stat-value" :class="perfClass">{{ perfLabel }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div v-if="domainStatsText" class="tr-summary" style="padding: 12px 16px; border-radius: 8px; margin-bottom: 12px;">
      <p style="margin: 0; font-size: 13px;">{{ domainStatsText }}</p>
    </div>

    <div v-if="lastReceipt" class="receipt-bar" data-testid="receipt-bar">
      <span>受理回执：</span>
      <strong data-testid="receipt-no">{{ lastReceipt.receiptNo }}</strong>
      <span>编号 {{ lastReceipt.entryId }} · {{ lastReceipt.action }} · {{ lastReceipt.status }} · {{ shortTime(lastReceipt.handledAt) }}</span>
      <button class="link" type="button" data-testid="receipt-check" @click="verifyReceipt">核对回执</button>
      <span v-if="receiptCheck" data-testid="receipt-check-result">{{ receiptCheck }}</span>
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'

import {
  createEntry,
  downloadEntries,
  findReceipt,
  listEntries,
  listReceipts,
  moduleMeta,
  runAction as applyAction,
  batchRunAction,
  recordUnaccepted,
  resetModule,
  type ActionReceipt,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import { loadDomain, type DomainModule } from '@/domain'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const domain = shallowRef<DomainModule | null>(null)
const lastReceipt = ref<ActionReceipt | null>(null)
const receiptCheck = ref('')
let disposed = false

function shortTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])

const domainStats = computed(() => {
  const current = domain.value
  if (!current) return null
  try {
    return current.calculateStats?.(rows.value) ?? null
  } catch {
    return null
  }
})

const domainStatsText = computed(() => {
  const ds = domainStats.value
  if (!ds) return ''
  const lines: string[] = []
  for (const [key, value] of Object.entries(ds)) {
    if (typeof value === 'number') {
      const label = key.replace(/([A-Z])/g, ' $1').trim()
        .replace(/^./, (s: string) => s.toUpperCase())
      lines.push(`${label}: ${Math.round(value)}`)
    } else if (typeof value === 'string' && value) {
      lines.push(`${key}: ${value}`)
    }
  }
  return lines.slice(0, 5).join(' ｜ ')
})

const perfLabel = computed(() => {
  const ds = domainStats.value as Record<string, unknown> | null
  const current = domain.value as Record<string, unknown> | null
  if (!ds || !current) return '—'
  try {
    if (typeof current.classifyPerformance === 'function' && ds.avgLoadTime !== undefined) {
      const level = (current.classifyPerformance as (v: number) => string)(ds.avgLoadTime as number)
      const labels: Record<string, string> = { excellent: '优秀', good: '良好', needs_improvement: '需改进', poor: '差' }
      return labels[level] ?? level
    }
    if (typeof current.classifyLcpPerformance === 'function' && ds.avgLcpTime !== undefined) {
      return (current.classifyLcpPerformance as (v: number) => string)(ds.avgLcpTime as number)
    }
    if (typeof current.classifyFcpPerformance === 'function' && ds.avgFcpTime !== undefined) {
      return (current.classifyFcpPerformance as (v: number) => string)(ds.avgFcpTime as number)
    }
  } catch { /* noop */ }
  return '—'
})

const perfClass = computed(() => {
  const label = perfLabel.value
  if (label === '优秀' || label === 'good') return 'pass-tag'
  if (label === '良好' || label === 'normal' || label === 'needs_improvement') return 'warn-tag'
  if (label === '差' || label === 'poor') return 'fail-tag'
  return ''
})

const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function verifyReceipt() {
  if (!lastReceipt.value) return
  const stored = findReceipt(lastReceipt.value.receiptNo)
  receiptCheck.value = stored
    ? `已受理：${stored.moduleName} 编号${stored.entryId}「${stored.status}」`
    : '未查到回执，请重办'
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  receiptCheck.value = ''
  // 先记下点击时的归属：后续即使已切到别的页面，结果也只回到这里。
  const targetMeta = meta
  const entryId = Number(row.id)
  let result
  try {
    // 动作始终落在点击时所属的模块与编号上；即使随后切到别的页面，
    // 受理结果也只会回写原模块，并留下可查回执。
    result = await applyAction(targetMeta.key, entryId, action)
  } catch (error) {
    const detail = error instanceof Error ? error.message : '操作失败'
    const message = detail.startsWith('Failed to fetch') || detail.startsWith('error loading')
      ? `${targetMeta.name}资源未能载入，原选择尚未受理`
      : detail
    // 原选择没有受理：留下待重办提示，不因页面切换而静默丢掉。
    recordUnaccepted(targetMeta, entryId, action, message)
    if (!disposed) errorMessage.value = message
    return
  }

  if (!result.ok) {
    // 业务规则拒绝（校验、重复办理等）也算未受理，同样留痕。
    recordUnaccepted(targetMeta, entryId, action, result.message)
    if (!disposed) errorMessage.value = result.message
    return
  }

  if (result.receipt) {
    lastReceipt.value = result.receipt
  } else if (!disposed) {
    // 已落盘但回执没保存：仍按受理结果回写列表，并提示只差回执。
    errorMessage.value = result.message
  }
  if (!disposed) await reload()
}

async function batchConfirm() {
  errorMessage.value = ''
  try {
    const result = await batchRunAction(meta.key, '提交确认')
    errorMessage.value = result.message
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批量确认失败'
  }
}

async function resetCurrentModule() {
  if (confirm(`确定要重置${meta.name}模块为初始示例数据吗？`)) {
    await resetModule(meta.key)
    await reload()
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber || disposed) return
    rows.value = payload.items
    total.value = payload.total
  } catch (error) {
    if (current === requestNumber && !disposed) {
      errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
    }
  }
}

onMounted(async () => {
  // 本模块所属的领域逻辑按需加载，未浏览的模块不会被一起取回。
  try {
    domain.value = await loadDomain(meta.key)
  } catch {
    domain.value = null
  }
  const recent = listReceipts(meta.key)
  if (recent.length) lastReceipt.value = recent[recent.length - 1]
  await reload()
})

// 组件卸载（切换到别的模块）后，取消不再需要的列表回写，但已提交的动作照常落盘。
onBeforeUnmount(() => {
  disposed = true
})
</script>
