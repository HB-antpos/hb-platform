#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
results_root="${RUNNER_TEMP:-$repository_root/.artifacts/ci}/weekly-sql"
mkdir -p "$results_root"
cd "$repository_root"

required_variables=(
  LOCAL_PURCHASE_DASHBOARD_SQLSERVER_TEST_CONNECTION
  PREORDER_SQLSERVER_TEST_CONNECTION
  SET_CHILD_PURCHASE_PRICE_SQLSERVER_TEST_CONNECTION
  STORE_PRICE_TRANSFER_SQLSERVER_TEST_CONNECTION
  DEVICE_ACTIVATION_SQLSERVER_TEST_CONNECTION
  LINKLY_LINE_SQLSERVER_TEST_CONNECTION
  HBWEB_SCHEMA_SQLSERVER_TEST_CONNECTION
  HB_TEST_SQLSERVER_CONNECTION
  CONTAINER_MUTATION_SQLSERVER_TEST_CONNECTION
  COST_BACKFILL_SQLSERVER_TEST_CONNECTION
  BATCH_SALES_SQLSERVER_TEST_CONNECTION
  PURCHASE_SALES_SQLSERVER_TEST_CONNECTION
  LSPA_SQLSERVER_TEST_CONNECTION
  SALES_STATISTICS_RECOVERY_SQLSERVER_TEST_CONNECTION
  CI_SQL_PASSWORD
)
for variable in "${required_variables[@]}"; do
  if [[ -z "${!variable:-}" ]]; then
    echo "Weekly SQL 缺少环境变量: $variable" >&2
    exit 1
  fi
done

mapfile -t sqlserver_containers < <(
  docker ps --filter 'publish=1433' --format '{{.ID}}'
)
if [[ "${#sqlserver_containers[@]}" -ne 1 ]]; then
  echo "Weekly SQL 必须且只能发现一个发布 1433 端口的专用容器。" >&2
  exit 1
fi
CI_SQLSERVER_CONTAINER_ID="${sqlserver_containers[0]}"

if docker exec "$CI_SQLSERVER_CONTAINER_ID" test -x /opt/mssql-tools18/bin/sqlcmd; then
  sqlcmd=/opt/mssql-tools18/bin/sqlcmd
else
  sqlcmd=/opt/mssql-tools/bin/sqlcmd
fi

ready=false
for _attempt in $(seq 1 60); do
  if docker exec "$CI_SQLSERVER_CONTAINER_ID" "$sqlcmd" \
    -C -S localhost -U sa -P "$CI_SQL_PASSWORD" -Q 'SELECT 1' >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then
  echo "Weekly SQL Server 在 120 秒内未就绪。" >&2
  exit 1
fi

preflight_database="HbCiPreflight_${GITHUB_RUN_ID:-local}_${GITHUB_RUN_ATTEMPT:-1}"
docker exec "$CI_SQLSERVER_CONTAINER_ID" "$sqlcmd" \
  -C -S localhost -U sa -P "$CI_SQL_PASSWORD" \
  -Q "CREATE DATABASE [$preflight_database]; DROP DATABASE [$preflight_database];"

# 三组互不依赖：某组编译或测试失败时先记下来，把后面的组跑完再统一报结果，只要有一组没过就整体失败。
# 以前第一组一失败脚本就退出，第三组的失败用例从 2026-11-07 起被盖住了近两个月。
project=""
build_problem=""
suite_results=()
failed_suites=0

build_project() {
  project="$1"
  build_problem=""
  { dotnet restore "$project" && dotnet build "$project" --configuration Release --no-restore; } ||
    build_problem="测试项目还原或编译失败，没有执行"
}

# 参数依次为：筛选条件、TRX 文件名、组名、最低执行数；测试项目取最近一次 build_project 的那个。
run_suite() {
  local filter="$1" trx_name="$2" label="$3" minimum="$4"
  local problem="$build_problem" result
  # 编译没过就不执行：--no-build 会直接拿上一次的产物跑，可能变成假绿。
  if [[ -z "$problem" ]]; then
    dotnet test "$project" \
      --configuration Release \
      --no-build \
      --filter "$filter" \
      --logger "trx;LogFileName=$trx_name" \
      --results-directory "$results_root" || problem="dotnet test 退出码 $?"
    # 测试失败时也核对 TRX，日志里才有这一组的总数与通过数。
    node scripts/ci/assert-trx-tests.mjs "$results_root/$trx_name" "$label" "$minimum" ||
      problem="${problem:+${problem}；}TRX 断言不通过"
  fi

  if [[ -z "$problem" ]]; then
    result="通过：${label}"
  else
    result="失败：${label}（${problem}）"
    failed_suites=$((failed_suites + 1))
  fi
  suite_results+=("$result")
  echo "$result"
}

build_project "services/backend/BlazorApp.Api.Tests/BlazorApp.Api.Tests.csproj"
# 批量销量的容量基准与 HTTP 常驻调试服务是手动测量工具（需显式开关、常驻默认 900 秒），
# 只因与集成用例同属一个 Category=SQL 的 partial class 而被筛中，周跑须排除以免被判 Skip。
weekly_sql_filter='Category=SQL'
weekly_sql_filter+='&FullyQualifiedName!~BlazorApp.Api.Tests.SchemaMigrationSqlServerIntegrationTests'
weekly_sql_filter+='&FullyQualifiedName!~BatchProductSalesAnalysisSqlServerIntegrationTests.Overview_Performance_SQLServer'
weekly_sql_filter+='&FullyQualifiedName!~BatchProductSalesAnalysisSqlServerIntegrationTests.BatchProductSalesHttpHarness'
run_suite "$weekly_sql_filter" "weekly-sql.trx" 'Weekly SQL tests' 1

# Schema 门禁单独输出 TRX，并要求十个隔离库用例全部实际执行，避免缺环境变量时假绿。
run_suite \
  'FullyQualifiedName~BlazorApp.Api.Tests.SchemaMigrationSqlServerIntegrationTests' \
  "weekly-schema-migration-sql.trx" \
  'Weekly schema migration SQL tests' \
  10

build_project "apps/pos-wpf/tests/Hbpos.Api.Tests/Hbpos.Api.Tests.csproj"
run_suite 'Category=SQL' "weekly-device-activation-sql.trx" 'Weekly device activation SQL tests' 1

echo "Weekly SQL 各组结果："
printf '  %s\n' "${suite_results[@]}"
if [[ "$failed_suites" -gt 0 ]]; then
  echo "Weekly SQL 有 ${failed_suites} 组没有通过。" >&2
  exit 1
fi
