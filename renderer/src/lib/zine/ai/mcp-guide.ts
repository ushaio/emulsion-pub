/**
 * zine 场景的操作词汇表。
 *
 * 这份文档是给外部 CLI Agent 看的（通过 zine_operations_guide 工具返回）：它需要知道
 * 宿主接受哪些操作、每个操作要哪些字段，否则只能猜。它只描述「能用哪些操作」，不规定
 * 先做什么后做什么——编排由 Agent 自己决定。
 *
 * 与 shared 包的 `zineEditorOperationSchema` 是同一份契约，漂移由
 * frontend/tests/zine-mcp-guide.test.mjs 守着：词汇表里每个操作都要能被该 schema 解析，
 * 反之 schema 里出现的操作类型也必须在词汇表里出现。
 */

/**
 * 受支持的操作类型。顺序与文档一致，便于人工对照。
 */
export const ZINE_MCP_OPERATION_TYPES = [
  'set_slot_attrs',
  'insert_slot',
  'delete_slot',
  'assign_asset',
  'set_image_crop',
  'set_layer_order',
  'apply_layout_template',
] as const

export type ZineMcpOperationType = typeof ZINE_MCP_OPERATION_TYPES[number]

/** 每个操作的一个可解析样例：既是文档示例，也是漂移测试的输入。 */
export const ZINE_MCP_OPERATION_SAMPLES: Record<ZineMcpOperationType, Record<string, unknown>> = {
  set_slot_attrs: {
    operationId: 'op-set-attrs-1',
    spreadId: 'spread-1',
    type: 'set_slot_attrs',
    slotId: 'slot-1',
    attrs: { x: 12, y: 18 },
  },
  insert_slot: {
    operationId: 'op-insert-1',
    spreadId: 'spread-1',
    type: 'insert_slot',
    index: 0,
    slot: { id: 'slot-new', kind: 'text', x: 10, y: 10, w: 80, h: 40, content: '标题' },
  },
  delete_slot: {
    operationId: 'op-delete-1',
    spreadId: 'spread-1',
    type: 'delete_slot',
    slotId: 'slot-1',
  },
  assign_asset: {
    operationId: 'op-assign-1',
    spreadId: 'spread-1',
    type: 'assign_asset',
    slotId: 'slot-1',
    assetId: 'asset-1',
  },
  set_image_crop: {
    operationId: 'op-crop-1',
    spreadId: 'spread-1',
    type: 'set_image_crop',
    slotId: 'slot-1',
    crop: { scale: 1.2, offsetX: 4, offsetY: -3, rotation: 0 },
  },
  set_layer_order: {
    operationId: 'op-layer-1',
    spreadId: 'spread-1',
    type: 'set_layer_order',
    slotId: 'slot-1',
    zIndex: 3,
  },
  apply_layout_template: {
    operationId: 'op-template-1',
    spreadId: 'spread-1',
    type: 'apply_layout_template',
    templateId: 'two-up',
    targetSlotIds: ['slot-1', 'slot-2'],
  },
}

/**
 * 给 Agent 的词汇表正文。英文书写：它是模型提示而不是用户界面文案（用户看到的是
 * 改动集卡片里你自己写的 summary 行）。
 */
export const ZINE_MCP_OPERATIONS_GUIDE = [
  '# Zine operation vocabulary',
  '',
  'Every operation is one JSON object. All operations in a batch belong to the spread you read with zine_read_spread, and every operation needs a unique `operationId` (any string, unique inside the batch) plus the `spreadId` you read.',
  '',
  '## set_slot_attrs',
  'Change attributes of an existing slot: `slotId` (from the snapshot) and `attrs`.',
  'Common slot attributes: `x`, `y`, `w`, `h`, `rotation`, `zIndex` (page-local geometry, same coordinate space and units as the snapshot).',
  'Text slots additionally accept `content`, `align`, `verticalAlign`, `fontSize`, `lineHeight`, `color`, `fontFamily`.',
  'Never invent attribute names: unknown keys are rejected. Read the slot in the snapshot first and change only what you need.',
  '',
  '## insert_slot',
  'Add a slot: `index` (position in the slot list, 0..current slot count) and `slot` (the full slot object, including a unique `id`, geometry and kind-specific fields such as `content` for a text slot).',
  '',
  '## delete_slot',
  'Remove a slot: `slotId`. Deletion is refused unless the user has authorized deletions for this task, so do not build a plan that depends on it; ask the user instead.',
  '',
  '## assign_asset',
  'Place a library asset into an image slot: `slotId` and `assetId` (from `assetCandidates` in the snapshot).',
  '',
  '## set_image_crop',
  'Adjust how an asset sits inside an image slot: `slotId` and `crop` = `{ scale, offsetX, offsetY, rotation }` (`scale` must be > 0).',
  '',
  '## set_layer_order',
  'Restack a slot: `slotId` and `zIndex` (higher number = closer to the viewer).',
  '',
  '## apply_layout_template',
  'Apply a built-in layout to specific slots: `templateId`, `targetSlotIds` (the slots that take part) and optional `options`.',
  '',
  '## Batch rules',
  '- One submission carries at most 500 operations and at most 100 summary lines; each summary line is at most 4000 characters.',
  '- `baseRevision` must be the revision returned by zine_read_spread. If the user edited the spread in the meantime the whole batch is rejected — read again and re-plan instead of retrying the same batch.',
  '- The batch is applied atomically as one change set: it is validated, simulated, then committed, and the user can undo it in one step. There is no partial application, so a batch that mixes a valid edit with an unauthorized one applies nothing.',
  '- Operations target the spread you read. Creating or moving whole spreads is not part of this vocabulary.',
  '- `summary` is what the user reads in the change-set card: one short line per user-visible change, in the user\'s language.',
].join('\n')
