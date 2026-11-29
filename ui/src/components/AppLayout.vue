<template>
  <div class="app-layout">
    <aside class="sidebar"><slot name="navigation" /></aside>
    <main class="app-main">
      <header class="page-header"><slot name="header" /></header>
      <section class="app-business"><slot /></section>
      <footer class="app-footer"><slot name="footer" /></footer>
    </main>
  </div>
</template>
