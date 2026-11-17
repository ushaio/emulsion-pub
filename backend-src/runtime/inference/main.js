#!/usr/bin/env node
// Emulsion Desktop 推理 sidecar 入口。
//
//   <bundled-node> main.js --models-dir <dir> [--serve]
//
// - `--serve`：长期驻留，按行读请求直到 stdin 关闭（Go 侧空闲超时会直接杀进程树）。
// - 不带 `--serve`：只处理第一条请求就退出，方便手工调试与脚本化调用。
// - stdout 只输出协议行；日志、栈、usage 一律走 stderr。
import process from 'node:process'
import { ERROR_CODES, createLineReader, errorResponse } from './lib/protocol.js'
import { SERVICE_NAME, SERVICE_VERSION, createRuntime } from './lib/runtime.js'

const USAGE = `usage: node main.js --models-dir <dir> [--serve]

  --models-dir <dir>  人脸模型目录（内含 yunet/sface 的 .onnx；缺失或哈希不符会报错）
  --serve             常驻模式：按行读 NDJSON 请求，直到 stdin 关闭
  --version           打印版本后退出
  --help              打印本帮助后退出`

function parseArgs(argv) {
  const options = { modelsDir: '', serve: false, help: false, version: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--models-dir') {
      options.modelsDir = argv[index + 1] ?? ''
      index += 1
    } else if (arg.startsWith('--models-dir=')) {
      options.modelsDir = arg.slice('--models-dir='.length)
    } else if (arg === '--serve') {
      options.serve = true
    } else if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--version' || arg === '-v') {
      options.version = true
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

/** 写 stdout 并等落盘回调：单次模式下 `process.exit()` 会截断未刷出的管道数据。 */
function writeStdout(text) {
  return new Promise((resolve) => {
    process.stdout.write(text, resolve)
  })
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (cause) {
    process.stderr.write(`${cause.message}\n${USAGE}\n`)
    process.exitCode = 2
    return
  }

  if (options.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  if (options.version) {
    process.stdout.write(`${SERVICE_NAME} ${SERVICE_VERSION} (node ${process.version})\n`)
    return
  }
  if (options.modelsDir.length === 0) {
    process.stderr.write(`--models-dir is required\n${USAGE}\n`)
    process.exitCode = 2
    return
  }

  const log = (message) => {
    process.stderr.write(`[${SERVICE_NAME}] ${message}\n`)
  }

  const runtime = createRuntime({ modelsDir: options.modelsDir, log })
  const reader = createLineReader()

  // 单线程按序处理：请求之间共享模型会话，乱序执行只会让日志和结果都难对齐。
  let queue = Promise.resolve()
  let handled = 0

  const handleLine = async (line) => {
    await writeStdout(await runtime.processLine(line))
  }

  const reportFailure = async (failure) => {
    log(`rejected request: ${failure.message}`)
    await writeStdout(errorResponse(null, ERROR_CODES.BAD_REQUEST, failure.message))
  }

  await new Promise((resolve, reject) => {
    let closed = false
    const finish = async () => {
      if (closed) return
      closed = true
      try {
        await queue
        resolve()
      } catch (cause) {
        reject(cause)
      }
    }

    process.stdin.on('data', (chunk) => {
      const { lines, failures } = reader.push(chunk)
      for (const failure of failures) queue = queue.then(() => reportFailure(failure))
      for (const line of lines) {
        if (!options.serve && handled > 0) continue
        handled += 1
        queue = queue.then(() => handleLine(line))
      }
      if (!options.serve && handled > 0) {
        // 单次模式：收到第一条请求就不再读后续输入，先摘掉监听再关流，
        // 否则残余数据会推着我们多处理几条。
        process.stdin.removeAllListeners('data')
        process.stdin.destroy()
        void finish()
      }
    })
    process.stdin.on('end', () => {
      // 半行必须以 `\n` 结尾才算一条请求；丢了不吭声会让"少处理一张照片"无声无息。
      if (reader.pendingBytes > 0) {
        log(`dropping ${reader.pendingBytes} trailing bytes without newline`)
      }
      void finish()
    })
    process.stdin.on('error', (cause) => reject(cause))
    process.stdin.resume()
  })

  log('stdin closed, exiting')
}

main().catch((cause) => {
  process.stderr.write(`[${SERVICE_NAME}] fatal: ${cause?.stack ?? cause}\n`)
  process.exitCode = 70
})
