# 第11章 代码执行引擎（Code Interpreter）

> "Any sufficiently advanced technology is indistinguishable from magic." —— Arthur C. Clarke

在 AI 应用的众多场景中，让大语言模型生成的代码能够真正运行并返回结果，是从"对话"走向"行动"的关键一步。E2B 的 Code Interpreter 正是为此而生——它在安全沙箱内嵌入了完整的代码执行引擎，让 AI 生成的代码可以即时执行、即时反馈。

## 从 Sandbox 到 Code Interpreter

Code Interpreter 并非独立系统，而是对基础 `Sandbox` 的一次精巧扩展。在 E2B 的架构中，`code-interpreter` 作为独立仓库存在（`e2b-dev/code-interpreter`），其 Python SDK 位于 `python/e2b_code_interpreter/` 目录下。核心类 `AsyncSandbox` 继承自基础 SDK 的 `BaseAsyncSandbox`，在沙箱能力之上叠加了代码执行的语义层。

为什么要采用继承而非组合？因为代码执行本质上就是沙箱的一种特化用途。继承让 Code Interpreter 天然拥有文件系统操作、进程管理、网络访问等基础能力，同时只需专注于"执行代码并结构化地返回结果"这一核心增量。

## Jupyter 内核：执行的心脏

Code Interpreter 选择 Jupyter kernel 作为底层执行引擎，这是一个深思熟虑的设计决策。Jupyter kernel 提供了成熟的交互式执行模型：代码按 cell 为单位执行，变量状态在 cell 之间自动保持，且原生支持富文本输出。

在沙箱内部，Jupyter kernel 运行在 envd（环境守护进程）管理的环境中。SDK 通过 HTTP streaming 与内核通信，而非传统的 Jupyter WebSocket 协议。`AsyncSandbox` 的 `_jupyter_url` 属性动态构造执行端点地址，生产环境使用 HTTPS，调试模式则回退到 HTTP。

当调用 `run_code()` 时，执行流程如下：

1. SDK 将代码 POST 到 `/execute` 端点，附带语言类型、上下文 ID 和环境变量
2. 服务端打开持久化 HTTP streaming 连接
3. 执行输出逐行返回，由 `async_parse_output()` 解析
4. 每一行触发相应的回调——`on_stdout`、`on_stderr`、`on_result` 或 `on_error`

这种 streaming 设计让调用方可以实时获得执行反馈，而不必等待整个 cell 执行完毕。

## 执行结果的数据模型

`models.py` 定义了一套精心设计的结果数据结构，其灵感直接来源于 IPython kernel 的执行语义（如其文档注释所述）。

**`Result` 类**是核心，它支持多种 MIME 类型的输出表示：文本（`text`、`markdown`、`latex`）、图像（`png`、`jpeg`、`svg`、`pdf`）、结构化数据（`json`、`html`、`javascript`）以及自定义的图表对象。每个 `Result` 实例还区分了它是 cell 的主结果还是通过 `display()` 调用产生的附加输出。`formats()` 方法返回当前可用的表示格式列表。

**`ExecutionError` 类**捕获异常的三要素：错误名称（`name`）、错误值（`value`）和原始回溯字符串（`traceback`），并支持 JSON 序列化。

**`Execution` 类**是完整的执行快照，聚合了结果列表（`results`）、日志对象（`logs`，包含 stdout 和 stderr 字符串）、可选的错误信息以及执行计数。

**`OutputMessage` 类**表示单行输出，携带纳秒级时间戳和一个布尔标志来区分 stderr 与 stdout。

这种分层结构的设计哲学是：让简单场景保持简单（直接读取 `text` 结果），同时为复杂场景预留完整的表达能力（多格式输出、图表渲染、错误追踪）。

### 核心流程

一次 `run_code()` 调用的完整执行链路：

```
SDK (Python)                     envd HTTP 端点                Jupyter Kernel
     |                                |                            |
     | run_code("import pandas")      |                            |
     | POST /execute                  |                            |
     +------------------------------->|                            |
     |                                | 转发到 Jupyter kernel       |
     |                                +--------------------------->|
     |                                |                            | 执行代码
     |                                |                            |
     |   HTTP Streaming 响应           |    stdout 输出              |
     |   {"type":"stdout","data":..}  |<---------------------------+
     |<-------------------------------+                            |
     |                                |    执行结果 (Result)        |
     |   {"type":"result","data":..}  |<---------------------------+
     |<-------------------------------+                            |
     |                                |    执行完成                  |
     |   {"type":"done"}              |<---------------------------+
     |<-------------------------------+                            |
     |                                                             |
     | async_parse_output() 解析                                    |
     | -> Execution { results, logs, error }                       |
```

### 模块关系

Code Interpreter 各组件的协作关系：

```
+-------------------------------------------------------------------+
|                   Code Interpreter SDK                             |
|  +---------------------+     +----------------------------------+ |
|  | AsyncSandbox        |     | models.py                        | |
|  | (继承 BaseAsync-    |     |  +----------+  +---------------+ | |
|  |  Sandbox)           |     |  | Result   |  | Execution     | | |
|  | - run_code()        |     |  | (多 MIME)|  | (完整快照)     | | |
|  | - create_code_      |     |  +----------+  +---------------+ | |
|  |   context()         |     |  | Execution|  | OutputMessage | | |
|  +----------+----------+     |  | Error    |  | (带时间戳)    | | |
|             |                |  +----------+  +---------------+ | |
+-------------+----------------+----------------------------------+-+
              |
              | HTTP Streaming
              v
+-------------+----------------------------------------------------+
|                       envd (VM 内部)                              |
|  +------------------+     +------------------------------------+ |
|  | HTTP Server      |     | Jupyter Kernel                     | |
|  | /execute 端点    +---->| - IPython kernel                   | |
|  | /contexts 端点   |     | - 有状态执行 (变量跨 cell 保持)     | |
|  +------------------+     | - 多语言支持 (通过不同 kernel)      | |
|                           +------------------------------------+ |
+------------------------------------------------------------------+
```

### 设计取舍：为什么选择 Jupyter Kernel 而非直接 exec

直接用 `exec()` 或 `subprocess` 执行代码是最简单的方案，但 E2B 选择 Jupyter Kernel 的理由：

- **有状态执行**：Jupyter Kernel 天然支持跨 cell 的变量状态保持。`run_code("x=1")` 后 `run_code("print(x)")` 能正确输出 1。用 subprocess 实现同样效果需要自行管理持久化解释器进程。
- **富文本输出**：Jupyter 的 display 协议支持 HTML、图像、LaTeX 等多种输出格式，这对数据分析和可视化场景至关重要。subprocess 只能捕获纯文本 stdout/stderr。
- **成熟生态**：数千个 Jupyter 扩展和 kernel（Python、R、Julia 等）可以直接复用，无需为每种语言编写执行引擎。
- **代价**：Jupyter Kernel 的启动和内存开销高于裸 subprocess，但考虑到 Code Interpreter 的核心用户场景（数据分析、AI 代码执行），这些功能是刚需而非奢侈。

## 执行上下文管理

Code Interpreter 引入了"执行上下文"（Context）的概念，允许在同一个沙箱内维护多个独立的代码执行环境。每个上下文拥有独立的变量空间和工作目录，通过 `Context` 类封装沙箱 ID、语言和工作目录等元数据。

SDK 提供了完整的上下文生命周期管理 API：`create_code_context()` 创建新上下文，`list_code_contexts()` 枚举活跃上下文，`restart_code_context()` 重置状态，`remove_code_context()` 删除上下文。这一设计在代码路径 `code_interpreter_async.py` 中实现。

值得注意的是，`run_code()` 方法要求用户不能同时指定 `language` 和 `context` 参数——这是因为上下文本身已经绑定了语言类型，重复指定会引入歧义。

## 支持的语言

虽然 Jupyter 生态主要围绕 Python 构建，但 E2B 的 Code Interpreter 通过上下文系统支持多种语言。用户在创建上下文时指定目标语言，系统会启动相应的 kernel 来处理执行请求。Python 作为默认语言拥有最完整的支持。

## 本章小结

Code Interpreter 是 E2B 将"AI 写代码"转化为"AI 执行代码"的关键组件。它通过继承 `BaseAsyncSandbox` 获得沙箱基础能力，借助 Jupyter kernel 实现有状态的交互式执行，并通过 HTTP streaming 实现实时输出反馈。`models.py` 中精心设计的结果数据模型——从 `Result` 的多 MIME 类型支持到 `Execution` 的完整快照——体现了"简单场景简单处理、复杂场景充分表达"的设计哲学。执行上下文的引入则让单个沙箱成为多任务执行的容器，进一步提升了资源利用效率。
