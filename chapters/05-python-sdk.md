# 第5章 Python SDK 设计

> "Make the easy things easy and the hard things possible." — Larry Wall

## 整体结构

E2B 的 Python SDK 位于主仓库的 `packages/python-sdk/` 目录，发布为 PyPI 上的 `e2b` 包。项目使用 Poetry 进行依赖管理，要求 Python 3.10 或更高版本。让我们从目录结构开始，理解这个 SDK 的设计思路。

```
packages/python-sdk/
├── e2b/
│   ├── __init__.py
│   ├── connection_config.py    # 连接配置
│   ├── exceptions.py           # 异常定义
│   ├── api/                    # API 客户端（自动生成）
│   ├── envd/                   # envd 通信层
│   ├── sandbox/                # 沙箱核心逻辑
│   ├── sandbox_async/          # 异步沙箱实现
│   ├── sandbox_sync/           # 同步沙箱实现
│   ├── template/               # 模板管理核心
│   ├── template_async/         # 异步模板管理
│   └── template_sync/          # 同步模板管理
├── e2b_connect/                # 连接辅助模块
├── tests/                      # 测试套件
├── scripts/                    # 工具脚本
└── pyproject.toml              # 项目配置
```

这个结构中最显眼的特征是 **sync/async 的对称设计**。`sandbox_sync/` 和 `sandbox_async/` 提供了完全对等的功能接口，分别面向同步和异步编程模型。这种设计决策的背后是 Python 社区的一个长期痛点：async/await 生态与同步代码之间的"颜色问题"（function coloring problem）。E2B 通过维护两套实现来解决这个问题，确保无论开发者使用哪种编程风格都能获得一等公民的体验。

## Sandbox 类的 Python 实现

Python SDK 中的 `Sandbox` 主类定义在 `e2b/sandbox_sync/main.py`（同步版本）和 `e2b/sandbox_async/main.py`（异步版本）。以同步版本为例，它的核心接口包括：

```python
from e2b_code_interpreter import Sandbox

# 创建沙箱 — 使用上下文管理器
with Sandbox.create() as sandbox:
    # 执行代码
    execution = sandbox.run_code("import os; print(os.getcwd())")
    print(execution.text)

    # 文件系统操作
    sandbox.filesystem.write("/tmp/hello.txt", "Hello, E2B!")
    content = sandbox.filesystem.read("/tmp/hello.txt")
```

`Sandbox` 类的设计遵循了**组合优于继承**的原则。文件系统操作通过 `sandbox.filesystem` 访问，命令执行通过 `sandbox.commands` 访问，Git 操作通过 `sandbox.git` 访问。每个子系统都是独立的模块：

```
sandbox_sync/
├── commands/       # 进程与命令管理
├── filesystem/     # 文件读写、目录操作、文件监视
├── git.py          # Git 仓库操作
├── main.py         # Sandbox 主类定义
├── sandbox_api.py  # 底层 API 调用
└── paginator.py    # 分页结果处理
```

为什么 Sandbox 类不直接包含所有方法，而是通过命名空间式的属性（如 `sandbox.filesystem`）组织？这是因为沙箱的能力范围很广——文件操作、进程管理、网络配置、Git 集成——如果所有方法都平铺在一个类上，API 将变得臃肿且难以发现。通过子对象的方式组织，IDE 的自动补全可以更好地引导开发者。

## 异步支持

异步版本的 Sandbox 位于 `e2b/sandbox_async/`，提供了完全对等的 async/await 接口：

```python
from e2b_code_interpreter import AsyncSandbox

async with await AsyncSandbox.create() as sandbox:
    execution = await sandbox.run_code("print('async!')")
    print(execution.text)
```

异步版本的目录结构与同步版本一一对应，但多了一个 `utils.py` 模块，用于处理异步编程中特有的工具函数（如事件循环管理、并发控制等）。

E2B 选择维护两套独立实现而非使用 `asyncio.to_thread()` 包装的方式，这是一个有意为之的权衡。虽然维护两套代码增加了工作量，但它避免了同步包装异步（或反之）带来的性能损失和语义差异。对于一个基础设施 SDK 来说，这种严谨是必要的。

## API 调用封装与代码生成

`e2b/api/` 目录包含自动生成的 API 客户端代码。这些代码从 `spec/` 目录中的 API 规范生成，使用了 `datamodel-code-generator`（可在 `pyproject.toml` 的开发依赖中看到）。

这种代码生成策略的好处是三重的：

1. **一致性**：Python SDK 和 JavaScript SDK 从同一份规范生成，行为必然一致
2. **减少错误**：手动编写 HTTP 请求容易出现拼写错误、类型不匹配等问题
3. **快速迭代**：API 变更只需修改规范文件，重新生成即可同步到所有 SDK

## 连接管理

SDK 的连接管理是一个值得关注的领域。`connection_config.py` 中的 `ConnectionConfig` 类集中管理所有连接参数，并提供了多层次的配置策略：

1. **环境变量**（最低优先级）：`E2B_API_KEY`、`E2B_DOMAIN` 等
2. **构造函数参数**（最高优先级）：显式传入的值覆盖环境变量

SDK 使用 `httpx` 作为 HTTP 客户端库。选择 httpx 而非更流行的 `requests` 库，是因为 httpx 原生支持异步操作（`httpx.AsyncClient`），同时也提供同步接口（`httpx.Client`）。这与 SDK 的 sync/async 对称设计完美契合。`httpx` 还提供了连接池、HTTP/2 支持和更现代的 API 设计。

对于与 envd 的 gRPC 通信，SDK 依赖 `protobuf>=4.21.0` 进行消息序列化。Protobuf 的版本下限设置在 4.21.0，这是 protobuf 从 3.x 到 4.x 大版本升级后的稳定版本，确保了与现代 gRPC 工具链的兼容性。

### 核心流程

Python SDK 处理一次 `run_code()` 调用的内部流程：

```
开发者代码                  Python SDK 内部                    envd (VM 内)
    |                           |                               |
    | sandbox.run_code("x=1")   |                               |
    +-------------------------->|                               |
    |                           | 1. 序列化为 protobuf          |
    |                           | 2. 通过 gRPC 发送             |
    |                           +------------------------------>|
    |                           |                               | 3. fork 子进程
    |                           |                               | 4. 执行代码
    |                           |    5. 流式返回 stdout/stderr   |
    |                           |<------------------------------+
    |                           | 6. 解析事件流                  |
    |                           | 7. 触发 on_stdout 回调         |
    |                           | 8. 累积完整结果                |
    |   返回 CommandResult      |                               |
    |<--------------------------+                               |
```

### 模块关系

Python SDK 内部模块的组合方式：

```
+------------------------------------------------------------------+
|                    Sandbox (主类, main.py)                         |
|                                                                  |
|  +-----------------+  +-----------------+  +------------------+  |
|  | sandbox.        |  | sandbox.        |  | sandbox.         |  |
|  | filesystem      |  | commands        |  | git              |  |
|  | (filesystem/)   |  | (commands/)     |  | (git.py)         |  |
|  +--------+--------+  +--------+--------+  +--------+---------+  |
|           |                    |                     |            |
|  +--------+--------------------+---------------------+--------+  |
|  |              envd 通信层 (e2b/envd/)                        |  |
|  |  +------------------+  +-------------------+               |  |
|  |  | rpc.py (gRPC)    |  | api.py (HTTP)     |               |  |
|  |  +------------------+  +-------------------+               |  |
|  +------------------------------------------------------------+  |
|  |              连接配置 (connection_config.py)                  |  |
|  |  API Key | Domain | Timeout | Proxy                        |  |
|  +------------------------------------------------------------+  |
+------------------------------------------------------------------+
```

### 设计取舍：为什么维护 sync/async 两套实现

维护两套几乎相同的代码显然增加了工程负担。E2B 否定了以下替代方案：

- **只提供 async 版本 + `asyncio.run()` 包装**：在已有事件循环的环境（如 Jupyter Notebook、Django async view）中会抛出 "cannot run nested event loop" 错误，体验极差。
- **使用 `asyncio.to_thread()` 将同步调用包装为异步**：引入线程池开销，且无法利用异步 I/O 的并发优势（如同时监听多个沙箱的输出流）。
- **使用代码生成从一份源码产出 sync/async 两版**：虽然理论上可行，但 Python 的 async 语义（`async with`、`async for`、`await`）与同步代码的差异不仅仅是关键字替换，还涉及错误处理和资源管理的细微差别，自动生成容易引入难以调试的 bug。
- **最终选择**：手动维护两套实现，通过严格的测试覆盖确保行为一致。代价是代码重复，收益是两种编程模型都获得一等公民级别的支持。

## 错误处理模式

`e2b/exceptions.py` 定义了 SDK 的异常层次结构。E2B 的错误处理遵循 Python 社区的惯例——使用异常而非返回值表示错误。SDK 将底层的 HTTP 错误、gRPC 错误和超时错误转化为有意义的领域异常，使得开发者可以精确地处理不同类型的故障。

默认的请求超时为 60 秒（`REQUEST_TIMEOUT = 60`），这个值的选择考虑了沙箱创建可能涉及的冷启动延迟。保活 ping 间隔为 50 秒（`KEEPALIVE_PING_INTERVAL_SEC = 50`），确保长时间运行的连接不会因为中间代理或负载均衡器的空闲超时而被断开。

## 分页与数据量管理

`paginator.py` 的存在表明 SDK 需要处理可能返回大量数据的 API 响应。文件系统的目录列表、进程列表等操作可能返回大量条目，分页器提供了一种惰性加载的方式，避免一次性加载所有数据造成的内存压力。

这种设计在 AI Agent 场景下特别重要：Agent 可能会操作包含数千文件的目录，或者监视大量并发进程。分页机制确保了 SDK 在这些极端场景下的稳定性。

## 典型使用模式

综合以上设计，E2B Python SDK 支持以下典型的使用模式：

```python
from e2b_code_interpreter import Sandbox

# 模式一：一次性执行
with Sandbox.create() as sbx:
    result = sbx.run_code("print(sum(range(100)))")

# 模式二：持久沙箱
sbx = Sandbox.create()
sandbox_id = sbx.sandbox_id
# ... 稍后在其他地方 ...
sbx = Sandbox.connect(sandbox_id)
sbx.run_code("print('reconnected!')")
sbx.close()

# 模式三：文件操作
with Sandbox.create() as sbx:
    sbx.filesystem.write("/app/data.csv", csv_content)
    result = sbx.run_code("import pandas; df = pandas.read_csv('/app/data.csv')")
```

每种模式背后，SDK 都在透明地管理连接、认证、序列化和错误恢复。开发者只需要关注业务逻辑。

## 本章小结

E2B 的 Python SDK 在设计上做出了多个值得学习的决策：sync/async 对称实现解决了 Python 的"函数颜色"问题；组合式的 API 设计（`sandbox.filesystem`、`sandbox.commands`）保持了接口的清晰度；API 优先的代码生成确保了多语言一致性；httpx + protobuf 的技术选型兼顾了同步异步场景和高效通信。这些设计选择共同构成了一个简洁而强大的开发者界面，让 AI Agent 开发者能够专注于业务逻辑而非基础设施细节。
