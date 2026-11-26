## [Unreleased]

147. **资源库筛选面板收紧布局**：云端与本地复用最多 620px 的紧凑标签行，常用条件直接展示，拍摄/日期/状态按需展开，已选条件集中显示且可逐组清除；底部操作常驻，云端标签支持搜索，保留原有筛选组合规则与浏览区边界。

146. **模型菜单展开时定位当前选择**：自动展开当前模型所在供应商并滚动到带勾选的模型项，长列表和异步模型清单同样生效，定位只滚动浮层。

145. **调整回答设置位置并统一会话菜单**：模型选择与思考强度（生图时为参数）作为一组靠右显示，长模型名收缩省略，窄栏整组换行；会话操作统一到右侧省略号，合并生成标题、重命名和两步删除，移除整页、浮窗与设计助手重复的右键菜单及状态。

144. **优化 AI 对话页的输入与会话导航**：新对话将欢迎标题、输入框与紧凑示例组合呈现，开始对话后输入框固定底部；模式与附件、发送操作和回答设置分组，模型名称获得更多空间，移除侧栏重复模型状态。会话列表增加搜索、今天/昨天/更早分组，标题悬停显示完整时间，改名与两步删除收进更多菜单；统一主区域字体与灰阶，暂存区保持原有样式与行为。

143. **暂存区不再随对话区操作整栏刷新**：移除对话区通用忙碌状态触发的重载，只在发送结束或实际加入素材后更新；翻译回调引用变化不再触发查询，同一筛选条件下后台更新保留已有卡片与图片，过期筛选请求不覆盖当前结果。

142. **缩小会话画布手形指针**：张开与闭合手形从 32px 调整为 24px，保持双色轮廓，并同步缩小点击热点。

141. **会话画布使用高对比手形指针**：复用 Lucide 手形制作白色填充、深色描边的双色指针，深浅背景均清晰可见；画布平移与节点拖动时切换闭合手形，松开恢复，保持同一尺寸和热点；内容弹层与工具栏保留各自的操作指针。

140. **修复点击会话分支节点时内容抖动**：节点边框固定为 1px，选中改用不占布局空间的 2px 内部描边，保留实线/虚线区别；切换选中状态不再挤压文字和图标，仍不显示外圈阴影。

139. **会话分支节点去掉浅灰色外圈**：移除节点选中时的扩散阴影，保留 2px 选中边框；键盘焦点描边放在节点内部，不再向外扩张。

138. **输入框聚焦时仅保留边框反馈**：统一移除普通输入、多行文本、组合输入、下拉选择及搜索/数值编辑控件的浅灰色焦点外圈，清理设置页、影集和 AI 消息编辑中的单独样式；设置页边框不再被内联颜色锁定，键盘焦点与错误状态继续可见。

137. **客户端弹窗统一采用账号页确认框样式**：Dialog、AlertDialog 与抽屉共用圆角、轻边框、阴影、标题、说明、圆形图标和无底色按钮区；83 处弹窗调用归入公共样式，清理各页重复的外观覆盖，保留内容宽度、媒体工作区、滚动及嵌套层级。确认框补齐删除、重置、恢复、发布、退出等语义图标；点击遮罩按取消路径关闭，保留业务忙碌门禁，拖选文字释放在遮罩上不误关闭。SimpleDeleteDialog 直接复用公共样式，后续通过 Header 的 icon/tone 参数选用图标。

137. **社媒网页收藏与恢复**：已打开网页栏增加收藏夹与恢复图标，页签关闭按钮左侧增加收藏星标；收藏按账号保存当前网页地址，可打开和移除。恢复支持最近关闭的页签组，以及上次退出应用时的全部网页，继续使用原账号分区；记录保存到应用数据目录。

136. **社媒账号网页切换应用菜单后不再重新加载**：保留菜单缓存中的网页实例，隐藏时只解除事件监听，返回后恢复监听与工具条登记；根页和子页签保留导航、滚动与未提交表单，关闭页签时由容器卸载释放网页。

135. **暂存区文本默认按序号命名**：新加入的文本使用「文本1、文本2、文本3……」，后端按当前暂存区已有编号继续生成并持久化；移除首行测量逻辑，正文完整保存，手动改名和自然换行继续保留。

1. **修复专家广场更新确认框被遮挡**：广场弹窗通过现有 `layerZ={200}` 传递嵌套层级，更新确认框及遮罩自动高于广场；不再只给外层设置 CSS z-index。

134. **暂存区图片卡片改为拟物相纸**：保留双列缩略图，增加相纸边框、纸边厚度、柔和阴影、标题与置顶贴纸；复制和下载常驻，置顶/移除收进已有 DropdownMenu，避免小卡片工具栏换行。刚选中的照片沿用同一外观，支持主题色、键盘焦点及减少动态效果。

133. **暂存区标题支持双击原位编辑**：复用现有 Textarea，阅读和编辑使用同一字体、行高与纸面样式；Enter 或失焦保存、Esc 取消，中文输入法确认不误提交。标题通过本地 IPC 持久化，保存失败保留草稿供重试，拒绝空标题和超过 120 字符的标题。

1. **专家能力与 Skill 执行契约**：专家保存配套 Skill 关联，发送任务前检查并加载必需指令；官方技能声明真实工具依赖，缺少技能或工具时明确停止。专家广场提供输入、交付物、工作方法与边界说明，以及显式更新专家与技能的入口；重写九位专家的领域内容，审片区分证据与推断，影集编辑按当前跨页能力执行并读回检查，不增加启动迁移。

132. **AI 暂存区文字卡片改为拟物便笺**：增加细纸纹、折角、叠纸边缘、置顶贴纸与有按压反馈的操作按钮；颜色跟随浅色和深色主题，保留六行摘录、复制、置顶和移除，长标题与连续文本可正常换行，补齐键盘焦点与减少动态效果支持。

131. **进入裁剪视图不再闪屏**（`lib/ui/decoded-images.ts` 新增、`components/admin/PhotoPreviewFrame.tsx`、`workbench/LocalImageCropView.tsx`、`workbench/LocalLibraryWorkbench.tsx`）：退出裁剪不闪、进入却闪，原因是两件事叠加。一是编辑器必须**新建**一个 `<img>`/`Image` 才拿到画面，即使命中内存缓存，`onload` 仍是异步的，中间存在 1~2 帧空白；二是两侧取景框不一致——预览是 `p-5`（图片 contain 到 `舞台 - 40`），编辑器是 `STAGE_PADDING = 56` 配 `p-6`，接替瞬间图片会缩十几像素、重新居中，看起来就是跳一下。现在：①预览的 `<img>` 加载完成时把元素登记进 `decoded-images` 的短期缓存（只留最近 4 张，避免解码位图常驻）；②编辑器挂载时同步取回同一张已解码元素直接 `drawImage`，不再新建 `Image`；③舞台测量与 canvas 首帧绘制都改到 `useLayoutEffect`（绘制之前跑，`useEffect` 是画完才跑，会先空一帧）；④`STAGE_PADDING` 56 → 40、编辑器舞台 `p-6` → `p-5`，占位图也按同一取景框居中，三处几何一致。占位图退化为缓存未命中时的兜底。验证：`renderer` 下 `npx tsc --noEmit` 通过。

130. **退出裁剪编辑返回浏览视图时不再闪半张空白**（`components/admin/PhotoPreviewFrame.tsx`）：编辑器视图（`overlay`）原来通过 `overlay ?? <header+正文>` 整个替换掉预览，等于把已经解码的 `<img>`、合成层和栅格全部卸载；退出时 `<img>` 重新挂载，大图要从头解码、分块绘制，观感就是「先白掉一半，再慢慢补全」。现在预览始终挂载，`overlay` 存在时只把它改成 `invisible absolute inset-0`（仍在布局里、不参与绘制、不可聚焦、不进 Tab 序），返回浏览视图只是一次同帧显隐切换，位图和解码结果都还在。外壳根节点本身已经是 `absolute`/`fixed`（`bounded` 与否都是定位元素），绝对定位的子层直接以它为包含块，**不能**再补 `relative`——Tailwind 的 position 工具类按生成顺序落，`relative` 排在 `absolute` 之后会把 `absolute inset-0` 盖掉，预览退回正常文档流、挤到工具栏下面（这一版先踩了这个坑又修掉了）。改动只对**不透明**的 overlay 成立——目前唯一的调用方是裁剪视图（根节点 `bg-background`），以后加半透明覆盖层要改成真正遮住而不是 `invisible`。验证：`renderer` 下 `npx tsc --noEmit` 通过。

129. **本地资源库大图预览顶栏显示完整文件路径，点击即复制**（`components/admin/PhotoPreviewFrame.tsx`、`workbench/LocalLibraryPreview.tsx`、`workbench/LocalAssetDetails.tsx`、`workbench/workbench-shared.ts`、`LocalLibraryWorkbench.tsx`）：顶栏次行原来是父文件夹的相对路径，长路径还要自己去详情面板找；现在显示「资源库根目录 + 相对路径」的完整磁盘路径，点击复制到剪贴板并 toast「已复制」，失败给「复制路径失败」。外观保持不变——仍是那行 `text-[10px]` muted 文本，只多一个指针光标与 `title` 悬停看全路径，可点区域同时支持 Enter/空格（`role="button"`）。路径拼接抽成 `workbench-shared.assetDiskPath`（处理分隔符跟随根目录、`relativePath` 缺扩展名时按 `fileName` 补回），详情面板的「复制路径」改为复用同一份，避免两处各写一遍。工作台把 `snapshot.rootPath` 传给预览。验证：`renderer` 下 `npx tsc --noEmit` 通过。

128. **导入相关文案「照片」改为「文件」**（`renderer/src/features/library/local/copy.ts`）：导入按钮现在接受任意普通文件、也支持 Ctrl+V 粘贴，成功提示却还是「照片已导入资源库」，读起来像只导进了图片。改为「文件已导入资源库」/「正在导入文件…」（英文 `Files imported into the library` / `Importing files...`），引导第 2 步同步改成「导入文件」，并把「Ctrl+V 粘贴」补进该步说明。验证：`renderer` 下 `npx tsc --noEmit` 通过。

127. **本地资源库支持 Ctrl+V / ⌘V 粘贴导入**（`renderer/src/features/library/local/workbench/LocalLibraryWorkbench.tsx`、`renderer/src/lib/desktop/clipboard-files.ts`、`electron/preload.cjs`、`renderer/src/lib/desktop/electron-transport.ts`）：在资源库工作台里按 Ctrl+V，把系统剪贴板里复制的文件导入当前文件夹，走与「导入」按钮、外部投放同一条 `importPaths` 链路（含「每次询问」弹窗、结果提示、忙碌去重与库暂停/待修复门禁）。路径只能由主进程的 `webUtils.getPathForFile` 拿到（Electron 32 起 `File.path` 已移除），preload 因此新增 `__EMULSION__.getPathForFile`，`clipboard-files.ts` 负责把 `clipboardData.files` 换成磁盘路径；只有图片数据没有路径时（截图、网页里复制的图）复用上传服务的 `PrepareClipboardUpload` 落成临时文件再导入，格式白名单与 100 MB 上限沿用它的实现。粘贴不抢输入框、可编辑区与弹层（`input/textarea/[contenteditable]/[data-slot=dialog-content|alert-dialog-content]`）里的 Ctrl+V，非活动工作台与库暂停态直接忽略。验证：`renderer` 下 `npx tsc --noEmit` 通过。

126. **「导入文件」不再限制文件类型**（`backend-src/app_local_library.go` 的 `SelectLocalLibraryImportFiles`）：原生选择器此前带着「照片资源」「视频/音频」两个过滤器并把照片设为默认，非媒体文件（`.md`、`.json`、`.xlsx`、`.pdf`…）在弹窗里根本看不见，必须手动切到第三个「所有文件」才选得到——看起来就像资源库不接受这些类型。现在去掉全部 `Filters`，选择器默认就显示任意普通文件：Electron 侧 `mapFilters(undefined)` 返回 `undefined`（`electron/main.cjs`），Wails 侧无过滤器即「所有文件」。准入判断仍只在 `ImportFiles` 里（`isIndexableFile` 继续拒绝隐藏文件与 `thumbs.db`/`desktop.ini`/`.ds_store` 这类系统垃圾，逐条回错误而不是静默过滤），非媒体文件照旧以 `file` 类别入库，可被 `file-preview@1` 插件预览。验证：`go build ./...`、`go vet ./...`。

125. **插件导入入口常驻**：插件市场与已安装页签都显示「导入插件包」「从文件夹导入」；移除构建标志查询和前后端的开发模式限制，各类构建均可导入文件夹，继续校验 manifest、权限、入口产物和路径。

124. **修复 Electron 中导入插件包误报「桌面应用尚未启动」**：插件包与插件目录选择移除旧 Wails 实例检查，直接使用已有的统一桌面对话框适配器，由 Electron 打开原生选择窗口。

123. **本地资源库支持文件预览插件**：新增独立 `file-preview@1` 能力，通过受控读取返回文本或 Markdown；预览支持查找、复制、换行、编码选择与插件选择，明确报告缺少插件、解析失败和超限。普通文件类别保持不变，不增加迁移。复用现有插件进程、React Markdown/GFM 和 Nova 界面组件。

118. **公众号订阅只有「迷雾寻海」能拉到文章**（`services/official/wechat_web.go`、`app_wechat_inspiration.go`、`services/content/inspiration.go`）：抓取入口一直只有公开主页（`mp/homepage`），而主页栏目由作者在后台自行编排，只有配过栏目的号才有——其余公众号一条都进不来，只在各自订阅上留下「主页里没有文章列表」的 `LastError`。现按原设计补回「超链接 → 查找文章」索引接口（`cgi-bin/appmsg?action=list_ex&fakeid=…`，返回近期文章，任意被微信索引到的号都有）作为主来源，最多翻 3 页（每页 5 条）；主页接口降为历史归档补充，两者按链接合并去重。页与页、号与号之间统一留 1.5s 间隔，避开该接口的 `ret=200013` 频率控制。同时去掉三处兜底：刷新不再「只要拿到过东西就吞掉首个错误」（单号失败只写该订阅的 `LastError`，登录通道不可用这类整体性错误才向上返回）；主页扫描由「连续两个空栏目才停」改为「首个无列表栏目即停」；另删除 RSS 刷新里给旧版本 URL 做的自动改址迁移。
119. **修复 Windows 非最大化时右上角按钮无法点击**。标题栏的拖拽和点击区域样式随页面加载，刷新后也能正确识别按钮。
120. **官网账号表单改为「只登录、注册去官网」**：官网注册已改为邮箱验证码前置（先 `POST /api/auth/email-code` 拿码，再带 `email + code` 调 `/api/auth/register`），客户端不再复制一套发码界面——`renderer/src/components/auth/OfficialAuthForm.tsx` 删掉注册模式、确认密码输入与 `OfficialRegister` 调用，底部「还没有账号？注册」改为 `Browser.OpenURL("{server}/login?mode=register")` 打开官网注册页（与移动端「创建账号」同一做法），下方不再附说明文案（初版那行「注册需要邮箱验证码，将在浏览器中打开官网完成」已按界面反馈删除）；`mode`/`initialMode` 状态与注册校验一并移除，只保留登录。Go 侧 `backend-src/services/official/official_auth.go` 的 `OfficialAuthService.Register` 与绑定保留但 UI 不再调用，可择机删除。验证：`renderer` 下 `npx tsc --noEmit` 通过。
121. **叙事素材面板去掉「插入照片」按钮，改为拖拽插入正文**（`renderer/src/components/admin/StoryPhotoPanel.tsx`、`renderer/src/pages/admin-logs/stories/StoryEditorView.tsx`、`renderer/src/pages/admin-logs/StoriesTab.tsx`、`renderer/src/lib/i18n/admin.ts`）：照片与待传项的悬停操作簇只剩封面 / 删除；面板 dragstart 本来就写 `text/plain = "<photo|pending>:<id>"`，编辑器区现在在捕获阶段接住这份 payload 并走原有插入链路——照片插入图片卡、待传项插入占位卡（上传成功后原位替换），过程中不加描边也不加提示，保持原生拖放的手感——dragover 不再 stopPropagation，交给编辑器画落点横条；drop 仍在捕获阶段截断（drop 阶段的 dataTransfer 是只读的 protected 模式，`clearData` 不生效，放行会让 `photo:<id>` 被当正文文本插进来），同时手动补一次 `dragleave` 让横条收回，插入延到事件之后按同一坐标 `setSelectionAtPoint(point, { snap: 'block' })` 再走原链路（共享包 `milkdown` 新增的句柄方法，已 sync 到镜像）——吸附到最近的块边界是与内置 drop indicator 同一套判定，所以「拖到两行之间」时图落在横条画的那条边界上，而不是鼠标所在那一行下面；只读 / 编辑器未就绪时不插入；拖拽源 `effectAllowed` 由 `move` 改为 `copyMove`，否则落点的 `dropEffect='copy'` 与源不匹配会让光标显示禁用；外部文件拖入与编辑器内部卡片拖拽都不满足该条件，仍走原链路。验证：`renderer` 下 `pnpm exec tsc --noEmit` 通过。
122. **标题栏通知入口改为常驻**（`renderer/src/components/layout/MoCloudNotificationWidget.tsx`）：原先未连接 MO 云（或官方账号未登录）时组件直接 `return null`，按钮随登录态出现、消失；现在入口始终渲染，登录态只决定是否拉取云活动与是否显示未读角标，未连接时弹层给一行「连接 MO 云后可查看云活动通知」。验证：`pnpm exec tsc --noEmit` 通过。

