<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { NNotificationProvider } from 'naive-ui'
import { getConfig } from './config.ts'
import { explorerTheme } from './theme.ts'
import Icon from './components/Icon.vue'

const { network, shards } = getConfig()

const shardsOpen = ref(true)
const sidebarOpen = ref(false)
const sidebar = ref<HTMLElement | null>(null)
const menuButton = ref<HTMLButtonElement | null>(null)
const dark = ref(false)
try {
  dark.value = localStorage.getItem('explorer-theme') === 'dark'
} catch {
  // Storage may be blocked even when the rest of the page can load.
}

async function openSidebar() {
  sidebarOpen.value = true
  await nextTick()
  sidebar.value?.focus()
}

function closeSidebar() {
  if (!sidebarOpen.value) return
  sidebarOpen.value = false
  menuButton.value?.focus()
}

function toggleTheme() {
  dark.value = !dark.value
  try {
    localStorage.setItem('explorer-theme', dark.value ? 'dark' : 'light')
  } catch {
    // Keep the selected theme for this page when persistence is unavailable.
  }
}
</script>

<template>
  <div class="app-shell" :class="{ dark, 'sidebar-open': sidebarOpen }" :data-network="network" @keydown.esc="closeSidebar">
    <button v-if="sidebarOpen" class="sidebar-backdrop" aria-label="Close navigation" @click="closeSidebar" />

    <aside id="site-navigation" ref="sidebar" class="sidebar" aria-label="Chain navigation" tabindex="-1">
      <RouterLink to="/" class="brand" aria-label="QuarkChain home" @click="closeSidebar">
        <img class="brand-logo" src="./assets/logo.svg" alt="" width="48" height="44" />
        <span>QuarkChain<small>{{ network }} explorer</small></span>
      </RouterLink>

      <nav>
        <div class="root-nav">
          <RouterLink to="/" title="Root chain" class="nav-item" exact-active-class="active" @click="closeSidebar">
            <Icon name="chain" /> <span>Root Chain</span>
          </RouterLink>
          <RouterLink
            to="/blocks" title="Root blocks"
            class="nav-item"
            :class="{ active: $route.path.startsWith('/block/') }"
            active-class="active"
            @click="closeSidebar"
          >
            <Icon name="block" /> <span>Root blocks</span>
          </RouterLink>
          <RouterLink to="/transfer" class="nav-item" active-class="active" @click="closeSidebar">
            <Icon name="transfer" /> <span>Cross-shard</span>
          </RouterLink>
        </div>
        <div class="shard-group">
          <button
            class="nav-item shard-toggle"
            title="Shard explorers"
            :aria-expanded="shardsOpen"
            aria-controls="shard-navigation"
            @click="shardsOpen = !shardsOpen"
          >
            <Icon name="shards" /> <span>Shard explorers</span>
            <span class="nav-count">{{ shards.length }}</span>
            <Icon class="chevron" name="down" />
          </button>
          <div v-show="shardsOpen" id="shard-navigation">
            <a
              v-for="shard in shards"
              :key="shard.chainId"
              class="nav-item nav-child"
              :href="shard.explorerUrl"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>{{ shard.name }}</span><Icon class="external-arrow" name="external" />
            </a>
            <p v-if="!shards.length" class="muted nav-child">No shards configured</p>
          </div>
        </div>
      </nav>

      <div class="sidebar-bottom">
        <button class="nav-item" @click="toggleTheme">
          <Icon :name="dark ? 'sun' : 'moon'" /> {{ dark ? 'Light theme' : 'Dark theme' }}
        </button>
        <p class="powered-by">Powered by QuarkChain</p>
      </div>
    </aside>

    <div class="workspace">
      <header class="mobile-header">
        <button
          ref="menuButton"
          class="icon-button"
          :aria-expanded="sidebarOpen"
          aria-controls="site-navigation"
          aria-label="Open navigation"
          @click="openSidebar"
        ><Icon name="menu" /></button>
        <RouterLink to="/" class="mobile-brand">
          <img src="./assets/logo.svg" alt="" width="26" height="24" />
          QuarkChain <small>{{ network }}</small>
        </RouterLink>
      </header>

      <main id="main-content" class="container">
        <NNotificationProvider placement="top-right" to=".app-shell" :max="3" :scrollable="false"
          keep-alive-on-hover :theme-overrides="explorerTheme.Notification">
          <RouterView v-slot="{ Component, route }">
            <KeepAlive include="HomeView,BlocksView" :max="8">
              <component :is="Component" :key="route.fullPath.split('#')[0]" />
            </KeepAlive>
          </RouterView>
        </NNotificationProvider>
      </main>
    </div>
  </div>
</template>
