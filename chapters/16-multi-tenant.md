# 第16章 多租户架构

> "The cloud is not about servers; it's about services." — Jeff Bezos

## 多租户的核心挑战

任何 SaaS 平台都面临一个基础性问题：如何让多个互不信任的用户共享同一套基础设施，同时保证彼此之间的资源隔离与数据安全。对于 E2B 这样一个执行不可信代码的平台来说，多租户隔离的要求尤为严格——租户 A 的沙箱绝不能访问租户 B 的数据，即使两者运行在同一台物理服务器上。

E2B 的多租户设计围绕三个核心维度展开：**身份隔离**（谁有权访问什么）、**计算隔离**（运行时如何互不干扰）和**计费隔离**（资源消耗如何精确归属）。

## 团队与组织模型

在 E2B 的数据模型中，**Team** 是资源归属的基本单元。API Key 关联到 Team 而非个人用户，这意味着同一团队下的所有成员共享沙箱配额、模板和使用额度。这一设计决策的原因很务实——在实际的 AI 应用开发中，一个项目往往由多人协作，以团队为粒度管理资源能减少权限配置的复杂度。

API 服务器的 `packages/api/internal/team` 模块负责团队的 CRUD 操作与权限校验。当一个 API 请求到达时，中间件（`packages/api/internal/middleware`）首先从请求头中提取 API Key，通过 `packages/api/internal/auth` 模块验证其有效性，并解析出对应的 Team ID。后续的所有操作——创建沙箱、列出模板、查询使用量——都在这个 Team ID 的作用域下执行。

```
请求流程：API Key → auth 中间件 → Team ID → 作用域内操作
```

## 请求路由与沙箱归属

当 SDK 调用 `Sandbox.create()` 时，API 服务器不仅需要创建一个 Firecracker 微虚拟机，还需要在数据库中记录这个沙箱属于哪个 Team。这个关联关系至关重要：只有拥有该沙箱的 Team 才能对其执行操作（连接、读写文件、终止等）。

API 服务器的 `packages/api/internal/handlers` 模块在处理沙箱操作请求时，会验证请求者的 Team ID 是否与目标沙箱的所有者匹配。这个校验发生在业务逻辑层，而非仅仅依赖 URL 中的沙箱 ID——即使攻击者猜到了其他租户的沙箱 ID，也无法越权访问。

`packages/api/internal/sandbox` 模块维护沙箱的状态信息，包括其所属的 Team、使用的模板、创建时间和当前状态。这些数据存储在数据库中（E2B 使用 Supabase 作为数据层），API 服务器通过 `packages/api/internal/db` 模块与之交互。

## 计算资源隔离

在计算层面，E2B 的多租户隔离依赖于两道防线：

**第一道防线：Firecracker microVM**。每个沙箱运行在独立的 Firecracker 微虚拟机中，拥有独立的内核、文件系统和网络栈。这是硬件级别的隔离，即便同一台物理主机上运行着来自不同租户的沙箱，它们之间也无法互相访问。这比容器的 namespace 隔离强得多——Firecracker 使用 KVM 虚拟化，攻击面显著小于共享内核的容器方案。

**第二道防线：网络层隔离**。Orchestrator（`packages/orchestrator/internal/sandbox`）在创建沙箱时会配置网络规则，确保沙箱之间的网络流量互相隔离。`packages/orchestrator/internal/tcpfirewall` 模块负责实施 TCP 级别的防火墙策略，而 `packages/orchestrator/internal/portmap` 则管理端口映射，防止跨租户的网络访问。

## 计费与使用量追踪

多租户平台必须精确追踪每个租户的资源消耗。E2B 通过 `packages/api/internal/analytics_collector` 模块收集使用数据，记录每个沙箱的创建时间、运行时长、CPU 和内存使用情况。这些数据按 Team ID 聚合，作为计费的依据。

为什么选择在 API 层而非虚拟机层采集计费数据？原因在于可靠性：API 服务器是所有请求的必经之路，在这里记录使用事件可以确保不会遗漏。即使某个沙箱因异常退出而未能上报自身的资源使用，API 层仍然能根据创建和销毁时间戳计算出准确的费用。

E2B 基础设施中的 ClickHouse（`packages/clickhouse`）用于存储和分析使用数据。选择 ClickHouse 而非传统关系数据库是出于性能考虑——使用量数据的写入量极大（每个沙箱都会产生大量指标），而计费查询通常需要在时间维度上进行大范围聚合，这正是列式数据库的强项。

## 命名空间隔离

E2B 在多个层面实施命名空间隔离。模板（Template）是在 Team 范围内唯一的——不同 Team 可以创建同名的模板而不会冲突。沙箱 ID 虽然全局唯一，但访问权限严格限定在所属 Team 内。

这种设计让不同租户之间完全解耦：一个 Team 的操作不会影响另一个 Team 的资源视图。从 SDK 用户的角度看，他们就像拥有一个独占的 E2B 实例——这正是优秀多租户架构追求的透明性。

## 本章小结

E2B 的多租户架构在身份、计算和计费三个维度上实现了严格的隔离。Team 模型作为资源归属的基本单元，API Key 认证机制确保请求被正确路由到对应的作用域内。Firecracker microVM 提供硬件级别的计算隔离，ClickHouse 支撑高吞吐量的使用数据采集与分析。这套架构的设计哲学是"默认隔离"——除非明确授权，否则租户之间的一切资源都是不可见的。
