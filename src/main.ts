import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import HomeView from './views/HomeView.vue'
import BlocksView from './views/BlocksView.vue'
import BlockView from './views/BlockView.vue'
import NotFoundView from './views/NotFoundView.vue'
import { configKey, loadConfig } from './config'
import './style.css'

async function start() {
  try {
    const config = await loadConfig()
    const router = createRouter({
      history: createWebHistory(),
      routes: [
        { path: '/', component: HomeView },
        { path: '/blocks', component: BlocksView },
        { path: '/block/:selector', component: BlockView },
        { path: '/:pathMatch(.*)*', component: NotFoundView },
      ],
      scrollBehavior: () => ({ top: 0 }),
    })
    router.beforeEach((to) => {
      const network = to.query.network
      if (network === undefined) return { ...to, query: { ...to.query, network: config.defaultNetwork } }
      if (typeof network !== 'string' || !config.networks.some((entry) => entry.id === network)) {
        return { path: '/', query: { network: config.defaultNetwork } }
      }
    })
    createApp(App).provide(configKey, config).use(router).mount('#app')
  } catch (error) {
    const app = document.querySelector('#app')!
    const title = document.createElement('h1')
    title.textContent = 'Explorer configuration unavailable'
    const message = document.createElement('p')
    message.textContent = error instanceof Error ? error.message : 'Unable to load /config.json'
    const retry = document.createElement('button')
    retry.textContent = 'Try again'
    retry.onclick = () => location.reload()
    app.replaceChildren(title, message, retry)
    app.className = 'bootstrap'
  }
}

void start()
