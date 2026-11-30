import { create } from 'zustand'

interface AssistantDockState {
  target: HTMLElement | null
  occupied: boolean
  setTarget: (target: HTMLElement | null) => void
  setOccupied: (occupied: boolean) => void
}

export const useAssistantDock = create<AssistantDockState>(set => ({
  target: null,
  occupied: false,
  setTarget: target => set({ target }),
  setOccupied: occupied => set({ occupied }),
}))
