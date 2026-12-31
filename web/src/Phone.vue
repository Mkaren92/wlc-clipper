<script setup>
import MatchDay from './pages/MatchDay.vue';
</script>

<template>
  <main>
    <h1>Match day</h1>
    <MatchDay phone />
  </main>
</template>

<style scoped>
main { padding: 14px 12px 40px; max-width: 760px; margin: 0 auto; }
/* The match that is on comes before planning another one. */
main :deep(.plan-new) { order: 1; }
/* Below 16 px an iPhone zooms the page in when a box is touched. */
main :deep(input), main :deep(select), main :deep(textarea) { font-size: 16px; }
h1 { margin: 0 0 12px; font-size: 20px; }
</style>
