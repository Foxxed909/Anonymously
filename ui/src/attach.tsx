/** Files that go along with a message: pasted, dropped or picked. */
import { useRef, useState } from 'preact/hooks'
import { call } from './heddle'
import { Icon } from './icons'
import { tell } from './state'
import { fileName } from './strings'

export interface Attached { path: string; name: string; preview?: string }
const BIG = 6_000_000

const dataUrl = (file: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader()
  reader.onload = () => done(reader.result as string)
  reader.onerror = () => fail(new Error('This file could not be read'))
  reader.readAsDataURL(file)
})

/** Draws a picture again, no larger than `edge`. */
export async function shrink(file: File, edge: number, type = 'image/jpeg'): Promise<string> {
  const picture = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} is not a picture this app can read`) })
  const scale = Math.min(1, edge / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(picture.width * scale)
  canvas.height = Math.round(picture.height * scale)
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  return canvas.toDataURL(type, 0.82)
}

export function useFiles() {
  const [files, setFiles] = useState<Attached[]>([])
  const [busy, setBusy] = useState(0)
  const add = async (list: Iterable<File>) => {
    for (const file of [...list]) {
      setBusy(n => n + 1)
      try {
        const picture = /^image\/(png|jpeg|webp)$/.test(file.type)
        // Agents read large pictures scaled down anyway.
        const large = picture && file.size > 1_500_000
        if (!large && file.size > BIG) throw new Error(`${file.name} is larger than 6 MB`)
        const url = large ? await shrink(file, 2000) : await dataUrl(file)
        const name = large ? `${file.name.replace(/\.\w+$/, '')}.jpg` : file.name || 'pasted.png'
        const path = await call<string>('attach', { name, data: url.slice(url.indexOf(',') + 1) })
        setFiles(all => [...all, { path, name, preview: picture ? url : undefined }])
      } catch (e) {
        tell((e as Error).message, true)
      }
      setBusy(n => n - 1)
    }
  }
  const [over, setOver] = useState(false)
  const carries = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
  return {
    files, busy: busy > 0, add, set: setFiles,
    /** Put these on the element that takes pasted and dropped files. */
    catches: {
      'data-drop': over || undefined,
      onPaste: (e: ClipboardEvent) => {
        const got = [...(e.clipboardData?.files ?? [])]
        // Text copied from a document can bring a picture of itself along.
        if (!got.length || e.clipboardData!.getData('text/plain')) return
        e.preventDefault()
        void add(got)
      },
      onDragOver: (e: DragEvent) => { if (carries(e)) { e.preventDefault(); setOver(true) } },
      onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as Element).contains(e.relatedTarget as Node)) setOver(false) },
      onDrop: (e: DragEvent) => {
        if (!carries(e)) return
        e.preventDefault()
        setOver(false)
        void add(e.dataTransfer!.files)
      },
    },
  }
}
type Files = ReturnType<typeof useFiles>

export function AttachButton({ to }: { to: Files }) {
  const pick = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" class="ghost" title="Attach files. You can also paste or drop them" aria-label="Attach files" disabled={to.busy} onClick={() => pick.current!.click()}>{to.busy ? <i class="spin" /> : <Icon name="attach" />}</button>
      <input ref={pick} type="file" multiple hidden onChange={e => { const got = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void to.add(got) }} />
    </>
  )
}

export function AttachedList({ to }: { to: Files }) {
  if (!to.files.length) return null
  return (
    <ul class="attached" aria-label="Attached files">
      {to.files.map(f => (
        <li key={f.path}>
          {f.preview ? <img src={f.preview} alt="" /> : <Icon name="file" size={15} />}<span class="clip">{f.name}</span>
          <button type="button" class="ghost" title="Remove" aria-label={`Remove ${f.name}`} onClick={() => to.set(to.files.filter(x => x.path !== f.path))}><Icon name="x" size={12} /></button>
        </li>
      ))}
    </ul>
  )
}

export const Sent = ({ paths }: { paths: string[] }) => <ul class="attached">{paths.map(p => <li key={p} title={p}><Icon name="file" size={14} /><span class="clip">{fileName(p)}</span></li>)}</ul>
