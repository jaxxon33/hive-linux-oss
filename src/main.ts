import { mount } from 'svelte'
import './app.css'
import App from './App.svelte'
import { android } from './lib/platform'

// app.css lays a phone on its side out differently from a short window.
if (android) document.documentElement.dataset.android = ''

mount(App, { target: document.getElementById('app')! })
