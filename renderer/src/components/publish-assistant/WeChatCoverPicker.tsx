'use client'

import { useEffect, useState } from 'react'
import { Check, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { DraftImageRef } from '@/lib/article-sync/publish-draft'
import { cn } from '@/lib/utils'

/**
 * 公众号封面选择。
 *
 * 为什么不是一个裸输入框（上一版就是）：公众号草稿的封面必须是一张**公众号能自己抓下来**
 * 的 http(s) 图片（Go 侧 `WeChatWebClient.UploadImageMaterial` 按 URL 下载后换素材 id），
 * 所以「正文里已经能公网访问的图」才是最自然的候选——用户要的是点一下，而不是先想清楚
 * 某张图的绝对地址再手打进去。
 *
 * 本地还没上传的图（`/__articles/...`）刻意不列成可选：它在公众号那边是 404，
 * 点了只会在发布时报错。候选为空时给一句说明，并保留粘贴地址这条兜底。
 */
export function WeChatCoverPicker({
  value,
  candidates,
  saving,
  onChange,
}: {
  value: string
  candidates: DraftImageRef[]
  saving?: boolean
  onChange: (url: string) => void
}) {
  const [draft, setDraft] = useState(value)

  // 外部（切换账号 / 重新加载）改了值就跟随，避免显示上一个账号的封面。
  useEffect(() => setDraft(value), [value])

  function commit(): void {
    const next = draft.trim()
    if (next === value) return
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="text-label text-muted-foreground">封面</span>
        {saving ? <span className="text-label-sm text-muted-foreground">保存中…</span> : null}
      </div>

      {candidates.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {candidates.map((candidate) => {
            const url = candidate.remoteUrl ?? ''
            const active = value === url
            return (
              <button
                key={candidate.displayUrl}
                type="button"
                title={url}
                aria-pressed={active}
                aria-label={active ? '取消这张封面' : '用这张图做封面'}
                onClick={() => onChange(active ? '' : url)}
                className={cn(
                  'relative size-14 overflow-hidden rounded-md border bg-muted transition-colors',
                  active
                    ? 'border-primary ring-2 ring-primary/40'
                    : 'border-border hover:border-muted-foreground/60',
                )}
              >
                <img
                  src={candidate.displayUrl}
                  alt=""
                  className="size-full object-cover"
                  loading="lazy"
                />
                {active ? (
                  <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                    <Check className="size-3" aria-hidden />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : (
        <p className="text-label-sm text-muted-foreground">
          正文里没有可公网抓取的图片（本地素材要先上传到站点或 MO 云），也可以直接粘贴图片地址。
        </p>
      )}

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            commit()
          }}
          placeholder="封面图地址（https://…）；留空则到后台手补"
          aria-label="公众号封面图地址"
          className="h-8 text-ui-sm"
        />
        {value ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0 gap-1 text-muted-foreground"
            onClick={() => {
              setDraft('')
              onChange('')
            }}
          >
            <X aria-hidden />
            清除
          </Button>
        ) : null}
      </div>
    </div>
  )
}
