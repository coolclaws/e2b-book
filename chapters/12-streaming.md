# 第12章 数据流与流式输出

> "You can't manage what you can't measure, and you can't respond to what you can't see." —— Peter Drucker（改编）

在沙箱中执行的代码可能运行数秒甚至数分钟。如果必须等到执行完毕才能获取输出，用户体验将大打折扣。E2B 的 streaming 架构解决了这个问题：输出产生的瞬间，调用方就能接收到。

## 双层流式架构

E2B 的数据流设计分为两个层次。第一层是沙箱内部的通信：envd（环境守护进程）通过 RPC 协议与运行中的进程交互，收集 stdout 和 stderr 输出。第二层是 SDK 与沙箱之间的通信：对于进程命令使用基于 `e2b_connect` 库的 RPC streaming，对于 Code Interpreter 则使用 HTTP streaming。

这种分层设计的原因在于关注点分离。沙箱内部的 envd 负责高效的进程管理和输出收集，它可以针对本地 IPC 场景做优化；而 SDK 到沙箱的通信需要跨越网络边界，需要处理认证、加密、超时等网络层面的问题。

### 核心流程

E2B 双层流式架构的数据流全景：

```
+------------------+
|   进程命令流      |     RPC Streaming
|   (Commands)     |
|                  |
| SDK              |    Connect RPC      envd           子进程
|  on_stdout() <---+<-- protobuf <------ pipe <-------- stdout
|  on_stderr() <---+<-- protobuf <------ pipe <-------- stderr
+------------------+

+------------------+
|  Code Interpreter|     HTTP Streaming
|  流              |
|                  |
| SDK              |    HTTP/JSON        envd           Jupyter
|  on_stdout() <---+<-- JSON line <----- Kernel <------ execute
|  on_result() <---+<-- JSON line <----- protocol       result
|  on_error()  <---+<-- JSON line <-----                error
+------------------+
```

### 设计取舍：为什么 Code Interpreter 使用 HTTP Streaming 而非复用 RPC

统一使用 RPC Streaming 可以减少协议复杂度，但 E2B 为 Code Interpreter 选择 HTTP Streaming 的原因：

- **输出语义更丰富**：Code Interpreter 的输出不仅有文本流，还有结构化的 `Result`（含多 MIME 类型）、`ExecutionError`（含堆栈跟踪）等复杂对象。JSON 编码提供了足够的灵活性来表示这些异构数据，而 protobuf schema 的变更需要重新编译。
- **调试友好**：HTTP streaming 的每一行都是可读的 JSON，可以用 `curl` 直接调试；protobuf 二进制流需要专用工具解码。
- **Jupyter 协议对齐**：Jupyter Kernel 的输出天然是 JSON 消息，直接用 HTTP streaming 转发避免了 JSON -> protobuf -> JSON 的双重转换。
- **代价**：JSON 编码的体积大于 protobuf（尤其是二进制数据如图像需要 base64 编码），但 Code Interpreter 场景下主要是文本输出，差异可以接受。

## 进程输出的事件模型

当通过 `Commands` 类（位于 `packages/python-sdk/e2b/sandbox_async/commands/command.py`）执行命令时，SDK 与 envd 之间建立了一个异步事件流。`_start()` 方法将用户命令包装为 bash 调用（`/bin/bash -l -c {cmd}`），发送 `StartRequest` 到 `ProcessClient`。

返回的是一个异步事件迭代器，事件按时间顺序到达：

- **启动确认事件**：携带进程 PID 等元数据
- **输出事件**：每一块 stdout 或 stderr 数据作为独立事件
- **退出事件**：包含进程退出状态码

`AsyncCommandHandle` 负责消费这个事件流。它从迭代器中逐个读取事件，根据事件类型分发到 `on_stdout` 或 `on_stderr` 回调函数。这种设计让调用方可以选择自己感兴趣的事件类型，忽略其他。

## 回调机制的设计

E2B SDK 的回调接口遵循"可选介入"原则。`run()` 方法接受 `on_stdout` 和 `on_stderr` 两个可选的回调参数：

```python
result = await sandbox.commands.run(
    "echo hello && echo error >&2",
    on_stdout=lambda msg: print(f"stdout: {msg}"),
    on_stderr=lambda msg: print(f"stderr: {msg}")
)
```

如果不提供回调，输出仍然会被收集到最终的 `CommandResult` 中——不会丢失任何数据。这一设计决策至关重要：回调是为了实时性，而非替代最终结果。开发者可以同时获得实时反馈和完整的执行结果。

对于 Code Interpreter 场景，回调种类更加丰富，包括 `on_stdout`、`on_stderr`、`on_result` 和 `on_error` 四种类型，对应 `OutputMessage`、`Result` 和 `ExecutionError` 等数据结构。

## HTTP Streaming 与 Code Interpreter

Code Interpreter 的流式输出采用了与进程命令不同的传输机制——HTTP streaming。当 `run_code()` 向 `/execute` 端点发送 POST 请求后，服务端保持连接打开，逐行推送执行输出。

每一行输出是一个 JSON 编码的事件，由 `async_parse_output()`（在 `models.py` 中定义）解析。解析函数识别事件类型，填充 `Execution` 对象的相应字段，并触发对应的回调处理器。

为什么 Code Interpreter 使用 HTTP streaming 而不是复用进程命令的 RPC 通道？因为 Code Interpreter 的输出语义更加丰富——它不仅有文本流，还有结构化的执行结果、图像数据和错误对象。HTTP streaming 配合 JSON 编码，提供了足够的灵活性来传输这些异构数据。

## 连接保活与超时处理

长时间运行的命令需要特别处理连接保活。SDK 在 RPC 请求中注入 `KEEPALIVE_PING_HEADER`，设置心跳间隔（以秒为单位）。这确保即使进程长时间没有输出，底层连接也不会因为中间代理或负载均衡器的超时策略而被断开。

同时，每个命令执行都可以配置独立的超时时间。超时不仅作用于命令本身的执行时长，也影响等待输出的最大时间。当超时触发时，SDK 会抛出 `TimeoutException`，而非静默挂起。

## 前台与后台模式

`Commands.run()` 方法通过重载签名支持两种模式。前台模式等待进程完成后返回 `CommandResult`，适合短时任务；后台模式立即返回 `AsyncCommandHandle`，调用方可以持续监听输出、主动发送输入，或在适当时候杀死进程。

后台模式对于交互式场景尤为重要。例如启动一个长时间运行的开发服务器时，调用方需要在读取初始输出后继续执行其他操作，而不是阻塞等待一个永远不会自行退出的进程。

## PTY 支持

除了标准的命令执行，SDK 还在 `pty.py` 中提供了伪终端（PTY）支持。PTY 模式模拟交互式终端会话，支持需要 TTY 的程序（如 `vim`、`top` 等），并正确处理终端控制序列。PTY 会话同样通过 envd 的 RPC 机制实现流式数据传输。

## 本章小结

E2B 的流式架构是一个精心分层的设计：沙箱内部的 envd 通过 RPC 高效收集进程输出，SDK 层通过 RPC streaming 或 HTTP streaming 将数据实时传递给调用方。回调机制遵循"可选介入"原则，不提供回调也不会丢失数据。`KEEPALIVE_PING_HEADER` 的心跳机制保障了长时间执行的连接稳定性。前台/后台双模式和 PTY 支持则覆盖了从简单脚本到交互式终端的全部使用场景。这套架构让"代码执行即实时可观测"成为了现实。
