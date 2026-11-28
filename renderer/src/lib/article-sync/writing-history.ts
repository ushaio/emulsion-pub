export interface WritingEvent {
  id: string
  kind: 'created' | 'recording_started' | 'writing' | 'writing_after_publish' | 'saved' | 'published' | 'pulled'
  startedAt: number
  at: number
  title: string
  sessionId?: string
  changes?: ('content' | 'title' | 'details' | 'cover' | 'photos')[]
  saves?: number
  target?: 'site' | 'mo'
  public?: boolean
  afterPublish?: boolean
}

export interface WritingAction {
  kind: 'auto' | 'save' | 'publish' | 'pull'
  sessionId?: string
  target?: 'site' | 'mo'
}
