import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, ensureStore, listRows, notifyChange, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { loadDomain } from '@/domain'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export async function listEntries(key: string, filters: Record<string, string> = {}): Promise<PageResult> {
  await ensureStore()
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export async function createEntry(key: string, values: Record<string, string>): Promise<ActionResult> {
  const meta = moduleMeta(key)
  await ensureStore()
  const domain = await loadDomain(key)
  const missing = domain.validate(values)
  if (missing.length) {
    return { ok: false, message: `校验未通过：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export interface HandleResult {
  ok: boolean
  message: string
  /** 受理回执：动作已落盘时生成，可凭编号查回。 */
  receipt?: ActionReceipt
}

export interface ActionReceipt {
  receiptNo: string
  moduleKey: string
  moduleName: string
  entryId: number
  action: string
  status: string
  handledAt: string
}

const RECEIPT_KEY = 'load-timeline:receipts'

/**
 * 回执单独存一个键，避免为了写回执把整份业务数据重新落盘。
 * 写回执失败时返回 false，调用方据此改成「未受理」提示。
 */
function writeReceipt(receipt: ActionReceipt): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true
  try {
    const raw = window.localStorage.getItem(RECEIPT_KEY)
    const receipts = raw ? JSON.parse(raw) : []
    const list = Array.isArray(receipts) ? receipts : []
    list.push(receipt)
    // 只留最近的一批，避免回执无限占用本地空间。
    window.localStorage.setItem(RECEIPT_KEY, JSON.stringify(list.slice(-200)))
    return true
  } catch {
    return false
  }
}

function readReceipts(): ActionReceipt[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECEIPT_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function listReceipts(moduleKey?: string): ActionReceipt[] {
  const receipts = readReceipts()
  return moduleKey ? receipts.filter((item) => item.moduleKey === moduleKey) : receipts
}

export function findReceipt(receiptNo: string): ActionReceipt | undefined {
  return readReceipts().find((item) => item.receiptNo === receiptNo)
}

export interface UnacceptedAction {
  moduleKey: string
  moduleName: string
  entryId: number
  action: string
  reason: string
  recordedAt: string
}

const UNACCEPTED_KEY = 'load-timeline:unaccepted'

/**
 * 人在办理途中切走时，如果原选择没能受理，就在这里留一条待重办提示：
 * 回到任意页面都能看到「原选择尚未受理，请值班人重办」，不会静默丢掉。
 */
export function recordUnaccepted(meta: ModuleMeta, entryId: number, action: string, reason: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    const raw = window.localStorage.getItem(UNACCEPTED_KEY)
    const list = raw ? JSON.parse(raw) : []
    const next: UnacceptedAction[] = [
      ...(Array.isArray(list) ? list : []),
      {
        moduleKey: meta.key,
        moduleName: meta.name,
        entryId,
        action,
        reason,
        recordedAt: new Date().toISOString(),
      },
    ]
    window.localStorage.setItem(UNACCEPTED_KEY, JSON.stringify(next.slice(-50)))
    notifyChange()
  } catch { /* 提示本身写不进去时不再阻塞 */ }
}

export function listUnaccepted(): UnacceptedAction[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const parsed = JSON.parse(window.localStorage.getItem(UNACCEPTED_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function clearUnaccepted(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(UNACCEPTED_KEY)
    notifyChange()
  }
}

function makeReceipt(meta: ModuleMeta, entryId: number, action: string, status: string): ActionReceipt {
  return {
    receiptNo: `${meta.key.toUpperCase()}-${Date.now().toString(36)}-${entryId}`,
    moduleKey: meta.key,
    moduleName: meta.name,
    entryId,
    action,
    status,
    handledAt: new Date().toISOString(),
  }
}

export async function runAction(key: string, id: number, action: string): Promise<HandleResult> {
  const meta = moduleMeta(key)
  await ensureStore()
  const domain = await loadDomain(key)
  const target = domain.actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  try {
    saveRows(key, next)
  } catch {
    return { ok: false, message: `${meta.name}尚未受理：本机存储写入失败，请稍后重试` }
  }
  const receipt = makeReceipt(meta, id, action, target)
  if (!writeReceipt(receipt)) {
    return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」（回执保存失败）` }
  }
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」`, receipt }
}

export async function resetModule(key: string): Promise<PageResult> {
  await resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export async function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): Promise<{ filename: string; content: string }> {
  const meta = moduleMeta(key)
  await ensureStore()
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `﻿${lines.join('\n')}` }
}

function downloadBlob(filename: string, content: string, type: string): void {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export async function downloadEntries(key: string, filters: Record<string, string> = {}): Promise<void> {
  const { filename, content } = await exportEntries(key, filters)
  downloadBlob(filename, content, 'text/csv;charset=utf-8')
}

// ========== 跨模块操作 ==========

export interface CrossModuleReport {
  generatedAt: string
  totalModules: number
  totalEntries: number
  moduleSummaries: {
    key: string
    name: string
    total: number
    pending: number
    confirmed: number
    abnormal: number
  }[]
}

export async function generateCrossModuleReport(): Promise<CrossModuleReport> {
  await ensureStore()
  const data = allRows()
  const summaries = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = data[meta.key] ?? []
    return {
      key: meta.key,
      name: meta.name,
      total: entries.length,
      pending: entries.filter((r) => r.pending).length,
      confirmed: entries.filter((r) => r.status === '已确认').length,
      abnormal: entries.filter((r) => r.abnormal).length,
    }
  })
  return {
    generatedAt: new Date().toISOString(),
    totalModules: summaries.length,
    totalEntries: summaries.reduce((s, m) => s + m.total, 0),
    moduleSummaries: summaries,
  }
}

export async function downloadCrossModuleReport(): Promise<void> {
  const report = await generateCrossModuleReport()
  downloadBlob(
    `cross-module-report-${Date.now()}.json`,
    JSON.stringify(report, null, 2),
    'application/json',
  )
}

// ========== JSON 批量导出 ==========

export interface FullExportData {
  exportVersion: number
  exportedAt: string
  repo: string
  modules: Record<string, EntryRow[]>
  meta: { key: string; name: string; entity: string }[]
}

export async function exportAllJson(): Promise<FullExportData> {
  await ensureStore()
  const data = allRows()
  return {
    exportVersion: 1,
    exportedAt: new Date().toISOString(),
    repo: 'load-timeline',
    modules: data,
    meta: [...MODULE_BY_KEY.values()].map((m) => ({ key: m.key, name: m.name, entity: m.entity })),
  }
}

export async function downloadAllJson(): Promise<void> {
  const exportData = await exportAllJson()
  downloadBlob(
    `full-export-load-timeline-${Date.now()}.json`,
    JSON.stringify(exportData, null, 2),
    'application/json',
  )
}

// ========== 数据导入与校验 ==========

export interface ImportResult {
  ok: boolean
  importedModules: number
  importedEntries: number
  skippedEntries: number
  errors: string[]
}

function validateImportModule(key: string, rows: unknown[]): string[] {
  const errors: string[] = []
  if (!MODULE_BY_KEY.has(key)) {
    errors.push(`模块 ${key} 未在系统中登记`)
    return errors
  }
  if (!Array.isArray(rows)) {
    errors.push(`模块 ${key} 的数据格式无效，需要数组`)
    return errors
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as Record<string, unknown>
    if (!row || typeof row !== 'object') {
      errors.push(`模块 ${key} 第${i + 1}条数据格式无效`)
      continue
    }
    if (typeof row.id !== 'number') {
      errors.push(`模块 ${key} 第${i + 1}条缺少有效id`)
    }
  }
  return errors
}

function sanitizeRow(row: Record<string, unknown>): EntryRow {
  return {
    id: typeof row.id === 'number' ? row.id : 0,
    status: typeof row.status === 'string' ? row.status : '草稿',
    pending: typeof row.pending === 'boolean' ? row.pending : true,
    abnormal: typeof row.abnormal === 'boolean' ? row.abnormal : false,
    ...row,
  }
}

export async function importFromJson(jsonStr: string): Promise<ImportResult> {
  const result: ImportResult = {
    ok: false,
    importedModules: 0,
    importedEntries: 0,
    skippedEntries: 0,
    errors: [],
  }
  try {
    const parsed = JSON.parse(jsonStr)
    if (!parsed || typeof parsed !== 'object') {
      result.errors.push('JSON数据格式无效')
      return result
    }
    await ensureStore()
    const modules = (parsed.modules ?? parsed) as Record<string, unknown>
    const existingData = allRows()

    for (const [key, rows] of Object.entries(modules)) {
      const validationErrors = validateImportModule(key, rows as unknown[])
      if (validationErrors.length > 0) {
        result.errors.push(...validationErrors)
        result.skippedEntries += Array.isArray(rows) ? (rows as unknown[]).length : 0
        continue
      }
      const existing = existingData[key] ?? []
      const sanitizedRows = (rows as Record<string, unknown>[]).map(sanitizeRow)
      const existingIds = new Set(existing.map((r) => r.id))
      const newRows = sanitizedRows.filter((r) => !existingIds.has(r.id))
      saveRows(key, [...existing, ...newRows])
      result.importedModules++
      result.importedEntries += newRows.length
    }
    result.ok = result.errors.length === 0
  } catch (err) {
    result.errors.push(`JSON解析异常: ${err instanceof Error ? err.message : String(err)}`)
  }
  return result
}

// ========== 批量操作 ==========

export async function batchRunAction(
  key: string,
  action: string,
): Promise<{ success: number; failed: number; message: string }> {
  await ensureStore()
  const rows = listRows(key)
  let success = 0
  let failed = 0

  for (const row of rows) {
    const result = await runAction(key, Number(row.id), action)
    if (result.ok) {
      success++
    } else {
      failed++
    }
  }
  return {
    success,
    failed,
    message: `批量${action}: 成功${success}条, 失败${failed}条`,
  }
}

export async function batchConfirmAll(): Promise<{
  results: { key: string; name: string; confirmed: number; failed: number }[]
}> {
  const results: { key: string; name: string; confirmed: number; failed: number }[] = []
  for (const meta of MODULE_BY_KEY.values()) {
    const batch = await batchRunAction(meta.key, '提交确认')
    results.push({
      key: meta.key,
      name: meta.name,
      confirmed: batch.success,
      failed: batch.failed,
    })
  }
  return { results }
}

export async function batchResetAll(): Promise<void> {
  for (const meta of MODULE_BY_KEY.values()) {
    await resetRows(meta.key)
  }
}

// ========== 增强导出 ==========

export async function downloadCrossModuleCsv(): Promise<void> {
  await ensureStore()
  const data = allRows()
  const header = ['模块', 'ID', '状态', '待处理', '异常']
  const lines = [header.map(csvCell).join(',')]
  for (const [key, rows] of Object.entries(data)) {
    const meta = MODULE_BY_KEY.get(key)
    const name = meta?.name ?? key
    for (const row of rows) {
      lines.push([
        name,
        row.id,
        String(row.status),
        row.pending ? '是' : '否',
        row.abnormal ? '是' : '否',
      ].map(csvCell).join(','))
    }
  }
  downloadBlob(
    `all-modules-summary-${Date.now()}.csv`,
    `﻿${lines.join('\n')}`,
    'text/csv;charset=utf-8',
  )
}

// ========== 跨模块统计 ==========

export interface PageLoadAggregation {
  pagePath: string
  timelineCount: number
  dnsCount: number
  tcpCount: number
  sslCount: number
  ttfbAvg: number
  fcpAvg: number
  lcpAvg: number
  ttiAvg: number
}

export async function aggregateByPagePath(): Promise<PageLoadAggregation[]> {
  await ensureStore()
  const data = allRows()
  const map = new Map<string, {
    timelineCount: number; dnsCount: number; tcpCount: number; sslCount: number
    ttfbSum: number; ttfbCount: number; fcpSum: number; fcpCount: number
    lcpSum: number; lcpCount: number; ttiSum: number; ttiCount: number
  }>()

  const getOrCreate = (key: string) => {
    if (!map.has(key)) {
      map.set(key, {
        timelineCount: 0, dnsCount: 0, tcpCount: 0, sslCount: 0,
        ttfbSum: 0, ttfbCount: 0, fcpSum: 0, fcpCount: 0,
        lcpSum: 0, lcpCount: 0, ttiSum: 0, ttiCount: 0,
      })
    }
    return map.get(key)!
  }

  for (const row of data.timeline ?? []) {
    const path = String(row['页面路径'] ?? '未知')
    getOrCreate(path).timelineCount++
  }
  for (const row of data.ttfb ?? []) {
    const path = String(row['请求URL'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.ttfbSum += Number(row['TTFB毫秒']) || 0
    bucket.ttfbCount++
  }
  for (const row of data.fcp ?? []) {
    const path = String(row['绘制元素'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.fcpSum += Number(row['绘制时刻']) || 0
    bucket.fcpCount++
  }
  for (const row of data.lcp ?? []) {
    const path = String(row['元素标签'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.lcpSum += Number(row['呈现时刻']) || 0
    bucket.lcpCount++
  }
  for (const row of data.tti ?? []) {
    const path = String(row['就绪时刻'] ?? '').split('/').slice(0, 3).join('/') || '未知'
    const bucket = getOrCreate(path)
    bucket.ttiSum += Number(row['就绪时刻']) || 0
    bucket.ttiCount++
  }

  return Array.from(map.entries())
    .map(([path, d]) => ({
      pagePath: path,
      timelineCount: d.timelineCount,
      dnsCount: d.dnsCount,
      tcpCount: d.tcpCount,
      sslCount: d.sslCount,
      ttfbAvg: d.ttfbCount > 0 ? Math.round(d.ttfbSum / d.ttfbCount) : 0,
      fcpAvg: d.fcpCount > 0 ? Math.round(d.fcpSum / d.fcpCount) : 0,
      lcpAvg: d.lcpCount > 0 ? Math.round(d.lcpSum / d.lcpCount) : 0,
      ttiAvg: d.ttiCount > 0 ? Math.round(d.ttiSum / d.ttiCount) : 0,
    }))
    .sort((a, b) => b.timelineCount - a.timelineCount)
}

export async function loadOverview(): Promise<OverviewResult> {
  await ensureStore()
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
