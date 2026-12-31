#!/usr/bin/env bash
# 起一个临时 PostgreSQL，跑完后面的命令就删掉。CI 和本机共用：
#   scripts/ci/with-chat-postgres.sh dotnet test services/backend/BlazorApp.Chat.Tests
# 大版本与 services/backend/BlazorApp.Chat/docker-compose.chat.yml 保持一致。
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "用法: $0 <命令> [参数...]" >&2
  exit 2
fi

# 随机密码、只绑本机、数据放内存：容器删掉以后什么都不留。
password="$(openssl rand -hex 16)"
container="$(POSTGRES_PASSWORD="$password" docker run --detach --rm \
  --env POSTGRES_PASSWORD \
  --publish 127.0.0.1::5432 \
  --tmpfs /var/lib/postgresql/data \
  postgres:17 -c fsync=off -c max_connections=200)"
trap 'docker rm --force "$container" >/dev/null 2>&1 || true' EXIT

ready=false
for _attempt in $(seq 1 60); do
  # 必须走 TCP：初始化阶段的临时实例只听本地 socket，用默认方式检查会过早判定就绪。
  if docker exec "$container" pg_isready --host 127.0.0.1 --username postgres >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  echo "临时 PostgreSQL 在 60 秒内没有就绪。" >&2
  docker logs "$container" >&2 || true
  exit 1
fi

port="$(docker port "$container" 5432/tcp | head -n 1 | sed 's/.*://')"
export HBCHAT_TEST_PG_CONNECTION="Host=127.0.0.1;Port=$port;Username=postgres;Password=$password;Database=postgres"
"$@"
