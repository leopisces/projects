import '@fontsource-variable/newsreader/wght.css'
import '@fontsource-variable/newsreader/wght-italic.css'
import { createApp } from 'vue'
import App from './App.vue'
import './styles.css'
import { applyTheme, initialTheme } from './theme.js'

// 挂载前先套上一次主题（地址栏 ?theme=A~J 优先，其次 localStorage 里存的），免得先闪一下默认色
applyTheme(initialTheme(typeof location === 'undefined' ? '' : location.search))

createApp(App).mount('#app')
