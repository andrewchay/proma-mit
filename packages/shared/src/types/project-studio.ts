export type StudioDomain = 'influencer' | 'paid-media' | 'outbound-sourcing' | 'research' | 'new-media'
export type StudioAppsRequest = { projectId: string } & (
  | { kind: 'list' }
  | { kind: 'note'; domain: StudioDomain; text: string; dueDate?: number }
  | { kind: 'pin'; domain: StudioDomain; pinned: boolean }
  | { kind: 'open'; domain: StudioDomain }
)
export interface StudioPassage {
  documentId: string
  contentHash: string
  chunkIndex: number
  location: string
  text: string
}
export type StudioLibraryRequest = { projectId: string } & (
  | { kind: 'browse' }
  | { kind: 'search'; query: string }
  | ({ kind: 'read' } & Pick<StudioPassage, 'documentId' | 'contentHash' | 'chunkIndex'>)
)
export interface StudioDeadline {
  kind: 'task' | 'owner'
  id: string
  title: string
  dueAt: number
  label: string
}
