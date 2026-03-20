# 第8章 文件系统操作 API

> "在计算机科学中，所有问题都可以通过增加一层抽象来解决。" —— David Wheeler

## 8.1 文件操作的架构全景

在 E2B 沙盒中操作文件，看似和本地文件系统操作无异，但背后的数据流经过了多层转换。当开发者调用 `sandbox.files.write('/tmp/hello.txt', 'world')` 时，数据从 SDK 出发，经过 Connect RPC 序列化，通过 HTTPS 传输到沙盒 VM，由 envd 守护进程接收并写入实际的文件系统。整个过程对开发者完全透明。

文件系统操作的实现位于 `packages/js-sdk/src/sandbox/filesystem/` 目录，包含两个核心文件：

- **`index.ts`**：`Filesystem` 类，提供所有文件操作方法
- **`watchHandle.ts`**：`WatchHandle` 类，处理文件系统事件监听

## 8.2 Filesystem 类的设计

`Filesystem` 类是文件操作的统一入口，通过 `sandbox.files` 属性访问。它不直接操作文件系统，而是将每个操作转化为 RPC 调用发送给 envd。

核心方法包括：

| 方法 | 功能 | 说明 |
|------|------|------|
| `read()` | 读取文件 | 支持 text、bytes、blob、stream 多种格式 |
| `write()` | 写入文件 | 支持单文件和批量写入 |
| `list()` | 列出目录 | 可配置递归深度 |
| `makeDir()` | 创建目录 | 自动递归创建 |
| `rename()` | 重命名/移动 | 支持文件和目录 |
| `remove()` | 删除 | 支持文件和目录 |
| `exists()` | 检查存在性 | 返回布尔值 |
| `getInfo()` | 获取元信息 | 大小、权限、所有者等 |
| `watchDir()` | 监听变更 | 异步事件流 |

**为什么 `read()` 要支持多种返回格式？** 因为不同使用场景有不同需求。处理文本配置文件时用 `text` 格式最方便；处理二进制文件（如图片）时需要 `bytes`；在浏览器环境中 `blob` 更合适；处理大文件时 `stream` 可以避免将整个内容加载到内存。

## 8.3 文件传输机制

文件在 SDK 和沙盒之间的传输依赖 Connect RPC 的 protobuf 序列化。文件内容以二进制数据的形式包含在 RPC 消息中。对于文本文件，SDK 在发送前进行编码，接收后解码。

`WriteEntry` 类型定义了写入操作的数据结构：

```typescript
interface WriteEntry {
  path: string
  data: string | Uint8Array | Blob | ReadableStream
}
```

SDK 支持多种输入格式（字符串、字节数组、Blob、流），在发送前统一转换为 protobuf 兼容的格式。这种设计让开发者可以用最自然的方式传递数据，而无需手动处理序列化。

**批量写入** 是一个值得注意的优化。`write()` 方法同时接受单个文件和文件数组，后者在一次 RPC 调用中传输多个文件，减少了网络往返次数。

### 核心流程

文件读写操作的完整数据流：

```
  SDK (开发者代码)                                           envd (VM 内部)
       |                                                        |
       | sandbox.files.write("/tmp/a.txt", "hello")             |
       |                                                        |
       | 1. 编码文件内容                                          |
       |    (string -> Uint8Array -> protobuf)                  |
       |                                                        |
       | 2. Connect RPC WriteFile 请求                           |
       +------------------------------------------------------->|
       |                                                        | 3. 解码内容
       |                                                        | 4. 写入文件系统
       |                                    5. 返回确认          |
       |<-------------------------------------------------------+
       |                                                        |
       | sandbox.files.read("/tmp/a.txt")                       |
       |                                                        |
       | 6. Connect RPC ReadFile 请求                            |
       +------------------------------------------------------->|
       |                                                        | 7. 读取文件
       |                                 8. protobuf 编码返回    |
       |<-------------------------------------------------------+
       |                                                        |
       | 9. 解码为 text/bytes/blob/stream                       |
       |    (根据 format 参数)                                    |
       v                                                        |
  返回结果给开发者                                                 |
```

### 设计取舍：为什么同时支持 RPC 传输和预签名 URL

单一的传输方式会简化实现，但 E2B 选择双通道设计：

- **RPC 通道优势**：连接已建立、认证已完成，适合小文件（< 几 MB）和高频操作。无需额外的 HTTP 请求建立开销。
- **预签名 URL 优势**：大文件（模型权重、数据集）通过 RPC 传输会占用 envd 内存并阻塞 RPC 连接。URL 方式让客户端直接与对象存储通信，绕过 envd 的资源限制。
- **否定的方案**：全部走预签名 URL（小文件场景延迟高，需额外的签名请求）；全部走 RPC（大文件场景下 envd 内存压力大）。
- **分界点**：实践中，几 MB 以下的文件走 RPC 更快，更大的文件走 URL 更可靠。

## 8.4 上传与下载

除了通过 RPC 传输文件，E2B 还提供了基于 URL 的上传和下载机制。`Sandbox` 类的 `uploadUrl()` 和 `downloadUrl()` 方法生成预签名 URL，允许直接通过 HTTP 传输大文件。

**为什么需要两种传输方式？** RPC 通道适合小文件和频繁操作，因为连接已经建立，开销小。但对于大文件（比如模型权重或数据集），通过预签名 URL 直接上传到对象存储更高效，绕过了 envd 的内存限制。这种分层设计让 SDK 在各种文件大小场景下都能保持良好性能。

## 8.5 目录列表与元信息

`list()` 方法返回 `EntryInfo` 数组，每个条目包含丰富的元信息：

```typescript
interface EntryInfo {
  name: string       // 文件名
  path: string       // 完整路径
  type: FileType     // FILE 或 DIRECTORY
  size: number       // 字节大小
  permissions: string // Unix 权限
  owner: string      // 所有者
  group: string      // 所属组
  modifiedAt: Date   // 修改时间
}
```

`FilesystemListOpts` 允许配置递归深度（`depth` 参数），默认只列出一层。**为什么不默认递归列出所有文件？** 因为沙盒文件系统可能包含大量系统文件（`/usr`、`/lib` 等），无限递归会导致响应过大、耗时过长。显式的深度控制让开发者按需获取信息。

## 8.6 路径解析

沙盒内的路径解析遵循 Linux 文件系统规范。所有路径都是相对于沙盒根目录 `/` 的绝对路径。`FilesystemRequestOpts` 中的 `user` 参数允许指定操作的执行用户，默认为 `user`（定义在 `connectionConfig.ts`）。

这意味着同一个路径在不同用户上下文下可能有不同的权限。envd 在执行文件操作时会检查对应用户的权限，确保安全隔离。

## 8.7 文件系统监听

`watchDir()` 方法提供了实时文件变更监听能力，返回 `WatchHandle` 实例。`watchHandle.ts` 中定义了五种文件系统事件：

```typescript
enum FilesystemEventType {
  CHMOD   = "chmod"    // 权限变更
  CREATE  = "create"   // 文件创建
  REMOVE  = "remove"   // 文件删除
  RENAME  = "rename"   // 文件重命名
  WRITE   = "write"    // 文件写入
}
```

每个事件包含文件的相对路径（`name`）和事件类型（`type`）。

监听的实现基于 RPC 的 **服务端流**（Server-Streaming）——SDK 发送一个监听请求，envd 持续推送事件直到监听被停止。`WatchHandle` 内部通过异步迭代器（async generator）消费事件流，`iterateEvents()` 方法负责解析和过滤事件，`handleEvents()` 方法将事件分发给回调函数。

`WatchOpts` 支持 `recursive` 参数来递归监听子目录，以及 `onExit` 回调处理监听结束事件。`stop()` 方法可以主动停止监听。

**为什么用服务端流而不是轮询？** 轮询意味着定期请求"有没有新变化"，延迟高且浪费带宽。服务端流让 envd 在事件发生时立即推送，实现近实时的通知。这对于需要响应文件变化的场景（如热重载、日志监控）非常重要。

## 8.8 版本兼容性处理

`Filesystem` 类内部会进行版本比较，确保调用的功能在当前 envd 版本中可用。这是因为 E2B 的模板可能运行不同版本的 envd，新功能在旧版本中不存在。SDK 会在运行时检查版本号，对不兼容的调用抛出 `TemplateError`，而不是让请求发送到 envd 后获得一个难以理解的错误。

## 本章小结

文件系统 API 的设计体现了 E2B "透明抽象"的理念。开发者使用熟悉的文件操作语义（read、write、list），SDK 将这些操作无缝转化为跨网络的 RPC 调用。多格式支持、批量写入、预签名 URL 和事件流监听等特性，分别针对不同场景做了优化。版本兼容性检查则确保了 SDK 在面对异构沙盒环境时的健壮性。下一章我们将探索另一个核心能力——进程执行与管理。
