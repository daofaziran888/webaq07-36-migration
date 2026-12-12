<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">试卷审校编辑台</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">编辑试卷题目，标注审校意见与修改痕迹，保存后可按版本对比审校过程。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "题目编辑", path: "/question" }, { label: "选项编排", path: "/option" }, { label: "答案设置", path: "/answer" }, { label: "审校意见", path: "/correction" }, { label: "知识点标注", path: "/knowledge" }, { label: "难度等级", path: "/difficulty" }, { label: "试卷组合", path: "/paper" }, { label: "修改痕迹", path: "/trace" }, { label: "题目来源", path: "/origin" }, { label: "复核记录", path: "/review" }, { label: "题型分类", path: "/type" }, { label: "版面排布", path: "/layout" }, { label: "密封信息", path: "/seal" }, { label: "印制登记", path: "/print" }, { label: "印制校样", path: "/print-proofs" }, { label: "回收记录", path: "/recall" }, { label: "审校交接", path: "/handover" }, { label: "统计报表", path: "/report" }, { label: "质量稽核", path: "/audit" }, { label: "旧档交接", path: "/archive-handover" }]
</script>
