# `@mo-gallery/plugin-sdk`

This package is the TypeScript/JavaScript SDK for Desktop system plugins. The
first capability domain is storage; other domains can be declared without
changing the core lifecycle contract.
Plugins run as a separate Node process and communicate with the Desktop host
using JSON-RPC 2.0 over stdin/stdout. `stdout` is protocol-only; diagnostics
go to `stderr` through the supplied logger.

The SDK exposes scoped storage and library host contracts. A plugin does not receive
Wails bindings, the renderer DOM, SQLite, the Desktop configuration directory,
or arbitrary local file paths. Uploads use a `transferId`; the host serves
bounded chunks through `host.transfer.read`. Downloads use a host-created
`transferId`; the plugin writes bounded chunks through `host.transfer.write`.

Legacy manifests with `apiVersion` and top-level `capabilities` are interpreted
as `storage@1`. New manifests should declare domains explicitly:

```json
{
  "id": "example.publisher",
  "version": "1.0.0",
  "coreApiVersion": "1",
  "runtime": { "type": "node", "version": "node22", "entry": "dist/main.js" },
  "contributions": [
    { "domain": "storage", "apiVersion": "1", "capabilities": ["object.put"] },
    { "domain": "export", "apiVersion": "1", "capabilities": ["export.publish"] }
  ],
  "permissions": ["network:https://example.test"]
}
```

The Host authorizes each contribution independently. Unsupported UI
contributions are rejected and cannot execute renderer code.

## Minimal plugin

```ts
import { createStoragePlugin, type StoragePlugin } from '@mo-gallery/plugin-sdk'

const plugin: StoragePlugin = {
  manifest: {
    id: 'example.storage',
    version: '1.0.0',
    apiVersion: '1',
    type: 'node',
    runtime: 'node22',
    entry: 'dist/main.js',
    capabilities: ['plugin.health', 'source.validate', 'object.put', 'object.getUrl'],
  },
  async validate() { return { valid: true } },
  async health() { return { status: 'ready' } },
  async put(request, context) {
    for await (const chunk of context.transfer.open({ id: request.transferId, size: request.size }).stream()) {
      // Send each chunk to the provider; do not read the whole file into memory.
      void chunk
    }
    return { key: request.key, size: request.size, urlType: 'public' }
  },
  async get(request, context) {
    const writer = context.transferWriter.open({ id: request.transferId, size: 0 })
    const bytes = new TextEncoder().encode('object bytes')
    await writer.write(0, bytes)
    return { key: request.key, size: bytes.byteLength, urlType: 'public' }
  },
  async getUrl(request) {
    return { key: request.key, size: 0, urlType: 'public', url: `https://example.test/${request.key}` }
  },
}

createStoragePlugin(plugin).start()
```

Declare every operation in `manifest.capabilities`. The host rejects calls for
undeclared capabilities and keeps credentials out of RPC parameters and logs.
Use `pnpm --filter @mo-gallery/plugin-sdk test` for the local fake-host
contract tests and `pnpm --filter @mo-gallery/plugin-sdk build` to emit
the distributable JavaScript package.

## Library extensions (`library@1`)

`src/library.ts` exports `LibraryCommand`, `LibraryParameter`, `LibraryImage`,
`LibraryRunRequest`, `LibraryRunResponse`, and `serveLibraryPlugin`. Declare
`library.getCommands` and `library.run` in the `library@1` contribution. A dedicated
process has no storage Source, credentials or transfer handles. The fixed run
phases are `start`, bounded `batch` (up to 32 active images), `finish`, and paged
`results` (up to 32 groups). Each image has an approved ID, source version, base64
32x32 area-filtered grayscale pixels, and optional opaque plugin cache data.
Return asset IDs, never paths or actions; the host validates and resolves them.

Cache values are limited to 256 bytes per image and namespaced by package
ID/version/library; source changes invalidate entries. Commands may opt into a
once-per-session `autoRunAfterScan` trigger. The host owns progress, task limits,
timeouts, cancellation and user-confirmed trash operations. No delete method is
available to plugins. Process separation is not an OS sandbox.

The dependency-free official implementation and full protocol/build instructions
are in `mo-gallery-plugin/plugins/image-similarity` in the multi-repository workspace.

## Web configuration UI (`ui@1`)

A plugin may ship its own configuration interface instead of relying on the
host-rendered JSON-Schema form. Declare the `ui@1` domain plus a top-level `ui`
entry; the entry must be an HTML file inside the package. `permissions` is
independent of this — it describes the plugin *process* (network access, for
example), not the interface, which runs sandboxed with no ambient authority.

```json
{
  "id": "example.storage",
  "version": "1.0.0",
  "coreApiVersion": "1",
  "runtime": { "type": "node", "version": "node22", "entry": "dist/main.js" },
  "contributions": [
    { "domain": "storage", "apiVersion": "1", "capabilities": ["plugin.health", "source.validate", "object.put", "object.getUrl"] },
    { "domain": "ui", "apiVersion": "1", "capabilities": ["ui.config"] }
  ],
  "ui": { "entry": "ui/index.html" },
  "permissions": []
}
```

The host serves the entry's directory at `/__plugin-ui/{pluginId}/…` (HTML, CSS,
JS, JSON, images and fonts only) and renders the entry inside a sandboxed
iframe. Import the browser client from the `ui` subpath — never from the package
root, which is the Node entry:

```ts
import { createPluginUiClient } from '@mo-gallery/plugin-sdk/ui'

const client = createPluginUiClient()

client.onInit(context => {
  // context.config      非密配置的当前值（凭据永不下发）
  // context.configSchema / credentialSchema  宿主渲染表单时用的同一份 schema
  // context.editing     是否在编辑已有来源；凭据留空表示保持原值
  // context.theme       'light' | 'dark'，宿主主题变化会重新推送
  render(context)
})

async function submit(form: HTMLFormElement) {
  const config = collect(form)          // Record<string, string>
  const credentials = collectSecrets(form)
  client.setDirty(true)
  await client.saveSource({ name, config, credentials })  // 保存成功不关窗
  const health = await client.testSource({ config, credentials })
  client.notify(health.status === 'ready' ? '连接正常' : `连接失败：${health.message}`,
    health.status === 'ready' ? 'success' : 'error')
  if (health.status === 'ready') client.close()
}
```

Bundle the UI for the browser and reference it from your HTML. A classic script
keeps things simplest — the iframe's document has an opaque origin, so ES modules
would additionally need the CORS grant the host already sends:

```bash
esbuild src/ui.ts --bundle --platform=browser --format=iife --outfile=ui/app.js
```

```html
<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8" /><link rel="stylesheet" href="./app.css" /></head>
  <body>
    <form id="source"><!-- 字段与联动由插件自己决定 --></form>
    <script src="./app.js"></script>
  </body>
</html>
```

The interface has no ambient authority. It cannot reach the host DOM,
`localStorage`, cookies or the host bindings, and the host answers it with a CSP
of `connect-src 'none'` — `fetch`, `XMLHttpRequest`, `WebSocket` and
`EventSource` are all refused. Anything that needs the network belongs in the
plugin process; the UI only collects parameters.

Available host calls: `config.get`, `source.save`, `source.test`. Notifications:
`ui.ready`, `ui.setDirty`, `ui.notify`, `ui.close`. Credentials are write-only —
the host never sends stored secret values to the interface, and it drops blank
credential values before writing, so an edit form can safely submit every field
verbatim: an empty one means "keep the saved value" rather than "clear it".
`source.test` does not persist anything: the host runs validation and a health
check on a throwaway source, filling blank credentials from the saved ones when
editing.
# Read-only file preview plugins

`serveFilePreviewPlugin` registers `file-preview@1` with the single `preview` capability, empty permissions and a required package-local HTML `ui.entry`. Do not declare `ui.config` for a file viewer. Declare extension groups as `{extensions: ['.txt', '.md']}` and implement `invoke(request, context)`. Requests contain `{input, extension, method, params}`; the response is arbitrary JSON owned by the plugin. Read only the current file through `context.read(offset, length)` (up to 256 KiB per call). The plugin's sandboxed browser UI owns rendering, toolbars, encoding selection, search and all format-specific interactions.

The generic host limits each request to 64 KiB, JSON response to 3 MiB, reads to 64 MiB / 1024 calls and execution to 30 seconds. It binds calls to the asset version and discovered plugin version, validates enabled state before and after execution, and cancels runtime/transfer access on abort. Text-specific 1 MiB input and 512 KiB decoded limits belong to the official plugin only. No provider substitution or truncation.

Browser code imports `createFilePreviewClient` from `@mo-gallery/plugin-sdk/file-preview-ui`. Use `onInit` for file metadata, locale, theme and tokens; `onFind` for the host-forwarded Ctrl/⌘+F command (sent when focus is outside the sandbox); `invoke<T>(method, params, signal?)` for plugin RPC; `copyText`, `notify` and `close` for host capabilities. Dispose the client on page teardown. The frame cannot use storage configuration methods, host DOM, arbitrary paths or network fetches. Desktop revokes the bridge on subsequent document loads and blocks plugin-initiated navigation. Reference: sibling `mo-gallery-plugin/plugins/text-preview`.
