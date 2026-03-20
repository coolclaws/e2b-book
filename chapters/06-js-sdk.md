# 第6章 JavaScript/TypeScript SDK 设计

> "Any sufficiently advanced abstraction is indistinguishable from simplicity." —— 改编自 Arthur C. Clarke

## 6.1 SDK 的整体定位

E2B 的 JavaScript/TypeScript SDK（包名 `e2b`）是开发者与云端沙盒交互的主要入口之一。它与 Python SDK 共同承担着将底层 API 调用、RPC 通信和生命周期管理封装为简洁接口的使命。SDK 的设计目标很明确：让开发者用最少的代码就能创建沙盒、执行命令、操作文件，而无需关心背后的 Firecracker 虚拟机和 envd 守护进程。

## 6.2 包结构与模块划分

SDK 的源码位于 `packages/js-sdk/src` 目录，核心结构如下：

```
src/
├── api/              # OpenAPI 生成的 API 客户端
├── envd/             # envd RPC 协议定义（protobuf）
├── sandbox/          # 沙盒核心实现
│   ├── commands/     # 命令执行（run, kill, stdin）
│   ├── filesystem/   # 文件系统操作（read, write, watch）
│   ├── git/          # Git 操作
│   ├── index.ts      # Sandbox 主类
│   ├── sandboxApi.ts # API 层静态方法
│   ├── network.ts    # 网络常量定义
│   └── signature.ts  # 签名相关
├── connectionConfig.ts  # 连接配置
├── errors.ts         # 错误层次体系
├── index.ts          # 包入口
├── logs.ts           # 日志
└── utils.ts          # 工具函数
```

这种模块划分体现了 **关注点分离** 的原则。`sandbox/` 目录下的 `commands/`、`filesystem/`、`git/` 三个子模块分别封装了不同维度的沙盒操作，每个模块都通过 Connect RPC 框架与沙盒内的 envd 守护进程通信。

## 6.3 Sandbox 主类设计

`Sandbox` 类（`packages/js-sdk/src/sandbox/index.ts`）是整个 SDK 的门面（Facade）。它将文件操作、命令执行、PTY 终端和 Git 操作聚合为统一的属性访问：

```typescript
const sandbox = await Sandbox.create()
sandbox.files    // Filesystem 实例
sandbox.commands // Commands 实例
sandbox.pty      // Pty 实例
sandbox.git      // Git 实例
```

**为什么采用静态工厂方法而非直接 `new`？** 因为沙盒创建涉及异步的 API 调用——需要向编排层发送请求、等待 VM 启动、确认 envd 就绪。构造函数无法返回 Promise，因此 `Sandbox.create()` 作为异步工厂方法是 TypeScript 中的惯用模式。构造函数被标记为 `protected`，防止外部直接实例化。

`Sandbox` 还提供了 `connect()` 静态方法，用于重新连接到已有的沙盒实例。这对于在不同请求之间复用同一个沙盒非常关键。此外，`list()` 方法返回一个分页器（`SandboxPaginator`），可以遍历当前账户下所有运行中的沙盒，支持按 metadata 和状态过滤。

`Sandbox` 类还集成了快照管理（`createSnapshot()`、`listSnapshots()`）、资源监控（`getMetrics()` 获取 CPU、内存、磁盘指标）和 MCP 网关支持（`getMcpUrl()`、`getMcpToken()`），使其成为一个功能完备的沙盒控制中心。

## 6.4 TypeScript 类型系统的运用

SDK 大量使用 TypeScript 的类型系统来保证 API 安全性。`sandboxApi.ts` 中定义了丰富的类型接口：

- **`SandboxOpts`**：创建选项，包含 metadata、环境变量、timeout 等
- **`SandboxConnectOpts`**：连接选项，用于重连已有沙盒
- **`SandboxInfo`**：沙盒详情，包含 ID、模板、状态、资源信息
- **`SandboxMetrics`**：CPU、内存、磁盘使用指标

在命令执行模块中，SDK 使用了 TypeScript 的 **品牌类型**（Branded Types）来区分 `Stdout`、`Stderr` 和 `PtyOutput`。这是一个精巧的设计——三者在运行时都是字符串或 Buffer，但在类型层面被严格区分，防止开发者混淆不同输出流。

## 6.5 与 Python SDK 的镜像关系

JS SDK 和 Python SDK 提供几乎完全一致的 API 表面。两者共享相同的 protobuf 定义（envd RPC 协议）和 OpenAPI 规范（控制平面 API）。这种 **协议驱动的 SDK 生成** 策略确保了跨语言的一致性：

- `Sandbox.create()` 对应 Python 的 `Sandbox()`
- `sandbox.files.read()` 对应 `sandbox.files.read()`
- `sandbox.commands.run()` 对应 `sandbox.commands.run()`

两者的核心差异在于语言习惯：JS 版使用 Promise 和回调，Python 版同时提供同步和 async 接口。

### 核心流程

JS SDK 处理一次命令执行的内部流程：

```
开发者代码                     JS SDK 内部                       envd (VM 内)
    |                              |                                |
    | sandbox.commands.run("ls")   |                                |
    +----------------------------->|                                |
    |                              | 1. 构造 StartRequest           |
    |                              | 2. Connect RPC 序列化          |
    |                              +------------------------------->|
    |                              |                                | 3. /bin/bash -l -c "ls"
    |                              |                                | 4. fork + exec
    |                              |   5. Server-Streaming 响应      |
    |                              |<-------------------------------+
    |                              | 6. iterateEvents() 解析事件流   |
    |                              | 7. handleEvents() 分发回调      |
    |                              |    - onStdout / onStderr       |
    |                              | 8. 进程退出 -> 收集 exitCode    |
    |   返回 CommandResult         |                                |
    |<-----------------------------+                                |
```

### 模块关系

JS SDK 的模块组合结构：

```
+-------------------------------------------------------------------+
|                 Sandbox (index.ts, Facade 模式)                    |
|                                                                   |
|  +-------------+  +-------------+  +--------+  +---------------+  |
|  | sandbox.    |  | sandbox.    |  | sandbox|  | sandbox.      |  |
|  | files       |  | commands    |  | .pty   |  | git           |  |
|  | (Filesystem)|  | (Commands)  |  | (Pty)  |  | (Git)         |  |
|  +------+------+  +------+------+  +---+----+  +-------+-------+  |
|         |                |             |                |          |
|  +------+----------------+-------------+----------------+------+  |
|  |               Connect RPC 传输层                             |  |
|  |  @connectrpc/connect + protobuf 序列化                       |  |
|  +-------------------------------------------------------------+  |
|  |               connectionConfig.ts                            |  |
|  |  API Key | Domain | Timeout | AbortController               |  |
|  +-------------------------------------------------------------+  |
|  |               sandboxApi.ts (静态工厂方法)                     |  |
|  |  create() | connect() | list() | kill()                     |  |
|  +-------------------------------------------------------------+  |
+-------------------------------------------------------------------+
```

### 设计取舍：为什么选择 Connect RPC 而非 gRPC-Web

JS SDK 需要同时支持 Node.js 和浏览器环境。备选方案的比较：

- **原生 gRPC（@grpc/grpc-js）**：仅支持 Node.js，不支持浏览器，直接排除。
- **gRPC-Web**：支持浏览器，但需要在服务端部署 Envoy 等代理来翻译 gRPC-Web 请求为标准 gRPC。这增加了基础设施复杂度。
- **纯 REST + JSON**：通用但丢失了 protobuf 的类型安全和 Server-Streaming 能力，长连接场景（命令输出、文件监听）需要回退到轮询或 WebSocket。
- **Connect RPC 胜出**：兼容 gRPC 协议（可直接与 envd 的 gRPC 服务通信），同时支持标准 HTTP（无需代理层），在 Node.js 和浏览器中均可工作，且原生支持 Server-Streaming。

## 6.6 连接管理与 RPC 通信

SDK 通过 Connect RPC（基于 `@connectrpc/connect`）与 envd 通信。**为什么选择 Connect RPC 而非 gRPC-Web 或纯 REST？** Connect RPC 兼容 gRPC 协议但同时支持标准 HTTP，这意味着 SDK 在浏览器和 Node.js 环境中都能工作，无需额外的代理层。它还原生支持 protobuf 序列化和 HTTP/2 流式传输，非常适合命令输出和文件监听这类长连接场景。

`connectionConfig.ts` 定义了关键的连接参数：

- **请求超时**：60 秒（`60_000ms`）
- **沙盒默认超时**：300 秒（`300_000ms`）
- **Keep-alive ping 间隔**：50 秒

`ConnectionConfig` 类管理了所有连接相关的配置。它从环境变量中读取 API 密钥（`E2B_API_KEY`）、访问令牌（`E2B_ACCESS_TOKEN`）和自定义域名（`E2B_DOMAIN`）。沙盒 URL 的构造遵循 `{sandboxId}.{domain}` 的模式，默认域名为 `e2b.app`。在调试模式下（`E2B_DEBUG` 环境变量），SDK 会连接到 `localhost:3000`，方便本地开发。`getSignal()` 方法封装了 `AbortController` 逻辑，为每个请求提供可配置的超时取消机制。

SDK 的构造函数在初始化 RPC 传输层时还加入了自定义的 fetch 处理器，用于处理 HTTP 重定向和请求头注入。这种拦截机制让认证令牌和自定义头信息自动附加到每个 RPC 请求上，开发者无需手动管理。

## 6.7 错误处理体系

`errors.ts` 建立了一套层次化的错误体系，根类为 `SandboxError`。设计者将错误分为几个维度：

- **认证错误**（`AuthenticationError`）：直接继承 `Error`，与沙盒无关
- **超时错误**（`TimeoutError`）：区分沙盒超时、请求超时和命令执行超时
- **资源错误**（`NotFoundError`、`NotEnoughSpaceError`）
- **限流错误**（`RateLimitError`）

**为什么 `AuthenticationError` 不继承 `SandboxError`？** 因为认证失败发生在沙盒创建之前，此时还没有沙盒上下文。这种设计让 `catch` 语句可以精确地区分是"沙盒内部出错"还是"根本没有权限访问"。

## 6.8 构建系统

SDK 使用 `tsup` 作为打包工具，同时输出 CommonJS（`.js`）和 ES Module（`.mjs`）格式，并生成 TypeScript 类型声明文件（`.d.ts`）。`package.json` 中要求 Node.js 版本不低于 20，并声明了多个入口点以支持不同的模块系统。

代码生成是构建流程的关键环节。`generate` 脚本从 OpenAPI 规范生成 API 客户端（基于 `openapi-fetch`），从 protobuf 定义生成 RPC 类型（基于 `@bufbuild/protobuf`）。这种 **规范先行** 的策略确保了 SDK 与后端服务始终保持协议同步——当后端 API 发生变化时，只需重新运行代码生成，SDK 的类型定义就会自动更新。

SDK 的依赖选择也值得关注。`chalk` 用于终端彩色输出（调试日志），`tar` 用于处理归档文件的上传和下载。整体依赖链保持精简，避免引入过多间接依赖。

## 本章小结

E2B 的 JS/TS SDK 是一个典型的 **协议驱动型客户端**。它通过 protobuf 和 OpenAPI 规范与后端保持一致，用 TypeScript 类型系统提供编译时安全保障，以静态工厂方法处理异步初始化，并通过模块化的架构将文件、命令、终端等操作分离到独立子系统。理解了这层 SDK 设计，读者就能更好地理解后续章节中各个功能模块的具体实现。
