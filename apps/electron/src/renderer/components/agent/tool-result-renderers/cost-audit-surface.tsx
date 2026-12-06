import * as React from 'react'
import { A2uiSurface, createComponentImplementation, type ReactCatalogComponent } from '@a2ui/react'
import { Catalog, MessageProcessor, type SurfaceModel } from '@a2ui/web_core'
import { CommonSchemas, type AgentToRendererMessage } from '@a2ui/web_core/v1_0'
import { z } from 'a2ui-zod'
import type { CostAuditView } from './cost-audit-result'

const Stack = createComponentImplementation({
  name: 'Stack',
  schema: z.object({ children: CommonSchemas.ChildList, horizontal: z.boolean().optional() }),
}, ({ props, buildChild }) => (
  <div className={props.horizontal ? 'flex flex-wrap gap-2' : 'min-w-0 space-y-3'}>
    {props.children.map(child => typeof child === 'string'
      ? <React.Fragment key={child}>{buildChild(child)}</React.Fragment>
      : <React.Fragment key={`${child.id}:${child.basePath}`}>{buildChild(child.id, child.basePath)}</React.Fragment>)}
  </div>
))

const PlainText = createComponentImplementation({
  name: 'PlainText',
  schema: z.object({ text: CommonSchemas.DynamicString, announce: z.boolean().optional() }),
}, ({ props }) => (
  <p aria-live={props.announce ? 'polite' : undefined} className="whitespace-pre-wrap break-words text-xs leading-relaxed">
    {props.text}
  </p>
))

const Choice = createComponentImplementation({
  name: 'Choice',
  schema: z.object({ label: z.string(), selected: CommonSchemas.DynamicBoolean, action: CommonSchemas.Action }),
}, ({ props }) => (
  <button
    type="button"
    aria-pressed={props.selected}
    className="rounded border px-2 py-1 text-xs hover:bg-muted focus-visible:outline focus-visible:outline-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
    onClick={() => void props.action()}
  >
    {props.label}
  </button>
))

const catalog = new Catalog<ReactCatalogComponent>('https://gravitas.local/catalogs/cost-audit/v1', '1.0', [Stack, PlainText, Choice], [])
const surfaceId = 'cost_audit'
const selectionAction = 'select_breakdown'

/** 根据现有审计结果构造固定 A2UI 布局。交互只修改当前视图的数据。 */
export function createCostAuditSurface(view: CostAuditView) {
  const processor = new MessageProcessor([catalog])
  const { summary, sections } = view
  const selection = (selected: CostAuditView['sections'][number]) => ({
    title: selected.label,
    text: selected.text,
    active: Object.fromEntries(sections.map(section => [section.id, section.id === selected.id])),
  })
  try {
    const messages: AgentToRendererMessage[] = [
      { version: '1.0', createSurface: { surfaceId, catalogId: catalog.id } },
      {
        version: '1.0',
        updateDataModel: { surfaceId, value: { summary, selection: selection(sections[0]) } },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [
            { id: 'root', component: 'Stack', children: ['summary', 'choices', 'selection_title', 'selection_text'] },
            { id: 'summary', component: 'PlainText', text: { '@path': '/summary' } },
            { id: 'choices', component: 'Stack', horizontal: true, children: sections.map(section => `choice_${section.id}`) },
            { id: 'selection_title', component: 'PlainText', text: { '@path': '/selection/title' } },
            { id: 'selection_text', component: 'PlainText', text: { '@path': '/selection/text' }, announce: true },
            ...sections.map(section => ({
              id: `choice_${section.id}`,
              component: 'Choice',
              label: section.label,
              selected: { '@path': `/selection/active/${section.id}` },
              action: { event: { name: selectionAction, context: { sectionId: section.id } } },
            })),
          ],
        },
      },
    ]
    processor.processMessages(messages)
    const surface = processor.model.surfacesMap.get(surfaceId)
    if (!surface) throw new Error('费用审计视图未能初始化')
    surface.onAction.subscribe(action => {
      if (action.name !== selectionAction) return
      const selected = sections.find(section => section.id === action.context?.sectionId && action.sourceComponentId === `choice_${section.id}`)
      if (!selected) return
      processor.processMessages([{ version: '1.0', updateDataModel: { surfaceId, path: '/selection', value: selection(selected) } }])
    })
    return { surface, dispose: () => processor.dispose() }
  } catch (error) {
    processor.dispose()
    throw error
  }
}

export default function CostAuditSurface({ view }: { view: CostAuditView }): React.ReactElement | null {
  const [surface, setSurface] = React.useState<SurfaceModel<ReactCatalogComponent> | null>(null)
  React.useLayoutEffect(() => {
    const current = createCostAuditSurface(view)
    setSurface(current.surface)
    return current.dispose
  }, [view])

  return surface ? (
    <section aria-label="费用审计交互视图" className="min-w-0 rounded-md border bg-muted/20 p-3 text-foreground">
      <A2uiSurface surface={surface} />
    </section>
  ) : null
}
