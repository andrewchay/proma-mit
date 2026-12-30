import { expect, test } from 'bun:test'
import { createStore } from 'jotai'
import { activeViewAtom, enterStudioAtom, homePageAtom, projectQuestionAtom, sessionToolsOpenAtom } from './active-view'

test('全局导航进入对话后，快捷会话与返回首页均不继承旧子页或工具抽屉', () => {
  const store = createStore()
  store.set(homePageAtom, 'talk')
  expect(store.get(activeViewAtom)).toBe('workbench')
  store.set(sessionToolsOpenAtom, true)
  store.set(activeViewAtom, 'conversations')
  expect(store.get(sessionToolsOpenAtom)).toBe(false)
  store.set(activeViewAtom, 'workbench')
  expect(store.get(homePageAtom)).toBeNull()
})

test('带入项目只交付指定项目的未发问题，切换或返回后不带给下一项目', () => {
  const store = createStore()
  store.set(enterStudioAtom, 'a', 'overview', '核对数字')
  expect(store.get(projectQuestionAtom)).toEqual({ projectId: 'a', text: '核对数字' })
  store.set(enterStudioAtom, 'b')
  expect(store.get(projectQuestionAtom)).toBeNull()
  store.set(enterStudioAtom, 'a', 'overview', '下一条')
  store.set(activeViewAtom, 'projects')
  expect(store.get(projectQuestionAtom)).toBeNull()
})
