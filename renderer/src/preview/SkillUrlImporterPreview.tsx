/**
 * 临时预览：「从 GitHub 导入 Skill」弹层。
 *
 * 只渲染真实组件（`SkillUrlImporter` 内部就是设置页那套 Modal），不接 Wails：
 * 点「导入」会调绑定并失败，错误会留在弹层里——那正好也是需要核对的失败态版式。
 *
 * URL 参数：
 *   ?theme=dark|light
 *
 * 核对完成后本文件与 skill-github-preview.html 一起删除。
 */
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'

import { ThemeAppearance } from '@/contexts/ThemeContext'
import { usePreferences } from '@/store/preferences'
import { SkillUrlImporter } from '@/components/settings/AgentExtensionsTab'
import { Button } from '@/components/ui/button'
import '../index.css'

usePreferences.persist.setOptions({ name: 'mo-gallery-skill-github-preview' })

const params = new URLSearchParams(window.location.search)
usePreferences.setState({ theme: params.get('theme') === 'dark' ? 'dark' : 'light' })

function Preview() {
  const [open, setOpen] = useState(true)

  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 p-6" style={{ backgroundColor: 'var(--background)' }}>
      <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
        预览：Skills 页的「从 GitHub 导入」弹层（真实组件，未接宿主）
      </p>
      <Button variant="outline" size="default" onClick={() => setOpen(true)}>
        打开弹层
      </Button>
      {open ? (
        <SkillUrlImporter
          onClose={() => setOpen(false)}
          onImported={async () => {
            setOpen(false)
          }}
        />
      ) : null}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeAppearance />
    <Preview />
  </React.StrictMode>,
)
