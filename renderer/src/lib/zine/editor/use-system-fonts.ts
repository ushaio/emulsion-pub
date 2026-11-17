import { useEffect, useState } from 'react'

import { GetZineSystemFonts } from '@/../bindings/mo-gallery-desktop/app'

/**
 * 本机可用字体列表。取不到就返回空数组——浏览器开发模式没有 Wails 桥，
 * 这时只保留内置字体族，不该让字体菜单整个失效。
 *
 * 悬浮操作条与属性面板都读这一份，避免两处各发一次桥调用。
 */
export function useZineSystemFonts() {
  const [fonts, setFonts] = useState<string[]>([])

  useEffect(() => {
    let active = true
    void Promise.resolve()
      .then(() => GetZineSystemFonts())
      .then((list) => {
        if (active && Array.isArray(list)) setFonts(list)
      })
      .catch(() => {
        // Browser development mode has no Wails bridge.
      })
    return () => { active = false }
  }, [])

  return fonts
}
