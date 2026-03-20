# 第17章 可观测性与调试

> "You can't manage what you can't measure." — Peter Drucker

## 为什么可观测性对沙箱系统至关重要

沙箱系统的调试难度远超普通 Web 应用。每个沙箱都是一个短暂存在的微虚拟机，它可能在几秒到几小时之间被创建和销毁，出现问题时往往"现场"已经不存在了。更复杂的是，一个完整的沙箱操作跨越了多个系统边界——从 SDK 发起请求，经过 API 服务器，到 Orchestrator 创建虚拟机，再到 envd 守护进程执行具体操作。任何一个环节的故障都可能导致用户观察到的异常。

E2B 的可观测性设计覆盖三大支柱：**日志（Logging）**、**指标（Metrics）** 和 **追踪（Tracing）**。这三者的结合使得开发者和运维人员能够从不同角度理解系统的行为。

## envd：沙箱内的观测哨兵

envd 守护进程（`packages/envd`）运行在每个沙箱内部，是沙箱内可观测性的核心。它的 `internal/logs` 模块负责收集沙箱内的日志数据，包括进程的 stdout/stderr 输出和系统级日志。

为什么日志收集要放在 envd 而非虚拟机外部？这是一个重要的设计决策。从虚拟机外部（如通过 Firecracker 的 vsock 接口）收集日志虽然不依赖沙箱内的任何组件，但它无法获取进程级别的细粒度信息。envd 运行在沙箱内部，可以直接 attach 到每个用户进程的标准输出流，提供行级别的日志数据。

SDK 端提供了订阅沙箱日志的能力。当开发者调用进程执行相关的 API 时，SDK 通过 WebSocket 连接实时接收 envd 推送的日志流。这种流式设计确保了日志的实时性——开发者不需要等到进程结束才能看到输出。

```python
# Python SDK 中订阅进程输出的模式
sandbox = Sandbox.create()
process = sandbox.process.start("long-running-command")
for line in process.iter_lines():
    print(line)  # 实时获取输出
```

## SDK 中的调试模式

两个 SDK（`packages/python-sdk` 和 `packages/js-sdk`）都提供了 verbose/debug 模式。在 Python SDK 中，可以通过配置 `connection_config.py` 中定义的连接参数来启用详细日志；在 JS SDK 中，`connectionConfig.ts` 提供了类似的配置入口。

开启 debug 模式后，SDK 会输出所有 HTTP 请求和 WebSocket 消息的详细信息，包括请求头、请求体、响应状态码和响应时间。这对于排查"沙箱创建失败"或"文件写入超时"等问题至关重要——开发者可以直接看到是哪个网络请求出了问题。

SDK 的 `errors.ts`（JS）和 `exceptions.py`（Python）模块定义了结构化的错误类型。E2B 没有使用通用的 `Error` 或 `Exception`，而是为不同的失败场景定义了专门的异常类（如超时、认证失败、沙箱不存在等）。这让开发者能在 catch 块中做精确的错误处理，而非依赖错误消息的字符串匹配。

## 请求追踪：从 SDK 到 microVM

在分布式系统中，追踪一个请求的完整生命周期是排查问题的关键。E2B 基础设施集成了 OpenTelemetry（OTel），通过 `packages/otel-collector` 收集整个调用链路的追踪数据。

一个典型的追踪链路如下：

```
SDK → API Server → Orchestrator → Firecracker/envd
```

API 服务器的 `packages/api/internal/metrics` 模块在处理每个请求时生成 span，记录请求的耗时和状态。当 API 服务器调用 Orchestrator 的 gRPC 接口创建沙箱时，trace context 通过 gRPC metadata 传递，确保整条链路可以被串联起来。

Orchestrator（`packages/orchestrator/internal/metrics`）也生成自己的 span，记录 Firecracker microVM 的启动耗时、快照恢复时间、网络配置耗时等细粒度指标。这些数据对于性能优化（参见第 19 章）极为重要。

### 核心流程

一次沙箱创建请求的分布式追踪链路：

```
SDK                    API Server              Orchestrator           envd
 |                         |                        |                  |
 | trace_id: abc123        |                        |                  |
 | span: sdk.create        |                        |                  |
 +------------------------>|                        |                  |
 |                         | span: api.create       |                  |
 |                         | (parent: sdk.create)   |                  |
 |                         |                        |                  |
 |                         | gRPC metadata:          |                  |
 |                         | traceparent=abc123      |                  |
 |                         +----------------------->|                  |
 |                         |                        | span: orch.      |
 |                         |                        |   create_vm      |
 |                         |                        |                  |
 |                         |                        | span: orch.      |
 |                         |                        |   restore_       |
 |                         |                        |   snapshot       |
 |                         |                        |   (50-150ms)     |
 |                         |                        |                  |
 |                         |                        +----------------->|
 |                         |                        |                  | span: envd.
 |                         |                        |                  |   ready
 |                         |                        |<-----------------+
 |                         |<-----------------------+                  |
 |<------------------------+                        |                  |
 |                                                                     |
 | 完整 trace 可在 OTel 后端可视化                                       |
 | 总耗时 = api(10ms) + orch(80ms) + snapshot(100ms) + envd(30ms)     |
```

### 设计取舍：为什么日志收集放在 envd 内部而非 VM 外部

从 VM 外部（通过 Firecracker vsock 或串口）收集日志是一种不依赖沙箱内组件的方案。E2B 选择在 envd 内部收集的原因：

- **进程级粒度**：envd 可以直接 attach 到每个用户进程的 stdout/stderr 管道，提供行级别的日志数据。外部收集只能获取 VM 级别的串口输出，无法区分不同进程。
- **结构化数据**：envd 可以为每条日志添加进程 ID、时间戳、输出类型等元数据。外部收集得到的是原始字节流，需要额外的解析逻辑。
- **实时推送**：envd 通过已建立的 RPC 连接即时推送日志，延迟极低。外部收集需要额外的通道（vsock 配置或串口轮询）。
- **代价**：envd 崩溃会导致日志收集中断。E2B 通过 envd 的健壮性设计（Go 语言的 panic recovery、进程监控）来缓解这一风险。

## 指标采集与监控

E2B 的 `packages/orchestrator/internal/metrics` 模块负责暴露关键的运行时指标：

- **沙箱创建延迟**：从收到请求到沙箱就绪的时间，按模板和节点维度聚合
- **活跃沙箱数量**：当前正在运行的沙箱总数，用于容量规划
- **沙箱生命周期**：从创建到销毁的时长分布，反映用户的使用模式
- **API 请求速率与错误率**：API 层面的健康指标

Orchestrator 的 `internal/healthcheck` 模块提供了存活探针（liveness probe）和就绪探针（readiness probe），供 Nomad 调度框架进行节点健康检测。如果某个 Orchestrator 实例的健康检查失败，Nomad 会将流量从该节点移走，确保整体服务可用性。

## 常见问题排查指南

基于系统的可观测性能力，以下是排查常见问题的思路：

**沙箱创建超时**：首先检查 API 服务器日志中是否有 Orchestrator 的 gRPC 调用超时记录。如果有，进一步检查 Orchestrator 的指标——是否因为节点资源不足导致无法分配新的 microVM。

**进程执行无响应**：确认 envd 是否正常运行。SDK debug 模式可以显示 WebSocket 连接的状态。如果 WebSocket 已建立但没有数据返回，问题可能出在沙箱内的进程挂起，而非网络链路。

**间歇性连接失败**：检查 `packages/orchestrator/internal/proxy` 模块的日志。proxy 组件负责将 SDK 的连接路由到正确的沙箱实例，DNS 解析延迟或路由表更新延迟都可能导致短暂的连接失败。

## 本章小结

E2B 的可观测性体系覆盖了从 SDK 到基础设施的完整链路。envd 作为沙箱内的日志收集器提供进程级别的可见性，OpenTelemetry 集成实现了跨服务的分布式追踪，结构化的错误类型让 SDK 开发者能精确定位问题。这套体系的设计原则是"层层可观测"——无论问题出现在哪个层面，都应该有对应的数据源可供分析。可观测性不是事后添加的特性，而是系统可靠性的基石。
