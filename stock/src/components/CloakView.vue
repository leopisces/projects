<script setup>
// 工作台视图（老板键 Alt+Q）：整屏伪装成一个普通内部任务看板。
// 约定：这里的文案保持「普通办公」口径，不出现任何业务敏感字样（tests/cloak.test.mjs 会检查）。
import { onMounted, onUnmounted } from 'vue'

const emit = defineEmits(['close'])

const rows = [
  { id: 'T-01', title: '物料到货核对', owner: '张工', due: '12-29', status: '进行中' },
  { id: 'T-02', title: '客户需求确认', owner: '李工', due: '12-30', status: '已完成' },
  { id: 'T-03', title: '周报汇总', owner: '王工', due: '12-31', status: '进行中' },
  { id: 'T-04', title: '版本发布检查单', owner: '赵工', due: '01-02', status: '待确认' },
  { id: 'T-05', title: '会议纪要归档', owner: '陈工', due: '01-03', status: '待办' },
  { id: 'T-06', title: '供应商对账', owner: '刘工', due: '01-05', status: '待办' },
  { id: 'T-07', title: '设备巡检记录', owner: '周工', due: '01-06', status: '待办' },
  { id: 'T-08', title: '培训材料整理', owner: '吴工', due: '01-08', status: '待办' },
]

const summary = [
  { label: '本周事项', value: rows.length },
  { label: '进行中', value: rows.filter((r) => r.status === '进行中').length },
  { label: '已完成', value: rows.filter((r) => r.status === '已完成').length },
  { label: '待确认', value: rows.filter((r) => r.status === '待确认').length },
]

const prevTitle = document.title
onMounted(() => {
  document.title = '工作台'
})
onUnmounted(() => {
  document.title = prevTitle
})
</script>

<template>
  <div class="cloak" role="dialog" aria-modal="true" aria-label="工作台">
    <header class="cloak-top">
      <span class="cloak-brand">工作台</span>
      <span class="cloak-crumb">项目推进 / 本周事项</span>
      <button class="cloak-close" title="关闭（Esc）" @click="emit('close')">关闭</button>
    </header>
    <main class="cloak-body">
      <h1 class="cloak-h1">本周事项</h1>
      <div class="cloak-cards">
        <div class="cloak-card" v-for="c in summary" :key="c.label">
          <span>{{ c.label }}</span>
          <b>{{ c.value }}</b>
        </div>
      </div>
      <table class="cloak-table">
        <thead>
          <tr>
            <th>编号</th>
            <th>事项</th>
            <th>负责人</th>
            <th>截止</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id">
            <td>{{ r.id }}</td>
            <td>{{ r.title }}</td>
            <td>{{ r.owner }}</td>
            <td>{{ r.due }}</td>
            <td>{{ r.status }}</td>
          </tr>
        </tbody>
      </table>
    </main>
  </div>
</template>
