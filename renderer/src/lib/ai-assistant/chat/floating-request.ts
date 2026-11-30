export const FLOATING_ASSISTANT_REQUEST = 'emulsion:open-floating-assistant'

export interface FloatingAssistantRequest {
  id: string
  projectId: string
  text: string
}

export function openFloatingZineCommand(projectId: string, text: string): void {
  window.dispatchEvent(new CustomEvent<FloatingAssistantRequest>(FLOATING_ASSISTANT_REQUEST, {
    detail: { id: crypto.randomUUID(), projectId, text },
  }))
}
