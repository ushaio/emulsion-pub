import { ScrollArea } from '@/components/ui/scroll-area'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { MarkdownView } from '@/components/ui/MarkdownView'
import {
  Activity, Archive, BookOpen, Bot, Box, Check, ChevronRight, CircleAlert, Clock3,
  FileJson, FileText, FolderInput, Github, KeyRound, Loader2, Play, Plus, RefreshCw,
  ScrollText, Server, ShieldCheck, Sparkles, SquarePen, Terminal, Trash2, Wrench, X,
  type LucideIcon,
} from 'lucide-react'
import {
  agentExtensions,
  type AgentAuthorization,
  type AgentBuiltinMcpServer,
  type AgentExtensionSnapshot,
  type AgentMcpEnvironmentVariable,
  type AgentMcpServer,
  type AgentMcpServerInput,
  type AgentSkill,
  type AgentSkillContent,
  type AgentSkillType,
  type BuiltinSkillDescriptor,
  AGENT_SKILL_TYPE_OPTIONS,
} from '@/lib/agent/extensions'
import { builtinMcpToolSummary } from '@/lib/agent/builtin-mcp-tools'
import { SimpleDeleteDialog } from '@/components/admin/SimpleDeleteDialog'
import { useDataRevision } from '@/hooks/useDataRevision'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { SelectDropdown } from '@/components/ui/SelectDropdown'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

type Section = 'skills' | 'mcp' | 'security'
type SelectedItem = { type: 'skill'; id: string } | { type: 'mcp'; id: string } | { type: 'builtin'; id: string } | null

const emptySnapshot: AgentExtensionSnapshot = { skills: [], mcpServers: [], builtinMcpServers: [], authorizations: [], audits: [] }

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function AgentExtensionsTab() {
  const [section, setSection] = useState<Section>('skills')
  const [snapshot, setSnapshot] = useState<AgentExtensionSnapshot>(emptySnapshot)
  const [selected, setSelected] = useState<SelectedItem>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [mcpEditorOpen, setMcpEditorOpen] = useState(false)
  const [jsonImporterOpen, setJsonImporterOpen] = useState(false)
  const [urlImporterOpen, setUrlImporterOpen] = useState(false)
  const [builtinOpen, setBuiltinOpen] = useState(false)
  const [editingServer, setEditingServer] = useState<AgentMcpServer | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SelectedItem>(null)

  // 设置页被 <Activity> 常驻后，「重新进入」不会重挂载。智能体广场添加内置 Agent 时
  // 会顺带安装它关联的内置 Skill，并 bump('agent-extensions')，这里据此重读一次快照，
  // 否则用户切回设置页看到的还是旧列表。
  const skillRevision = useDataRevision('agent-extensions')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const next = await agentExtensions.snapshot()
      setSnapshot({
        skills: next.skills || [],
        mcpServers: next.mcpServers || [],
        builtinMcpServers: next.builtinMcpServers || [],
        authorizations: next.authorizations || [],
        audits: next.audits || [],
      })
      setSelected(current => {
        if (!current) return next.skills?.[0] ? { type: 'skill', id: next.skills[0].id } : next.mcpServers?.[0] ? { type: 'mcp', id: next.mcpServers[0].id } : null
        const exists = current.type === 'skill'
          ? next.skills?.some(item => item.id === current.id)
          : current.type === 'builtin'
            ? next.builtinMcpServers?.some(item => item.id === current.id)
            : next.mcpServers?.some(item => item.id === current.id)
        return exists ? current : null
      })
    } catch (error) {
      toast.error(`读取 Agent 扩展失败：${getErrorMessage(error)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh, skillRevision])

  const selectedSkill = selected?.type === 'skill' ? snapshot.skills.find(item => item.id === selected.id) : undefined
  const selectedServer = selected?.type === 'mcp' ? snapshot.mcpServers.find(item => item.id === selected.id) : undefined
  const selectedBuiltin = selected?.type === 'builtin' ? snapshot.builtinMcpServers.find(item => item.id === selected.id) : undefined

  // Skill 列表分「内置」与「外部」两组：内置的是随应用打进来的套件（sourceType = builtin，
  // 跟 Go 侧 SourceTypeBuiltin 对应），外部是用户从目录 / 压缩包 / GitHub 导入的。
  // 两组用同一个排序——保留快照里的原始顺序，不额外按名称重排，避免用户装完找不到刚导入的那个。
  const builtinSkills = snapshot.skills.filter(skill => skill.sourceType === 'builtin')
  const externalSkills = snapshot.skills.filter(skill => skill.sourceType !== 'builtin')
  const renderSkillItem = (skill: AgentSkill) => (
    <ExtensionListItem key={skill.id} active={selected?.type === 'skill' && selected.id === skill.id} icon={Box} title={skill.name} subtitle={skill.description} status={skill.enabled ? skill.validationStatus : 'disabled'} onClick={() => setSelected({ type: 'skill', id: skill.id })} />
  )

  const run = async (key: string, action: () => Promise<unknown>, success: string) => {
    setBusy(key)
    try {
      await action()
      toast.success(success)
      await refresh()
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  const importSkill = async (source: 'directory' | 'archive') => {
    setBusy(`import-${source}`)
    try {
      const action = source === 'directory' ? agentExtensions.importSkillDirectory : agentExtensions.importSkillArchive
      const imported = await action()
      if (imported.length === 0) return
      toast.success(`已导入 ${imported.length} 个 Skill`)
      await refresh()
      setSelected({ type: 'skill', id: imported[0].id })
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    await run(
      `delete-${deleteTarget.type}-${deleteTarget.id}`,
      () => deleteTarget.type === 'skill'
        ? agentExtensions.removeSkill(deleteTarget.id)
        : agentExtensions.removeMcpServer(deleteTarget.id),
      deleteTarget.type === 'skill' ? 'Skill 已移除' : 'MCP Server 已移除',
    )
    setDeleteTarget(null)
  }

  return (
    <div className="flex h-full min-h-0 overflow-hidden">
      <aside className="flex w-[292px] shrink-0 flex-col border-r" style={{ borderColor: 'var(--border)' }}>
        <div className="border-b p-3" style={{ borderColor: 'var(--border)' }}>
          <SegmentedTabs
            size="sm"
            ariaLabel="Agent 扩展分区"
            value={section}
            onChange={setSection}
            options={[
              { value: 'skills', label: 'Skills', icon: Box },
              { value: 'mcp', label: 'MCP', icon: Server },
              { value: 'security', label: '权限', icon: ShieldCheck },
            ]}
          />
        </div>

        <ScrollArea className="min-h-0 flex-1" contentClassName="p-2">
          {loading ? (
            <div className="space-y-2 p-1">{[0, 1, 2].map(item => <div key={item} className="h-14 animate-pulse rounded-md" style={{ backgroundColor: 'var(--muted)' }} />)}</div>
          ) : section === 'skills' ? (
            <ExtensionListEmptyGuard count={snapshot.skills.length} label="尚未安装 Skill" description="从本地目录或压缩包导入 SKILL.md 能力包。">
              {builtinSkills.length > 0 && (
                <>
                  <ListGroupLabel label="内置" count={builtinSkills.length} />
                  {builtinSkills.map(renderSkillItem)}
                </>
              )}
              {externalSkills.length > 0 && (
                <>
                  <ListGroupLabel label="外部" count={externalSkills.length} className={builtinSkills.length > 0 ? 'pt-2' : ''} />
                  {externalSkills.map(renderSkillItem)}
                </>
              )}
            </ExtensionListEmptyGuard>
          ) : section === 'mcp' ? (
            <div className="space-y-1">
              {snapshot.builtinMcpServers.length > 0 && <ListGroupLabel label="内置" count={snapshot.builtinMcpServers.length} />}
              {snapshot.builtinMcpServers.map(server => <BuiltinMcpRow key={server.id} server={server} active={selected?.type === 'builtin' && selected.id === server.id} onClick={() => setSelected({ type: 'builtin', id: server.id })} />)}
              {snapshot.mcpServers.length > 0 && <ListGroupLabel label="外部 Server" count={snapshot.mcpServers.length} className={snapshot.builtinMcpServers.length > 0 ? 'pt-2' : ''} />}
              <ExtensionListEmptyGuard count={snapshot.mcpServers.length} label="尚未配置 MCP" description="添加 stdio Server，让 Agent 使用外部工具。">
                {snapshot.mcpServers.map(server => (
                  <ExtensionListItem key={server.id} active={selected?.type === 'mcp' && selected.id === server.id} icon={Terminal} title={server.name} subtitle={[server.command, ...(server.args || [])].join(' ')} status={server.enabled ? server.runtimeStatus : 'disabled'} onClick={() => setSelected({ type: 'mcp', id: server.id })} />
                ))}
              </ExtensionListEmptyGuard>
            </div>
          ) : (
            <SecurityOverview snapshot={snapshot} onRevoke={id => run(`revoke-${id}`, () => agentExtensions.revokeAuthorization(id), '授权已撤销')} busy={busy} />
          )}
        </ScrollArea>

        <div className="border-t p-3" style={{ borderColor: 'var(--border)' }}>
          {section === 'skills' ? (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton icon={FolderInput} label="导入目录" busy={busy === 'import-directory'} onClick={() => void importSkill('directory')} />
              <ActionButton icon={Archive} label="导入压缩包" busy={busy === 'import-archive'} onClick={() => void importSkill('archive')} />
              <ActionButton
                icon={Github}
                label="从 GitHub 导入"
                className="col-span-2 w-full"
                onClick={() => setUrlImporterOpen(true)}
              />
              <ActionButton
                icon={Sparkles}
                label="内置 Skill 套件"
                className="col-span-2 w-full"
                onClick={() => setBuiltinOpen(true)}
              />
            </div>
          ) : section === 'mcp' ? (
            <div className="grid grid-cols-2 gap-2">
              <ActionButton icon={Plus} label="添加 Server" onClick={() => { setEditingServer(null); setMcpEditorOpen(true) }} />
              <ActionButton icon={FileJson} label="导入 JSON" onClick={() => setJsonImporterOpen(true)} />
            </div>
          ) : (
            <ActionButton icon={RefreshCw} label="刷新权限与审计" busy={loading} onClick={() => void refresh()} />
          )}
        </div>
      </aside>

      <ScrollArea className="min-w-0 flex-1" as="main">
        {section === 'security' ? (
          <AuditPanel audits={snapshot.audits} />
        ) : selectedSkill ? (
          <SkillDetail
            skill={selectedSkill}
            busy={busy}
            onToggle={enabled => run(`skill-toggle-${selectedSkill.id}`, () => agentExtensions.setSkillEnabled(selectedSkill.id, enabled), enabled ? 'Skill 已启用' : 'Skill 已禁用')}
            onScriptToggle={enabled => run(`skill-script-${selectedSkill.id}`, () => agentExtensions.setSkillScriptExecution(selectedSkill.id, enabled), enabled ? '已允许脚本执行' : '已关闭脚本执行')}
            onTypeChange={skillType => run(`skill-type-${selectedSkill.id}`, () => agentExtensions.setSkillType(selectedSkill.id, skillType), `Skill 类型已设为${skillType === 'ai-image' ? 'AI生图' : '默认'}`)}
            onDelete={() => setDeleteTarget({ type: 'skill', id: selectedSkill.id })}
          />
        ) : selectedBuiltin ? (
          <BuiltinMcpDetail server={selectedBuiltin} />
        ) : selectedServer ? (
          <McpDetail
            server={selectedServer}
            busy={busy}
            onToggle={enabled => run(`mcp-toggle-${selectedServer.id}`, () => agentExtensions.setMcpServerEnabled(selectedServer.id, enabled), enabled ? 'MCP Server 已启用' : 'MCP Server 已禁用')}
            onTest={() => run(`mcp-test-${selectedServer.id}`, () => agentExtensions.testMcpServer(selectedServer.id), '连接成功，工具列表已更新')}
            onEdit={() => { setEditingServer(selectedServer); setMcpEditorOpen(true) }}
            onDelete={() => setDeleteTarget({ type: 'mcp', id: selectedServer.id })}
          />
        ) : (
          <EmptyDetail section={section} />
        )}
      </ScrollArea>

      {mcpEditorOpen && <McpEditor server={editingServer} onClose={() => setMcpEditorOpen(false)} onSaved={async () => { setMcpEditorOpen(false); await refresh() }} />}
      {jsonImporterOpen && <McpJsonImporter onClose={() => setJsonImporterOpen(false)} onImported={async () => { setJsonImporterOpen(false); await refresh() }} />}
      {urlImporterOpen && (
        <SkillUrlImporter
          onClose={() => setUrlImporterOpen(false)}
          onImported={async imported => {
            setUrlImporterOpen(false)
            await refresh()
            // 导入完直接定位到第一个：用户下一步通常是看它写了什么、要不要开脚本。
            if (imported[0]) setSelected({ type: 'skill', id: imported[0].id })
          }}
        />
      )}
      {builtinOpen && (
        <BuiltinSkillsDialog
          onClose={() => setBuiltinOpen(false)}
          onInstalled={async id => {
            await refresh()
            if (id) setSelected({ type: 'skill', id })
          }}
        />
      )}
      <SimpleDeleteDialog isOpen={deleteTarget !== null} title={deleteTarget?.type === 'skill' ? '移除 Skill' : '移除 MCP Server'} message="该扩展的长期授权也会一并撤销。此操作不会删除原始导入目录。" confirmLabel="移除" cancelLabel="取消" pendingLabel="正在移除..." confirmVariant="destructive" onConfirm={confirmDelete} onCancel={() => setDeleteTarget(null)} t={key => key} />
    </div>
  )
}

/** 左栏列表的分组标题：区分「内置」（随应用提供）与「外部」（用户自己导入 / 添加）。 */
function ListGroupLabel({ label, count, className = '' }: { label: string; count: number; className?: string }) {
  return <p className={`flex items-center gap-1.5 px-2.5 pb-0.5 pt-1 text-ui-nano font-medium ${className}`} style={{ color: 'var(--muted-foreground)' }}>{label}<span className="tabular-nums opacity-60">{count}</span></p>
}

function ExtensionListEmptyGuard({ count, label, description, children }: { count: number; label: string; description: string; children: React.ReactNode }) {
  if (count) return <div className="space-y-1">{children}</div>
  return <div className="flex min-h-48 flex-col items-center justify-center px-6 text-center"><Box size={22} style={{ color: 'var(--muted-foreground)' }} /><p className="mt-3 text-xs font-medium">{label}</p><p className="mt-1 text-[11px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{description}</p></div>
}

function ExtensionListItem({ active, icon: Icon, title, subtitle, status, onClick }: { active: boolean; icon: LucideIcon; title: string; subtitle: string; status: string; onClick: () => void }) {
  const healthy = status === 'valid' || status === 'ready' || status === 'stopped'
  return <Button type="button" variant="ghost" onClick={onClick} className="h-auto w-full justify-start gap-2.5 rounded-md px-2.5 py-2.5 text-left font-normal hover:bg-secondary" style={{ backgroundColor: active ? 'var(--accent)' : 'transparent' }}><span className="flex size-8 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: active ? 'var(--background)' : 'var(--muted)' }}><Icon size={14} /></span><span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{title}</span><span className="mt-0.5 block truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{subtitle}</span></span><span className={`size-1.5 shrink-0 rounded-full ${status === 'disabled' ? 'bg-muted-foreground' : healthy ? 'bg-emerald-500' : 'bg-amber-500'}`} /><ChevronRight size={13} className="text-muted-foreground" /></Button>
}

const BUILTIN_MCP_ICONS: Record<string, LucideIcon> = { desktop: FileText, zine: BookOpen, editor: SquarePen }

/** 内置桥只读行：应用注入、常开，可选但不可增删启停。 */
function BuiltinMcpRow({ server, active, onClick }: { server: AgentBuiltinMcpServer; active: boolean; onClick: () => void }) {
  const Icon = BUILTIN_MCP_ICONS[server.id] ?? Server
  return (
    <Button type="button" variant="ghost" onClick={onClick} className="h-auto w-full justify-start gap-2.5 rounded-md px-2.5 py-2.5 text-left font-normal hover:bg-secondary" style={{ backgroundColor: active ? 'var(--accent)' : 'transparent' }} aria-pressed={active}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: active ? 'var(--background)' : 'var(--muted)' }}><Icon size={14} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium">{server.name}</span>
        <span className="mt-0.5 block truncate text-[10px]" style={{ color: 'var(--muted-foreground)' }}>{server.description}</span>
      </span>
      <span className={`size-1.5 shrink-0 rounded-full ${server.available ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-label={server.available ? '随应用运行中' : '未就绪'} />
      <ChevronRight size={13} className="text-muted-foreground" />
    </Button>
  )
}

function ActionButton({ icon: Icon, label, busy, onClick, className = '' }: { icon: LucideIcon; label: string; busy?: boolean; onClick: () => void; className?: string }) {
  return <Button type="button" variant="outline" size="default" disabled={busy} onClick={onClick} className={`gap-2 px-3 text-[11px] font-medium ${className}`}>{busy ? <Loader2 size={13} className="animate-spin" /> : <Icon size={13} />}{label}</Button>
}

// 详情头部与左栏顶栏同高：左栏是 `p-3`（上下各 12）+ `SegmentedTabs size="sm"`（h-8 = 32）
// + 1px 下边框 = 57。高度按 border-box 算，`h-[57px]` 已经包含自身的下边框；写法与
// AI 设置页的 `AI_DETAIL_HEADER` 一致。sticky 挂在 main 这个滚动容器上，滚正文时
// 两条分隔线也始终对齐。
const DETAIL_HEADER = 'sticky top-0 z-10 flex h-[57px] shrink-0 items-center gap-3 border-b px-6'

function Header({ icon: Icon, title, description, actions }: { icon: LucideIcon; title: string; description: string; actions: React.ReactNode }) {
  return (
    <header className={DETAIL_HEADER} style={{ borderColor: 'var(--border)', backgroundColor: 'var(--background)' }}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: 'var(--muted)' }}><Icon size={15} /></span>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold" title={title}>{title}</h2>
        <p className="truncate text-ui-micro" title={description} style={{ color: 'var(--muted-foreground)' }}>{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{actions}</div>
    </header>
  )
}

/* 开关统一使用 Nova Switch（radix）：此处原为自绘 button + role="switch" 的手工切换。 */

function SkillDetail({ skill, busy, onToggle, onScriptToggle, onTypeChange, onDelete }: { skill: AgentSkill; busy: string | null; onToggle: (enabled: boolean) => void; onScriptToggle: (enabled: boolean) => void; onTypeChange: (skillType: AgentSkillType) => void; onDelete: () => void }) {
  const [readme, setReadme] = useState('')
  const [skillContent, setSkillContent] = useState<AgentSkillContent | null>(null)
  const [readmeLoading, setReadmeLoading] = useState(true)
  const [readmeError, setReadmeError] = useState('')

  useEffect(() => {
    let active = true
    setReadme('')
    setSkillContent(null)
    setReadmeError('')
    setReadmeLoading(true)
    void agentExtensions.readSkill(skill.id).then(content => {
      if (active) {
        setReadme(content.readme)
        setSkillContent(content)
      }
    }).catch(error => {
      if (active) setReadmeError(getErrorMessage(error))
    }).finally(() => {
      if (active) setReadmeLoading(false)
    })
    return () => { active = false }
  }, [skill.id, skill.contentHash, skill.updatedAt])

  return (
    <div>
      <Header icon={Box} title={skill.name} description={skill.description} actions={<><Button type="button" variant="outline" size="sm" onClick={onDelete} className="gap-1.5 text-[11px] text-destructive hover:text-destructive"><Trash2 className="size-3.5" />移除</Button><Switch checked={skill.enabled} disabled={busy !== null} onCheckedChange={onToggle} aria-label="启用 Skill" /></>} />
      <div className="max-w-4xl space-y-6 p-7">
        <div className="flex items-center justify-between gap-4">
          <span className="text-xs font-semibold">用途类型</span>
          <SelectDropdown
            value={skill.skillType}
            options={AGENT_SKILL_TYPE_OPTIONS.map(option => ({ value: option.value, label: option.label }))}
            onChange={value => onTypeChange(value === 'ai-image' ? 'ai-image' : 'default')}
            size="sm"
            disabled={busy !== null}
            ariaLabel="Skill 用途类型"
            className="w-36"
          />
        </div>
        <DetailSection title="介绍">
          {readmeLoading ? (
            <div className="space-y-2 py-2">{[0, 1, 2].map(item => <div key={item} className="h-3 animate-pulse rounded" style={{ width: item === 2 ? '68%' : '100%', backgroundColor: 'var(--muted)' }} />)}</div>
          ) : readmeError ? (
            <StatusCard healthy={false} title="README 读取失败" description={readmeError} />
          ) : readme ? (
            // README 是成篇文字，比设置页其它行更像「正文」：外面套一层可见边框把阅读区框住。
            // 字号从 text-sm（14px）收到 text-ui-xxs（12px）——`.ai-markdown` 的标题是 em 相对
            // 容器缩放的（h1 1.25em / h2 1.15em / h3 1.05em），容器一大整块就跟着发胀；
            // 收小后标题仍有层级，只是不再比旁边的设置项大出一圈。
            <div className="rounded-md border p-4" style={{ borderColor: 'var(--border)' }}>
              <MarkdownView className="min-w-0 text-ui-xxs leading-relaxed">{readme}</MarkdownView>
            </div>
          ) : (
            <p className="rounded-md border border-dashed px-4 py-8 text-center text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>此 Skill 未提供 README.md</p>
          )}
        </DetailSection>
        {skillContent && (
          <>
            <DetailSection title="工具依赖" description="依赖声明不会授予工具权限；执行前由客户端检查实际可用性。">
              <p className="break-words text-xs text-muted-foreground">
                {skillContent.manifest
                  ? skillContent.manifest.requiredTools.length > 0 ? skillContent.manifest.requiredTools.join('、') : '未声明必需客户端工具；仍需满足技能正文中的输入与环境要求。'
                  : '此包未提供 Emulsion 工具依赖清单。'}
              </p>
            </DetailSection>
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="outline" size="sm">查看专业指令与参考资料</Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-4 pt-4">
                <MarkdownView className="rounded-md border border-border p-4 text-xs leading-relaxed">{skillContent.instructions}</MarkdownView>
                {skillContent.references.map(reference => (
                  <Collapsible key={reference.path}>
                    <CollapsibleTrigger asChild>
                      <Button type="button" variant="ghost" size="sm" className="max-w-full justify-start whitespace-normal break-all text-left">{reference.path}</Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <MarkdownView className="rounded-md border border-border p-4 text-xs leading-relaxed">{reference.content}</MarkdownView>
                    </CollapsibleContent>
                  </Collapsible>
                ))}
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
        <DetailSection title="安装信息"><DetailRow label="版本" value={skill.version || '未声明'} /><DetailRow label="来源" value={skill.sourcePath} mono /><DetailRow label="管理目录" value={skill.installPath} mono /><DetailRow label="能力指纹" value={skill.contentHash} mono /></DetailSection>
        <DetailSection title="安全策略" description="脚本权限独立于 Skill 启用状态。首次真实执行仍需用户确认。"><div className="flex items-center justify-between rounded-md border px-3 py-3" style={{ borderColor: 'var(--border)' }}><div><p className="text-xs font-medium">允许执行包内脚本</p><p className="mt-1 text-[10px]" style={{ color: 'var(--muted-foreground)' }}>默认关闭；仅对当前 Skill 生效。</p></div><Switch checked={skill.scriptExecutionEnabled} disabled={busy !== null} onCheckedChange={onScriptToggle} aria-label="允许 Skill 脚本" /></div></DetailSection>
        <DetailSection title="校验"><StatusCard healthy={skill.validationStatus === 'valid'} title={skill.validationStatus === 'valid' ? 'Skill 可用' : 'Skill 校验失败'} description={skill.validationError || 'SKILL.md 元数据与安装快照完整。'} /></DetailSection>
      </div>
    </div>
  )
}

function McpDetail({ server, busy, onToggle, onTest, onEdit, onDelete }: { server: AgentMcpServer; busy: string | null; onToggle: (enabled: boolean) => void; onTest: () => void; onEdit: () => void; onDelete: () => void }) {
  return <div><Header icon={Terminal} title={server.name} description={server.description || 'stdio MCP Server'} actions={<><Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={onTest} className="gap-1.5 text-[11px]">{busy === `mcp-test-${server.id}` ? <Loader2 size={13} className="animate-spin" /> : <Play />}测试连接</Button><Button type="button" variant="outline" size="sm" onClick={onEdit} className="gap-1.5 text-[11px]">编辑</Button><Button type="button" variant="outline" size="sm" onClick={onDelete} className="gap-1.5 text-[11px] text-destructive hover:text-destructive"><Trash2 className="size-3.5" />移除</Button><Switch checked={server.enabled} onCheckedChange={onToggle} aria-label="启用 MCP Server" /></>} /><div className="max-w-4xl space-y-6 p-7"><DetailSection title="运行配置"><DetailRow label="命令" value={[server.command, ...(server.args || [])].join(' ')} mono /><DetailRow label="状态" value={server.enabled ? server.runtimeStatus : 'disabled'} /><DetailRow label="请求超时" value={`${server.requestTimeoutSeconds} 秒`} /><DetailRow label="空闲关闭" value={`${server.idleTimeoutSeconds} 秒`} /><DetailRow label="能力指纹" value={server.capabilityFingerprint} mono /></DetailSection>{server.lastError && <StatusCard healthy={false} title="最近一次连接失败" description={server.lastError} />}<DetailSection title={`工具 · ${server.tools?.length || 0}`} description="风险等级根据工具名称和描述推断；写入、执行、删除及网络外发默认逐次确认。"><div className="divide-y rounded-md border" style={{ borderColor: 'var(--border)' }}>{server.tools?.length ? server.tools.map(tool => <div key={tool.name} className="flex items-start gap-3 px-3 py-3"><span className="flex size-7 shrink-0 items-center justify-center rounded" style={{ backgroundColor: 'var(--muted)' }}><Wrench size={13} /></span><div className="min-w-0 flex-1"><p className="font-mono text-[11px] font-medium">{tool.name}</p><p className="mt-1 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>{tool.description || '无描述'}</p></div><RiskBadge risk={tool.riskClass} /></div>) : <p className="px-4 py-8 text-center text-[11px]" style={{ color: 'var(--muted-foreground)' }}>测试连接后显示 Server 工具列表</p>}</div></DetailSection><DetailSection title={`环境变量 · ${server.env?.length || 0}`}><div className="flex flex-wrap gap-2">{server.env?.map(variable => <span key={variable.name} className="inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px]" style={{ borderColor: 'var(--border)' }}>{variable.secret ? <KeyRound size={11} /> : null}{variable.name}{variable.secret ? ' · 已保护' : ''}</span>)}</div></DetailSection></div></div>
}

/** 内置桥详情：只读。它们不是外部进程，没有增删启停，也没有测试连接。 */
function BuiltinMcpDetail({ server }: { server: AgentBuiltinMcpServer }) {
  const Icon = BUILTIN_MCP_ICONS[server.id] ?? Server
  return (
    <div>
      <Header
        icon={Icon}
        title={server.name}
        description={server.description}
        actions={<span className="inline-flex h-7 items-center rounded px-2 text-[10px] font-medium" style={{ backgroundColor: 'var(--muted)', color: 'var(--muted-foreground)' }}>只读</span>}
      />
      <div className="max-w-4xl space-y-6 p-7">
        <DetailSection title="运行配置">
          <DetailRow label="启动命令" value={[server.command, ...(server.args || [])].join(' ')} mono />
          <DetailRow label="状态" value={server.available ? '随应用运行中' : '应用未就绪'} />
          <DetailRow label="归属" value="应用自身能力，经 MCP 协议暴露给 Agent 进程" />
        </DetailSection>
        <DetailSection title={`工具 · ${server.tools.length}`} description="只在应用运行时可用。这里仅展示，不能增删，也不能启用或停用。">
          {server.tools.length ? (
            <div className="divide-y rounded-md border" style={{ borderColor: 'var(--border)' }}>
              {server.tools.map(tool => {
                const summary = builtinMcpToolSummary(tool)
                return (
                  <div key={tool.name} className="flex items-start gap-3 px-3 py-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded" style={{ backgroundColor: 'var(--muted)' }}><Wrench size={13} /></span>
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-[11px] font-medium">{tool.name}</p>
                      {summary && <p className="mt-1 line-clamp-2 text-[10px] leading-4" title={tool.description || summary} style={{ color: 'var(--muted-foreground)' }}>{summary}</p>}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="rounded-md border border-dashed px-4 py-8 text-center text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>应用尚未上报工具列表</p>
          )}
        </DetailSection>
      </div>
    </div>
  )
}

function SecurityOverview({ snapshot, onRevoke, busy }: { snapshot: AgentExtensionSnapshot; onRevoke: (id: string) => void; busy: string | null }) {
  return <div className="space-y-4 p-2"><div className="grid grid-cols-2 gap-2"><Metric icon={ShieldCheck} value={snapshot.authorizations.length} label="长期授权" /><Metric icon={Activity} value={snapshot.audits.length} label="调用记录" /></div><p className="px-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--muted-foreground)' }}>授权</p>{snapshot.authorizations.length ? snapshot.authorizations.map(grant => <Button key={grant.id} type="button" variant="outline" disabled={busy === `revoke-${grant.id}`} onClick={() => onRevoke(grant.id)} className="group h-auto w-full items-start justify-start gap-2 p-2.5 text-left font-normal hover:bg-secondary"><ShieldCheck size={13} className="mt-0.5" /><span className="min-w-0 flex-1"><span className="block truncate font-mono text-[10px]">{grant.capabilityName}</span><span className="mt-1 block truncate text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{grant.sourceId} · {grant.parameterScope || '全部参数'}</span></span><Trash2 size={12} className="opacity-0 group-hover:opacity-100" /></Button>) : <p className="rounded-md border border-dashed px-3 py-8 text-center text-[10px]" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>暂无长期授权</p>}</div>
}

function AuditPanel({ audits }: { audits: AgentExtensionSnapshot['audits'] }) {
  return <div><Header icon={ScrollText} title="权限与审计" description="只记录来源、工具、脱敏参数摘要、耗时和执行状态，不保存密钥或完整敏感内容。" actions={null} /><div className="p-7"><div className="overflow-hidden rounded-md border" style={{ borderColor: 'var(--border)' }}><div className="grid grid-cols-[minmax(150px,1fr)_100px_100px_100px] gap-3 border-b px-4 py-2 text-[10px] font-semibold uppercase tracking-wider" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)', backgroundColor: 'var(--muted)' }}><span>调用</span><span>风险</span><span>状态</span><span>耗时</span></div>{audits.length ? [...audits].reverse().map(audit => <div key={audit.id} className="grid grid-cols-[minmax(150px,1fr)_100px_100px_100px] gap-3 border-b px-4 py-3 text-[11px] last:border-b-0" style={{ borderColor: 'var(--border)' }}><div className="min-w-0"><p className="truncate font-mono font-medium">{audit.capabilityName}</p><p className="mt-1 truncate text-[10px]" title={audit.parameterSummary} style={{ color: 'var(--muted-foreground)' }}>{audit.sourceId} · {audit.parameterSummary}</p></div><RiskBadge risk={audit.riskClass} /><span className="flex items-center gap-1.5">{audit.resultStatus === 'success' ? <Check size={12} color="#22c55e" /> : <CircleAlert size={12} color="#ef4444" />}{audit.resultStatus}</span><span className="flex items-center gap-1.5"><Clock3 size={12} />{audit.durationMs} ms</span></div>) : <div className="px-4 py-16 text-center text-[11px]" style={{ color: 'var(--muted-foreground)' }}>尚无工具调用记录</div>}</div></div></div>
}

function Metric({ icon: Icon, value, label }: { icon: LucideIcon; value: number; label: string }) { return <div className="rounded-md border p-3" style={{ borderColor: 'var(--border)' }}><Icon size={14} /><p className="mt-3 text-lg font-semibold">{value}</p><p className="text-[9px]" style={{ color: 'var(--muted-foreground)' }}>{label}</p></div> }
function DetailSection({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) { return <section><h3 className="text-xs font-semibold">{title}</h3>{description && <p className="mt-1 text-[10px] leading-5" style={{ color: 'var(--muted-foreground)' }}>{description}</p>}<div className="mt-3">{children}</div></section> }
function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) { return <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-4 border-b py-2.5 text-[11px] last:border-b-0" style={{ borderColor: 'var(--border)' }}><span style={{ color: 'var(--muted-foreground)' }}>{label}</span><span className={`break-all ${mono ? 'font-mono text-[10px]' : ''}`}>{value}</span></div> }
function StatusCard({ healthy, title, description }: { healthy: boolean; title: string; description: string }) { return <div className="flex gap-3 rounded-md border p-3" style={{ borderColor: healthy ? 'color-mix(in srgb, #22c55e 40%, var(--border))' : 'color-mix(in srgb, #ef4444 40%, var(--border))', backgroundColor: healthy ? 'color-mix(in srgb, #22c55e 6%, transparent)' : 'color-mix(in srgb, #ef4444 6%, transparent)' }}>{healthy ? <ShieldCheck size={15} color="#22c55e" /> : <CircleAlert size={15} color="#ef4444" />}<div><p className="text-[11px] font-medium">{title}</p><p className="mt-1 text-[10px] leading-4" style={{ color: 'var(--muted-foreground)' }}>{description}</p></div></div> }
function RiskBadge({ risk }: { risk: string }) { const risky = risk !== 'read'; return <span className="inline-flex h-5 items-center rounded px-1.5 text-[9px] font-medium" style={{ backgroundColor: risky ? 'color-mix(in srgb, #f59e0b 14%, transparent)' : 'var(--muted)', color: risky ? '#d97706' : 'var(--muted-foreground)' }}>{risk}</span> }
function EmptyDetail({ section }: { section: Section }) { return <div className="flex h-full min-h-80 flex-col items-center justify-center text-center"><Bot size={28} style={{ color: 'var(--muted-foreground)' }} /><p className="mt-4 text-sm font-medium">选择一个{section === 'skills' ? ' Skill' : ' MCP Server'}</p><p className="mt-1 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>在左侧查看配置、运行状态和安全策略。</p></div> }

function McpEditor({ server, onClose, onSaved }: { server: AgentMcpServer | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState<AgentMcpServerInput>(() => ({ id: server?.id, name: server?.name || '', description: server?.description || '', command: server?.command || '', args: server?.args || [], env: server?.env || [], enabled: server?.enabled ?? true, idleTimeoutSeconds: server?.idleTimeoutSeconds || 300, requestTimeoutSeconds: server?.requestTimeoutSeconds || 60 }))
  const [argsText, setArgsText] = useState((server?.args || []).join('\n'))
  const [envText, setEnvText] = useState((server?.env || []).map(item => `${item.name}=${item.secret ? '' : item.value || ''}${item.secret ? ' # secret' : ''}`).join('\n'))
  const [saving, setSaving] = useState(false)
  const save = async () => { setSaving(true); try { const env: AgentMcpEnvironmentVariable[] = envText.split('\n').map(line => line.trim()).filter(Boolean).map(line => { const secret = /#\s*secret$/i.test(line); const cleaned = line.replace(/\s*#\s*secret$/i, ''); const [name, ...parts] = cleaned.split('='); const existing = server?.env.find(item => item.name === name.trim()); return { name: name.trim(), value: parts.join('='), secret, configured: secret ? Boolean(parts.join('=') || existing?.configured) : true, credentialRef: secret && !parts.join('=') ? existing?.credentialRef : undefined } }); await agentExtensions.saveMcpServer({ ...form, args: argsText.split('\n').map(item => item.trim()).filter(Boolean), env }); toast.success(server ? 'MCP Server 已更新' : 'MCP Server 已添加'); await onSaved() } catch (error) { toast.error(getErrorMessage(error)) } finally { setSaving(false) } }
  return (
    <Modal
      title={server ? '编辑 MCP Server' : '添加 MCP Server'}
      description="首期仅支持 stdio。敏感环境变量在行尾添加 # secret，将保存到系统凭据库。"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="default" onClick={onClose} className="px-4 text-xs">取消</Button>
          <Button type="button" size="default" disabled={saving || !form.name.trim() || !form.command.trim()} onClick={() => void save()} className="gap-2 px-4 text-xs font-medium">
            {saving && <Loader2 size={13} className="animate-spin" />}保存
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormField label="名称">
          <Input value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} className="text-xs" />
        </FormField>
        <FormField label="描述">
          <Input value={form.description} onChange={event => setForm(current => ({ ...current, description: event.target.value }))} className="text-xs" />
        </FormField>
        <FormField label="Command">
          <Input value={form.command} onChange={event => setForm(current => ({ ...current, command: event.target.value }))} className="font-mono text-xs" />
        </FormField>
        <div className="grid grid-cols-2 gap-4">
          <FormField label="Args（每行一个）">
            <Textarea value={argsText} onChange={event => setArgsText(event.target.value)} className="h-28 resize-none font-mono text-[11px]" />
          </FormField>
          <FormField label="环境变量">
            <Textarea value={envText} onChange={event => setEnvText(event.target.value)} placeholder={'API_KEY=... # secret\nMODE=readonly'} className="h-28 resize-none font-mono text-[11px]" />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <FormField label="请求超时（秒）">
            <Input type="number" min={1} value={form.requestTimeoutSeconds} onChange={event => setForm(current => ({ ...current, requestTimeoutSeconds: Number(event.target.value) }))} className="text-xs" />
          </FormField>
          <FormField label="空闲关闭（秒）">
            <Input type="number" min={1} value={form.idleTimeoutSeconds} onChange={event => setForm(current => ({ ...current, idleTimeoutSeconds: Number(event.target.value) }))} className="text-xs" />
          </FormField>
        </div>
      </div>
    </Modal>
  )
}

/* ── 从 GitHub 导入 Skill ─────────────────────────────
 *
 * 只做「填地址 → 交给 Go 下载并导入」这一段。地址解析、下载上限、zip 安全校验都在
 * `agent_extensions/github_import.go` 里；界面负责讲清楚三件事：
 * 支持哪几种地址、只支持公开仓库、导入后脚本默认是关的。
 */
export function SkillUrlImporter({ onClose, onImported }: { onClose: () => void; onImported: (imported: AgentSkill[]) => Promise<void> }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  // 错误留在弹层里而不是 toast：失败原因多半要对着地址改（分支不对、私有仓库），
  // 一闪而过的提示看不到是哪一种。
  const [error, setError] = useState('')

  const submit = async () => {
    const url = value.trim()
    if (!url) {
      setError('先填一个 GitHub 地址')
      return
    }
    setBusy(true)
    setError('')
    try {
      const imported = await agentExtensions.importSkillFromURL(url)
      if (imported.length === 0) {
        setError('这个地址里没有找到 SKILL.md')
        return
      }
      toast.success(`已从 GitHub 导入 ${imported.length} 个 Skill`)
      await onImported(imported)
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      icon={Github}
      title="从 GitHub 导入 Skill"
      description="下载公开仓库的归档，识别其中所有含 SKILL.md 的目录并复制到本机。"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="default" onClick={onClose} className="px-4 text-xs">取消</Button>
          <Button type="button" size="default" disabled={busy} onClick={() => void submit()} className="gap-2 px-4 text-xs font-medium">
            {busy && <Loader2 size={13} className="animate-spin" />}{busy ? '下载并导入…' : '导入'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="skill-github-url" className="mb-1.5 block text-[11px] font-medium">仓库地址</Label>
          <Input
            id="skill-github-url"
            value={value}
            disabled={busy}
            onChange={event => { setValue(event.target.value); if (error) setError('') }}
            onKeyDown={event => { if (event.key === 'Enter' && !busy) void submit() }}
            placeholder="https://github.com/owner/repo"
            spellCheck={false}
            autoFocus
            className="h-9 font-mono text-[11px]"
          />
        </div>

        <div className="rounded-md border px-3 py-2.5 text-[10.5px] leading-5" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-[0.12em]">支持的写法</div>
          <ul className="space-y-0.5">
            <li><code className="font-mono">github.com/owner/repo</code> —— 导入仓库里所有 Skill（默认分支 main，其次 master）</li>
            <li><code className="font-mono">github.com/owner/repo/tree/main/skills/foo</code> —— 只导入这个目录</li>
            <li><code className="font-mono">github.com/owner/repo/archive/refs/heads/main.zip</code> —— 直接用归档链接</li>
          </ul>
          <p className="mt-1.5">只支持公开仓库，归档上限 48 MB；私有仓库需要登录，暂不支持。</p>
        </div>

        <div className="flex items-start gap-2 rounded-md px-3 py-2 text-[10.5px] leading-5" style={{ backgroundColor: 'color-mix(in srgb, var(--muted) 55%, transparent)' }}>
          <ShieldCheck size={12} className="mt-0.5 shrink-0" style={{ color: 'var(--muted-foreground)' }} />
          <span style={{ color: 'var(--muted-foreground)' }}>
            导入的是第三方指令与资源：内容会复制到本机 Skill 目录，<strong style={{ color: 'var(--foreground)' }}>脚本执行默认关闭</strong>，
            需要在 Skill 详情里手动打开。导入前建议先看一遍 SKILL.md。
          </span>
        </div>

        {error && (
          <p className="text-[11px] leading-5" style={{ color: 'var(--destructive)' }}>{error}</p>
        )}
      </div>
    </Modal>
  )
}

function McpJsonImporter({ onClose, onImported }: { onClose: () => void; onImported: () => Promise<void> }) {  const [value, setValue] = useState('{\n  "mcpServers": {\n    "example": {\n      "command": "npx",\n      "args": ["-y", "@example/mcp-server"],\n      "env": {}\n    }\n  }\n}')
  const [saving, setSaving] = useState(false)
  const importJson = async () => { setSaving(true); try { const servers = await agentExtensions.importMcpServers(value); toast.success(`已导入 ${servers.length} 个 MCP Server`); await onImported() } catch (error) { toast.error(getErrorMessage(error)) } finally { setSaving(false) } }
  return (
    <Modal
      title="导入 mcpServers JSON"
      description="兼容常见 MCP 客户端的 command、args、env 配置。包含 key/token/secret/password 的变量会自动存入系统凭据库。"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="default" onClick={onClose} className="px-4 text-xs">取消</Button>
          <Button type="button" size="default" disabled={saving} onClick={() => void importJson()} className="gap-2 px-4 text-xs font-medium">
            {saving && <Loader2 size={13} className="animate-spin" />}导入
          </Button>
        </>
      }
    >
      <Textarea value={value} onChange={event => setValue(event.target.value)} spellCheck={false} className="h-80 resize-none font-mono text-[11px] leading-5" />
    </Modal>
  )
}

/* 统一弹层：Nova Dialog 已自带遮罩、焦点陷阱、Escape 与滚动锁定，
   这里不再手写 fixed inset-0 + role="dialog" + 背景点击关闭。 */
function Modal({ title, description, children, footer, onClose, icon: Icon = Server }: { title: string; description: string; children: React.ReactNode; footer: React.ReactNode; onClose: () => void; icon?: LucideIcon }) {
  return (
    <Dialog open onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent showCloseButton={false} className="max-h-[85vh] sm:max-w-2xl gap-0 overflow-hidden p-0">
        <DialogHeader className="flex flex-row items-start gap-3 px-5 py-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon size={16} /></span>
          <div className="min-w-0 flex-1">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="mt-1 text-muted-foreground">{description}</DialogDescription>
          </div>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭"><X className="size-3.5" /></Button>
          </DialogClose>
        </DialogHeader>
        <ScrollArea className="max-h-[70vh]" contentClassName="p-5">{children}</ScrollArea>
        {footer && <DialogFooter className="mx-0 mb-0 flex shrink-0 justify-end gap-2 px-5 py-4">{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}

function FormField({ label, children }: { label: string; children: React.ReactNode }) {
  return <Label className="flex-col items-stretch gap-1.5"><span className="text-[10px] font-medium text-muted-foreground">{label}</span>{children}</Label>
}

/* 内置 Skill 套件：随二进制打包（agent_extensions/builtin_skills），这里只负责触发安装。
   安装走的是与 GitHub 导入完全相同的那条落盘链路，因此装完就是普通 Skill，
   可以单独启停、改类型、改脚本权限、删除，不占用任何特殊身份。 */
export function BuiltinSkillsDialog({ onClose, onInstalled }: { onClose: () => void; onInstalled: (id?: string) => Promise<void> }) {
  const [items, setItems] = useState<BuiltinSkillDescriptor[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setItems(await agentExtensions.builtinCatalog())
      setError('')
    } catch (cause) {
      setError(getErrorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const installOne = async (id: string) => {
    setBusy(id)
    try {
      await agentExtensions.installBuiltinSkill(id)
      toast.success('已安装这个内置 Skill')
      await load()
      await onInstalled(id)
    } catch (cause) {
      toast.error(getErrorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  const installAll = async () => {
    setBusy('__all__')
    try {
      const installed = await agentExtensions.installBuiltinSkills()
      toast.success(`已安装 ${installed.length} 个内置 Skill`)
      await load()
      await onInstalled(installed[0]?.id)
    } catch (cause) {
      toast.error(getErrorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  const pending = items.filter(item => !item.installed).length

  return (
    <Modal
      icon={Sparkles}
      title="内置 Skill 套件"
      description="随应用打包的现成 Skill，装上即是普通 Skill——可单独启停、改类型或删除。已安装的会按内容更新覆盖。"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="default" onClick={onClose} className="px-4 text-xs">关闭</Button>
          <Button
            type="button"
            size="default"
            disabled={busy !== null || loading || pending === 0}
            onClick={() => void installAll()}
            className="gap-2 px-4 text-xs font-medium"
          >
            {busy === '__all__' && <Loader2 size={13} className="animate-spin" />}
            {busy === '__all__' ? '安装中…' : pending === 0 ? '全部已安装' : `安装全部（${pending}）`}
          </Button>
        </>
      }
    >
      {loading ? (
        <div className="flex items-center gap-2 py-10 text-[11px] text-muted-foreground">
          <Loader2 size={13} className="animate-spin" />正在读取内置套件…
        </div>
      ) : error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-[11px] leading-5 text-destructive">{error}</div>
      ) : (
        <div className="divide-y rounded-lg border">
          {items.map(item => (
            <div key={item.id} className="flex items-start gap-3 px-3.5 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/70">
                <Sparkles size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-xs font-medium">{item.name}</span>
                  {item.installed && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      <Check size={9} />已安装
                    </span>
                  )}
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{item.description}</p>
              </div>
              <Button
                type="button"
                variant={item.installed ? 'ghost' : 'outline'}
                size="sm"
                disabled={busy !== null}
                onClick={() => void installOne(item.id)}
                className="shrink-0 gap-1.5 text-[11px]"
              >
                {busy === item.id ? <Loader2 size={12} className="animate-spin" /> : null}
                {item.installed ? '重新安装' : '安装'}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}
