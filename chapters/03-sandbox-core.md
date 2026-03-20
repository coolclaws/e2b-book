# 第3章 Sandbox 核心抽象

> "Simplicity is prerequisite for reliability." — Edsger W. Dijkstra

## Sandbox：一切交互的起点

在 E2B 的整个架构中，`Sandbox` 类是开发者接触到的最重要的抽象。无论你使用 Python SDK 还是 JavaScript SDK，所有操作都围绕 Sandbox 对象展开——创建沙箱、执行代码、读写文件、管理进程。从设计模式的角度看，Sandbox 是一个 **Facade（外观）模式**的典型应用：它将底层复杂的虚拟机管理、网络通信、进程控制封装在一个简洁的接口背后。

这个设计选择的背后有一个深刻的洞察：AI Agent 开发者不应该需要理解 Firecracker、gRPC 或微虚拟机的概念。他们需要的只是"一个可以安全执行代码的地方"。Sandbox 类正是这个"地方"的编程表示。

## Sandbox 与微虚拟机的映射

每个 Sandbox 实例在逻辑上对应一个正在运行的 Firecracker 微虚拟机。当开发者调用 `Sandbox.create()` 时，以下事情依次发生：

1. SDK 向 E2B API Server 发送创建请求
2. API Server 验证认证信息和配额
3. Orchestrator 从模板快照恢复或创建一个新的 Firecracker 微虚拟机
4. 微虚拟机内的 envd 守护进程启动并就绪
5. SDK 收到沙箱 ID 和连接信息
6. SDK 建立与 envd 的通信通道

整个过程在毫秒到秒级别完成，取决于模板类型和当前负载。

## 核心接口：create、connect、close

Sandbox 的生命周期由三个核心操作定义：

**create** 是最常用的入口。它创建一个全新的沙箱实例，返回一个可以立即使用的 Sandbox 对象。在 Python SDK 中，它支持上下文管理器模式：

```python
from e2b_code_interpreter import Sandbox

# 上下文管理器自动处理资源清理
with Sandbox.create() as sandbox:
    result = sandbox.run_code("print('Hello from sandbox')")
```

为什么选择 `create()` 作为静态方法而不是 `__init__`？这是因为沙箱的创建涉及网络 I/O（API 调用），将其设为显式的工厂方法使得异步版本的实现更加自然，也让调用者清楚地知道这是一个可能失败的操作。

**connect** 允许开发者连接到一个已经存在的沙箱。这在多个场景下非常有用：重新连接到断开的沙箱、在不同的代码路径中共享同一个沙箱、实现长时间运行的 Agent 工作流。connect 只需要沙箱 ID 就能恢复连接。

**close**（或在上下文管理器中自动调用）销毁沙箱并释放资源。这是一个幂等操作——多次调用 close 不会产生错误。这种设计简化了错误处理逻辑，开发者不需要跟踪沙箱是否已经被关闭。

## 沙箱 ID 与连接配置

每个沙箱在创建时会被分配一个唯一的沙箱 ID，这是在整个系统中标识沙箱的关键。SDK 通过 `ConnectionConfig` 类（定义在 `packages/python-sdk/e2b/connection_config.py`）管理连接参数。

`ConnectionConfig` 包含以下关键配置：

- **api_key**：认证凭证，通常从 `E2B_API_KEY` 环境变量读取
- **domain**：API 域名配置
- **api_url**：自定义 API 端点（用于自托管场景）
- **request_timeout**：请求超时时间，默认 60 秒
- **sandbox_url**：沙箱直连地址
- **proxy**：网络代理配置
- **debug**：调试模式开关

这个配置类的设计体现了**约定优于配置**的原则。大多数参数都有合理的默认值或从环境变量自动读取，开发者通常只需要设置 API Key 就能开始使用。但对于高级场景（如自托管部署、企业代理环境），所有参数都可以显式覆盖。

`ConnectionConfig` 还定义了几个常量值得关注：`REQUEST_TIMEOUT` 为 60 秒，`KEEPALIVE_PING_INTERVAL_SEC` 为 50 秒。保活 ping 的间隔设置为 50 秒而非常见的 30 秒，这是一个经过权衡的选择——既要保持连接活跃，又要减少不必要的网络开销。HTTP 头 `Keepalive-Ping-Interval` 让服务端知道客户端的保活策略。

## SDK 与沙箱的通信机制

SDK 与沙箱之间的通信经过两条路径：

**控制平面**（Control Plane）：SDK 通过 HTTP/REST 与 E2B API Server 通信，处理沙箱的创建、列表、销毁等管理操作。这些请求使用 `httpx` 库发送（在 Python SDK 中），支持连接池和自动重试。

**数据平面**（Data Plane）：SDK 与沙箱内的 envd 守护进程直接通信，处理代码执行、文件操作等数据密集型操作。这条路径使用 gRPC 协议，并通过 protobuf 进行序列化。在 Python SDK 的依赖中可以看到 `protobuf>=4.21.0`，这正是 gRPC 通信的基础。

这种**控制平面与数据平面分离**的架构是分布式系统中的经典模式。它的好处是显而易见的：管理操作（低频、需要认证）和数据操作（高频、需要低延迟）可以独立扩展和优化。API Server 可以集中处理认证和计费逻辑，而数据流则直接在 SDK 和沙箱之间传输，避免了不必要的中间跳转。

### 核心流程

Sandbox 对象的完整生命周期流程如下：

```
  Sandbox.create()          Sandbox.connect(id)
       |                          |
       v                          v
+------+------+           +------+------+
| SDK 构造     |           | SDK 重连    |
| HTTP POST   |           | 验证沙箱 ID  |
| /sandboxes  |           | 恢复 RPC    |
+------+------+           +------+------+
       |                          |
       v                          v
+------+--------------------------+------+
|       活跃 Sandbox 实例                 |
|  +----------------------------------+  |
|  | 控制平面 (HTTP/REST)              |  |
|  |  - 超时管理                       |  |
|  |  - 沙箱信息查询                   |  |
|  |  - 生命周期操作                   |  |
|  +----------------------------------+  |
|  | 数据平面 (gRPC/Connect RPC)       |  |
|  |  - sandbox.filesystem.*          |  |
|  |  - sandbox.commands.*            |  |
|  |  - sandbox.pty.*                 |  |
|  +----------------------------------+  |
+------+---------------------------------+
       |
       v
  sandbox.close() / 上下文管理器退出
       |
       v
  +----+----+
  | 资源释放 |
  | VM 销毁  |
  +---------+
```

### 设计取舍：控制平面与数据平面分离

将管理操作和数据操作合并到同一通道（全部走 HTTP 或全部走 gRPC）会简化架构，但 E2B 选择分离的理由是：

- **独立扩展**：API Server 可以水平扩展以应对创建/销毁请求的突发流量，而数据平面是 SDK 与沙箱的点对点直连，不经过中心节点，天然支持高并发。
- **延迟特性不同**：管理操作是低频请求（创建沙箱可能每分钟几次），可接受较高延迟；数据操作是高频请求（代码执行输出可能每秒数十条），需要最低延迟。
- **故障隔离**：API Server 短暂不可用不影响已建立连接的沙箱操作；反过来，单个沙箱的 envd 崩溃也不影响 API Server 的全局服务。

## Sandbox 的模块化组合

查看 Python SDK 的目录结构，可以发现 Sandbox 的功能被拆分为多个子模块：

```
e2b/sandbox_sync/
├── commands/       # 命令执行
├── filesystem/     # 文件系统操作
├── git.py          # Git 操作
├── main.py         # Sandbox 主类
├── sandbox_api.py  # API 调用封装
└── paginator.py    # 分页工具
```

这种模块化的组织方式意味着 Sandbox 类并不是一个巨大的上帝类（God Class）。文件系统操作、命令执行、Git 集成等功能各自独立实现，然后通过组合的方式注入到 Sandbox 主类中。这使得每个模块可以独立测试和演进，同时保持了 Sandbox 对外接口的统一性。

## 本章小结

Sandbox 类是 E2B 架构中最重要的抽象层。它将微虚拟机的复杂性封装在 create/connect/close 三个核心操作中，通过 ConnectionConfig 管理连接细节，并利用控制平面与数据平面分离的架构实现高效通信。模块化的内部结构确保了代码的可维护性。理解 Sandbox 抽象是理解 E2B 整体设计的关键——它不仅是一个 API 封装，更是一种"AI Agent 执行环境"概念的编程表达。
