// 系统设置 · 实验性功能 · 编码后端（本地模型 / 模型站 API）
//
// 这一段的职责只有一件事：决定「向量从哪来」。两种后端后面接的是同一个
// EmbeddingInferenceEngine 接缝，所以批处理、向量表与检索一行都不用改；用户能感知到的
// 差别只有三处：要不要联网、能不能以图搜图、切换之后旧索引还算不算数。
//
// 切换后端等于换了一个向量空间（model_id / model_version 都变了，见
// local_library/embedding_index.go 的 embeddingModelVersionFrom）。旧向量还在库里，
// 只是不会再被检索选中，所以下面必须把「切完要重建索引」说在前面，而不是等用户发现
// 搜不出东西再解释。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { Cloud, HardDrive, Loader2, PlugZap, Save } from 'lucide-react'
import {
  embeddingBackendConfig,
  embeddingErrorMessage,
  localEmbeddingVariants,
  saveEmbeddingBackendConfig,
  testEmbeddingRemote,
  type EmbeddingBackendConfig,
  type EmbeddingLocalVariant,
  type EmbeddingLocalVariantMenu,
  type EmbeddingRemoteConfig,
  type EmbeddingRemoteProbe,
} from '@/features/library/local/embedding/api'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Badge, btnOutline, btnPrimary, Field, inputClass, inputStyle, Section, SettingRow } from './shared'

/** 体积按 1 位小数走 MB/GB，和「运行环境与模型」那张卡的口径一致。 */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit >= 2 ? 1 : 0)} ${units[unit]}`
}

/** 三种请求方言。地址与模型名不同，请求体结构也不同，选错就是 400。 */
const PROTOCOL_OPTIONS = [
  { value: 'openai', label: 'OpenAI 兼容', title: 'POST /embeddings，请求体 {model, input}；多数模型站与 Ollama、vLLM 走这套' },
  { value: 'cohere', label: 'Cohere', title: 'POST /embed，请求体 {model, texts, input_type}；支持图像输入' },
  { value: 'jina', label: 'Jina', title: 'POST /embeddings，请求体 {model, input, task}；支持图像输入' },
] as const

type Protocol = (typeof PROTOCOL_OPTIONS)[number]['value']

/** 各协议的默认基址，仅作 placeholder：填的是「到 /embeddings 之前」那一段。 */
const PROTOCOL_PLACEHOLDERS: Record<Protocol, { baseURL: string; model: string }> = {
  openai: { baseURL: 'https://api.openai.com/v1', model: 'text-embedding-3-small' },
  cohere: { baseURL: 'https://api.cohere.com/v2', model: 'embed-v4.0' },
  jina: { baseURL: 'https://api.jina.ai/v1', model: 'jina-embeddings-v3' },
}

/** 只有这两家接受图像输入；OpenAI 兼容协议没有图像嵌入，勾了也只会在建索引时被拒。 */
const IMAGE_CAPABLE_PROTOCOLS: Protocol[] = ['cohere', 'jina']

function asProtocol(value: string | undefined): Protocol {
  return PROTOCOL_OPTIONS.some((option) => option.value === value) ? (value as Protocol) : 'openai'
}

function normalizeRemote(remote: EmbeddingRemoteConfig | null | undefined): EmbeddingRemoteConfig {
  return {
    protocol: asProtocol(remote?.protocol),
    base_url: remote?.base_url ?? '',
    api_key: remote?.api_key ?? '',
    model: remote?.model ?? '',
    dim: remote?.dim ?? 0,
    images: remote?.images ?? false,
    document_prefix: remote?.document_prefix ?? '',
    query_prefix: remote?.query_prefix ?? '',
    concurrency: remote?.concurrency ?? 4,
  }
}

export function EmbeddingBackendSection() {
  const [config, setConfig] = useState<EmbeddingBackendConfig | null>(null)
  const [backend, setBackend] = useState<string>('local')
  const [remote, setRemote] = useState<EmbeddingRemoteConfig>(() => normalizeRemote(null))
  // 档位菜单由插件声明，可能为空（旧插件不认 getModelVariants），此时不给选择。
  const [variantMenu, setVariantMenu] = useState<EmbeddingLocalVariantMenu | null>(null)
  const [variant, setVariant] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [probe, setProbe] = useState<EmbeddingRemoteProbe | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const next = await embeddingBackendConfig()
        if (cancelled) return
        setConfig(next)
        setBackend(next.backend || 'local')
        setRemote(normalizeRemote(next.remote))
      } catch {
        // 配置读不到时保持默认（本地），下面的保存按钮仍会把显式选择写回去。
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 档位菜单单独读：它要插件进程起来才答得上来，慢且可能失败，不该拖住整张表单上屏。
  const [variantBusy, setVariantBusy] = useState(true)
  const [variantError, setVariantError] = useState('')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const menu = await localEmbeddingVariants()
        if (cancelled) return
        setVariantMenu(menu)
        setVariant((current) => current || menu.selected || menu.defaultId || '')
        setVariantError(menu.variants.length > 0 ? '' : menu.reason || '')
      } catch (error) {
        // 读不到时把原因说出来，而不是留一片空白——用户会以为「没有这个功能」。
        if (!cancelled) setVariantError(embeddingErrorMessage(error))
      } finally {
        if (!cancelled) setVariantBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const protocol = asProtocol(remote.protocol)
  const imagesSupported = IMAGE_CAPABLE_PROTOCOLS.includes(protocol)
  const placeholder = PROTOCOL_PLACEHOLDERS[protocol]

  const update = useCallback((patch: Partial<EmbeddingRemoteConfig>) => {
    setRemote((current) => ({ ...current, ...patch }))
    // 改了地址 / Key / 模型名之后，上一次「已连通」就不作数了。
    setProbe(null)
  }, [])

  const handleProtocol = useCallback((next: Protocol) => {
    update({ protocol: next, images: IMAGE_CAPABLE_PROTOCOLS.includes(next) ? remote.images : false })
  }, [remote.images, update])

  const dirty = useMemo(() => {
    if (!config) return true
    if (backend !== (config.backend || 'local')) return true
    // 存档里空档位 = 「用插件默认档」，与界面上的默认项等价，不能因此一直显示「有改动」。
    const savedVariant = config.variant || variantMenu?.defaultId || ''
    if (variant !== savedVariant) return true
    const saved = normalizeRemote(config.remote)
    return (Object.keys(saved) as (keyof EmbeddingRemoteConfig)[]).some((key) => saved[key] !== remote[key])
  }, [backend, config, remote, variant, variantMenu])

  const handleTest = async () => {
    setTesting(true)
    setProbe(null)
    try {
      const result = await testEmbeddingRemote({ ...remote, protocol })
      setProbe(result)
      // 端点自报的维度比用户手填的更可信，顺手回填（用户仍可改）。
      if (result.dim > 0) setRemote((current) => ({ ...current, dim: result.dim }))
      toast.success(`已连通：维度 ${result.dim}`)
    } catch (error) {
      toast.error(embeddingErrorMessage(error))
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const saved = await saveEmbeddingBackendConfig({
        backend,
        variant,
        remote: { ...remote, protocol },
        concurrency: config?.concurrency ?? 0,
      })
      setConfig(saved)
      setBackend(saved.backend)
      setVariant(saved.variant || variantMenu?.defaultId || '')
      setRemote(normalizeRemote(saved.remote))
      toast.success(backend === 'local' && saved.variant
        ? `编码后端已保存（${saved.variant}）`
        : '编码后端已保存')
    } catch (error) {
      toast.error(embeddingErrorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const remoteReady = backend !== 'remote' || Boolean(remote.base_url && remote.model)
  const variants = variantMenu?.variants ?? []
  const selectedVariant: EmbeddingLocalVariant | undefined = variants.find((item) => item.id === variant)

  return (
    <Section
      title="编码后端"
      description="向量既可以由本地模型算出来，也可以交给模型站 API。两种方式产出的向量互不通用，切换后需要重建索引。"
      action={
        <div className="flex items-center gap-2">
          <Badge tone={backend === 'remote' ? 'amber' : 'green'}>
            {backend === 'remote' ? <Cloud size={11} /> : <HardDrive size={11} />}
            {backend === 'remote' ? '模型站' : '本地'}
          </Badge>
          <Button variant="default" size="sm"
            type="button"
            className={btnPrimary}
            disabled={loading || saving || !dirty || !remoteReady}
            title={!remoteReady ? '请先填写接口地址与模型名' : dirty ? '保存并立即生效' : '没有改动'}
            onClick={() => void handleSave()}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            保存
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center gap-2 py-2 text-xs" style={{ color: 'var(--muted-foreground)' }}>
          <Loader2 size={13} className="animate-spin" />
          正在读取编码后端…
        </div>
      ) : (
        <div className="space-y-4">
          <SegmentedTabs
            semantic="radio"
            ariaLabel="编码后端"
            value={backend}
            onChange={setBackend}
            options={[
              { value: 'local', label: '本地模型', icon: HardDrive, title: '在本机用 embedding 插件跑 ONNX，无需联网、没有调用费用' },
              { value: 'remote', label: '模型站 API', icon: Cloud, title: '调用任何 OpenAI 兼容的 /embeddings 接口' },
            ]}
          />

          {backend === 'local' ? (
            <div className="space-y-4">
              {variantBusy ? (
                <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                  <Loader2 size={12} className="animate-spin" />
                  正在向插件询问可选档位…
                </div>
              ) : variants.length > 1 ? (
                <Field
                  label="模型档位"
                  description="同一个模型的三种权重精度。档位越高越准，越占硬盘与内存、建索引越慢；换档等于换了向量空间，切换后需要重建索引。"
                >
                  <SegmentedTabs
                    semantic="radio"
                    ariaLabel="模型档位"
                    value={variant}
                    onChange={setVariant}
                    fill={false}
                    options={variants.map((item) => ({
                      value: item.id,
                      label: item.label,
                      title: item.note,
                    }))}
                  />
                </Field>
              ) : (
                <div className="space-y-1 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  <p style={{ color: 'var(--foreground)' }}>模型档位</p>
                  <p>{variantError || variantMenu?.reason || '当前插件只提供一档权重，没有可切换的档位。'}</p>
                </div>
              )}

              {selectedVariant ? (
                <div className="space-y-1 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                  <p>{selectedVariant.note}</p>
                  <p className="tabular-nums">
                    {selectedVariant.recommended ? '推荐档位（默认）。' : ''}
                    约 {formatBytes(selectedVariant.totalBytes)} · {selectedVariant.fileCount} 个文件 · 激活精度 {selectedVariant.activations}
                  </p>
                </div>
              ) : null}

              <div className="space-y-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                <p>向量在本机计算：不需要联网，也不产生调用费用，但首次使用要下载模型文件，建索引的速度取决于本机算力。</p>
                <p>插件与模型文件的状态在上一段「运行环境与模型」里；这份模型与资源库无关，是配置目录下的全局缓存。换档后那段会重新下载对应文件，旧档文件不会自动删除。</p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <Field label="请求协议" description="选错协议的表现是 400：请求体结构对不上。多数模型站、Ollama、vLLM 都走 OpenAI 兼容。">
                <SegmentedTabs
                  semantic="radio"
                  ariaLabel="请求协议"
                  value={protocol}
                  onChange={handleProtocol}
                  options={PROTOCOL_OPTIONS.map((option) => ({ ...option }))}
                />
              </Field>

              <Field label="接口地址" description="填到 /embeddings 之前那一段即可；已经带上 /embeddings 或 /embed 也能识别。">
                <Input
                  value={remote.base_url ?? ''}
                  onChange={(event) => update({ base_url: event.target.value })}
                  placeholder={placeholder.baseURL}
                  className={`${inputClass} font-mono`}
                  style={inputStyle}
                  spellCheck={false}
                />
              </Field>

              <Field label="API Key" description="只保存在本机配置里，不会上传到任何地方。留空表示端点不需要鉴权（例如局域网内的 Ollama）。">
                <Input
                  type="password"
                  value={remote.api_key ?? ''}
                  onChange={(event) => update({ api_key: event.target.value })}
                  placeholder="sk-…"
                  autoComplete="new-password"
                  className={`${inputClass} font-mono`}
                  style={inputStyle}
                />
              </Field>

              <Field label="模型名" description="模型站文档里给出的 embedding 模型标识，会原样放进请求体。">
                <Input
                  value={remote.model ?? ''}
                  onChange={(event) => update({ model: event.target.value })}
                  placeholder={placeholder.model}
                  className={`${inputClass} font-mono`}
                  style={inputStyle}
                  spellCheck={false}
                />
              </Field>

              <Field
                label="向量维度"
                description="填 0 表示让宿主连上之后自己探一次并记住。这个数字会写进向量空间标识，填错等于凭空换了一个空间。"
              >
                <Input
                  type="number"
                  min={0}
                  value={remote.dim ?? 0}
                  onChange={(event) => update({ dim: Math.max(0, Number(event.target.value) || 0) })}
                  className={`${inputClass} w-32 text-right tabular-nums`}
                  style={inputStyle}
                />
              </Field>

              <Field
                label="图像输入"
                description={imagesSupported
                  ? '端点若能对图片编码，就能用「以图搜图」；关掉之后只建文本向量，索引会快很多。'
                  : 'OpenAI 兼容协议没有图像嵌入接口，这一项在本地协议下不可用；需要以图搜图请改用 Cohere 或 Jina。'}
              >
                <SegmentedTabs
                  semantic="radio"
                  ariaLabel="图像输入"
                  value={imagesSupported && remote.images ? 'on' : 'off'}
                  onChange={(next) => update({ images: next === 'on' })}
                  fill={false}
                  options={[
                    { value: 'off', label: '仅文本' },
                    { value: 'on', label: '允许图片', disabled: !imagesSupported },
                  ]}
                />
              </Field>

              <Field
                label="指令前缀"
                description="部分模型（BGE、gte、m3e 等）要求把用途写进输入文本。留空则不加；OpenAI 与 Cohere 官方模型都应留空。"
              >
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={remote.document_prefix ?? ''}
                    onChange={(event) => update({ document_prefix: event.target.value })}
                    placeholder="建索引时加在正文前"
                    className={inputClass}
                    style={inputStyle}
                  />
                  <Input
                    value={remote.query_prefix ?? ''}
                    onChange={(event) => update({ query_prefix: event.target.value })}
                    placeholder="搜索时加在查询前"
                    className={inputClass}
                    style={inputStyle}
                  />
                </div>
              </Field>

              <Field
                label="并发"
                description="同时发出的请求数。模型站通常按并发限流，调太高会收到 429；宿主已经带退避重试，但仍会拖慢整轮索引。"
              >
                <Input
                  type="number"
                  min={1}
                  max={8}
                  value={remote.concurrency ?? 4}
                  onChange={(event) => update({ concurrency: Math.min(8, Math.max(1, Number(event.target.value) || 1)) })}
                  className={`${inputClass} w-24 text-right tabular-nums`}
                  style={inputStyle}
                />
              </Field>

              <SettingRow
                title="测试连接"
                description={probe
                  ? `已连通：${probe.model || remote.model} · 维度 ${probe.dim} · ${probe.endpoint}`
                  : '用上面的值发一次真实请求，确认地址、Key 与模型名对得上，并取回原生维度。保存前就能试。'}
                action={
                  <Button variant="outline" size="sm"
                    type="button"
                    className={btnOutline}
                    disabled={testing || !remote.base_url || !remote.model}
                    onClick={() => void handleTest()}
                  >
                    {testing ? <Loader2 size={13} className="animate-spin" /> : <PlugZap size={13} />}
                    测试连接
                  </Button>
                }
              />

              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
                改用模型站之后，建索引会把资源的标题、文件名与备注发送到上面的接口——这三样正是本地模型用的全部输入。
                图片只在开启「允许图片」时才会发送。保存后请到资源库底部状态栏重新构建索引，旧向量不会被删除，但不会再被检索选中。
              </p>
            </div>
          )}
        </div>
      )}
    </Section>
  )
}
