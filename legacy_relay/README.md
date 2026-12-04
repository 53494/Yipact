# 译间 Relay

一个本地双人翻译工作台。用同一个页面扮演 A 和 B，每侧显示自己的原话和对方的译文。前端为原生 HTML、CSS 和 JavaScript，后端为 FastAPI。

## 本地运行

在 PowerShell 中运行以下命令。首次运行需要 Python 3.11 或更高版本。

```powershell
cd D:\ai-chat\ai-translate
py -3 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn app:app --host 127.0.0.1 --port 8765
```

打开 [本地工作台](http://127.0.0.1:8765/)。已有虚拟环境和依赖时，只需执行最后一条命令。

## 试用

- **查看交互**　点击「打开示例会话」。这段预置的中英报价谈判可以直接用于比较两个视角和查看词句注解。
- **实际翻译**　新连接会读取项目目录中 `config.local.toml` 的 `[provider]` 配置（`base_url`、`model`、`api_key`）。此文件已加入 Git 忽略列表。本机已配置 DeepSeek Flash，可直接发言。也可以在「模型配置」临时切换到其他兼容 OpenAI Chat Completions 且支持函数调用的模型。
- **独立追问**　选中同一条消息中的文字，点击「问问 AI」。读者可在小窗内连续追问。小窗使用打开时的会话快照，回复不会进入主会话，也不会出现在另一侧。
- **切换会话**　「新会话」创建独立的对话，「会话管理」可返回本页连接中的其他会话。「对话语言」作用于后续消息。

## 会话与模型

每个标签页通过 WebSocket 建立独立的临时工作区。在同一连接内切换会话会保留聊天内容。页面刷新、关闭或重新连接后从空会话开始，并恢复本机默认模型。会话 JSON、追问和页面临时修改的模型配置仅在内存中维护。使用单个 Uvicorn worker。配置外部模型后，翻译和追问所需的对话内容会发送到该模型接口，供应商端是否留存由其设置决定。

主翻译请求携带双方按顺序排列的原话、译文和语言。模型调用 `submit_translation`，按顺序返回 `segments`；每个片段包含原样显示的 `text` 和可选的 `note`。前端拼接文本，仅给带注解的片段加下划线。工具返回的片段本身标明位置，能够区分同一句中重复出现的短语。后端最多请求三次以修复格式错误，成功后才写入本轮记录。同一会话串行处理发言，重复的发送请求可安全重试。

## 验证

```powershell
.\.venv\Scripts\python -m unittest discover -s tests -v
```

测试使用本机模拟的 Chat Completions 服务验证请求、渲染所需的数据和会话隔离。实际译文的准确度和语气取决于所选模型及语言对。
