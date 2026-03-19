# 第2章 Repo 结构与架构全景

> "Architecture is about the important stuff. Whatever that is." — Ralph Johnson

## Monorepo 布局

E2B 的代码分布在两个主要仓库中：`e2b-dev/E2B`（主仓库）和 `e2b-dev/infra`（基础设施仓库）。主仓库采用 pnpm workspace 管理的 monorepo 结构，包含面向开发者的 SDK 和工具；基础设施仓库则包含服务端组件，使用 Go 语言编写。

这种拆分的设计决策值得关注：**为什么不把所有代码放在一个仓库里？** 原因在于关注点分离。SDK 和 CLI 面向的是应用开发者，它们的发布节奏、依赖管理和贡献者群体与基础设施代码完全不同。基础设施涉及 Firecracker 虚拟机管理、Terraform 配置、数据库迁移等运维层面的内容，将它们分开可以降低仓库的认知复杂度。

## 主仓库 `e2b-dev/E2B` 关键目录

```
E2B/
├── packages/
│   ├── python-sdk/      # Python SDK (e2b 包)
│   ├── js-sdk/          # JavaScript/TypeScript SDK
│   ├── cli/             # E2B 命令行工具
│   └── connect-python/  # Python 连接辅助包
├── spec/                # API 规范定义
├── supabase/            # 数据库配置与迁移
├── templates/
│   └── base/            # 沙箱基础模板
├── .changeset/          # 版本变更管理
└── pnpm-workspace.yaml  # Monorepo 配置
```

`packages/` 是核心目录。其中 `python-sdk` 和 `js-sdk` 是两个主力 SDK，它们提供了几乎对等的功能接口。`cli` 包则提供命令行工具，用于管理沙箱模板和本地开发。`connect-python` 是一个辅助包，处理 Python 环境下的连接细节。

`spec/` 目录存放 API 规范，这是一个关键的架构决策——**API 优先设计**。通过先定义 API 规范，再用代码生成工具自动生成客户端代码，E2B 确保了 Python SDK 和 JavaScript SDK 的行为一致性。在 `python-sdk` 的开发依赖中可以看到 `datamodel-code-generator`，正是用于从 API 规范生成数据模型的工具。

## 基础设施仓库 `e2b-dev/infra` 关键目录

```
infra/
├── packages/
│   ├── api/                  # API 服务器
│   ├── orchestrator/         # VM 编排器
│   ├── envd/                 # 沙箱内守护进程
│   ├── auth/                 # 认证服务
│   ├── client-proxy/         # 客户端代理
│   ├── dashboard-api/        # 控制台 API
│   ├── db/                   # 数据库层
│   ├── clickhouse/           # 分析数据库
│   ├── docker-reverse-proxy/ # Docker 反向代理
│   ├── nomad-nodepool-apm/   # Nomad 节点池管理
│   ├── otel-collector/       # OpenTelemetry 采集器
│   ├── shared/               # 共享工具库
│   └── local-dev/            # 本地开发环境
├── iac/                      # Terraform 基础设施即代码
├── scripts/                  # 自动化脚本
└── tests/                    # 集成测试
```

基础设施仓库以 Go 语言为主（占比约 84%），辅以 HCL/Terraform（约 9%）和 Shell 脚本。这个技术选型反映了一个务实的判断：Go 在系统编程、并发处理和运维工具领域有着成熟的生态，同时编译为单一二进制文件的特性使部署更加简单。

## 架构全景：从 API 请求到代码执行

E2B 的整体架构可以描述为一个分层的请求处理流水线：

```
开发者 SDK  →  API Server  →  Orchestrator  →  Firecracker microVM
   (Python/JS)     (认证/路由)     (VM 生命周期管理)    (envd 守护进程)
```

**第一层：SDK**。开发者通过 Python 或 JavaScript SDK 发起请求。SDK 负责认证、序列化、错误处理和连接管理。所有底层通信细节对开发者透明。

**第二层：API Server**。位于 `packages/api/`，处理来自 SDK 的 HTTP 请求，完成认证和授权，然后将请求路由到编排器。API Server 还负责管理沙箱模板、用户配额等业务逻辑。

**第三层：Orchestrator**。位于 `packages/orchestrator/`，这是架构中最核心的组件之一。它负责 Firecracker 微虚拟机的完整生命周期——创建、启动、快照、恢复和销毁。编排器使用 Protocol Buffers 定义服务接口（`orchestrator.proto`、`chunks.proto`、`volume.proto` 等），通过 gRPC 与其他组件通信。

**第四层：Firecracker microVM 与 envd**。每个沙箱对应一个 Firecracker 微虚拟机。虚拟机内部运行着 envd 守护进程（`packages/envd/`），它是 SDK 与沙箱之间的桥梁。envd 暴露 gRPC 接口，处理代码执行、文件系统操作、进程管理等请求。

## 组件之间的通信

一个值得注意的架构特点是 E2B 使用了**两种不同的通信协议**：SDK 到 API Server 之间使用 HTTP/REST，而内部组件之间（特别是 SDK 到 envd）使用 gRPC。这种混合方案的原因在于：HTTP/REST 对外部开发者更友好、更容易调试；gRPC 则提供了更好的性能和类型安全，适合内部高频通信。

在 envd 的代码中可以看到，API 规范定义在 `packages/envd/spec/` 目录下，通过 `make generate` 命令从规范生成服务端代码。这种代码生成驱动的开发方式贯穿了整个 E2B 基础设施。

## 可观测性与运维

`packages/otel-collector/` 和 `packages/clickhouse/` 的存在表明 E2B 重视系统可观测性。OpenTelemetry 采集器负责收集分布式追踪和指标数据，ClickHouse 作为列式分析数据库存储这些数据。这对于调试跨多个微虚拟机的复杂问题至关重要。

`iac/` 目录包含 Terraform 配置，支持 GCP（生产就绪）和 AWS（Beta 阶段）部署。这种基础设施即代码的方式确保了环境的可重复性和版本控制。

## 本章小结

E2B 的代码组织清晰地反映了其架构哲学：SDK 仓库关注开发者体验，基础设施仓库关注系统可靠性。API 优先的设计确保了多语言 SDK 的一致性，而代码生成驱动的开发方式减少了手动维护的负担。从 SDK 到 API Server 再到 Orchestrator 和 envd 的分层架构，每一层都有明确的职责边界。理解这个全景图是深入研究各个组件的前提。
