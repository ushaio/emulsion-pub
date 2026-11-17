import io

def load(p):
    return io.open(p, encoding='utf-8').read()

def save(p, s):
    io.open(p, 'w', encoding='utf-8', newline='').write(s)
    print('ok', p)

def rep(p, pairs, s):
    for old, new in pairs:
        assert old in s, (p, old[:90])
        s = s.replace(old, new, 1)
    return s

# ---------------------------------------------------------------- Sidebar.tsx
p = 'src/components/layout/Sidebar.tsx'
s = load(p)
s = rep(p, [
("import { createPortal } from 'react-dom'\n", ""),
("import { OpenMenuWindow } from '../../../bindings/mo-gallery-desktop/app'",
 "import { OpenMenuWindow } from '../../../bindings/mo-gallery-desktop/app'\nimport { Button } from '@/components/ui/button'\nimport {\n  AlertDialog,\n  AlertDialogCancel,\n  AlertDialogContent,\n  AlertDialogDescription,\n  AlertDialogFooter,\n  AlertDialogHeader,\n  AlertDialogTitle,\n} from '@/components/ui/alert-dialog'"),
], s)

# 收起态头像
s = rep(p, [("""            <button
              type="button"
              onClick={toggleUserMenu}
              className="transition-all hover:scale-105 hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring\"""",
"""            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={toggleUserMenu}
              className="transition-all hover:bg-transparent hover:opacity-90 hover:scale-105 focus-visible:ring-1\"""")], s)
s = rep(p, [("""              <UserAvatar size={32} />
            </button>""",
"""              <UserAvatar size={32} />
            </Button>""")], s)

# 设置 / 退出图标钮（收起态 size 14，展开态 size 15）
for icon_size, ind in (('14', 14), ('15', 14)):
    s = rep(p, [("""              <button
                type="button"
                onClick={openSettings}
                title={t('admin.config', language)}
                aria-label={t('admin.config', language)}
                aria-current={settingsActive ? 'page' : undefined}
                className="flex size-6 items-center justify-center rounded-md transition-colors hover:bg-secondary"
                style={{
                  color: settingsActive ? 'var(--foreground)' : 'var(--muted-foreground)',
                  backgroundColor: settingsActive ? 'var(--accent)' : 'transparent',
                }}
              >
                <Settings size={%s} />
              </button>""" % icon_size,
"""              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={openSettings}
                title={t('admin.config', language)}
                aria-label={t('admin.config', language)}
                aria-current={settingsActive ? 'page' : undefined}
                style={{
                  color: settingsActive ? 'var(--foreground)' : 'var(--muted-foreground)',
                  backgroundColor: settingsActive ? 'var(--accent)' : 'transparent',
                }}
              >
                <Settings className="size-[%spx]" />
              </Button>""" % icon_size)], s)
    s = rep(p, [("""              <button
                type="button"
                onClick={() => setShowLogoutConfirm(true)}
                className="flex size-6 items-center justify-center rounded-md transition-colors hover:bg-secondary"
                style={{ color: 'var(--muted-foreground)' }}
                title={t('admin.official_logout', language)}
                aria-label={t('admin.official_logout', language)}
              >
                <LogOut size={%s} />
              </button>""" % icon_size,
"""              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setShowLogoutConfirm(true)}
                style={{ color: 'var(--muted-foreground)' }}
                title={t('admin.official_logout', language)}
                aria-label={t('admin.official_logout', language)}
              >
                <LogOut className="size-[%spx]" />
              </Button>""" % icon_size)], s)

# 展开态账号行
s = rep(p, [("""            <button
              type="button"
              onClick={toggleUserMenu}
              className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring\"""",
"""            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={toggleUserMenu}
              className="group h-auto min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-secondary/70 focus-visible:ring-1\"""")], s)
s = rep(p, [("""              <ChevronUp
                size={12}
                className="shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:text-foreground\"""",
"""              <ChevronUp
                className="size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 group-hover:text-foreground\"""")], s)
s = rep(p, [("""              />
            </button>""",
"""              />
            </Button>""")], s)

# 退出确认 → AlertDialog（原注释保留意图：弹窗自带 portal，不再需要手工挂 body）
old_dialog = """      {/* 退出确认必须挂到 document.body：侧栏是 position:relative + z-index:0 的层叠上下文，
          fixed 遮罩会被夹进去；而主内容里的粘性计数栏（LibraryCountBar 的 z-10）参与的是一层
          更外的层叠——它到 .desktop-content 之间的祖先都是 position:relative + z-index:auto、
          不建上下文，z-10 直接在 .desktop-window-body 这个 z-0 上下文里比大小，于是压过侧栏的
          0，表现就是整窗变暗、只有计数栏不变。挂到 body 后遮罩进入根层叠上下文，z-50 才真正
          覆盖整个窗口。 */}
      {showLogoutConfirm && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
          <button
            type="button"
            aria-label={t('common.cancel', language)}
            className="absolute inset-0 bg-black/40"
            onClick={() => setShowLogoutConfirm(false)}
          />
          <div
            className="desktop-dialog-surface relative w-full max-w-sm rounded-lg border p-5 shadow-xl"
            style={{ backgroundColor: 'var(--popover)', borderColor: 'var(--border)' }}
          >
            
            <h3 className="text-sm font-medium" style={{ color: 'var(--popover-foreground)' }}>
              {t('admin.logout_confirm_title', language)}
            </h3>
            <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.official_logout_confirm', language)}
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowLogoutConfirm(false)}
                className="rounded-md border px-3 py-1.5 text-xs transition-colors hover:opacity-80"
                style={{ borderColor: 'var(--border)', color: 'var(--popover-foreground)' }}
              >
                {t('common.cancel', language)}
              </button>
              <button
                type="button"
                onClick={handleLogoutConfirm}
                className="rounded-md px-3 py-1.5 text-xs transition-colors hover:opacity-90"
                style={{ backgroundColor: 'var(--destructive)', color: 'var(--destructive-foreground)' }}
              >
                {t('admin.official_logout', language)}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}"""
new_dialog = """      {/* 退出确认：AlertDialog 自带 portal 到 body（遮罩因此落在根层叠上下文，不会被侧栏
          position:relative + z-index:0 的上下文夹住），Escape / 焦点陷阱也由它接管。 */}
      <AlertDialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
        <AlertDialogContent className="desktop-dialog-surface max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-sm font-medium" style={{ color: 'var(--popover-foreground)' }}>
              {t('admin.logout_confirm_title', language)}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed" style={{ color: 'var(--muted-foreground)' }}>
              {t('admin.official_logout_confirm', language)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm" className="text-xs">{t('common.cancel', language)}</AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              onClick={handleLogoutConfirm}
              className="text-xs"
              style={{ backgroundColor: 'var(--destructive)', color: 'var(--destructive-foreground)' }}
            >
              {t('admin.official_logout', language)}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>"""
s = rep(p, [(old_dialog, new_dialog)], s)
save(p, s)

# ------------------------------------------------------------ AppCloseGuard.tsx
p = 'src/components/layout/AppCloseGuard.tsx'
s = load(p)
s = rep(p, [("import { Loader2, Power, TriangleAlert } from 'lucide-react'",
"import { Loader2, Power, TriangleAlert } from 'lucide-react'\nimport { Button } from '@/components/ui/button'\nimport {\n  AlertDialog,\n  AlertDialogCancel,\n  AlertDialogContent,\n  AlertDialogDescription,\n  AlertDialogFooter,\n  AlertDialogHeader,\n  AlertDialogTitle,\n} from '@/components/ui/alert-dialog'")], s)
s = rep(p, [("""      {pending ? (
        <div className="fixed inset-0 z-[140] flex items-center justify-center p-5">
          <div className="absolute inset-0 bg-black/60" />
          <div role="dialog" aria-modal="true" className=" relative w-full max-w-sm rounded-xl border bg-background p-5 shadow-2xl">
            
            <div className="flex items-start gap-3">""",
"""      {/* 退出确认：遮罩、Escape、焦点陷阱交给 AlertDialog（层级仍压在其它浮层之上） */}
      <AlertDialog open={pending !== null} onOpenChange={(next) => { if (!next) closeDialog() }}>
        <AlertDialogContent className="z-[140] max-w-sm">
            <div className="flex items-start gap-3">""")], s)
s = rep(p, [("""                <h2 className="text-sm font-semibold">
                  {t(failed ? 'admin.app_close_failed_title' : 'admin.app_close_title', language)}
                </h2>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">{t('admin.app_close_body_idle', language)}</p>""",
"""                <AlertDialogHeader>
                  <AlertDialogTitle className="text-sm font-semibold">
                    {t(failed ? 'admin.app_close_failed_title' : 'admin.app_close_title', language)}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="mt-2 text-xs leading-5 text-muted-foreground">{t('admin.app_close_body_idle', language)}</AlertDialogDescription>
                </AlertDialogHeader>""")], s)
s = rep(p, [("""            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={closeDialog} className="rounded-md border px-3 py-2 text-xs hover:bg-secondary">
                {t('common.cancel', language)}
              </button>
              <button
                type="button"
                onClick={minimiseToTray}
                className={`rounded-md px-3 py-2 text-xs ${
                  risky ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'border hover:bg-secondary'
                }`}
              >
                {t('admin.app_close_to_tray', language)}
              </button>
              <button
                type="button"
                onClick={confirmAppClose}
                className={`rounded-md px-3 py-2 text-xs ${
                  risky ? 'border hover:bg-secondary' : 'bg-primary text-primary-foreground hover:bg-primary/90'
                }`}
              >
                {t('admin.app_close_quit', language)}
              </button>
            </div>
          </div>
        </div>
      ) : null}""",
"""            <AlertDialogFooter>
              <AlertDialogCancel size="sm" className="text-xs">
                {t('common.cancel', language)}
              </AlertDialogCancel>
              <Button
                type="button"
                size="sm"
                variant={risky ? 'default' : 'outline'}
                onClick={minimiseToTray}
                className="text-xs"
              >
                {t('admin.app_close_to_tray', language)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={risky ? 'outline' : 'default'}
                onClick={confirmAppClose}
                className="text-xs"
              >
                {t('admin.app_close_quit', language)}
              </Button>
            </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>""")], s)
save(p, s)
