<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">加载时序图</h1>
      <nav class="nav-list">
        <a
          v-for="item in navItems"
          :key="item.path"
          :href="item.path"
          class="nav-item"
          :class="{ active: isActive(item.path) }"
          @click.prevent="navigate(item.path)"
        >
          {{ item.label }}
        </a>
      </nav>
      <div class="side-footer">
        <button class="btn-side ghost" type="button" @click="downloadFullReport">完整导出JSON</button>
        <button class="btn-side ghost" type="button" @click="downloadCrossModule">跨模块CSV</button>
        <button class="btn-side ghost" type="button" @click="resetAll">重置全部数据</button>
      </div>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记页面加载时序剖面，记录首次加载至交互就绪的完整资源序列。</span>
        <span class="head-meta" data-testid="side-report-summary">{{ metaInfo }}</span>
      </header>
      <div v-if="route.path !== '/' && !isKnownModule" class="receipt-bar" data-testid="unknown-route">
        <span>没有登记名为「{{ moduleKey }}」的业务模块，已回到运营概览。</span>
      </div>
      <div v-if="unacceptedList.length" class="receipt-bar" data-testid="unaccepted-bar">
        <span>原选择尚未受理，请值班人重办：</span>
        <span v-for="item in unacceptedList" :key="item.recordedAt" data-testid="unaccepted-item">
          {{ item.moduleName }} 编号{{ item.entryId }}「{{ item.action }}」（{{ item.reason }}）
        </span>
        <button class="link" type="button" data-testid="unaccepted-clear" @click="dismissUnaccepted">我已重办</button>
      </div>
      <Suspense>
        <component :is="activeView" :key="route.path" :module-key="moduleKey" />
        <template #fallback>
          <p class="page-loading">正在载入页面…</p>
        </template>
      </Suspense>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MODULE_BY_KEY } from '@/data/modules'
import { navigate, useRoute } from '@/router'
import {
  batchResetAll,
  clearUnaccepted,
  downloadAllJson,
  downloadCrossModuleCsv,
  generateCrossModuleReport,
  listUnaccepted,
  type UnacceptedAction,
} from '@/api/local-service'

// 运营概览承担首屏；业务工作台按模块路径再按需取，未办理的模块不会同批进入浏览器。
const OverviewView = defineAsyncComponent(() => import('@/views/Overview.vue'))
const WorkbenchView = defineAsyncComponent(() => import('@/views/WorkbenchView.vue'))

const route = useRoute()
const reportSummary = ref('')
const unacceptedList = ref<UnacceptedAction[]>([])

const moduleKey = computed(() => (route.path === '/' ? '' : route.path.slice(1)))
const isKnownModule = computed(() => MODULE_BY_KEY.has(moduleKey.value))
const activeView = computed(() => (route.path === '/' || !isKnownModule.value ? OverviewView : WorkbenchView))
const metaInfo = computed(() => reportSummary.value)

function isActive(path: string): boolean {
  return route.path === path
}

async function refreshReport() {
  try {
    const report = await generateCrossModuleReport()
    reportSummary.value = `共${report.totalModules}个模块，${report.totalEntries}条记录`
  } catch {
    reportSummary.value = ''
  }
}

function refreshUnaccepted() {
  unacceptedList.value = listUnaccepted()
}

function dismissUnaccepted() {
  clearUnaccepted()
  refreshUnaccepted()
}

function onDataChanged() {
  void refreshReport()
  refreshUnaccepted()
}

onMounted(() => {
  void refreshReport()
  refreshUnaccepted()
  window.addEventListener('load-timeline:data-changed', onDataChanged)
})

onBeforeUnmount(() => {
  window.removeEventListener('load-timeline:data-changed', onDataChanged)
})

// 切到另一个模块后，侧栏统计要跟着当前落盘数据走，未浏览的模块也不能漏。
watch(() => route.path, () => { void refreshReport() })

function downloadFullReport() {
  downloadAllJson().catch(() => { /* noop */ })
}

function downloadCrossModule() {
  downloadCrossModuleCsv().catch(() => { /* noop */ })
}

function resetAll() {
  if (confirm('确定要重置全部模块数据为初始示例吗？当前修改将丢失！')) {
    batchResetAll().then(() => location.reload()).catch(() => { /* noop */ })
  }
}

const navItems = [
  { label: "运营概览", path: "/" },
  { label: "加载序列", path: "/timeline" },
  { label: "DNS解析", path: "/dns" },
  { label: "TCP连接", path: "/tcp" },
  { label: "TLS握手", path: "/ssl" },
  { label: "首字节时间", path: "/ttfb" },
  { label: "首次绘制", path: "/fcp" },
  { label: "最大绘制", path: "/lcp" },
  { label: "首次输入", path: "/fid" },
  { label: "交互就绪", path: "/tti" },
  { label: "慢资源", path: "/slow" },
  { label: "加载优先级", path: "/priority" },
  { label: "阻塞清单", path: "/block" },
  { label: "渲染阶段", path: "/render" },
  { label: "内存回收", path: "/gc" },
  { label: "事件处理", path: "/event" },
  { label: "聚合分析", path: "/summary" },
  { label: "阈值监控", path: "/threshold" },
  { label: "导出报告", path: "/export" },
]
</script>
