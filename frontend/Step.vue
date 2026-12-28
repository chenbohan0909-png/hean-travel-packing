<script setup>
const value = defineModel();
defineProps({
  unit: String,
  max: { default: 9999, type: Number },
  min: { default: 1, type: Number },
});
</script>
<template>
  <span class="step"
    ><button
      aria-label="减少"
      :disabled="value <= min"
      @click="value = Math.max(min, value - 1)"
    >
      −</button
    >{{ value }} {{ unit
    }}<button aria-label="增加" :disabled="value >= max" @click="value++">
      ＋
    </button></span
  >
</template>
