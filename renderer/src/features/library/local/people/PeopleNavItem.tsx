/**
 * 侧栏「人物」入口。自带 Users 图标，避免给 LocalLibraryWorkbench 的 lucide 具名导入加行
 * （那个文件同时被别的改动碰着，插入行越少越好）。文案自己按语言解析。
 */
import { Users } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { LibraryNavItem } from '@/components/ui/library/LibraryNavItem'
import { peopleCopy } from './copy'

interface Props {
  active: boolean
  onClick: () => void
  count?: number
}

export function PeopleNavItem({ active, onClick, count }: Props) {
  const { lang } = useLanguage()
  const copy = peopleCopy[lang]
  return (
    <LibraryNavItem
      icon={Users}
      label={copy.navLabel}
      active={active}
      count={count}
      onClick={onClick}
    />
  )
}
