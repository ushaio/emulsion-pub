import {
  EnsureLocalAnimalModels,
  GetLocalAnimalModels,
  ListLocalAnimalGroups,
  StartLocalAnimalIndex,
  VerifyLocalAnimalModels,
} from '@/../bindings/mo-gallery-desktop/app'
import { ensureFaceModels, faceModelsStatus, listPeopleGroups, readCachedFaceModelsStatus, startPeopleIndex, verifyFaceModels, type FaceModelsStatus, type PeopleGroupFilter } from './api'

export type RecognitionKind = 'people' | 'animals'

let animalModels: FaceModelsStatus | null = null

export const recognitionApis = {
  people: {
    readModels: readCachedFaceModelsStatus,
    models: faceModelsStatus,
    verify: verifyFaceModels,
    install: ensureFaceModels,
    groups: listPeopleGroups,
    start: () => startPeopleIndex({}),
  },
  animals: {
    readModels: () => animalModels,
    models: async () => { animalModels = await GetLocalAnimalModels(); return animalModels },
    verify: VerifyLocalAnimalModels,
    install: async () => { animalModels = await EnsureLocalAnimalModels(); return animalModels },
    groups: (filter: PeopleGroupFilter) => ListLocalAnimalGroups({ state: filter.state, nameContains: filter.nameContains?.trim() }),
    start: StartLocalAnimalIndex,
  },
}
