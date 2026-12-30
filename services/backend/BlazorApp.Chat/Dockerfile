# 员工 App 群聊服务镜像。构建上下文就是本目录（不是 services/backend）：本服务不引用仓库里的其他项目。
#   docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml build
# 部署步骤见 docs/runbooks/chat-service.md。
FROM mcr.microsoft.com/dotnet/sdk:9.0 AS build
WORKDIR /src

# 先只复制项目文件，依赖没变时复用缓存层。
COPY BlazorApp.Chat.csproj ./
RUN dotnet restore

COPY . ./
# 本机直接构建时会把 bin/obj 一起带进来，盖掉容器内的还原结果。
RUN rm -rf bin obj && dotnet publish BlazorApp.Chat.csproj -c Release -o /app/publish

FROM mcr.microsoft.com/dotnet/aspnet:9.0 AS final
WORKDIR /app

# healthcheck 依赖 curl。程序文件归 root，运行账号只读：服务不往容器里写任何文件。
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl && \
    rm -rf /var/lib/apt/lists/* && \
    adduser --disabled-password --gecos "" --uid 1000 appuser
COPY --from=build /app/publish ./

ENV ASPNETCORE_ENVIRONMENT=Production
ENV ASPNETCORE_HTTP_PORTS=5005
USER appuser
EXPOSE 5005

ENTRYPOINT ["dotnet", "BlazorApp.Chat.dll"]
