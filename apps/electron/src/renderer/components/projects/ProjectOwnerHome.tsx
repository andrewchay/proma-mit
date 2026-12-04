import { ProjectOwnerConversation } from './ProjectOwnerConversation'

/** 项目 Owner 概览与持续对话。 */
export function ProjectOwnerHome({ projectId, taskId, showProjectDetails, projectDetailsKind, onProjectDetailsHost, onShowOwner, onShowDeliveries }: { projectId: string; taskId?: string; showProjectDetails?: boolean; projectDetailsKind?: 'chain' | 'pilot'; onProjectDetailsHost?: React.RefCallback<HTMLDivElement>; onShowOwner?: () => void; onShowDeliveries?: () => void }): React.ReactElement {
  return <section className="mx-auto w-full max-w-7xl" aria-label="Owner 项目对话" data-project-id={projectId}>
    <ProjectOwnerConversation projectId={projectId} taskId={taskId} showProjectDetails={showProjectDetails} projectDetailsKind={projectDetailsKind} onProjectDetailsHost={onProjectDetailsHost} onShowOwner={onShowOwner} onShowDeliveries={onShowDeliveries} />
  </section>
}
