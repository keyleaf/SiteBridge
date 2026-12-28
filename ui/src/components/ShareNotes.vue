<script setup>
import { inject } from "vue";
import { Context } from "../core/context.js";
defineProps({ notes: Array, description: String });
const { t } = inject(Context);
</script>
<template>
  <section v-if="description || notes?.length" class="share-notes">
    <template v-if="description">
      <strong>{{ t("分享说明") }}</strong>
      <p>{{ description }}</p>
    </template>
    <strong v-if="notes?.length">{{ t("更新说明") }}</strong>
    <article v-for="entry in notes" :key="entry.id">
      <time class="muted">{{
        new Date(entry.publishedAt).toLocaleString()
      }}</time>
      <p>{{ entry.notes }}</p>
    </article>
  </section>
</template>
<style scoped>
.share-notes {
  max-height: 32vh;
  overflow: auto;
  margin-bottom: 12px;
  line-height: 1.6;
}
article {
  margin-top: 6px;
}
p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 4px 0 12px;
}
</style>
