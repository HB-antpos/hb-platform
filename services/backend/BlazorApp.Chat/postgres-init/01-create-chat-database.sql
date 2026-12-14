-- 建群聊服务用的普通账号和它自己的库。密码来自容器环境变量，不写进文件。
\getenv app_password HBCHAT_DB_PASSWORD
CREATE ROLE hbchat LOGIN PASSWORD :'app_password';
CREATE DATABASE hbchat OWNER hbchat;
REVOKE CONNECT ON DATABASE hbchat FROM PUBLIC;
