#!/usr/bin/env bash
# omp 订阅维护 API 的薄封装：用 gate 密钥换 7 天会话 cookie，再调一次 API。
#
# 用法：
#   export OMP_BASE=https://vpn.zjyyy.top   # 默认 http://127.0.0.1:3001
#   export OMP_GATE_KEY='<gate key>'        # 必填；只放环境变量
#   omp-maint.sh GET /api/subscriptions
#   omp-maint.sh PATCH /api/subscriptions/<id>/sources/<src> '{"enabled":false}'
#   omp-maint.sh POST /api/subscriptions/<id>/sources/<src>/refresh
#   omp-maint.sh POST /api/subscriptions/<id>/nodes/rename @body.json
#   omp-maint.sh PATCH /api/subscriptions/<id>/settings - < body.json
#
# body 可以是 JSON 字符串、@文件、或 -（从 stdin 读）。gate key 永不打印。
set -Eeuo pipefail

BASE="${OMP_BASE:-http://127.0.0.1:3001}"
BASE="${BASE%/}"
GATE_KEY="${OMP_GATE_KEY:-}"
COOKIE_JAR="${OMP_COOKIE_JAR:-${TMPDIR:-/tmp}/omp-maint-cookies.txt}"

say() { printf '%s\n' "$*" >&2; }
die() { say "ERROR: $*"; exit 1; }

[[ -n "$GATE_KEY" ]] || die "OMP_GATE_KEY 未设置（export OMP_GATE_KEY='<gate key>'）"
[[ "${1:-}" != "" && "${2:-}" != "" ]] || die "用法：omp-maint.sh <METHOD> <PATH> [JSON|@文件|-]"
METHOD="$1"
PATH_ARG="$2"
BODY_ARG="${3:-}"

login() {
  local code
  code="$(curl -sS -L -c "$COOKIE_JAR" -o /dev/null -w '%{http_code}' "$BASE/gate/$GATE_KEY")" || die "gate 登录请求失败"
  [[ "$code" == "200" ]] || die "gate 登录失败（HTTP $code）：key 可能不对，或站点不可达"
}

call_api() {
  local body_file="$1"
  local args=(-sS -b "$COOKIE_JAR" -w '\n%{http_code}')
  if [[ -n "$body_file" ]]; then
    args+=(-H 'Content-Type: application/json' --data-binary "@$body_file")
  fi
  args+=(-X "$METHOD" "$BASE$PATH_ARG")
  curl "${args[@]}"
}

main() {
  local body_file=""
  if [[ -n "$BODY_ARG" ]]; then
    body_file="$(mktemp "${TMPDIR:-/tmp}/omp-maint-body.XXXXXX")"
    trap 'rm -f "$body_file"' EXIT
    if [[ "$BODY_ARG" == "-" ]]; then
      cat > "$body_file"
    elif [[ "$BODY_ARG" == @* ]]; then
      [[ -f "${BODY_ARG#@}" ]] || die "body 文件不存在：${BODY_ARG#@}"
      cp "${BODY_ARG#@}" "$body_file"
    else
      printf '%s' "$BODY_ARG" > "$body_file"
    fi
  fi

  [[ -s "$COOKIE_JAR" ]] || login
  local output code body
  output="$(call_api "$body_file")"
  code="${output##*$'\n'}"
  body="${output%$'\n'*}"
  if [[ "$code" == "401" ]]; then
    login
    output="$(call_api "$body_file")"
    code="${output##*$'\n'}"
    body="${output%$'\n'*}"
  fi
  if [[ "$code" =~ ^[0-9]+$ ]] && (( code >= 400 )); then
    printf '%s\n' "$body" >&2
    die "API 返回 HTTP $code"
  fi
  printf '%s\n' "$body"
}

main
