# 附录B SDK API 速查

> 本附录列出 E2B SDK 最常用的 API，提供 Python 和 JavaScript/TypeScript 的对照语法。完整的 API 文档请参考 E2B 官方文档。

## 沙箱生命周期

### 创建沙箱

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `from e2b_code_interpreter import Sandbox` | `import { Sandbox } from '@e2b/code-interpreter'` |
| `sandbox = Sandbox()` | `const sandbox = await Sandbox.create()` |

带配置创建：

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox = Sandbox(timeout=300)` | `const sandbox = await Sandbox.create({ timeout: 300 })` |

指定模板创建：

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox = Sandbox(template="my-template")` | `const sandbox = await Sandbox.create({ template: 'my-template' })` |

### 关闭沙箱

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.close()` | `await sandbox.close()` |

### 使用上下文管理器（自动关闭）

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `with Sandbox() as sandbox:` | N/A（使用 try/finally） |
| `    sandbox.run_code("print(1)")` | |

### 保持沙箱存活

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.set_timeout(600)` | `await sandbox.setTimeout(600)` |

## 代码执行

### 执行 Python 代码

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `result = sandbox.run_code("x = 1 + 1")` | `const result = await sandbox.runCode('x = 1 + 1')` |
| `print(result.text)` | `console.log(result.text)` |

### 执行结果属性

| 属性 | 说明 |
|------|------|
| `result.text` | 代码的文本输出 |
| `result.results` | 结果列表（支持富文本输出如图表） |
| `result.logs` | 执行过程中的日志（stdout/stderr） |
| `result.error` | 错误信息（如果执行失败） |

## 文件系统操作

### 写入文件

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.files.write("/path/file.txt", "内容")` | `await sandbox.files.write('/path/file.txt', '内容')` |

### 读取文件

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `content = sandbox.files.read("/path/file.txt")` | `const content = await sandbox.files.read('/path/file.txt')` |

### 列出目录

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `entries = sandbox.files.list("/path")` | `const entries = await sandbox.files.list('/path')` |

### 上传文件

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.files.write("/path/data.csv", file_bytes)` | `await sandbox.files.write('/path/data.csv', fileBuffer)` |

## 进程管理

### 启动进程

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `proc = sandbox.commands.run("ls -la")` | `const proc = await sandbox.commands.run('ls -la')` |
| `print(proc.stdout)` | `console.log(proc.stdout)` |

### 后台进程

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `proc = sandbox.commands.run("server", background=True)` | `const proc = await sandbox.commands.run('server', { background: true })` |

### 终止进程

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `proc.kill()` | `await proc.kill()` |

## 安装依赖

### 安装 pip 包

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.commands.run("pip install pandas")` | `await sandbox.commands.run('pip install pandas')` |

### 安装 npm 包

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox.commands.run("npm install express")` | `await sandbox.commands.run('npm install express')` |

## 连接配置

### 使用环境变量

两种 SDK 都会自动从 `E2B_API_KEY` 环境变量读取 API Key，无需在代码中硬编码。

### 显式指定 API Key

| Python | JavaScript/TypeScript |
|--------|----------------------|
| `sandbox = Sandbox(api_key="e2b_...")` | `const sandbox = await Sandbox.create({ apiKey: 'e2b_...' })` |

## 异步 API（Python）

Python SDK 提供了同步和异步两套接口：

```python
# 同步
from e2b_code_interpreter import Sandbox
sandbox = Sandbox()

# 异步
from e2b_code_interpreter import AsyncSandbox
sandbox = await AsyncSandbox.create()
result = await sandbox.run_code("print('hello')")
await sandbox.close()
```

JavaScript/TypeScript SDK 天然基于 async/await，所有操作都返回 Promise。

## 常用模板

| 模板名称 | 说明 | 预装环境 |
|---------|------|---------|
| 默认模板 | 基础 Python 环境 | Python 3, pip |
| 自定义模板 | 通过 `e2b template build` 构建 | 用户定义 |

使用 CLI 构建自定义模板：

```bash
# 创建 e2b.Dockerfile
echo "FROM e2b/base\nRUN pip install numpy pandas" > e2b.Dockerfile

# 构建模板
e2b template build --name my-data-template
```
