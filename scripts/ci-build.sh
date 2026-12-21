#!/usr/bin/env bash
# CI 构建入口：按 runner 平台选择 electron-builder 目标。
# 单独成脚本的原因是签名步骤需要两种环境（有证书 / 无证书），
# 而「把 CSC_LINK 设为空字符串」会被 electron-builder 当成一个非法路径，
# 所以只能通过 if 条件选择不同的 step，再由这个脚本统一执行平台判断。
set -euo pipefail

case "${RUNNER_OS:-$(uname -s)}" in
  Windows) npx electron-builder --win --publish never ;;
  macOS|Darwin) npx electron-builder --mac --publish never ;;
  Linux) npx electron-builder --linux --publish never ;;
  *) echo "未知平台: ${RUNNER_OS:-unknown}"; exit 1 ;;
esac
