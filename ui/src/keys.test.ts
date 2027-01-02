import { expect, test } from 'vitest'
import { combo, find, print, refuse } from './keys'

const press = (code: string, mods = '') => ({ code, ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s'), metaKey: mods.includes('m') })

test('reads what was pressed, whatever the keyboard layout', () => {
  expect(combo(press('KeyK', 'cs'))).toBe('Ctrl+Shift+K')
  expect(combo(press('F6'))).toBe('F6')
  expect(combo(press('ShiftLeft', 's'))).toBeNull()
})
test('own shortcuts replace the standard one', () => {
  expect(find('Ctrl+Shift+K', {}, false)).toBe('find')
  expect(find('Ctrl+Shift+K', { find: 'F6' }, false)).toBeUndefined()
  expect(find('F6', { find: 'F6' }, false)).toBe('find')
  expect(find('Meta+K', {}, true)).toBe('find')
})
test('refuses what the terminal, the system or another action needs', () => {
  const no = (pressed: string, mac = false) => refuse('zen', pressed, {}, mac)
  expect(no('Ctrl+C')).toMatch('Use Ctrl+Shift')
  expect(no('Ctrl+Alt+Q')).toMatch('Use Ctrl+Shift')
  expect(no('K')).toMatch('Use Ctrl+Shift')
  expect(no('Alt+3')).toMatch('thread')
  expect(no('Ctrl+Shift+V')).toMatch('system')
  expect(no('Ctrl+Shift+K')).toMatch('Find anything')
  expect(no('Ctrl+Shift+E')).toBeNull()
  expect(no('Alt+Z')).toBeNull()
  expect(no('F9')).toBeNull()
  expect(no('Meta+Q', true)).toMatch('system')
  expect(no('Meta+J', true)).toBeNull()
  expect(no('Alt+J', true)).toMatch('⌘')
})
test('prints them the way each system does', () => {
  expect(print('Ctrl+Shift+Comma', false)).toBe('Ctrl+Shift+,')
  expect(print('Shift+Meta+K', true)).toBe('⇧⌘K')
})
