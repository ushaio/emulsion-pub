// 启动 Electron 的入口包装。
//
// 本机环境里设置过 ELECTRON_RUN_AS_NODE=1（会让 electron.exe 退化成普通 Node，
// require('electron').app 变成 undefined）。这里在 spawn 前把它删掉，保证 Electron
// 以真正的「外壳」模式启动。同时兼容 pnpm 环境下的 electron 可执行文件解析。
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const electronPath = require('electron')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const args = process.argv.slice(2)
const child = spawn(electronPath, args, { stdio: 'inherit', env })
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
