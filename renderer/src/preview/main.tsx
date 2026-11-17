/* 临时预览入口（仅用于人工核对素材信息栏布局；核对完成后随预览页一起删除）。 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import '../index.css'
import { WechatPanelPreview } from './WechatPanelPreview'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <WechatPanelPreview />
  </React.StrictMode>,
)
