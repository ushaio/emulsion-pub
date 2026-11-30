import type { FaceModelsStatus } from './api'

type ModelState = 'ready' | 'checking' | 'verifying' | 'downloading' | 'missing' | 'plugin-update' | 'plugin-unavailable' | 'download-failed' | 'check-failed'

export function recognitionModelState(
  models: Pick<FaceModelsStatus, 'state' | 'errorCode'> | null,
  probing: boolean,
  installing: boolean,
  requestError = '',
): { state: ModelState; action: 'plugins' | 'download' | 'check' | null } {
  if (probing) return { state: 'checking', action: null }
  if (models?.state === 'checking') return { state: 'verifying', action: null }
  if (installing || models?.state === 'downloading') return { state: 'downloading', action: null }
  if (requestError) return { state: 'check-failed', action: 'check' }
  if (models?.state === 'ready') return { state: 'ready', action: null }
  switch (models?.errorCode) {
    case 'UNSUPPORTED': return { state: 'plugin-update', action: 'plugins' }
    case 'INFERENCE_UNAVAILABLE': return { state: 'plugin-unavailable', action: 'plugins' }
    case 'MODEL_MISSING': return { state: 'missing', action: 'download' }
    case 'MODEL_DOWNLOAD_FAILED':
    case 'MODEL_HASH_MISMATCH': return { state: 'download-failed', action: 'download' }
  }
  if (models?.state === 'idle') return { state: 'missing', action: 'download' }
  return { state: 'check-failed', action: 'check' }
}
