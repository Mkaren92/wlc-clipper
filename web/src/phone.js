// The phone's page (server/phone.js): the match day and nothing else.
import { createApp } from 'vue';
import { through } from './api.js';
import Phone from './Phone.vue';
import './style.css';
import { applyPalette } from './theme.js';

through.phone = true;
applyPalette();
createApp(Phone).mount('#app');
