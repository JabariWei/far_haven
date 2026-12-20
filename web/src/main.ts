import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import { ElButton, ElConfigProvider, ElDialog, ElInput, ElEmpty, ElAlert } from 'element-plus'
import 'element-plus/dist/index.css'
import '@styles/core/tokens.css'
import '@styles/core/tailwind.css'
import '@styles/index.scss'
import App from './App.vue'
import Workspace from './Workspace.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'workspace', component: Workspace },
    { path: '/workbench/:name', name: 'workbench', component: () => import('./Workbench.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})
const app = createApp(App).use(createPinia()).use(router)
for (const component of [ElButton, ElConfigProvider, ElInput, ElDialog, ElEmpty, ElAlert]) {
  app.use(component)
}
app.mount('#app')
