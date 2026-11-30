#!/usr/bin/env node

// 官方插件签名打包脚本（从已弃用的 demo/emulsion-desktop-v3 取回复用）。
//
// 产物是一个可直接上传 GitHub Release 的签名 ZIP，根结构为：
//   manifest.json  checksums.json  signature.sig  dist/…（或 manifest 声明的入口）
//   ui/…（当 manifest 声明了 ui.entry）  bin/…（可选）  icon.png（可选）
//
// 与旧版的差别只有一处：ZIP 由 Node 直接写（deflate + 手写 central directory），
// 不再 execFileSync('zip')。旧版在 Windows 上要先用 Go 编一个 zip.exe 垫片塞进 PATH，
// 换机器、清 .tmp 就断；现在只要 Node ≥ 22 就能在任何平台出包。
//
// 用法：
//   node build/package-desktop-plugin.mjs \
//     --root ../mo-gallery-plugin/plugins/s3 \
//     --output ../.tmp/packages/s3-compatible-0.2.0.zip \
//     --private-key ../.secrets/mo-gallery-plugins-v1.pem \
//     --key-id mo-gallery-plugins-v1

import { createHash, sign } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

const rootArgument = process.argv.indexOf('--root')
const outputArgument = process.argv.indexOf('--output')
const keyArgument = process.argv.indexOf('--private-key')
const keyIDArgument = process.argv.indexOf('--key-id')
if (rootArgument < 0 || outputArgument < 0 || keyArgument < 0 || keyIDArgument < 0) {
  throw new Error('Usage: node build/package-desktop-plugin.mjs --root <package> --output <zip> --private-key <pem> --key-id <id>')
}

const root = resolve(process.argv[rootArgument + 1])
const output = resolve(process.argv[outputArgument + 1])
const privateKeyPath = resolve(process.argv[keyArgument + 1])
const keyID = process.argv[keyIDArgument + 1].trim()
if (!keyID) throw new Error('plugin signing key id is required')

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
manifest.signingKeyId = keyID
mkdirSync(dirname(output), { recursive: true })
const stage = mkdtempSync(join(tmpdir(), 'mo-gallery-plugin-'))
try {
  writeFileSync(join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  for (const relativeRoot of packageRoots(manifest)) {
    const source = join(root, relativeRoot)
    try {
      if (statSync(source).isDirectory()) cpSync(source, join(stage, relativeRoot), { recursive: true })
      else if (statSync(source).isFile()) cpSync(source, join(stage, relativeRoot))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  const icon = join(root, 'icon.png')
  try { if (statSync(icon).isFile()) cpSync(icon, join(stage, 'icon.png')) } catch (error) { if (error.code !== 'ENOENT') throw error }

  const payloadFiles = []
  const collect = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) collect(absolute)
      else if (entry.isFile()) payloadFiles.push(relative(stage, absolute).replaceAll('\\', '/'))
      else throw new Error(`plugin package contains an unsupported file: ${absolute}`)
    }
  }
  collect(stage)
  payloadFiles.sort()
  const checksums = Object.fromEntries(payloadFiles.map((file) => [
    file,
    createHash('sha256').update(readFileSync(join(stage, file))).digest('hex'),
  ]))
  const checksumsData = Buffer.from(`${JSON.stringify(checksums, null, 2)}\n`, 'utf8')
  writeFileSync(join(stage, 'checksums.json'), checksumsData)
  writeFileSync(join(stage, 'signature.sig'), sign(null, checksumsData, readFileSync(privateKeyPath, 'utf8')))

  // 顺序与旧版 zip 一致：manifest → checksums → signature → 其余负载。
  const entries = ['manifest.json', 'checksums.json', 'signature.sig', ...payloadFiles.filter((file) => file !== 'manifest.json')]
  writeZip(output, entries.map((name) => ({ name, path: join(stage, name), mtime: statSync(join(stage, name)).mtime })))

  console.log(`Created signed plugin package ${output}`)
  console.log(`  id=${manifest.id} version=${manifest.version} key=${keyID} files=${entries.length}`)
} finally {
  rmSync(stage, { recursive: true, force: true })
}

/**
 * 必须打进包里的目录。
 *
 * `dist` 与可选的 `bin` / `icon.png` 是约定位置；`ui@1` 的界面位置以 manifest 为准：
 * 宿主会把入口所在目录整棵当静态资源树服务（PluginUIRoot），所以入口旁边的 CSS/JS
 * 也得在包里——漏掉时插件照样装得上，只是每个界面资源都 404。
 *
 * `manifest.icon`（例如 `assets/logo-white.png`）同样要进包，否则发布出去的插件
 * 到了用户机器上就没有 logo，只能在设置页回退拼图。声明的是文件时收它所在的目录，
 * 与 ui 入口同一策略。
 */
function packageRoots(manifest) {
  const roots = new Set(['dist', 'bin'])
  const icon = typeof manifest.icon === 'string' ? manifest.icon.replaceAll('\\', '/').replace(/^\.\//, '') : ''
  if (icon) {
    if (icon.startsWith('/') || /^[a-zA-Z]:/.test(icon) || icon.split('/').includes('..')) {
      throw new Error(`plugin manifest declares an invalid icon: ${JSON.stringify(manifest.icon)}`)
    }
    const separator = icon.lastIndexOf('/')
    roots.add(separator < 0 ? icon : icon.slice(0, separator))
  }
  if (manifest.ui === undefined || manifest.ui === null) return roots
  const declared = typeof manifest.ui === 'object' ? manifest.ui.entry : undefined
  const entry = typeof declared === 'string' ? declared.replaceAll('\\', '/').replace(/^\.\//, '') : ''
  if (!entry || entry.startsWith('/') || /^[a-zA-Z]:/.test(entry) || entry.split('/').includes('..')) {
    throw new Error(`plugin manifest declares an invalid ui entry: ${JSON.stringify(declared)}`)
  }
  const separator = entry.lastIndexOf('/')
  roots.add(separator < 0 ? entry : entry.slice(0, separator))
  return roots
}

function crc32(buffer) {
  let value = 0xffffffff
  for (let index = 0; index < buffer.length; index++) value = CRC_TABLE[(value ^ buffer[index]) & 0xff] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

/** DOS 时间戳：归档里只存到 2 秒精度，早于 1980 的按 1980-01-01 记。 */
function dosDateTime(mtime) {
  const date = mtime instanceof Date ? mtime : new Date(mtime)
  const clamped = date.getTime() < Date.UTC(1980, 0, 1) ? new Date(Date.UTC(1980, 0, 1)) : date
  const time = (clamped.getHours() << 11) | (clamped.getMinutes() << 5) | (clamped.getSeconds() >> 1)
  const day = ((clamped.getFullYear() - 1980) << 9) | ((clamped.getMonth() + 1) << 5) | clamped.getDate()
  return { time, date: day }
}

/** 写一个无注释、无目录条目、deflate 压缩的 ZIP（等同 `zip -q -r <out> <entries…>` 的产物形状）。 */
function writeZip(output, files) {
  const locals = []
  const central = []
  let offset = 0
  for (const file of files) {
    const data = readFileSync(file.path)
    const compressed = deflateRawSync(data, { level: 9 })
    const crc = crc32(data)
    const { time, date } = dosDateTime(file.mtime)
    const name = Buffer.from(file.name, 'utf8')

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, compressed)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4) // version made by
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(compressed.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt16LE(0, 30) // extra
    entry.writeUInt16LE(0, 32) // comment
    entry.writeUInt16LE(0, 34) // disk
    entry.writeUInt16LE(0, 36) // internal attrs
    entry.writeUInt32LE(0, 38) // external attrs
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)

    offset += local.length + name.length + compressed.length
  }

  const centralSize = central.reduce((total, buffer) => total + buffer.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  writeFileSync(output, Buffer.concat([...locals, ...central, eocd]))
}
