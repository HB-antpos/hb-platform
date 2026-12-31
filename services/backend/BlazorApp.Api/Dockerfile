# =============================================================================
# HB Platform 后端API Docker配置
# 基于.NET 10 ASP.NET Core Web API
# 支持JWT认证、CORS、Swagger文档
# =============================================================================

# 构建阶段 - 使用官方.NET SDK镜像
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# 配置 NuGet 缓存目录（跨构建重用）
RUN dotnet nuget locals all --clear

# 复制解决方案文件和项目文件（优化Docker层缓存）
COPY *.sln ./
COPY BlazorApp.Api/*.csproj ./BlazorApp.Api/
COPY BlazorApp.Shared/*.csproj ./BlazorApp.Shared/

# 恢复NuGet包（利用Docker层缓存，只有项目文件变化时才重新下载）
RUN dotnet restore "BlazorApp.Api/BlazorApp.Api.csproj" --verbosity minimal

# 复制所有源代码文件
COPY BlazorApp.Api/ ./BlazorApp.Api/
COPY BlazorApp.Shared/ ./BlazorApp.Shared/
# 邮件翻译和群聊翻译共用的几个源码文件（见 BlazorApp.Api.csproj）
COPY BlazorApp.Chat/Translation/ ./BlazorApp.Chat/Translation/
# 员工头像自动检查和人脸接收服务共用的找脸代码（见 BlazorApp.Api.csproj）
COPY BlazorApp.FaceIngest/LocalEngine/YuNetDetector.cs ./BlazorApp.FaceIngest/LocalEngine/

# 构建应用程序（Release模式，优化性能）
# 先尝试 --no-restore，失败则自动回退到完整 restore
WORKDIR /src/BlazorApp.Api
RUN dotnet build "BlazorApp.Api.csproj" -c Release -o /app/build --no-restore || \
    (echo 'Retrying build with restore...' && \
     dotnet restore "BlazorApp.Api.csproj" --verbosity minimal && \
     dotnet build "BlazorApp.Api.csproj" -c Release -o /app/build --no-restore)

# 发布应用程序（生成运行时所需的所有文件）
FROM build AS publish
# 这个镜像只在 Linux 上跑。发布不限定平台时，NuGet 包会把每个操作系统的原生库都放进 runtimes/，
# 单是 Microsoft.ML.OnnxRuntime 的 iOS、安卓、Windows、macOS 版本就有约 300MB，在 Linux 上永远不会被加载。
# 发布完把「明确不是 Linux」的平台目录删掉。要点：
# - 和 publish 写在同一个 RUN 里，这样构建缓存里也不会留着那 300MB；
# - 只按操作系统前缀删，linux-*、unix 等一律保留，以后换 ARM 服务器或新加别的原生库都不用改这里；
# - 运行时只按当前平台去找原生库，别的平台的目录不在了不影响启动和加载。
RUN dotnet publish "BlazorApp.Api.csproj" -c Release -o /app/publish --no-restore && \
    if [ -d /app/publish/runtimes ]; then \
        echo "runtimes before prune: $(du -sm /app/publish/runtimes | cut -f1) MB" && \
        find /app/publish/runtimes -mindepth 1 -maxdepth 1 -type d \
            \( -name 'win*' -o -name 'osx*' -o -name 'ios*' -o -name 'android*' \
               -o -name 'maccatalyst*' -o -name 'tvos*' -o -name 'browser*' \) \
            -exec rm -rf {} + && \
        echo "runtimes after prune: $(du -sm /app/publish/runtimes | cut -f1) MB" && \
        ls /app/publish/runtimes; \
    fi

# 运行时阶段 - 使用轻量级运行时镜像
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final

WORKDIR /app

# 安装健康检查所需的 curl，避免容器实际可用但 healthcheck 因工具缺失误报异常。
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/*

# 创建非root用户以增强安全性
# 关键逻辑：运行账号必须是 1000:1000。宿主机上的密钥目录按 1000:1000、权限 700 建的，换了编号程序就读不了密钥。
# .NET 10 的官方镜像是 Ubuntu 24.04：没有 adduser，还自带一个占着 1000 号的 ubuntu 账号，
# 所以先把占着 1000 的账号和组删掉，再用 groupadd / useradd 指定 1000，最后当场核对，不是 1000 就让构建失败。
RUN if getent passwd 1000 >/dev/null; then userdel --remove "$(getent passwd 1000 | cut -d: -f1)"; fi && \
    if getent group 1000 >/dev/null; then groupdel "$(getent group 1000 | cut -d: -f1)"; fi && \
    groupadd --gid 1000 appuser && \
    useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser && \
    test "$(id -u appuser):$(id -g appuser)" = "1000:1000" && chown -R appuser /app
USER appuser

# 从发布阶段复制应用程序文件
COPY --from=publish /app/publish .

# 配置环境变量 - 容器内部使用 5002 端口
ENV ASPNETCORE_ENVIRONMENT=Production
ENV ASPNETCORE_URLS=http://+:5002
ENV ASPNETCORE_HTTP_PORTS=5002

# 配置环境变量占位符（通过 Docker Compose 或 docker run 注入实际值）
ENV ConnectionString=REDACTED
ENV ConnectionString=REDACTED
ENV ConnectionString=REDACTED
ENV ConnectionString=REDACTED
ENV ConnectionString=REDACTED
ENV ConnectionString=REDACTED
ENV Jwt__Key=""
ENV Translation__Provider="deepseek"
ENV Translation__DeepSeek__ApiKey=REDACTED

# 健康检查配置 - 使用容器内部 5002 端口
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:5002/api/health || exit 1

# 暴露容器内部 5002 端口（通过 docker-compose 映射到 5002）
EXPOSE 5002

# 应用程序入口点 - 使用环境变量 ASPNETCORE_ENVIRONMENT 控制环境
ENTRYPOINT ["dotnet", "BlazorApp.Api.dll"]

# =============================================================================
# 镜像构建命令：
# docker build -t hb-platform-api:latest -f BlazorApp.Api/Dockerfile .
#
# 运行容器命令：
# docker run -d -p 5002:5002 --name hb-api \
#   -e "ConnectionString=REDACTED
#   -e "Jwt__Key=your-jwt-secret-key" \
#   -e "Translation__Provider=deepseek" \
#   -e "Translation__DeepSeek__ApiKey=REDACTED
#   hb-platform-api:latest
#
# 端口说明：
# - 容器内部：5002 端口（非特权端口，非 root 用户可绑定）
# - 宿主机映射：5002 端口（与开发环境一致）
# - 外部访问：http://localhost:5002
# =============================================================================
