<script setup lang="ts">
import { computed, ref } from 'vue'

// Replay the five successful SHT31 samples in the first tutorial.
// No firmware runs in the browser and no measurements leave the page.
const samples = [22.5, 29, 30, 29, 28]
const step = ref(2)
const lit = computed(() => samples.slice(0, step.value + 1)
  .reduce((on, t) => t >= 30 || (on && t > 28), false))
const description = computed(() => {
  const t = samples[step.value]
  return t >= 30 ? '达到开灯阈值' : t <= 28 ? '低于或等于关灯阈值' : '处于回差区间，保持上一步的灯态'
})
</script>

<template>
  <section class="thermostat" aria-label="温控灯逻辑示意，可选择采样步骤">
    <header><span>01 / 温控灯</span><span>逻辑示意</span></header>
    <div class="reading" aria-live="polite">
      <strong>{{ samples[step] }} °C</strong>
      <span :class="{ lit }">IO7 · {{ lit ? '灯亮' : '灯灭' }}</span>
    </div>
    <svg viewBox="0 0 360 88" aria-hidden="true">
      <g stroke="#355476" stroke-dasharray="4 4">
        <path d="M22 13 H338 M22 31 H338 M22 80 H338" />
      </g>
      <polyline points="36,80.5 108,22 180,13 252,22 324,31" stroke="#79e2fa" fill="none" stroke-width="2"/>
      <circle v-for="(t, i) in samples" :key="i" :cx="36 + i * 72" :cy="13 + (30 - t) * 9"
        :r="step === i ? 6 : 4" :fill="step === i ? '#fff' : '#79e2fa'" stroke="#0e223f" stroke-width="2"/>
    </svg>
    <div class="sample" role="group" aria-label="选择采样步骤">
      <button v-for="(t, i) in samples" :key="i" :aria-pressed="step === i"
        :aria-label="`第 ${i + 1} 步，${t} 摄氏度`" @click="step = i">{{ t }}°</button>
    </div>
    <p>第 {{ step + 1 }} 步 · {{ description }}</p>
  </section>
</template>

<style scoped>
.thermostat {
  position: relative;
  z-index: 1;
  width: min(100%, 442px);
  padding: clamp(18px, 3vw, 30px);
  background: linear-gradient(130deg, #143762, #081934 82%);
  box-shadow: 0 18px 40px -18px #0e375690;
  border: 1px solid #305076;
  border-radius: 20px;
  text-align: left;
  color: #eefaff;
  font-variant-numeric: tabular-nums;
}
header, .reading { display: flex; align-items: center; justify-content: space-between; }
header, p { color: #b5d5ed; font-size: 14px; }
.reading { padding: 16px 0; }
.reading strong { font-size: clamp(28px, 4vw, 38px); line-height: 1.2; }
.reading span::before { content: ''; display: inline-block; width: 11px; height: 11px; border-radius: 100%; margin-right: 9px; background: #708499; }
.reading .lit::before { background: #a6f9c6; box-shadow: 0 0 14px 3px #70ffab94; }
svg { width: 100%; display: block; }
.sample { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); margin: 10px 0 14px; gap: 4px; }
button { min-height: 40px; border-radius: 8px; background: #ffffff12; font-size: 15px; }
button:hover, button:focus-visible { outline: 2px solid #b2f3ff; }
button[aria-pressed=true] { background: #aeefff; color: #0b2144; font-weight: 700; }
</style>
