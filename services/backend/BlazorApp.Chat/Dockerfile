# 员工 App 群聊服务镜像。构建上下文就是本目录（不是 services/backend）：本服务不引用仓库里的其他项目。
#   docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml build
# 部署步骤见 docs/runbooks/chat-service.md。
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# 先只复制项目文件，依赖没变时复用缓存层。
COPY BlazorApp.Chat.csproj ./
RUN dotnet restore

COPY . ./
# 本机直接构建时会把 bin/obj 一起带进来，盖掉容器内的还原结果。
RUN rm -rf bin obj && dotnet publish BlazorApp.Chat.csproj -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS final
WORKDIR /app

# healthcheck 依赖 curl。程序文件归 root，运行账号只读：服务不往容器里写任何文件。
# 关键逻辑：运行账号固定为 1000:1000，和其它后端服务一致。
# .NET 10 的官方镜像是 Ubuntu 24.04：没有 adduser，还自带一个占着 1000 号的 ubuntu 账号，
# 所以先把占着 1000 的账号和组删掉，再用 groupadd / useradd 指定 1000，最后当场核对，不是 1000 就让构建失败。
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/* && \
    if getent passwd 1000 >/dev/null; then userdel --remove "$(getent passwd 1000 | cut -d: -f1)"; fi && \
    if getent group 1000 >/dev/null; then groupdel "$(getent group 1000 | cut -d: -f1)"; fi && \
    groupadd --gid 1000 appuser && \
    useradd --uid 1000 --gid 1000 --create-home --shell /bin/bash appuser && \
    test "$(id -u appuser):$(id -g appuser)" = "1000:1000"
COPY --from=build /app/publish ./

ENV ASPNETCORE_ENVIRONMENT=Production
ENV ASPNETCORE_HTTP_PORTS=5005
USER appuser
EXPOSE 5005

ENTRYPOINT ["dotnet", "BlazorApp.Chat.dll"]
