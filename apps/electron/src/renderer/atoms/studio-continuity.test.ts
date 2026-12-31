import { expect, test } from 'bun:test'
import { createStore } from 'jotai'
import { activeViewAtom, enterStudioAtom, homePageAtom, moduleBackAtom, projectQuestionAtom, sessionToolsOpenAtom, studioProjectIdAtom } from './active-view'
import { studioTheme } from './theme'

test('旧特殊主题保留明暗偏好，主动选择后按新设置重开', () => {
  const legacy = { themeMode: 'special', themeStyle: 'peach' } as const
  expect(studioTheme(legacy)).toBe('light')
  expect(studioTheme({ ...legacy, themeStyle: 'forest-dark' })).toBe('dark')
  expect(studioTheme({ ...legacy, studioThemeSelected: true })).toBe('special')
  expect(studioTheme({ themeMode: 'system' })).toBe('system')
})

test('项目管理和跨模块返回保留主入口，清理工具抽屉', () => {
  const store = createStore()
  store.set(homePageAtom, 'projects')
  store.set(sessionToolsOpenAtom, true)
  store.set(activeViewAtom, 'projects')
  expect(store.get(sessionToolsOpenAtom)).toBe(false)
  expect(store.get(moduleBackAtom)).toBe('返回全部项目')
  store.set(moduleBackAtom)
  expect(store.get(homePageAtom)).toBe('projects')
  store.set(homePageAtom, null)
  store.set(activeViewAtom, 'analysis')
  store.set(activeViewAtom, 'calendar')
  expect(store.get(moduleBackAtom)).toBe('返回首页')
  store.set(moduleBackAtom)
  expect(store.get(activeViewAtom)).toBe('workbench')
  expect(store.get(homePageAtom)).toBeNull()
})

test('从对话返回对话，从项目返回原项目，不重复注入草稿', () => {
  const store = createStore()
  store.set(activeViewAtom, 'knowledge')
  store.set(moduleBackAtom)
  expect(store.get(activeViewAtom)).toBe('conversations')
  store.set(enterStudioAtom, 'p1', 'overview', '未发送')
  store.set(activeViewAtom, 'projects')
  store.set(moduleBackAtom)
  expect(store.get(activeViewAtom)).toBe('project-studio')
  expect(store.get(studioProjectIdAtom)).toBe('p1')
  expect(store.get(projectQuestionAtom)).toBeNull()
})
