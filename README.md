# opencode-persistent-memory

[![npm version](https://img.shields.io/npm/v/opencode-persistent-memory)](https://www.npmjs.com/package/opencode-persistent-memory)
[![license](https://img.shields.io/npm/l/opencode-persistent-memory)](./LICENSE)

**OpenCode 跨会话记忆插件** — 让 AI 记住你的编码偏好、架构决策和项目习惯，跨会话持久保留。

- 📦 **零数据库依赖** — 无需 Docker、无需外部数据库，JSON 文件落地
- 🧠 **记忆提取与审批** — 独立模型请求提取候选记忆，用户审批后才会注入
- 📐 **时间衰减算法** — 30 天半衰期，自动遗忘陈旧偏好
- 🔄 **双轨存储** — 优先使用 ruvector，初始化失败时使用 JSON 文件
- 🔎 **本地关键词搜索** — 搜索已激活的项目记忆和全局记忆，提取时跳过内容相同的候选
- 🔧 **可配置 LLM 提供商** — 支持 anthropic / openai / deepseek，自动检测可用凭证

> 记忆提取需要有效的 LLM API Key。已有记忆的搜索、审批和遗忘均在本地完成。

---

## 前置要求

| 依赖 | 最低版本 | 备注 |
|------|---------|------|
| OpenCode | 1.14.x 至 1.x | 使用 OpenCode V1 插件 API。运行 `opencode --version` 检查 |
| LLM API Key | — | Anthropic / OpenAI / DeepSeek 任选其一 |
| Node.js | ≥ 18 | OpenCode 内置，无需单独安装 |

---

## 安装

### 步骤 1：确认 OpenCode 环境

```bash
opencode --version
# 应输出 ≥ 1.14
```

### 步骤 2：配置 API Key

OpenCode 的 API Key 存储在 `auth.json` 中。插件复用此文件，**不额外存储密钥**。

**Windows 路径**：`C:\Users\<用户名>\.local\share\opencode\auth.json`

支持两种格式：

**格式 A：对象格式（OpenCode 实际使用的格式）**

```json
{
  "deepseek": {
    "type": "api",
    "key": "sk-xxxxxxxx"
  }
}
```

**格式 B：数组格式**

```json
[
  {
    "id": "openai",
    "key": "sk-xxxxxxxx"
  }
]
```

两种格式均兼容。如果你的 `auth.json` 已经是 OpenCode 自动生成的格式（格式 A），**无需做任何修改**。

### 步骤 3：设置 LLM 提供商

插件默认使用 `anthropic`，但会自动检测 `auth.json` 中的可用提供商并降级。

**推荐**：显式指定提供商，避免启动时的降级警告。

**Windows（PowerShell，以管理员身份运行）：**

```powershell
[Environment]::SetEnvironmentVariable("OPENCODE_MEMORY_PROVIDER", "deepseek", "User")
```

**Linux / macOS：**

```bash
echo 'export OPENCODE_MEMORY_PROVIDER=deepseek' >> ~/.bashrc
source ~/.bashrc
```

> ⚠️ **Windows 用户注意**：设置后必须**关闭当前终端窗口，重新打开**，变量才能生效。

验证：

```bash
# Windows CMD
echo %OPENCODE_MEMORY_PROVIDER%

# Windows PowerShell / Linux / macOS
echo $env:OPENCODE_MEMORY_PROVIDER
```

支持的提供商：`anthropic`、`openai`、`deepseek`

### 步骤 4：安装插件

在**项目目录**中执行：

```bash
opencode plugin "opencode-persistent-memory"
```

安装成功后，OpenCode 会在项目下生成 `.opencode\opencode.json`，内容类似：

```json
{
  "plugin": ["opencode-persistent-memory"]
}
```

---

### ⚠️ 常见安装坑

#### 坑 1：安装时报 `No matching version found`

**原因**：你的 npm 镜像（一般是 npmmirror.com）同步延迟，未缓存最新版本。

**解决**：临时切换到 npm 官方源：

```bash
npm config set registry https://registry.npmjs.org/
opencode plugin "opencode-persistent-memory"
npm config set registry https://registry.npmmirror.com
```

#### 坑 2：`Failed to change directory` 死循环

**现象**：OpenCode 启动后反复打印 `子进程意外退出，将自动重建`，控制台被刷屏。

**原因**：安装了 **v1.0.5 及更早** 的版本。旧版 daemon 使用 `spawn` 启动子进程，被 OpenCode 进程管理器劫持。

**解决**：升级到最新版（≥ v1.0.6）：

```bash
Remove-Item -Recurse -Force "$env:USERPROFILE\.cache\opencode\packages" -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force ".\opencode" -ErrorAction SilentlyContinue
# 按上方"安装"步骤 4 重新安装
```

#### 坑 3：启动日志出现 `Dual-LLM 沙箱凭证失效`

**现象**：`[PersistentMemory] Dual-LLM 沙箱凭证失效，记忆提取将跳过云端点。请检查 auth.json。`

**原因**：`auth.json` 不存在、路径错误、或格式不兼容。

**排查**：
1. 确认 `auth.json` 存在于 `C:\Users\<用户名>\.local\share\opencode\`（Windows）或 `~/.local/share/opencode/`（Linux）
2. 确认格式为对象格式（格式 A）或数组格式（格式 B）
3. 确认 `key` 字段存在且有效

#### 坑 4：设置了 `OPENCODE_MEMORY_PROVIDER` 但不生效

**原因**：Windows 的环境变量只在**窗口打开时**加载一次。用 `[Environment]::SetEnvironmentVariable` 设置后，必须关闭当前终端重新打开。

**验证**：新窗口执行 `echo %OPENCODE_MEMORY_PROVIDER%`

---

### 步骤 5：验证安装

在项目目录中执行：

```bash
opencode --print-logs
```

成功加载源码构建的插件时，可以看到：

```
[PersistentMemory] 插件初始化完成
```

使用 JSON 存储时，还会看到 `[VectorvaultStore] JSON 存储已就绪`。本地验证源码时，可将项目配置中的插件包名换成构建产物 `dist/index.js` 的绝对 `file://` URL。

---

## 使用

### 首次使用流程

1. 在 OpenCode 中正常写代码，执行 `bash`、`edit`、`write` 等操作
2. 插件在后台自动提取编码偏好 → 存入 PENDING 状态
3. 输入 **"看看你都记住了什么"** 查看待审批记忆
4. 输入 **"审批并保存全部记忆"** 激活记忆
5. 后续模型请求自动附带当前项目和全局已审批记忆

### 自然语言工具

无需记忆任何命令，直接对 LLM 说话即可：

| 你说的话 | 触发的工具 | 效果 |
|---------|----------|------|
| "记住这个项目统一用 pnpm" | `memory_add` | 手动新增一条待审批记忆，默认仅在当前项目使用 |
| "看看你都记住了什么" | `memory_digest` | 展示 PENDING 记忆表格 |
| "审批并保存全部记忆" | `memory_approve` | PENDING → ACTIVE |
| "审批记忆 abcdef12" | `memory_approve` | 审批指定的某一条 |
| "删除记忆 abcdef12" | `memory_forget` | 标记为 INVALID |
| "列出当前项目里已遗忘的记忆" | `memory_list` | 按状态、作用域和关键词筛选，并显示完整 ID |
| "恢复记忆 abcdef12" | `memory_restore` | 将已遗忘或过期的记录送回待审批列表 |
| "搜索关于 React 的记忆" | `memory_search` | 按关键词查找当前项目和全局已激活记忆 |

手动添加和恢复无需请求记忆提取模型。手动添加时，只有明确要求跨项目使用才应选全局作用域。恢复保留原始内容、ID 和创建日期，并重新开始 90 天待审批期限。

`memory_list` 默认列出已激活记忆，每页 10 条。可将状态切换为 `PENDING`、`INVALID` 或 `ALL`，也可指定 `scope`、`query`、`limit` 和 `offset`。过期的记录归入 `INVALID`，恢复并审批后才会重新参与搜索和模型请求。

### 自动化功能

| 功能 | 触发条件 | 效果 |
|------|---------|------|
| 记忆提取 | 执行 `bash` / `edit` / `write` 后 | 分析工具参数和输出摘要，重复内容跳过，新增记忆进入 PENDING |
| 上下文注入 | 准备会话模型请求时 | 附带当前项目和全局的有效 ACTIVE 记忆，最多 15 条 |
| 时间衰减 | 执行上述工具后 | ACTIVE 权重每 30 天减半，低于 0.65 时失效。PENDING 超过 90 天失效 |

### 存储位置

默认存储路径是 `~/.config/opencode/memory_store`。ruvector 将这个路径作为库文件使用。降级为 JSON 时，这个路径是目录，记忆文件为：

```
~/.config/opencode/memory_store/vectorvault_memories.json
```

可用 `OPENCODE_MEMORY_STORE_PATH` 指定其他路径。JSON 模式的写入在同一 OpenCode 进程内排队，使用临时文件替换旧文件。

---

## 已知限制

- 搜索采用大小写无关的关键词匹配，支持中文和英文文本。以空格分隔的关键词需要全部命中。
- 自动去重比较同一作用域内的实体、关系和内容。同义改写和变化后的偏好会分别进入待审批列表。
- JSON 模式的写入保护覆盖单个 OpenCode 进程。多个独立进程共享同一个 JSON 存储路径时仍可能覆盖对方的修改。

---

## 工作原理

```
工具参数与输出摘要 → tool.execute.after 触发 → sandboxFetch(LLM API) 提取记忆
         ↓
     存储到 ruvector 或 JSON
         ↓
    PENDING 记忆 → 用户审批 → ACTIVE 记忆
         ↓
     组装会话模型请求 → 读取有效 ACTIVE 记忆 → 附带到系统提示
```

### 技术栈

| 层级 | 技术 | 说明 |
|------|------|------|
| 检索 | 本地文本匹配 | 无需下载嵌入模型 |
| 主存储 | ruvector | 高性能 Rust 向量数据库（如不可用则降级） |
| 降级存储 | JSON | TypeScript 实现，兼容已有 JSON 记忆文件 |
| 提取 | 独立 REST 调用 | 请求无 `tools` 字段 |
| 时间衰减 | W = e^(-0.0231×Δt) | 30 天半衰期 |

---

## 安全性

- **记忆数据本地存储** — 存储在 `~/.config/opencode/memory_store/`
- **模型调用** — 提取请求会将工具参数和输出摘要发送给所选提供商。已审批记忆可随正常模型请求发出。
- **记忆范围** — 项目记忆仅在所属项目可见，批准的全局记忆可跨项目使用。会话级条目不进入新提取的持久记忆。
- **凭证本地读取** — API Key 来自 OpenCode 的 `auth.json`，随模型请求用于鉴权。

---

## 从源码构建

```bash
git clone https://github.com/wenbokun434-sketch/opencode-persistent-memory.git
cd opencode-persistent-memory
npm install
npm run build
npm test
```

构建产物在 `dist/` 目录。

---

## License

MIT
