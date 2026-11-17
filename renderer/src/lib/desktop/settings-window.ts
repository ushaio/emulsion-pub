import { toast } from 'sonner'

import { OpenSourceFormWindow } from '@/../bindings/mo-gallery-desktop/app'

/**
 * 打开存储源表单窗口（DesktopStorageSourceForm）。sourceId 为空表示「新增」。
 * 每个插件一个表单窗口（Go 侧单实例），窗口已开时切换到新表单参数；
 * 保存 / 取消后窗口自行关闭，主窗口经 data-revision 广播刷新列表。
 */
export function openSourceFormWindow(pluginId: string, sourceId?: string) {
  void OpenSourceFormWindow(pluginId, sourceId ?? '').catch((error) => {
    console.error('打开存储源表单窗口失败:', error)
    // Go 侧改动后应用未重启（旧二进制里没有这个绑定方法）时就是这种静默失败，
    // 必须给用户可见的反馈，否则表现为「点了没反应」。
    toast.error('打开存储源表单窗口失败，请重启应用后重试')
  })
}
