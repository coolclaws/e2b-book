# 第18章 安全模型与威胁分析

> "Security is not a product, but a process." — Bruce Schneier

## 安全是 E2B 存在的理由

如果说大多数软件系统将安全视为一个"需要满足的需求"，那么对 E2B 来说，安全就是它存在的核心理由。E2B 的整个产品定位——"为 AI 生成的代码提供安全的执行环境"——意味着安全模型不是锦上添花的特性，而是架构设计的第一约束。

AI 生成的代码天然不可信。它可能包含逻辑错误、意外的系统调用，甚至被提示注入（prompt injection）攻击后生成的恶意代码。E2B 的安全模型必须假设每一行在沙箱中运行的代码都是潜在的攻击者。

## 威胁模型

E2B 面临的主要威胁向量可以归纳为以下几类：

### 沙箱逃逸（Sandbox Escape）

这是最严重的威胁：攻击者在沙箱内执行代码，试图突破隔离边界，访问宿主机或其他沙箱。在容器化方案中，沙箱逃逸是一个现实存在的风险——Linux 内核的 bug 可能被利用来突破 namespace 隔离。E2B 选择 Firecracker microVM 正是为了将这个风险降到最低。

### 数据窃取（Data Exfiltration）

即使无法逃逸沙箱，攻击者仍可能通过网络将沙箱内的敏感数据外传。例如，用户可能在沙箱中处理私有数据集，恶意代码可能试图将这些数据发送到外部服务器。

### 资源滥用（Resource Abuse）

攻击者可能利用沙箱进行加密货币挖矿、发起 DDoS 攻击或消耗大量网络带宽。如果不加限制，单个恶意沙箱可能影响整个集群的服务质量。

### API 层攻击

包括 API Key 泄露、暴力破解、请求伪造等针对 API 服务器的攻击，可能导致未授权访问或账户劫持。

## Firecracker：安全边界的基石

Firecracker microVM 是 E2B 安全模型的核心。理解 Firecracker 的安全属性对于评估 E2B 的整体安全态势至关重要。

**硬件级隔离**：Firecracker 基于 KVM（Kernel-based Virtual Machine）构建，利用 CPU 的硬件虚拟化扩展（Intel VT-x / AMD-V）实现隔离。每个 microVM 运行自己的 guest kernel，与宿主机内核完全独立。这意味着即使 guest 内核被完全攻破，攻击者面对的仍然是硬件虚拟化层，而非共享的内核。

**最小化攻击面**：Firecracker 的设计哲学是"less is more"。它故意不支持大多数传统虚拟机的设备模拟（如 USB、GPU 直通等），仅实现最小必要的设备集——virtio-net、virtio-block 和串口。这大幅减少了可被利用的代码表面积。Firecracker 的代码库仅约 5 万行 Rust 代码，相比 QEMU 数百万行代码的攻击面，这是一个数量级的改进。

**jailer 进程**：Firecracker 提供了 jailer 组件，将 VMM 进程本身也关进一个受限的环境中——使用 seccomp-bpf 限制系统调用、使用 cgroup 限制资源、以非特权用户运行。即使 VMM 进程本身被攻破，jailer 也能提供额外的防护。

## 纵深防御策略

E2B 不仅仅依赖 Firecracker 一层防护，而是采用纵深防御（Defense in Depth）策略：

**第一层——Firecracker microVM**：硬件虚拟化提供的强隔离边界。

**第二层——网络隔离**：`packages/orchestrator/internal/tcpfirewall` 实施 TCP 级别的防火墙策略，`packages/orchestrator/internal/proxy` 控制沙箱的网络出入口。默认情况下沙箱之间无法直接通信，网络访问遵循最小权限原则。Orchestrator proto 定义中的 `SandboxNetworkConfig` 允许按沙箱粒度配置网络策略（允许或禁止外部访问）。

**第三层——资源限制**：通过 Orchestrator 的 `SandboxConfig` 配置 CPU 和内存上限。即使恶意代码试图耗尽计算资源，也只能消耗分配给该沙箱的配额。`SandboxCreateRequest` 中的资源参数确保每个沙箱都有硬性的资源天花板。

**第四层——API 认证与授权**：`packages/api/internal/auth` 模块验证每个请求的 API Key，`packages/api/internal/middleware` 确保请求只能操作属于自己 Team 的资源。这防止了跨租户的横向移动。

**第五层——沙箱生命周期管理**：沙箱默认有最大存活时间（keep-alive timeout），超时后自动销毁。这限制了攻击者可利用的时间窗口。Orchestrator 的 `SandboxService.Delete` gRPC 方法确保沙箱资源被彻底清理。

## 与容器安全的对比

理解 E2B 的安全模型需要与容器方案进行对比：

| 维度 | Docker 容器 | E2B (Firecracker) |
|------|------------|-------------------|
| 内核隔离 | 共享宿主内核 | 独立 guest 内核 |
| 逃逸风险 | 较高（内核漏洞可利用） | 极低（需突破 hypervisor） |
| 攻击面 | 较大（共享内核 + runc） | 较小（~5 万行 Rust 代码） |
| 资源隔离 | cgroup（软隔离） | 硬件虚拟化（硬隔离） |
| 启动速度 | 较快 | 稍慢但可通过快照优化 |

这个对比解释了为什么 E2B 选择了看似"更重"的 microVM 方案——在执行不可信代码的场景下，安全性的优先级远高于启动性能。

## 已知限制与缓解措施

诚实地说，没有系统是绝对安全的。E2B 的安全模型也存在一些已知的边界：

**侧信道攻击**：基于硬件的侧信道攻击（如 Spectre、Meltdown 变种）理论上可以跨虚拟化边界泄露信息。Firecracker 通过禁用 SMT（超线程）和应用微码更新来缓解这些风险，但无法完全消除。

**网络层面**：如果沙箱被允许访问外部网络，恶意代码可能建立 C&C（Command and Control）通道。E2B 提供了禁用网络出口的选项，但这需要用户主动配置。

**供应链安全**：沙箱内安装的软件包可能包含恶意代码。E2B 的安全模型保护的是"沙箱外"的世界，沙箱内部的软件安全需要用户自行管理。

## 本章小结

E2B 的安全模型以 Firecracker microVM 的硬件级隔离为核心，辅以网络防火墙、资源限制、API 认证和生命周期管理构成的纵深防御体系。这套模型明确假设沙箱内的代码不可信，通过多层防护将风险降到工程可接受的水平。与容器方案相比，microVM 在安全性上具有本质性的优势，这也是 E2B 选择 Firecracker 作为底层引擎的根本原因。安全是一个持续的过程，而非一次性的工程——E2B 的架构设计为持续的安全改进留下了充分的空间。
