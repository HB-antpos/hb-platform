# =============================================================================
# HBPOS WPF 后端 API Docker 配置
# 独立于主站 hb-platform-vite-api，生产容器固定使用 5003 端口。
# =============================================================================

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# 清理 NuGet 本地缓存，保持容器构建和当前源代码依赖一致。
RUN dotnet nuget locals all --clear

# 先复制项目文件，利用 Docker layer cache 加速 restore。
COPY apps/pos-wpf/src/Hbpos.Api/Hbpos.Api.csproj ./apps/pos-wpf/src/Hbpos.Api/
COPY apps/pos-wpf/src/Hbpos.Contracts/Hbpos.Contracts.csproj ./apps/pos-wpf/src/Hbpos.Contracts/
COPY services/backend/BlazorApp.Shared/BlazorApp.Shared.csproj ./services/backend/BlazorApp.Shared/

RUN dotnet restore "apps/pos-wpf/src/Hbpos.Api/Hbpos.Api.csproj" --verbosity minimal

# 复制运行所需源码；不要把测试项目带进镜像构建上下文。
COPY apps/pos-wpf/src/Hbpos.Api/ ./apps/pos-wpf/src/Hbpos.Api/
COPY apps/pos-wpf/src/Hbpos.Contracts/ ./apps/pos-wpf/src/Hbpos.Contracts/
COPY services/backend/BlazorApp.Shared/ ./services/backend/BlazorApp.Shared/

WORKDIR /src/apps/pos-wpf/src/Hbpos.Api
RUN dotnet build "Hbpos.Api.csproj" -c Release -o /app/build --no-restore || \
    (echo 'Retrying build with restore...' && \
     dotnet restore "Hbpos.Api.csproj" --verbosity minimal && \
     dotnet build "Hbpos.Api.csproj" -c Release -o /app/build --no-restore)

FROM build AS publish
RUN dotnet publish "Hbpos.Api.csproj" -c Release -o /app/publish --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app

# healthcheck 依赖 curl；日志目录需要 appuser 可写。
# 关键逻辑：运行账号必须是 1000:1000。和主后台共用的密钥目录按 1000:1000、权限 700 建的，
# 已有的日志、快照、密钥卷里的文件也都属于 1000 号，换了编号程序就读写不了。
# .NET 10 的官方镜像是 Ubuntu 24.04：没有 adduser，还自带一个占着 1000 号的 ubuntu 账号，
# 所以先把占着 1000 的账号和组删掉，再用 groupadd / useradd 指定 1000，最后当场核对，不是 1000 就让构建失败。
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/* && \
    if getent passwd 1000 >/dev/null; then userdel --remove "$(getent passwd 1000 | cut -d: -f1)"; fi && \
    if getent group 1000 >/dev/null; then groupdel "$(getent group 1000 | cut -d: -f1)"; fi && \
    groupadd --gid 1000 appuser && \
    useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser && \
    test "$(id -u appuser):$(id -g appuser)" = "1000:1000" && \
    mkdir -p /app/logs /app/App_Data/CatalogSnapshots && \
    chown -R appuser /app

COPY --from=publish --chown=appuser:appuser /app/publish .

ENV ASPNETCORE_ENVIRONMENT=Production
ENV ASPNETCORE_URLS=http://+:5003
ENV ASPNETCORE_HTTP_PORTS=5003

USER appuser

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:5003/api/v1/health || exit 1

EXPOSE 5003

ENTRYPOINT ["dotnet", "Hbpos.Api.dll"]
