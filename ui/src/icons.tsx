import { h } from 'preact'
import {
  Activity, AppWindow, ArrowUp, BatteryMedium, Bell, Bookmark, BookText, Box, Brain, ChartColumn, Check, ChevronDown, ChevronRight, CircleDot, Clock, Command, Copy,
  Download, Ellipsis, ExternalLink, File, FileDiff, Files, Folder, FolderOpen, Gauge, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, HardDrive,
  History, House, Image, Key, LayoutGrid, ListChecks, Maximize2, MessageSquarePlus, MessagesSquare, Mic, Minus, Palette, PanelLeft, PanelRight, Paperclip, Pencil, Play, Plug, Plus, Rocket, RotateCcw, Undo2,
  Save, Scissors, Search, Settings, Shuffle, Sparkles, Square, SquareTerminal, Scale, Trash2, Trophy, Music2, TriangleAlert, UserRound, Users, Volume2, Waypoints, Wrench, X, Zap,
} from 'lucide'

const all = {
  attach: Paperclip, comment: MessageSquarePlus, undo: Undo2,
  activity: Activity, window: AppWindow, up: ArrowUp, battery: BatteryMedium, bell: Bell, bookmark: Bookmark, book: BookText, box: Box, brain: Brain, chart: ChartColumn, check: Check,
  down: ChevronDown, right: ChevronRight, issue: CircleDot, clock: Clock, command: Command, copy: Copy, download: Download, more: Ellipsis, external: ExternalLink,
  file: File, diff: FileDiff, files: Files, folder: Folder, folderOpen: FolderOpen, gauge: Gauge, branch: GitBranch, commit: GitCommitHorizontal, merge: GitMerge,
  pull: GitPullRequest, disk: HardDrive, history: History, home: House, image: Image, key: Key, grid: LayoutGrid, tasks: ListChecks, zen: Maximize2, chat: MessagesSquare,
  mic: Mic, minus: Minus, palette: Palette, sidebar: PanelLeft, panel: PanelRight, edit: Pencil, play: Play, plug: Plug, plus: Plus, rocket: Rocket, back: RotateCcw, save: Save,
  snippet: Scissors, search: Search, settings: Settings, swap: Shuffle, sparkles: Sparkles, stop: Square, terminal: SquareTerminal, trash: Trash2, warn: TriangleAlert,
  user: UserRound, users: Users, speak: Volume2, loom: Waypoints, wrench: Wrench, x: X, zap: Zap, compare: Scale, trophy: Trophy, music: Music2,
}
export type IconName = keyof typeof all

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {all[name].map(([tag, attrs], i) => h(tag as string, { key: i, ...attrs } as object))}
    </svg>
  )
}

/** Our own marks, not the makers' logos. */
const marks: Record<string, [colour: string, path: string]> = {
  claude: ['#e58b63', 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4'],
  codex: ['#7fd4c0', 'M12 3.2 19.6 7.6v8.8L12 20.8 4.4 16.4V7.6zM12 8.2l3.3 1.9v3.8L12 15.8l-3.3-1.9v-3.8z'],
  gemini: ['#7fa9ff', 'M12 3c.8 5.6 3.4 8.2 9 9-5.6.8-8.2 3.4-9 9-.8-5.6-3.4-8.2-9-9 5.6-.8 8.2-3.4 9-9z'],
  opencode: ['#d3cfe6', 'M8.5 4H5v16h3.5M15.5 4H19v16h-3.5M10 12h4'],
  shell: ['#a8adcf', 'm5 7 5 5-5 5M12.5 17H19'],
}

export function Mark({ agent, size = 28, mood }: { agent: string; size?: number; mood?: string }) {
  const [colour, path] = marks[agent] ?? ['#c9b6ff', 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 9v6M9 12h6']
  return (
    <span class="mark" data-mood={mood} style={{ '--mark': colour, width: `${size}px`, height: `${size}px` }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58}><path d={path} /></svg>
    </span>
  )
}
