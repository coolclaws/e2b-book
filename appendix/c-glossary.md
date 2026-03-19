# 附录C 名词解释

> 本附录收录了全书中出现的核心术语，按逻辑分类排列。每个术语附有简明定义和在 E2B 系统中的具体含义。

## 核心概念

**Sandbox（沙箱）**
E2B 中的基本执行单元。每个 Sandbox 是一个运行在 Firecracker microVM 中的隔离 Linux 环境，拥有独立的内核、文件系统和网络栈。Sandbox 按需创建、用完销毁，为 AI 生成的代码提供安全的运行空间。

**Template（模板）**
Sandbox 的蓝图。Template 定义了 Sandbox 的初始环境状态——安装了哪些软件包、预置了哪些文件、配置了哪些环境变量。用户通过 Dockerfile 定义 Template，E2B 将其构建为 VM 快照，后续创建 Sandbox 时从该快照恢复。

**Snapshot（快照）**
Firecracker microVM 在某个时刻的完整状态（内存 + 设备状态）的序列化。E2B 利用快照实现亚秒级的 Sandbox 创建——恢复快照比重新引导内核快一个数量级。参见第 14 章和第 19 章。

**CodeInterpreter（代码解释器）**
E2B 提供的高级抽象，封装了 Sandbox 中的代码执行能力。CodeInterpreter 支持执行 Python 代码并返回结构化结果（文本、图表、错误信息），是与 AI 框架集成时最常用的接口。

**Keep-alive（保活）**
Sandbox 的超时续期机制。默认情况下 Sandbox 在一段时间无活动后会被自动销毁，通过设置 keep-alive 时间可以延长其存活周期。这在 AI Agent 的多轮对话场景中尤为重要——Agent 在等待 LLM 推理时 Sandbox 不应被回收。

## 基础设施组件

**Firecracker**
由 Amazon Web Services 开源的轻量级虚拟化技术。Firecracker 基于 KVM 构建，用 Rust 编写，专为运行大量短暂微虚拟机而设计。它是 AWS Lambda 和 AWS Fargate 的底层引擎，也是 E2B Sandbox 隔离的核心技术。代码约 5 万行，攻击面远小于传统 VMM（如 QEMU）。

**microVM（微虚拟机）**
由 Firecracker 创建的轻量级虚拟机。与传统 VM 相比，microVM 启动更快、资源开销更低，但仍提供硬件级别的隔离保证。每个 E2B Sandbox 本质上就是一个 microVM。

**envd（环境守护进程）**
运行在每个 Sandbox 内部的守护进程，位于 `packages/envd`。envd 是 SDK 与 Sandbox 之间的桥梁——SDK 的所有操作（执行代码、读写文件、启动进程）最终都由 envd 在 Sandbox 内部执行。它通过 gRPC/WebSocket 接口接收指令并返回结果。

**Orchestrator（编排器）**
E2B 的核心基础设施组件，位于 `packages/orchestrator`。Orchestrator 负责 Sandbox 的完整生命周期管理——创建、暂停、恢复、销毁。它通过 gRPC 接口（定义在 `orchestrator.proto`）与 API Server 通信，调用 Firecracker 创建和管理 microVM。

**API Server（API 服务器）**
E2B 的对外接口层，位于 `packages/api`。所有 SDK 请求首先到达 API Server，经过认证鉴权后被路由到 Orchestrator 或直接转发到 envd。API Server 还负责团队管理、计费数据收集等业务逻辑。

**Nomad**
HashiCorp 开发的工作负载编排工具。E2B 使用 Nomad 在集群中调度 Orchestrator 实例和管理计算节点。Nomad 决定在哪台物理机上创建新的 Sandbox，并监控节点的健康状态。

**Consul**
HashiCorp 开发的服务发现与配置管理工具。E2B 基础设施使用 Consul 实现服务注册与发现——API Server 通过 Consul 找到可用的 Orchestrator 实例。

## 通信协议

**gRPC**
Google 开发的高性能 RPC 框架，基于 HTTP/2 和 Protocol Buffers。E2B 内部服务之间（API Server ↔ Orchestrator、Orchestrator ↔ Template Manager）使用 gRPC 通信，它比 REST API 具有更低的延迟和更强的类型安全性。

**WebSocket**
全双工通信协议。SDK 与 envd 之间使用 WebSocket 进行实时数据传输——进程输出流、终端交互、日志订阅等需要双向实时通信的场景都依赖 WebSocket。

**Protocol Buffers（protobuf）**
Google 开发的数据序列化格式。E2B 的 gRPC 接口使用 protobuf 定义消息格式（如 `orchestrator.proto`、`chunks.proto`），它比 JSON 更紧凑且具有严格的类型定义。

## 安全相关

**KVM（Kernel-based Virtual Machine）**
Linux 内核内置的虚拟化模块。KVM 将 Linux 变成一个 hypervisor，利用 CPU 的硬件虚拟化扩展（Intel VT-x / AMD-V）提供虚拟机隔离。Firecracker 基于 KVM 构建。

**jailer**
Firecracker 提供的安全组件，用于限制 VMM 进程本身的权限。jailer 使用 seccomp-bpf 过滤系统调用、使用 cgroup 限制资源、以非特权用户运行 VMM，构成纵深防御的一部分。

**seccomp-bpf**
Linux 内核的安全机制，允许进程定义一个系统调用白名单，阻止所有未列入白名单的系统调用。Firecracker 的 jailer 使用 seccomp-bpf 将 VMM 进程的系统调用限制在最小必要集合。

## 可观测性

**OpenTelemetry（OTel）**
开源的可观测性框架，提供 tracing、metrics 和 logging 的统一标准。E2B 通过 `packages/otel-collector` 集成 OpenTelemetry，实现跨服务的分布式追踪。

**ClickHouse**
高性能的列式数据库，专为实时分析设计。E2B 使用 ClickHouse（`packages/clickhouse`）存储使用量数据和分析指标，其列式存储结构特别适合大规模时序数据的聚合查询。

## SDK 相关

**API Key**
访问 E2B 服务的凭证，格式为 `e2b_` 前缀加随机字符串。API Key 关联到 Team，用于认证和计费。建议通过环境变量 `E2B_API_KEY` 配置，避免在代码中硬编码。

**AsyncSandbox**
Python SDK 提供的异步沙箱类（位于 `packages/python-sdk/e2b/sandbox_async`）。与同步的 `Sandbox` 类功能相同，但所有方法返回 `awaitable`，适用于 asyncio 应用。

**ConnectionConfig（连接配置）**
SDK 中控制与 E2B 服务连接行为的配置对象（`connection_config.py` / `connectionConfig.ts`），包括 API 地址、超时时间、重试策略等参数。
