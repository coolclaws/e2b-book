# 第9章 进程执行与管理

> "Unix 的哲学是：做一件事，把它做好。而 E2B 的任务是把这件事搬到云端，且不丢失任何东西。" —— 作者注

## 9.1 进程抽象的必要性

在沙盒中执行命令是 E2B 最核心的使用场景之一。AI Agent 生成的代码需要一个安全的环境来运行，而 E2B 通过 `Commands` 模块提供了这个能力。但在云端沙盒中运行进程，与本地执行有本质区别——命令在远程 VM 中运行，输出通过网络传回，生命周期需要跨网络管理。这就是 E2B 进程抽象层存在的理由。

进程执行的实现位于 `packages/js-sdk/src/sandbox/commands/` 目录：

- **`index.ts`**：`Commands` 类，命令执行的入口
- **`commandHandle.ts`**：`CommandHandle` 类，进程句柄
- **`pty.ts`**：`Pty` 类，伪终端支持

## 9.2 Commands 类：执行入口

`Commands` 类通过 `sandbox.commands` 属性访问，提供了命令执行的完整生命周期管理：

```typescript
// 同步等待完成
const result = await sandbox.commands.run('echo hello')
console.log(result.stdout) // "hello\n"

// 后台执行
const handle = await sandbox.commands.run('sleep 10', { background: true })
await handle.kill()
```

`run()` 方法采用了 TypeScript 的 **方法重载**，根据 `background` 选项返回不同类型——`CommandResult`（同步等待）或 `CommandHandle`（后台进程）。这种设计让类型系统能够精确推断返回值，避免开发者在不必要的地方进行类型断言。

`CommandStartOpts` 接口定义了丰富的启动选项：

```typescript
interface CommandStartOpts {
  background?: boolean     // 后台运行
  cwd?: string            // 工作目录
  user?: string           // 执行用户
  envs?: Record<string, string>  // 环境变量
  onStdout?: (data: Stdout) => void  // 标准输出回调
  onStderr?: (data: Stderr) => void  // 标准错误回调
  stdin?: boolean          // 保持 stdin 打开
  timeoutMs?: number       // 执行超时
}
```

## 9.3 CommandHandle：进程句柄

`CommandHandle`（`commandHandle.ts`）代表一个正在运行的进程，是 SDK 与远程进程交互的句柄。它的设计有几个值得关注的点：

**输出流累积**：`CommandHandle` 内部维护 stdout 和 stderr 的累积缓冲区。在进程运行过程中，输出通过回调实时推送；进程结束后，可以通过 `stdout` 和 `stderr` 属性获取完整输出。这种 **双通道** 设计同时满足了流式处理和最终结果获取的需求。

**品牌类型区分**：`Stdout`、`Stderr` 和 `PtyOutput` 使用 TypeScript 的品牌类型模式（Branded Types）：

```typescript
type Stdout = string & { __brand: 'Stdout' }
type Stderr = string & { __brand: 'Stderr' }
type PtyOutput = string & { __brand: 'PtyOutput' }
```

运行时它们都是普通字符串，但编译时类型系统会阻止将 `Stderr` 传递给期望 `Stdout` 的函数。这在处理多路复用的输出流时尤为有用。

**错误处理**：当进程以非零退出码结束时，`wait()` 方法抛出 `CommandExitError`。这个错误类实现了 `CommandResult` 接口，因此可以从异常对象中直接获取 `exitCode`、`stdout`、`stderr` 和 `error` 信息。

## 9.4 事件流的处理

进程输出通过 Connect RPC 的 **服务端流** 传输。envd 在进程产生输出时实时推送 `StartResponse` 或 `ConnectResponse` 消息。SDK 端的 `iterateEvents()` 异步生成器解析这些消息：

```
[envd 进程] → stdout/stderr 数据 → [protobuf 编码] → [RPC 流] → [SDK 解码] → [回调/累积]
```

每条消息可能包含标准输出数据、标准错误数据或进程结束信号。`handleEvents()` 方法消费生成器，根据消息类型调用对应的 `onStdout` 或 `onStderr` 回调。进程结束时，携带退出码和错误信息的消息标志流的终结。

**为什么使用异步生成器？** 因为 RPC 流是异步的，数据量不确定。异步生成器提供了自然的 pull-based 消费模型——SDK 按需读取下一条消息，不会因为消息堆积而耗尽内存。同时，生成器的 `return()` 方法提供了取消机制，对应 `disconnect()` 操作。

### 核心流程

进程从启动到结束的完整事件流：

```
SDK                                    envd                           子进程
 |                                      |                               |
 | run("python app.py", background)     |                               |
 +------------------------------------->|                               |
 |                                      | fork + exec                   |
 |                                      +------------------------------>|
 |                                      |                               |
 |     StartResponse (pid=1234)         |                               |
 |<-------------------------------------+                               |
 |                                      |          stdout 数据           |
 |     DataResponse (stdout: "...")     |<------------------------------+
 |<-------------------------------------+                               |
 |                                      |          stderr 数据           |
 |     DataResponse (stderr: "...")     |<------------------------------+
 |<-------------------------------------+                               |
 |                                      |                               |
 |     ... (持续流式传输) ...             |                               |
 |                                      |           进程退出              |
 |     ExitResponse (code=0)            |<------------------------------+
 |<-------------------------------------+                               |
 |                                                                      |
 | CommandHandle.wait() 返回                                             |
 | -> CommandResult { exitCode, stdout, stderr }                        |
```

### 设计取舍：品牌类型（Branded Types）区分输出流

一个更简单的方案是将 stdout 和 stderr 都定义为 `string` 类型，通过回调函数名区分。E2B 选择品牌类型的理由：

- **编译时安全**：防止在类型层面混淆不同来源的输出。例如，一个只处理 stderr 的过滤函数无法意外接收 stdout 数据。
- **零运行时开销**：品牌类型是纯 TypeScript 编译时构造，运行时仍是普通字符串，不增加内存或 CPU 开销。
- **否定的方案**：使用 `class Stdout extends String`（引入装箱开销和 `===` 比较问题）；使用 `{ type: 'stdout', data: string }` 包装对象（增加 GC 压力，API 不够简洁）。

## 9.5 标准输入管理

进程的标准输入通过 `sendStdin()` 方法发送。SDK 将输入数据编码后通过 RPC 发送给 envd，envd 将其写入进程的 stdin 文件描述符。`closeStdin()` 方法发送 EOF 信号，通知进程输入结束。

这种设计支持交互式场景——比如运行 Python 解释器并逐行发送代码。但 `closeStdin()` 的可用性依赖 envd 版本，SDK 会进行版本兼容性检查。

## 9.6 环境变量与工作目录

`envs` 选项允许为每个命令设置独立的环境变量。这些变量会与沙盒的基础环境合并，命令级别的变量优先级更高。工作目录 `cwd` 默认为用户主目录。

**为什么不在沙盒级别全局设置环境变量？** SDK 确实在 `SandboxOpts` 中支持创建时设置环境变量，但命令级别的精细控制更灵活。不同的命令可能需要不同的 `PATH`、`NODE_ENV` 或其他配置，全局设置会导致耦合。

## 9.7 进程列表与管理

`list()` 方法返回沙盒中所有运行中的进程信息，`ProcessInfo` 包含：

```typescript
interface ProcessInfo {
  pid: number                    // 进程 ID
  command: string                // 命令名称
  args: string[]                 // 参数列表
  envs: Record<string, string>   // 环境变量
  cwd: string                    // 工作目录
}
```

`connect()` 方法允许连接到一个已经在运行的进程，获取其输出流。这在以下场景中很有用：一个请求启动了后台进程，另一个请求需要监控其输出。`kill()` 方法通过向 envd 发送 `SIGKILL` 请求来终止指定进程。

## 9.8 PTY 伪终端支持

`Pty` 类（`pty.ts`）提供了伪终端功能，通过 `sandbox.pty` 访问。它模拟了真实的终端环境，支持：

- **`create()`**：创建新终端，默认启动 `/bin/bash`，设置 `TERM=xterm`、`LANG=en_US.UTF-8` 等环境变量
- **`connect()`**：连接到已有终端
- **`sendInput()`**：发送键盘输入
- **`resize()`**：调整终端尺寸（行数和列数）
- **`kill()`**：终止终端

**为什么需要 PTY 而不仅仅是命令执行？** 很多程序（如 `vim`、`top`、交互式 shell）依赖终端特性——控制字符、光标移动、颜色输出。普通的 stdin/stdout 管道无法支持这些功能。PTY 在 envd 中创建一个真实的伪终端设备，让这些程序正常工作。

PTY 的 `create()` 方法返回 `CommandHandle`，输出类型为 `PtyOutput`。与普通命令不同，PTY 的输出不区分 stdout 和 stderr，所有数据通过单一通道传输，这与真实终端的行为一致。

## 9.9 envd 如何管理子进程

在 VM 内部，envd 作为 PID 1 或关键守护进程运行。当 SDK 请求执行命令时，envd：

1. Fork 子进程，设置指定的用户、环境变量和工作目录
2. 将 stdout 和 stderr 重定向到管道
3. 通过 RPC 流持续将管道数据推送给 SDK
4. 监控子进程退出，发送退出码

envd 还负责回收僵尸进程（zombie process），确保 VM 内的进程表不会被耗尽。这是 init 进程的经典职责，envd 在沙盒环境中承担了这个角色。

## 本章小结

E2B 的进程执行系统通过三层抽象——`Commands` 类、`CommandHandle` 句柄和 `Pty` 终端——覆盖了从简单脚本执行到交互式终端的完整场景。品牌类型保证了输出流的类型安全，异步生成器实现了高效的流式传输，而 envd 则在 VM 内部扮演着进程管理器的角色。这套设计让远程进程操作的体验尽可能接近本地执行。
