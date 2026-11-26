import { ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { AgentExtensionSnapshot, BuiltinSkillDescriptor } from '@/lib/agent/extensions'
import type { AgentTemplate } from './expert-templates'

export function ExpertDetails({ template, isZh, catalog, snapshot }: {
  template: AgentTemplate
  isZh: boolean
  catalog: BuiltinSkillDescriptor[]
  snapshot: AgentExtensionSnapshot | null
}) {
  const sections = [
    { label: isZh ? '需要提供' : 'Inputs', items: isZh ? template.inputsZh : template.inputsEn },
    { label: isZh ? '你会得到' : 'Deliverables', items: isZh ? template.deliverablesZh : template.deliverablesEn },
    { label: isZh ? '工作方法' : 'Method', items: isZh ? template.workflowZh : template.workflowEn },
    { label: isZh ? '能力边界' : 'Scope', items: isZh ? template.boundariesZh : template.boundariesEn },
  ]
  const manifests = template.skillIds.map(id => catalog.find(skill => skill.id === id)?.manifest)
  const requirementsKnown = manifests.every(manifest => manifest !== undefined)
  const requiredTools = [...new Set(manifests.flatMap(manifest => manifest?.requiredTools ?? []))]
  const availableTools = new Set(snapshot?.builtinMcpServers
    .filter(server => server.available)
    .flatMap(server => server.tools.map(tool => tool.name)))

  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group w-full justify-between px-0 text-muted-foreground">
          {isZh ? '能力详情与示例' : 'Capabilities and example'}
          <ChevronDown className="group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 pt-2 text-xs leading-relaxed">
        {sections.map(section => (
          <section key={section.label} className="space-y-1.5">
            <h4 className="font-medium">{section.label}</h4>
            <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
              {section.items.map(item => <li key={item}>{item}</li>)}
            </ul>
          </section>
        ))}
        <section className="space-y-1.5">
          <h4 className="font-medium">{isZh ? '可以这样开始' : 'Try this request'}</h4>
          <p className="rounded-md bg-muted p-3 text-muted-foreground">{isZh ? template.exampleZh : template.exampleEn}</p>
        </section>
        <section className="space-y-1.5">
          <h4 className="font-medium">{isZh ? '工具依赖' : 'Required tools'}</h4>
          {!requirementsKnown ? <p className="text-muted-foreground">{isZh ? '依赖清单未就绪' : 'Dependency manifest unavailable'}</p>
            : requiredTools.length === 0 ? <p className="text-muted-foreground">{isZh ? '未声明必需的客户端工具；输入要求与能力边界仍适用。' : 'No mandatory client tools declared; input requirements and scope still apply.'}</p>
              : <ul className="space-y-1">
                {requiredTools.map(name => (
                  <li key={name} className="flex flex-wrap items-center justify-between gap-2">
                    <code className="break-all text-muted-foreground">{name}</code>
                    <Badge variant="outline">
                      {availableTools.has(name) ? (isZh ? '已接入' : 'Connected') : (isZh ? '未就绪' : 'Unavailable')}
                    </Badge>
                  </li>
                ))}
              </ul>}
          <p className="text-muted-foreground">{isZh ? '工具接入不代表任务已完成。发送时检查所需能力，具体操作还需有效素材和目标。' : 'Connected tools do not prove completion. Execution checks capabilities and requires valid inputs and targets.'}</p>
        </section>
      </CollapsibleContent>
    </Collapsible>
  )
}
