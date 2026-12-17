import { useEffect, useMemo } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { applyOwnerClarificationAnswers, ownerClarificationHasSourceInputOptions, type OwnerManagementQuestion } from '@gravitas/shared'
import { OwnerDraftFiles, useOwnerFileDraft } from './OwnerConversationFiles'
import { OwnerAgentHandoffButton } from './OwnerAgentHandoff'
import { answerOwnerManagementQuestionAtom, editOwnerManagementAnswerAtom, getOwnerManagementEditor, loadOwnerManagementAtom, ownerManagementEditorsAtom } from '../../atoms/project-owner-management-atoms'

/** 问题及答复均来自持久会话；保存后由后台推进，不依赖当前组件继续挂载。 */
export function OwnerManagementQuestions({ projectId, taskId, embedded = false, authorizationState, goalRevision, onReprepare }: { projectId: string; taskId?: string; embedded?: boolean; authorizationState?: string; goalRevision?: number; onReprepare?: () => void }): React.ReactElement | null {
  const viewAtom = useMemo(() => atom(get => getOwnerManagementEditor(get(ownerManagementEditorsAtom), projectId)), [projectId])
  const editor = useAtomValue(viewAtom)
  const load = useSetAtom(loadOwnerManagementAtom)
  useEffect(() => {
    if (embedded) return
    void load(projectId)
    const refresh = () => { void load(projectId) }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [load, projectId, embedded])
  const questions = editor.view?.questions.filter(question => question.state === 'open' && question.taskId === taskId) ?? []
  const stale = editor.view?.questions.filter(question => question.state === 'stale' && question.taskId === taskId) ?? []
  const warnings = editor.view?.historyWarnings ?? []
  if (!questions.length && !stale.length && !editor.error && !warnings.length) return null
  return <section className="space-y-4" aria-label="Owner主动协商">
    {editor.error && <div className="rounded-xl bg-destructive/10 p-3 text-sm"><p role="alert">{editor.error}</p><button type="button" className="mt-2 underline" onClick={() => void load(projectId)}>重新读取对话（保留答复）</button></div>}
    {(warnings.length > 0 || stale.length > 0) && <div className="rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
      <p>{warnings.join(' ')}旧问题可以查看。若需要重新推进，可按当前目标重新准备，之后在对话中核对授权。</p>
      {onReprepare && !questions.length && (warnings.length > 0 || stale.some(question => question.goalRevision === goalRevision)) && <button type="button" className="mt-2 text-primary underline" onClick={onReprepare}>按当前目标重新准备</button>}
    </div>}
    {stale.map(question => <details key={question.id} className="rounded-xl bg-muted/40 p-3 text-sm"><summary className="cursor-pointer">此前问题的来源已变化（只读）</summary><p className="mt-2 text-xs text-muted-foreground">目标、配置或较新的规划请求已变化，旧答复不会套用到当前方案。</p><p className="mt-2">{question.reason}</p>{question.questions.map(item => <p key={item.key} className="mt-1">{item.question}</p>)}</details>)}
    {questions.map(question => <OwnerQuestionForm key={question.id} question={question} drafts={editor.drafts[question.id] ?? {}} waitingPath={editor.view?.waitingForFile?.questionId === question.id ? editor.view.waitingForFile.path : undefined} saving={editor.savingQuestionId === question.id} disabled={editor.savingQuestionId !== null} authorizationState={authorizationState} />)}
  </section>
}

function OwnerQuestionForm({ question, drafts, saving, disabled, authorizationState, waitingPath }: { question: OwnerManagementQuestion; waitingPath?: string; drafts: Record<string, string>; saving: boolean; disabled: boolean; authorizationState?: string }) {
  const projectId = question.projectId
  const edit = useSetAtom(editOwnerManagementAnswerAtom), answer = useSetAtom(answerOwnerManagementQuestionAtom)
  const fileOptions = question.questions.filter(item => item.reasonType === 'missing_information')
  const selectedAtom = useMemo(() => atom(''), [question.id])
  const [selection, setSelection] = useAtom(selectedAtom)
  const fileQuestionKey = selection || fileOptions[0]?.key
  const files = useOwnerFileDraft(`answer:${projectId}:${question.id}`)
  const canSubmit = !files.busy && question.questions.every(item => Boolean(drafts[item.key]?.trim() || files.files.length && item.key === fileQuestionKey))
  const submit = async () => {
    if (!canSubmit || disabled) return
    if (await answer({ projectId, questionId: question.id, fileQuestionKey, fileInputs: files.files })) files.clear()
  }
  return <form id={`owner-question-${question.id}`} tabIndex={-1} className="space-y-4 rounded-xl bg-card p-4 ring-1 ring-border/50" onSubmit={event => { event.preventDefault(); void submit() }}>
      <h3 className="font-medium">{waitingPath ? '等待工作区资料' : '有件事需要和你确认'}</h3><p className="text-sm leading-6">{question.reason}</p>
      <OwnerAgentHandoffButton request={{ projectId, taskId: question.taskId, questionId: question.id }} />
      <p className="text-xs text-muted-foreground">{waitingPath ? `Owner 会在 ${waitingPath} 到达后按现有授权续跑。也可以在这里直接附上资料。` : authorizationState && authorizationState !== 'active' ? '答复会保存。管理授权恢复后，Owner 会继续处理。' : '答复全部问题后，Owner 会继续处理。'}</p>
      <fieldset disabled={disabled} className="space-y-4">
        {question.questions.map(item => {
          const sourceInput = ownerClarificationHasSourceInputOptions(item)
          const answerOptions = item.options.filter(option => applyOwnerClarificationAnswers([], [item], { [item.key]: option }).ok)
          return <div key={item.key} className="space-y-2">
            <label className="block text-sm font-medium" htmlFor={`owner-question-${question.id}-${item.key}`}>{item.question}</label>
            <p className="text-xs leading-5 text-muted-foreground">{item.why}{!sourceInput && item.recommended ? ` · 建议：${item.recommended}` : ''}</p>
            {item.sourceReferences?.map(source => <blockquote key={source.sourceId} className="rounded-lg bg-background p-2 text-xs">{source.quote}</blockquote>)}
            {sourceInput && <p className="text-xs leading-5 text-muted-foreground">补充方式：{item.options.join(' / ')}</p>}
            {!sourceInput && answerOptions.length > 0 && <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{answerOptions.map(option => <label key={option} className="flex cursor-pointer items-center gap-3 rounded-lg bg-background px-3 py-3 text-sm ring-1 ring-border/70 has-[:checked]:bg-primary/10 has-[:checked]:ring-primary"><input type="radio" name={`owner-choice-${question.id}-${item.key}`} checked={drafts[item.key] === option} onChange={() => edit({ projectId, questionId: question.id, key: item.key, value: option })} />{option}</label>)}</div>}
            <textarea id={`owner-question-${question.id}-${item.key}`} className="w-full rounded-xl bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" rows={2} required={!files.files.length || fileQuestionKey !== item.key} maxLength={1800} value={drafts[item.key] ?? ''} onChange={event => edit({ projectId, questionId: question.id, key: item.key, value: event.target.value })} placeholder={sourceInput ? '填写实际资料正文、要点或可访问的链接' : '直接填写答复'} />
          </div>
        })}
        {fileOptions.length > 0 && <div className="space-y-2">
          {fileOptions.length > 1 && <label className="flex items-center gap-2 text-sm">附件回答的问题
            <select value={fileQuestionKey} onChange={event => setSelection(event.target.value)} className="min-w-0 rounded bg-background p-1">
              {fileOptions.map(item => <option key={item.key} value={item.key}>{item.question}</option>)}
            </select>
          </label>}
          <button type="button" disabled={files.busy} onClick={() => void files.pick()} className="text-sm text-primary underline">添加文件</button>
          <OwnerDraftFiles files={files.files} disabled={disabled || files.busy} onRemove={files.remove} />
          {files.error && <p role="alert" className="text-xs text-destructive">{files.error}</p>}
        </div>}
        <button type="submit" className="rounded-xl bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={!canSubmit}>{saving ? '正在保存答复…' : authorizationState && authorizationState !== 'active' ? '提交答复' : '答复，让 Owner 继续'}</button>
      </fieldset>
    </form>
}
