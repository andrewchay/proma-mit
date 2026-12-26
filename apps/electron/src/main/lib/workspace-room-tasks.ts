import type { RoomTaskLink, RoomTaskView } from '@gravitas/shared'
import { createTaskDraft, getProject, getTask } from './project-sqlite-store'

/** 不复制模型回复或摘录到项目。草稿内容由用户输入，证据只引用当前协同中的标识。 */
export function roomTasks(projectId:string, workspaceId:string) {
  const description = (link:RoomTaskLink) => '来自项目协同 · ' + link.roundId + ' · ' +
    (link.agent === 'analyst' ? '分析员' : '复核员') + '\n引用编号 ' + link.evidenceRefs.join('、')
  const view = (link:RoomTaskLink):RoomTaskView => {
    const task = getTask(link.taskId)
    const {taskId,title} = link
    if (!task || task.projectId !== projectId) return {taskId,title,status:'missing'}
    if (task.status !== 'draft') return {taskId,title:task.title,status:'confirmed'}
    const valid = task.workspaceId===workspaceId && task.title===title && task.description===description(link) &&
      !task.assignee && !task.parentId && !task.externalSync && !task.dueDate && !task.startDate && task.updatedAt===task.createdAt
    return {taskId,title:task.title,status:valid?'draft':'changed'}
  }
  function create(link:RoomTaskLink) {
    if (!getProject(projectId)) throw new Error('项目已不可用')
    createTaskDraft(projectId,{title:link.title,description:description(link),workspaceId},link.taskId)
  }
  function decide(link:RoomTaskLink, confirm:boolean) {
    if (!getProject(projectId) || view(link).status!=='draft') throw new Error('项目草稿已变化，请核对项目')
    const project = require('./project-service') as typeof import('./project-service')
    return confirm ? project.confirmTaskDraft(link.taskId) : project.rejectTaskDraft(link.taskId)
  }
  return {view,create,decide}
}
