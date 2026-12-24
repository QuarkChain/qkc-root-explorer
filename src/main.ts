import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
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
    { path: '/blocks', component: BlocksView },
    { path: '/block/:selector', component: BlockView },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

createApp(App).use(router).mount('#app')
