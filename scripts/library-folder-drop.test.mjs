import assert from 'node:assert/strict'
import test from 'node:test'
import {canMoveFolderTo,folderDropHandlers} from '../renderer/src/lib/library/folder-drop.ts'

test('folders reject same parent, self and descendant but allow siblings and ancestors',()=>{
  for(const [source,destination] of [['','year'],['year',''],['year','year'],['year','year/trip'],['year/trip','year']]) assert.equal(canMoveFolderTo(source,destination),false)
  for(const [source,destination] of [['year','archive'],['year/trip',''],['year/trip','year/other'],['a','ab']]) assert.equal(canMoveFolderTo(source,destination),true)
})

test('drop handlers move the complete asset selection and folders, rejecting stale sessions and bad payloads',()=>{
  const calls=[],highlights=[]
  let allowed=false
  const handlers=folderDropHandlers('archive',{folderType:'folder',allowed:()=>allowed,sourceFolder:'year',highlight:(...args)=>highlights.push(args),moveAssets:(...args)=>calls.push(['assets',...args]),moveFolder:(...args)=>calls.push(['folder',...args]),clear:()=>{}})
  const event=(type,value)=>({dataTransfer:{types:[type],getData:()=>value},preventDefault(){},stopPropagation(){}})
  const assets=event('application/x-mo-gallery-asset-ids','["a","b","a"]')
  handlers.onDrop(assets);assert.equal(calls.length,0)
  allowed=true
  handlers.onDragOver(assets);assert.equal(assets.dataTransfer.dropEffect,'move')
  assert.deepEqual(highlights.at(-1),['assets','archive'])
  handlers.onDrop(assets);assert.deepEqual(calls.at(-1),['assets',['a','b'],'archive'])
  handlers.onDrop(event('folder','year'));assert.deepEqual(calls.at(-1),['folder','year','archive'])
  handlers.onDrop(event('folder','different'));assert.equal(calls.length,2)
  for(const raw of ['broken','[1]','[""]','[]'])handlers.onDrop(event('application/x-mo-gallery-asset-ids',raw))
  assert.equal(calls.length,2)
  allowed=false
  handlers.onDragOver(assets);assert.equal(assets.dataTransfer.dropEffect,'none')
  handlers.onDrop(event('folder','year'));assert.equal(calls.length,2)
})
