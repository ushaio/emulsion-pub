import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const platform = process.argv[2] ?? ({ win32: 'windows' }[process.platform] ?? process.platform)
const arch = process.argv[3] ?? ({ x64: 'amd64' }[process.arch] ?? process.arch)
const build = '20260203'
const version = '3.13.12'
const targets = {
  'windows-amd64': ['x86_64-pc-windows-msvc', '95065b15468cc977a9000256b99e7408a6a9cb35ad2711873ba7b621ee37df19'],
  'darwin-arm64': ['aarch64-apple-darwin', '146d011e9246790659d86c729a9bb37dc423545d0ed8e542ba1dfe93700aa0f2'],
  'darwin-amd64': ['x86_64-apple-darwin', '5fb24d5a82f248e985bdc01f504f40d4150e321809b0bbeee7441cedd6dac227'],
  'linux-amd64': ['x86_64-unknown-linux-gnu', '7f1340417839331260dd8ecc309a4f0d2acac1123f3fb7f76600cf52a53a4ef6'],
}
const target = targets[[platform, arch].join('-')]
if (!target) throw new Error('公众号 Python 未配置该目标架构：' + [platform, arch].join('-'))
const targetDir = path.join(root, 'backend', 'wechat-python', platform + '-' + (arch === 'amd64' ? 'x64' : arch))
const dest = path.join(targetDir, version)
const executable = platform === 'windows' ? 'python.exe' : 'bin/python3.13'
if (!existsSync(path.join(dest, executable))) {
  const tmp = path.join(root, '.tmp')
  mkdirSync(tmp, { recursive: true })
  const work = mkdtempSync(path.join(tmp, 'wechat-python-'))
  try {
    const archive = path.join(work, 'runtime.tar.gz')
    const url = 'https://github.com/astral-sh/python-build-standalone/releases/download/' + build +
      '/cpython-' + version + '%2B' + build + '-' + target[0] + '-install_only_stripped.tar.gz'
    execFileSync('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2', '--output', archive, url], { stdio: 'inherit' })
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    if (hash.digest('hex') !== target[1]) throw new Error('公众号 Python 下载校验失败')
    execFileSync('tar', ['-xzf', archive, '-C', work], { stdio: 'inherit' })
    if (!existsSync(path.join(work, 'python', executable))) throw new Error('公众号 Python 运行时不完整')
    mkdirSync(targetDir, { recursive: true })
    renameSync(path.join(work, 'python'), dest)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
console.log('[wechat] CPython ' + version + ' ' + platform + '/' + arch)
