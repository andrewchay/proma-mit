import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'

const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('项目时间线按普通轮次插入独立判断，切换项目后清除旧记录', async () => {
  const bundle = await build({
    stdin: {resolveDir: import.meta.dir, loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client'
      import {ProjectThread, ThreadSlot, ThreadEntries} from './ProjectThread'
      const root = createRoot(document.querySelector('main'))
      window.renderProject = (project, followup) => root.render(<ProjectThread key={project}>
        <div role="log">
          <ThreadSlot before={1}/><p>{project}提问</p>
          {followup && <><ThreadSlot before={3}/><p>继续提问</p></>}
          <ThreadSlot/>
        </div>
        <aside hidden>
          <ThreadEntries items={project==='甲' ? [
            {id:'first', at:2, content:<p>独立判断</p>},
            {id:'second', at:4, content:<p>再次复核</p>}
          ] : []} tail={null}/>
        </aside>
      </ProjectThread>)
      window.renderProject('甲', false)
    `},
    bundle:true, write:false, platform:'browser', jsx:'automatic',
  })
  const browser = await chromium.launch({headless:true, args:process.platform==='darwin' ? ['--single-process','--no-zygote'] : []})
  try {
    const page = await browser.newPage()
    await page.setContent('<main></main>')
    await page.addScriptTag({content:bundle.outputFiles[0]!.text})
    const messages = page.locator('[role=log] p')
    await page.getByText('再次复核').waitFor()
    expect(await messages.allInnerTexts()).toEqual(['甲提问','独立判断','再次复核'])
    await page.evaluate("window.renderProject('甲',true)")
    await page.getByText('继续提问').waitFor()
    expect(await messages.allInnerTexts()).toEqual(['甲提问','独立判断','继续提问','再次复核'])
    await page.evaluate("window.renderProject('乙',false)")
    await page.getByText('乙提问').waitFor()
    expect(await messages.allInnerTexts()).toEqual(['乙提问'])
  } finally {
    await browser.close()
  }
}, 20000)
