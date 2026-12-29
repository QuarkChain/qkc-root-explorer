import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import { getConfig } from './config.ts'
import HomeView from './views/HomeView.vue'
import BlocksView from './views/BlocksView.vue'
import BlockView from './views/BlockView.vue'
import NotFoundView from './views/NotFoundView.vue'
import './assets/layout.css'
import './assets/explorer.css'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomeView },
    { path: '/blocks', component: BlocksView, props: route => ({ query: route.query }) },
    { path: '/transfer', component: () => import('./views/TransferView.vue') },
    { path: '/block/:selector', component: BlockView, props: true },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
  ],
  scrollBehavior: (_to, _from, savedPosition) => savedPosition ?? { top: 0 },
})

document.title = `${getConfig().name} Explorer`
createApp(App).use(router).mount('#app')
