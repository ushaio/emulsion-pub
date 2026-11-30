# Desktop Storage Adapter Plugins

This package defines the Desktop-only storage adapter boundary. A plugin is an
external process plus a `manifest.json`; it may be a native executable or a
Node/JavaScript process started by the bundled Node runtime. The manifest is
metadata and a capability declaration, not the implementation.

## Package layout

```text
my-storage-plugin/
  manifest.json
  dist/main.js                  # type: node
  bin/windows-amd64/plugin.exe  # type: executable (optional)
```

The manifest must contain:

```json
{
  "id": "example.storage",
  "version": "1.0.0",
  "apiVersion": "1",
  "type": "node",
  "runtime": "node22",
  "name": "Example Storage",
  "entry": "dist/main.js",
  "platforms": ["windows-amd64", "darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"],
  "capabilities": [
    "source.validate",
    "plugin.health",
    "object.put",
    "object.delete",
    "object.getUrl"
  ],
  "configSchema": { "type": "object", "properties": {} },
  "credentialSchema": { "type": "object", "properties": {} }
}
```

For a Node plugin, `entry` is a platform-independent JavaScript entry and the
host selects its bundled Node runtime. For a native plugin, use `binaries` to
map platform keys to relative executable paths; older manifests with only
`entry` remain valid and are treated as `type: executable`. The host rejects
absolute paths, path traversal, symbolic links, missing entries, mismatched
IDs, unsupported platforms, and unsupported API versions.

## Node runtime

The host supports the pinned `node22` runtime (`22.23.2`) and accepts any Node
`>= 22.19.0`. Since 0.8.6 the installer no longer embeds it: the runtime is
resolved at start-up, in this order, by `NodeRuntimeResolver.ResolveNodeRuntime`:

1. a bundled tree at `<exeDir>/resources/runtimes/node` (or
   `<exeDir>/runtimes/node`), kept for a future installer that ships Node again;
2. the application's own Electron executable (`EMULSION_ELECTRON_BINARY`, injected
   by the Electron main process). Electron embeds Node in the same binary: started
   with `ELECTRON_RUN_AS_NODE=1` it is a complete Node, so this tier needs no
   download. Its version is the one Electron ships, and it must still meet the
   `22.19.0` minimum — Electron 33 carries Node 20.18.1 and is therefore rejected;
3. an official runtime the user downloaded on demand into
   `<configDir>/runtimes/node-22.23.2/<platform>/node[.exe]`. The archive
   name, download URL and SHA-256 for every supported platform are pinned in
   `node_runtime_spec.go`; the installer writes a record next to the executable
   and re-verifies both before use;
4. the Node on the system `PATH`, only when the user explicitly enables
   「使用系统已安装的 Node」 (`config.node.allow_system_node`, off by default).

Nothing is selected from renderer input or a plugin manifest. When none of the
three is usable the resolver fails with `runtime_missing`, and the settings card
offers the official download. Downloaded archives are never trusted by
signature: the pinned SHA-256 is the trust root, so the old Ed25519-signed
runtime manifest, its `BundledNodeRuntimePublicKey` compile-time key, and the
`build/*-node-runtime.mjs` release scripts are all gone.

The plugin public key is still a compile-time trust root supplied by release
`-ldflags`; no plugin private key is shipped in the application or repository.

## Process protocol

The host starts the entry process and communicates with JSON-RPC 2.0 messages
over stdin/stdout, one JSON object per line. The plugin must implement:

| Method | Required capability | Purpose |
| --- | --- | --- |
| `plugin.getManifest` | bootstrap | Return the runtime manifest |
| `source.validate` | `source.validate` | Validate the configured source |
| `plugin.health` | `plugin.health` | Check provider availability |
| `object.put` | `object.put` | Upload one object |
| `object.get` | `object.get` | Read one object through a host transfer |
| `object.stat` | `object.stat` | Read object metadata |
| `object.list` | `object.list` | List objects with a bounded cursor |
| `object.move` | `object.move` | Move an object when explicitly declared |
| `object.delete` | `object.delete` | Delete one object |
| `object.getUrl` | `object.getUrl` | Return a public or temporary URL |

For `object.put`, the host sends a transfer ID rather than file contents. The
plugin reads chunks by sending `host.transfer.read` requests back to the host.
For `object.get`, the host sends a writable transfer ID and destination remains
host-owned; the plugin writes bounded base64 chunks through
`host.transfer.write`. Tokens and secret values are never placed in the
manifest or source registry; the host resolves credential references and
supplies them to the process.

The host owns process lifecycle, timeouts, cancellation, transfer streaming,
credential storage, retry/registration flow, and the Web photo metadata
contract. The plugin author owns the remote service API, authentication
details, object key rules, and provider-specific error handling.

This is a storage adapter contract. Plugins cannot inject React or HTML into the
Desktop application, and they never receive the renderer, the Wails bindings or
arbitrary Desktop business logic. Configuration is either rendered by Desktop
from the manifest schemas, or published as an isolated `ui@1` document that
Desktop loads in a sandboxed iframe (see below).

The official S3-compatible/R2 adapter is implemented in
`packages/desktop-plugin-s3` as a Node/TypeScript package using the AWS SDK's
JavaScript client. Its one `dist/main.js` artifact is shared by all five
supported platforms. Native or legacy executable adapters may still be
installed from an unpacked development directory, but production packages
must contain `checksums.json` and an Ed25519 signature and pass host
verification before installation.

## Web configuration UI (`ui@1`)

A plugin may replace the host-rendered JSON-Schema form with its own interface.
Declare the domain and a top-level entry:

```json
{
  "contributions": [
    { "domain": "storage", "apiVersion": "1", "capabilities": ["source.validate", "plugin.health"] },
    { "domain": "ui", "apiVersion": "1", "capabilities": ["ui.config"] }
  ],
  "ui": { "entry": "ui/index.html" },
  "permissions": []
}
```

`normalizeManifest` enforces the whole contract: the entry must be a relative
path to an HTML file inside the package, and `ui@1` must carry exactly the
`ui.config` capability. `permissions` is deliberately *not* part of that
contract: it describes what the plugin **process** needs (an s3-compatible
storage plugin declares `network:configured-endpoint` and still ships a UI),
while the interface itself has no ambient authority — the iframe sandbox and its
CSP are what constrain it, not this list. A manifest without a `ui` entry keeps
the schema-rendered form, so existing plugins are unaffected.

The capability list itself is a separate, host-owned contract. Registered ids
(`sqlite:data:read`, `sqlite:data:read-write`, `sqlite:library:read`,
`addons:onnx`, `network:configured-endpoint`), their scope semantics, the plugin
data directory and the quota rules are documented in `docs/plugin-capabilities.md`
(market-side table and UI copy: `mo-gallery-plugin/CAPABILITIES.md`). The host
turns a declaration into Node startup flags (`--allow-fs-read` / `--allow-fs-write`
/ `--allow-addons`) instead of trusting the plugin to behave. The whitelist is enforced:
a permission outside the registry, a duplicate, or one declared for the wrong domain
(`addons:onnx` is reserved for `faces@1`) keeps the plugin from installing, and the error
names the offending id. `image-preview@1` stays constrained the other way — it must declare
no capabilities at all (see `catalog.go`).

`PluginUIRoot` resolves the entry's directory from the installed manifest path
(never from renderer input) and `PluginUIHandler` serves that subtree read-only
at `/__plugin-ui/{pluginId}/{asset}`. The extension allowlist covers markup,
styles, scripts, JSON, images and fonts — native modules, executables, archives
and source maps are refused, so a UI package cannot double as an unchecked
second delivery channel for plugin code. Requests are rejected on path
traversal, on symlinks, and whenever the resolved path falls outside the tree.
Every response is `no-store`, so an update or rollback cannot leave a stale
interface behind.

In `wails3 dev` only navigations reach Wails' asset server: a page's or frame's
subresource requests (`<script src>`, `<link rel=stylesheet>`, …) go straight to
the frontend dev server, so Vite would answer `/__plugin-ui/…` with its SPA
fallback (`text/html`) and the interface would hang on its own `Loading…` without
a single line in the host log. `services/dev_asset_server.go` therefore exposes
the same asset middleware on loopback (`127.0.0.1:9246`, override with
`MO_GALLERY_DEV_ASSET_PORT`) and `frontend/vite.config.ts` forwards that prefix
to it, keeping `dev` and packaged builds equivalent.

Desktop renders the entry in an iframe with `sandbox="allow-scripts"` and
**without** `allow-same-origin`. The document therefore runs on an opaque origin:
it cannot touch the host DOM, `localStorage`, cookies or the Wails bindings, and
`event.origin` is the string `"null"` — the host authorises the frame by window
identity, never by origin. The response also carries a CSP pinned to the host it
was served from, with `connect-src 'none'`: the interface cannot reach the
network at all, so a plugin that needs the network does it in its runtime
process. This is a rendering boundary, not an OS sandbox — as with process
separation, treat it as containment rather than a proof.

The interface has no ambient authority, so every capability is an explicit host
call over `postMessage`: `config.get`, `source.save` and `source.test` (the last
runs validation and a health check against a throwaway source, so a failed test
leaves no trace in the registry). Credentials are **write-only** — stored values
are never sent to the interface, and blank values are dropped by the host before
they reach the registry, so an empty field can neither reveal nor wipe a saved
credential. `source.save` does not close the window; the interface decides
whether to test first and then notifies `ui.close`.

The browser-side client lives in `packages/plugin-sdk/src/ui.ts` and is imported
from the `ui` subpath — see `packages/plugin-sdk/README.md` for the full example.

## Plugin-owned file viewers

`file-preview@1` requires empty permissions, the preview capability and a package-local HTML `ui.entry` (without `ui.config`). Discovery describes extensions; `file-preview.invoke` is a generic JSON call with a borrowed, read-only current-file transfer. The host enforces asset/plugin version binding, cancellation, enabled state and request/read/result budgets. Format parsing, text/Markdown display, search, encoding and toolbars live in `mo-gallery-plugin/plugins/text-preview`. The browser bridge is separate from storage settings and never exposes source credentials or arbitrary file paths.
