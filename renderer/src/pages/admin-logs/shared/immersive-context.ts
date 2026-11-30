import { createContext, useContext, type Dispatch, type SetStateAction } from 'react'

export const ImmersiveStateContext = createContext(false)
export const ImmersiveSetContext = createContext<Dispatch<SetStateAction<boolean>> | null>(null)

export function useSetImmersive() {
  const set = useContext(ImmersiveSetContext)
  if (!set) throw new Error('Article editor requires ImmersiveFrame')
  return set
}
