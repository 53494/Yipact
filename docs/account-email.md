# 译拍即合 Yipact 账号与验证邮件

## 连接发信邮箱

本地 FastAPI 服务通过 SMTP 发送注册和重置密码的六位验证码。以下示例使用网易 163 邮箱的 SSL 连接。在网页版邮箱的「设置 → POP3/SMTP/IMAP」中启用 SMTP 并选择「新增授权密码」。[网易邮箱授权码说明](https://help.mail.126.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac286624f309a1a7089)

把下列配置合并到项目根目录的 `config.local.toml`，保留文件中已有的其他配置。

```toml
[smtp]
host = "smtp.163.com"
port = 465
security = "ssl"
username = "your-mailbox@163.com"
sender = "your-mailbox@163.com"
```

将客户端授权码写入启动服务进程的环境变量 `YIPACT_SMTP_PASSWORD`。PowerShell 7 可以使用下列命令隐藏输入，并让子进程继承配置。

```powershell
$env:YIPACT_SMTP_PASSWORD = Read-Host "SMTP 客户端授权码" -MaskInput
.\.venv\Scripts\python.exe run.py --local
```

也可以在本机受限访问的 `[smtp]` 段使用 `password` 字段。修改后重启服务。项目的 Git 忽略规则已包含 `config.local.toml`。

| 本地字段 | 优先读取的环境变量 | 含义 |
| --- | --- | --- |
| host | YIPACT_SMTP_HOST | 邮件服务商给出的 SMTP 主机 |
| port | YIPACT_SMTP_PORT | SSL 默认 465，STARTTLS 默认 587 |
| security | YIPACT_SMTP_SECURITY | `ssl` 或 `starttls`。本机测试收件服务可用 `local`，主机须为回环地址 |
| username | YIPACT_SMTP_USERNAME | SMTP 登录用户名，通常是完整邮箱 |
| password | YIPACT_SMTP_PASSWORD | 邮箱服务商签发的客户端授权码或 SMTP 凭证 |
| sender | YIPACT_SMTP_FROM | 发件地址，默认使用 username |

打开本地服务的 `/app`，用自己可以收信的邮箱完成注册。若页面显示邮件暂时无法发送，检查 SMTP 授权状态、凭证、端口与 TLS 模式。若提交成功但未收到邮件，可检查垃圾邮件，等待一分钟后重发。邮箱服务商的发送配额也会影响实际投递。

## 会话和持久化

服务默认将账号、待验证注册、验证码摘要、限流计数和登录会话保存在 `data/accounts.sqlite3`。设置 `YIPACT_ACCOUNT_DB` 可指定其他持久化路径。数据库目录需允许服务进程写入，保存备份时请使用 SQLite 备份工具，或停服后复制数据库及其关联日志文件。该文件含用户邮箱和密码摘要，应限制读取权限。

验证成功会在当前浏览器登录。普通登录会话有 12 小时的服务端有效期，记住登录状态会保留 30 天。Cookie 设置 HttpOnly 和 SameSite=Lax，HTTPS 请求还会启用 Secure。通过反向代理对外提供服务时，外部应使用 HTTPS，并配置可信代理，将外部协议和 Host 正确传给应用。退出登录立即撤销本次会话，重置密码会撤销该账号所有设备的会话。

同一邮箱每分钟最多申请一次邮件，每小时最多六次。每组验证码十分钟有效，同一组连续输错五次后须重新申请。注册验证码与该浏览器发起的注册绑定。更换浏览器后，可在验证码到期前输入注册时的用户名、密码，再继续验证。注册已过期时，可重新注册。重置密码使用最近一次申请的有效验证码。

## 接口

以下路径均以 `/api/auth` 开头。POST 请求使用 JSON，浏览器使用同源 Cookie。用户对象包含 `id`、`username`、`email`。用户名为 2 至 32 个字符，支持中英文、数字、下划线、点和连字符。密码为 8 至 128 个字符。

| 方法与路径 | 请求字段 | 成功结果 |
| --- | --- | --- |
| POST /register | username, email, password | 发送注册验证码，返回 `{"ok":true}` |
| POST /resend-verification | email | 向本次注册的邮箱发送新验证码，返回 `{"ok":true}` |
| POST /verify-email | email, code | 验证邮箱、建立会话，返回 `{"user":{...}}` |
| POST /login | username, password, remember（布尔，可选，默认 false） | 建立会话，返回 `{"user":{...}}` |
| GET /me | 无 | 返回 `{"user":{...}}`，未登录返回 `{"user":null}` |
| POST /logout | 空对象 | 撤销当前会话，返回 `{"ok":true}` |
| POST /forgot-password | email | 已注册时发送重置验证码；两种邮箱状态均返回 `{"ok":true}` |
| POST /reset-password | email, code, password（新密码） | 更新密码并撤销会话，返回 `{"ok":true}` |

验证码字段 `code` 使用六位字符串，可含前导零。业务错误返回 `code` 和 `detail`。登录凭据正确且注册待验证时，返回 HTTP 403、`email_unverified` 和待验证的 `email`。超过请求上限返回 HTTP 429 和 `rate_limited`。邮件未配置或投递给 SMTP 服务失败时返回 HTTP 503 和 `email_unavailable`。
