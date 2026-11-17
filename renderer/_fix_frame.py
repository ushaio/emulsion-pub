import io

p = 'src/components/layout/DesktopWindowFrame.tsx'
s = io.open(p, encoding='utf-8').read()

def rep(old, new):
    global s
    assert old in s, old[:80]
    s = s.replace(old, new, 1)

rep("import { Globe, PanelLeftClose, PanelLeftOpen, Unplug, X } from 'lucide-react'",
    "import { Copy, Globe, Minus, PanelLeftClose, PanelLeftOpen, Square, Unplug, X } from 'lucide-react'")

rep("import { isMacOSRuntime } from '@/lib/wails-runtime'",
    "import { isMacOSRuntime } from '@/lib/wails-runtime'\nimport { Button } from '@/components/ui/button'\nimport { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'")

# 删掉四个手绘标题栏图标（改用 lucide）
old_icons = """function CaptionIconMinimize() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect x="1" y="4.5" width="8" height="1" fill="currentColor" />
    </svg>
  )
}

function CaptionIconMaximize() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
    </svg>
  )
}

function CaptionIconRestore() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <rect x="3" y="1.5" width="5.5" height="5.5" fill="none" stroke="currentColor" strokeWidth="1" />
      <rect x="1.5" y="3" width="5.5" height="5.5" fill="var(--card)" stroke="currentColor" strokeWidth="1" />
    </svg>
  )
}

function CaptionIconClose() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 2 L8 8 M8 2 L2 8" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

"""
rep(old_icons, "")

# 连接弹窗的 Escape 处理交给 Dialog
rep("""  useEffect(() => {
    if (!connectOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeConnectDialog()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [connectOpen])

""", "")

# 站点 logo
rep("""          <button
            type="button"
            onClick={handleLogoClick}
            title={logoLabel}
            className={`window-no-drag desktop-chrome-identity flex h-full w-full min-w-0 items-center text-left transition-[padding,gap,opacity] hover:opacity-75 ${sidebarCollapsed ? 'justify-center px-2' : 'gap-2.5 px-4 pr-9'}`}
            style={{ backgroundColor: 'transparent', color: 'var(--foreground)' }}
            onDoubleClick={(event) => event.stopPropagation()}
          >""",
"""          <Button
            type="button"
            variant="ghost"
            onClick={handleLogoClick}
            title={logoLabel}
            className={`window-no-drag desktop-chrome-identity flex h-full w-full min-w-0 items-center rounded-none text-left transition-[padding,gap,opacity] hover:bg-transparent hover:opacity-75 ${sidebarCollapsed ? 'justify-center px-2' : 'justify-start gap-2.5 px-4 pr-9'}`}
            style={{ backgroundColor: 'transparent', color: 'var(--foreground)' }}
            onDoubleClick={(event) => event.stopPropagation()}
          >""")
rep("""              </span>
            )}
          </button>""",
"""              </span>
            )}
          </Button>""")

# 站点菜单项
rep("""              <button
                type="button"
                role="menuitem"
                disabled={!jumpUrl}
                onClick={handleJumpSite}
                className="flex w-full items-center gap-2 px-3 py-2 text-xs transition-colors hover:opacity-80 disabled:cursor-default disabled:opacity-50"
                style={{ color: 'var(--popover-foreground)' }}
              >
                <Globe size={14} />
                <span className="flex-1 text-left">{t('admin.goto_site', language)}</span>
              </button>""",
"""              <Button
                type="button"
                variant="ghost"
                size="sm"
                role="menuitem"
                disabled={!jumpUrl}
                onClick={handleJumpSite}
                className="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-xs font-normal transition-colors hover:bg-transparent hover:opacity-80 disabled:cursor-default disabled:opacity-50"
                style={{ color: 'var(--popover-foreground)' }}
              >
                <Globe className="size-3.5" />
                <span className="flex-1 text-left">{t('admin.goto_site', language)}</span>
              </Button>""")

rep("""                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleDisconnectSite()}
                  className="flex w-full items-center gap-2 px-3 py-2 text-xs transition-colors hover:opacity-80"
                  style={{ color: 'var(--destructive)' }}
                >
                  <Unplug size={14} />
                  <span className="flex-1 text-left">{t('admin.disconnect_site', language)}</span>
                </button>""",
"""                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  onClick={() => void handleDisconnectSite()}
                  className="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-xs font-normal transition-colors hover:bg-transparent hover:opacity-80"
                  style={{ color: 'var(--destructive)' }}
                >
                  <Unplug className="size-3.5" />
                  <span className="flex-1 text-left">{t('admin.disconnect_site', language)}</span>
                </Button>""")

# 侧栏折叠把手
rep("""          <button
            type="button"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="window-no-drag absolute -right-3 top-1/2 z-20 flex size-6 -translate-y-1/2 items-center justify-center rounded-full border shadow-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--muted-foreground)',
            }}
            title={collapseLabel}
            aria-label={collapseLabel}
            aria-pressed={sidebarCollapsed}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />}
          </button>""",
"""          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="window-no-drag absolute -right-3 top-1/2 z-20 -translate-y-1/2 rounded-full border shadow-sm focus-visible:ring-2"
            style={{
              backgroundColor: 'var(--card)',
              borderColor: 'var(--border)',
              color: 'var(--muted-foreground)',
            }}
            title={collapseLabel}
            aria-label={collapseLabel}
            aria-pressed={sidebarCollapsed}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="size-[13px]" /> : <PanelLeftClose className="size-[13px]" />}
          </Button>""")

# 头像
rep("""              <button
                type="button"
                onClick={userMenu.toggle}
                className="window-no-drag flex items-center rounded-full transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring\"""",
"""              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={userMenu.toggle}
                className="window-no-drag rounded-full transition-transform hover:bg-transparent hover:scale-105 focus-visible:ring-1\"""")
rep("""                <UserAvatar size={24} />
              </button>""",
"""                <UserAvatar size={24} />
              </Button>""")

# 窗口按钮
rep("""            <button
              type="button"
              onClick={() => Window.Minimise()}
              className="desktop-caption-button flex h-full w-[46px] items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              title={minimizeLabel}
              aria-label={minimizeLabel}
            >
              <CaptionIconMinimize />
            </button>
            <button
              type="button"
              onClick={toggleMaximise}
              className="desktop-caption-button flex h-full w-[46px] items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              title={maximizeLabel}
              aria-label={maximizeLabel}
            >
              {isMaximised ? <CaptionIconRestore /> : <CaptionIconMaximize />}
            </button>
            <button
              type="button"
              onClick={() => (variant === 'main' ? requestAppClose() : Window.Close())}
              className="desktop-caption-button desktop-caption-close flex h-full w-[46px] items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              title={closeLabel}
              aria-label={closeLabel}
            >
              <CaptionIconClose />
            </button>""",
"""            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => Window.Minimise()}
              className="desktop-caption-button h-full w-[46px] rounded-none hover:bg-transparent"
              title={minimizeLabel}
              aria-label={minimizeLabel}
            >
              <Minus className="size-2.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={toggleMaximise}
              className="desktop-caption-button h-full w-[46px] rounded-none hover:bg-transparent"
              title={maximizeLabel}
              aria-label={maximizeLabel}
            >
              {isMaximised ? <Copy className="size-2.5" /> : <Square className="size-2.5" />}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => (variant === 'main' ? requestAppClose() : Window.Close())}
              className="desktop-caption-button desktop-caption-close h-full w-[46px] rounded-none hover:bg-transparent"
              title={closeLabel}
              aria-label={closeLabel}
            >
              <X className="size-2.5" />
            </Button>""")

# 连接站点弹窗 → Dialog
rep("""      {connectOpen && (
        <div
          className="window-no-drag fixed inset-0 z-50 flex items-center justify-center p-6"
          role="dialog"
          aria-modal="true"
          aria-label={t('admin.connect_site', language)}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            aria-label={t('common.cancel', language)}
            className="absolute inset-0 bg-black/40"
            onClick={() => closeConnectDialog()}
          />
          <div
            className="desktop-dialog-surface relative w-full max-w-sm overflow-hidden rounded-lg border shadow-xl"
            style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
          >
            
            <div
              className="flex items-center justify-between border-b px-5 py-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <h3 className="text-sm font-medium" style={{ color: 'var(--popover-foreground)' }}>
                {t('admin.connect_site', language)}
              </h3>
              <button
                type="button"
                onClick={() => closeConnectDialog()}
                className="flex size-6 items-center justify-center rounded-md transition-colors hover:bg-secondary"
                style={{ color: 'var(--muted-foreground)' }}
                aria-label={t('common.cancel', language)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="max-h-[70vh] overflow-y-auto p-5">
              <WebConnectPanel
                onConnected={() => {
                  closeConnectDialog()
                  toast.success(t('admin.connect_success', language))
                }}
              />
            </div>
          </div>
        </div>
      )}""",
"""      {/* 连接站点弹窗：遮罩点击、Escape、焦点陷阱都由 Dialog 负责 */}
      <Dialog open={connectOpen} onOpenChange={(next) => { if (!next) closeConnectDialog() }}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="desktop-dialog-surface max-w-sm gap-0 overflow-hidden p-0 sm:max-w-sm"
        >
          <div className="flex items-center justify-between border-b px-5 py-3" style={{ borderColor: 'var(--border)' }}>
            <DialogTitle className="text-sm font-medium" style={{ color: 'var(--popover-foreground)' }}>
              {t('admin.connect_site', language)}
            </DialogTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => closeConnectDialog()}
              className="text-muted-foreground"
              aria-label={t('common.cancel', language)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
          <div className="max-h-[70vh] overflow-y-auto p-5">
            <WebConnectPanel
              onConnected={() => {
                closeConnectDialog()
                toast.success(t('admin.connect_success', language))
              }}
            />
          </div>
        </DialogContent>
      </Dialog>""")

io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('ok', p)
