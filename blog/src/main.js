import '@fontsource-variable/newsreader/wght.css'
import '@fontsource-variable/newsreader/wght-italic.css'
import { createApp } from 'vue'
import App from './App.vue'
import { attachGlassSpecular } from './glass.js'
import './styles.css'

createApp(App).mount('#app')
attachGlassSpecular()
