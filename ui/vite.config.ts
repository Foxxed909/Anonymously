import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

/** For a web page: the same interface on a simulated core. None of this is in the app itself. */
const simulated = {
  name: 'simulated-core',
  enforce: 'pre' as const,
  resolveId: (id: string) => (id === './heddle' ? fileURLToPath(new URL('src/demo.ts', import.meta.url)) : null),
  transformIndexHtml: (html: string) => html
    .replace('<title>', '<meta name="description" content="Run coding agents side by side. Try the interface here, with simulated agents." />\n    <title>')
    // Inside some frames a page may not store anything. Then it remembers until it is closed.
    .replace('<div id="app">', `<script>try{localStorage.getItem('')}catch{const m=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:k=>m.get(k)??null,setItem:(k,v)=>void m.set(k,String(v)),removeItem:k=>void m.delete(k)}})}</script>\n    <div id="app">`),
}

export default defineConfig(({ mode }) => ({
  ...(mode === 'demo' && { base: './', plugins: [simulated] }),
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: { target: 'es2022', assetsInlineLimit: 0, modulePreload: false, ...(mode === 'demo' && { outDir: 'demo' }) },
}))
