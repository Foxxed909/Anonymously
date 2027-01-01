import '@preact/signals'
import '@xterm/xterm/css/xterm.css'
import './style.css'
import { render } from 'preact'
import { App } from './App'
import { start } from './state'

start()
render(<App />, document.getElementById('app')!)
