<script setup lang="ts">
import { ref } from 'vue'
import { getConfig } from './config.ts'
import SearchBox from './components/SearchBox.vue'

const { name, shards } = getConfig()

const shardsOpen = ref(true)
const sidebarOpen = ref(false)
const dark = ref(localStorage.getItem('explorer-theme') === 'dark')

function toggleTheme() {
  dark.value = !dark.value
  localStorage.setItem('explorer-theme', dark.value ? 'dark' : 'light')
}
</script>

<template>
  <div class="app-shell" :class="{ dark, 'sidebar-open': sidebarOpen }">
    <button v-if="sidebarOpen" class="sidebar-backdrop" aria-label="Close navigation" @click="sidebarOpen = false" />

    <aside class="sidebar" aria-label="Chain navigation">
      <RouterLink to="/" class="brand" @click="sidebarOpen = false">
        <img class="brand-logo" src="./assets/logo.svg" alt="" width="48" height="44" />
        <span>QuarkChain<small>BLOCK EXPLORER</small></span>
      </RouterLink>
      <p class="nav-label">NETWORK EXPLORER</p>

      <nav>
        <RouterLink to="/" class="nav-item" exact-active-class="active" @click="sidebarOpen = false"><span>◇</span> Root Chain</RouterLink>
        <RouterLink to="/blocks" class="nav-item nav-child" active-class="active" @click="sidebarOpen = false">Root blocks</RouterLink>

        <button
          class="nav-item shard-toggle"
          :aria-expanded="shardsOpen"
          aria-controls="shard-navigation"
          @click="shardsOpen = !shardsOpen"
        ><span>▦</span> Shard explorers <span class="nav-count">{{ shards.length }}</span><span>{{ shardsOpen ? '⌃' : '⌄' }}</span></button>

        <div v-show="shardsOpen" id="shard-navigation">
          <a
            v-for="shard in shards"
            :key="shard.chainId"
            class="nav-item nav-child"
            :href="shard.explorerUrl"
            target="_blank"
            rel="noopener noreferrer"
          >{{ shard.name }} <span class="external-arrow">↗</span></a>
          <p v-if="!shards.length" class="muted nav-child">No shards configured</p>
        </div>
      </nav>

      <div class="sidebar-bottom">
        <RouterLink to="/" class="nav-item" exact-active-class="active" @click="sidebarOpen = false"><span>⌂</span> Home</RouterLink>
        <button class="nav-item" @click="toggleTheme"><span>{{ dark ? '☀' : '☾' }}</span>{{ dark ? 'Light theme' : 'Dark theme' }}</button>
        <p class="powered-by">Powered by QuarkChain</p>
      </div>
    </aside>

    <div class="workspace">
      <header class="site-header">
        <div class="container header-main">
          <button class="button mobile-menu" :aria-expanded="sidebarOpen" aria-label="Toggle navigation" @click="sidebarOpen = !sidebarOpen">☰</button>
          <span class="header-title">Root Chain Explorer</span>
          <span class="header-network">{{ name }}</span>
        </div>
      </header>

      <div v-if="$route.path !== '/'" class="sub-search"><div class="container"><SearchBox compact /></div></div>

      <main id="main-content" class="container"><RouterView /></main>

      <footer class="site-footer"><div class="container footer-inner">
        <div class="footer-brand"><strong>QuarkChain</strong><span>Root chain & shard explorers</span></div>
        <div><span>{{ name }}</span><span class="footer-divider">/</span><RouterLink to="/">Root Chain Explorer</RouterLink></div>
      </div></footer>
    </div>
  </div>
</template>
