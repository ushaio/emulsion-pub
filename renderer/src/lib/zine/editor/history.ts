import type { Spread } from '@/lib/zine/types'

export function cloneSpreads(spreads: Spread[]): Spread[] {
  return structuredClone(spreads)
}
