#!/usr/bin/env bash
# 保留本地和 CI 共用入口，打包步骤由 Node 进程运行。
exec node "$(dirname "${BASH_SOURCE[0]}")/package-macos.mjs" "$@"
