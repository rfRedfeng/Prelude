import { h } from 'vue'
import DefaultTheme from 'vitepress/theme-without-fonts'
import Thermostat from './Thermostat.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, {
    'home-hero-image': () => h(Thermostat),
  }),
}
