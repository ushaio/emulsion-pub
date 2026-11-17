import { useState } from 'react'
import { Copy, Globe, Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { LibraryFieldBlock, LibraryMonoValue } from '@/components/ui/library/index'
import { usePreferences } from '@/store/preferences'
import { getCloudImage, setCloudImageAccess, type CloudImageItem } from '@/lib/official/cloud'
import type { Photo } from '@/types/index'

interface Props {
  photo: Photo
  onChange: (image: CloudImageItem) => void
}

/**
 * MO云 专属区块：文件外部访问（图床）开关与公开链接复制。
 * 嵌在 PhotoInfoSidebar 的「文件信息」区块内（提供方插槽）——访问权限与
 * 精选/标签/发布正交，因此独立于通用整理区块；开启后展示官网公开链接
 * （云照片的内部资源地址是会话隔离的本地资产通道，不对外展示）。
 */
export function MoCloudAccessCard({ photo, onChange }: Props) {
  const zh = usePreferences(state => state.language === 'zh')
  const [busy, setBusy] = useState(false)
  const [copying, setCopying] = useState(false)
  const isPublic = photo.cloudExternalAccess === true

  const updateAccess = async () => {
    if (busy || !photo.cloudScope) return
    setBusy(true)
    try {
      onChange(await setCloudImageAccess(photo.id, !isPublic, photo.cloudScope))
      toast.success(zh ? (isPublic ? '已设为私有，公开链接已失效' : '已开启外部访问') : (isPublic ? 'Private access restored' : 'Public access enabled'))
    } catch (error) { toast.error(error instanceof Error ? error.message : '更新失败') }
    finally { setBusy(false) }
  }

  const copy = async (markdown: boolean) => {
    if (!photo.cloudScope || copying || busy) return
    setCopying(true)
    try {
      const current = await getCloudImage(photo.id, photo.cloudScope)
      onChange(current)
      if (!current.externalAccess || !current.publicUrl) {
        toast.error(zh ? '照片为私有，请先开启外部访问' : 'Enable public access before copying a link')
        return
      }
      // Angle-bracket destinations handle parentheses in URLs safely.
      const value = markdown ? '![](<'+current.publicUrl+'>)' : current.publicUrl
      await navigator.clipboard.writeText(value)
      toast.success(zh ? '已复制' : 'Copied')
    } catch (error) { toast.error(error instanceof Error ? error.message : '复制失败') }
    finally { setCopying(false) }
  }

  return (
    <div role="group" aria-label={zh ? '文件访问权限' : 'File access'}>
      {/* 与「存储路径 / 资源地址」同规格：10px 大写微标签 + 右侧操作，
          开关本身承担状态色（开启：主色），旁边的图标与文案给出明确状态。 */}
      <LibraryFieldBlock
        label={zh ? '外部访问' : 'Public access'}
        action={
          <span className="flex items-center gap-1.5">
            <Switch
              size="sm"
              checked={isPublic}
              disabled={busy || copying}
              onCheckedChange={() => void updateAccess()}
              aria-label={zh ? '外部访问' : 'Public access'}
            />
            <span className="flex items-center gap-1 text-[10px] font-medium">
              {busy ? (
                <Loader2 className="size-3 animate-spin" />
              ) : isPublic ? (
                <Globe className="size-3" />
              ) : (
                <Lock className="size-3" />
              )}
              <span style={{ color: isPublic ? 'var(--primary)' : 'var(--muted-foreground)' }}>
                {zh ? (isPublic ? '已开启' : '已关闭') : isPublic ? 'On' : 'Off'}
              </span>
            </span>
          </span>
        }
      >
        <p className="text-[10px] leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
          {zh
            ? isPublic
              ? '任何人都可通过公开链接访问，可用作图床。关闭后，公开链接立即失效。'
              : '仅文件所有者登录后可访问。开启外部访问后，任何人都可通过链接查看。'
            : isPublic
              ? 'Anyone can view this photo using its public link. Turning this off revokes the link.'
              : 'Only the signed-in owner can view this photo. Enable public access to share it.'}
        </p>
        {isPublic && photo.cloudPublicUrl && (
          <div className="mt-1.5 space-y-1.5">
            {/* 与「存储路径 / 资源地址」同一个等宽只读框，长链接自动折行。 */}
            <LibraryMonoValue value={photo.cloudPublicUrl} />
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="xs"
                disabled={busy || copying}
                onClick={() => void copy(false)}
                className="text-[10px]"
              >
                <Copy className="size-3" />
                {zh ? '复制链接' : 'Copy link'}
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={busy || copying}
                onClick={() => void copy(true)}
                className="text-[10px]"
              >
                Markdown
              </Button>
            </div>
          </div>
        )}
      </LibraryFieldBlock>
    </div>
  )
}
