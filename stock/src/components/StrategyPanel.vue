<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { state, reviews, saveStrategy, loadPresetStrategy, showToast } from '../store.js'
import { WEIGHT_FIELDS, THRESHOLD_FIELDS, PRESETS, FACTORS, REF_BY_ID, weightSum } from '../lib/screen.js'
import { fmtPct, fmtTime } from '../lib/format.js'

const form = reactive({ name: '', weights: {}, thresholds: {} })
const note = ref('')

function sync() {
  const s = state.strategy
  form.name = s.name
  for (const f of WEIGHT_FIELDS) form.weights[f.key] = s.weights[f.key]
  for (const f of THRESHOLD_FIELDS) form.thresholds[f.key] = s.thresholds[f.key]
}

watch(() => state.strategy, sync, { immediate: true, deep: true })

const total = computed(() => weightSum(form.weights))
const factorOf = (key) => FACTORS.find((f) => f.id === key)

function applyTemplate(p) {
  const next = loadPresetStrategy(p.id)
  form.name = next.name
  for (const f of WEIGHT_FIELDS) form.weights[f.key] = next.weights[f.key]
  for (const f of THRESHOLD_FIELDS) form.thresholds[f.key] = next.thresholds[f.key]
  note.value = `套用模板：${p.name}`
  showToast(`已载入模板「${p.name}」，写一句原因后点「保存为新版本」`, 'info', 3200)
}

function save() {
  if (!note.value.trim()) {
    showToast('先写一句调整原因（会记进版本历史，方便复盘哪次改动带来了改善）', 'warn', 3200)
    return
  }
  saveStrategy({ ...state.strategy, name: form.name, weights: { ...form.weights }, thresholds: { ...form.thresholds } }, note.value.trim())
  note.value = ''
}

const history = computed(() => [...state.strategyHistory].sort((a, b) => b.version - a.version))
const perfOf = (version) => (reviews.stats?.byVersion || []).find((v) => v.version === version) || null
</script>

<template>
  <section class="card panel">
    <header class="card-head">
      <div>
        <h3>策略校准 <span class="chip">当前 v{{ state.strategy.version }}</span></h3>
        <p class="view-sub">改因子权重或准入门槛 → 保存为新版本。版本历史 + 复盘里的「按版本表现」能看出这次调整到底有没有用。</p>
      </div>
    </header>

    <div class="tpl-row">
      <span class="tpl-label">模板</span>
      <button v-for="p in PRESETS" :key="p.id" class="preset" :title="p.desc" @click="applyTemplate(p)">{{ p.name }}</button>
    </div>

    <div class="form-grid">
      <label class="field">
        <span>策略名称</span>
        <input type="text" v-model="form.name" maxlength="40" />
      </label>
    </div>

    <h4>因子权重 <span class="muted num">合计 {{ total }}（自动按比例归一）</span></h4>
    <div class="weights">
      <div class="weight-row" v-for="f in WEIGHT_FIELDS" :key="f.key">
        <span class="w-label">
          {{ f.label }}
          <small class="muted" :title="factorOf(f.id)?.refs?.map((r) => REF_BY_ID[r]?.short).join('；')">
            {{ factorOf(f.id)?.note }}
          </small>
        </span>
        <input type="range" min="0" max="60" step="5" v-model.number="form.weights[f.key]" :aria-label="f.label + '权重'" />
        <b class="num w-val">{{ form.weights[f.key] }}</b>
      </div>
    </div>
    <div class="refs-inline">
      <span class="muted">依据：</span>
      <a
        v-for="r in ['novymarx2013', 'sloan1996', 'basu1977', 'lsy2019', 'jt1993', 'qmj2019', 'csiDividend', 'amp2013', 'nmv2016']"
        :key="r"
        class="ref-link"
        :href="REF_BY_ID[r] ? (REF_BY_ID[r].doi ? 'https://doi.org/' + REF_BY_ID[r].doi : REF_BY_ID[r].url) : undefined"
        target="_blank"
        rel="noopener noreferrer"
        :title="REF_BY_ID[r]?.cite"
      >{{ REF_BY_ID[r]?.short || r }}</a>
    </div>

    <h4>准入门槛（不满足直接剔除）</h4>
    <div class="thresholds">
      <label class="field" v-for="f in THRESHOLD_FIELDS" :key="f.key">
        <span>{{ f.label }} <small class="muted">({{ f.unit }})</small></span>
        <input type="number" v-model.number="form.thresholds[f.key]" :min="f.min" :max="f.max" :step="f.step" />
      </label>
    </div>
    <p class="fineprint">固定剔除：ST / 退市风险、EPS ≤ 0（亏损）、净利润为负、停牌、缺 ROE/PE、上市年限不足。</p>

    <div class="form-actions">
      <input class="note-input" type="text" v-model="note" maxlength="200" placeholder="这次为什么调？（例：胜率偏低，提高 ROE 门槛到 15）" />
      <button class="btn btn-primary" @click="save">保存为新版本 v{{ state.strategy.version + 1 }}</button>
    </div>

    <h4>版本历史</h4>
    <ul class="history">
      <li v-for="h in history" :key="h.version" :class="{ current: h.version === state.strategy.version }">
        <span class="num ver">v{{ h.version }}</span>
        <span class="h-main">
          <b>{{ h.name }}</b>
          <em v-if="h.note">{{ h.note }}</em>
          <small class="muted num">{{ h.at ? fmtTime(h.at) : '初始' }}</small>
        </span>
        <span class="h-perf num" v-if="perfOf(h.version)">
          {{ perfOf(h.version).winRate == null ? '样本不足' : `胜率 ${perfOf(h.version).winRate}%` }}
          <template v-if="perfOf(h.version).avgRet != null">· 平均 {{ fmtPct(perfOf(h.version).avgRet) }}</template>
          <small class="muted">（{{ perfOf(h.version).closed }} 个已结算）</small>
        </span>
      </li>
    </ul>
  </section>
</template>
