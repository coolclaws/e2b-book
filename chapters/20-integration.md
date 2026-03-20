# 第20章 与主流 AI 框架集成（LangChain、CrewAI 等）

> "The best code is no code at all. The second best is code someone else wrote." — Jeff Atwood

## 从沙箱到 AI Tool 的抽象

前面的章节介绍了 E2B 沙箱的底层架构——Firecracker microVM、envd 守护进程、Orchestrator 编排。但对于大多数 AI 应用开发者来说，他们不直接使用裸的沙箱 API，而是通过 **AI 框架的 Tool 抽象**来调用 E2B。这一章将展示 E2B 如何与当前主流的 AI 框架集成，以及这种集成背后的通用模式。

核心思路始终一致：将沙箱操作（执行代码、读写文件、启动进程）包装为 LLM 可以调用的 Tool/Function，让 AI Agent 在推理过程中自主决定何时以及如何使用沙箱。

## 通用集成模式

无论与哪个 AI 框架集成，E2B 的集成都遵循一个统一的模式：

```
1. 定义 Tool schema（描述工具的功能和参数）
2. 实现 Tool handler（调用 E2B SDK 执行实际操作）
3. 注册 Tool 到 AI 框架
4. LLM 在推理过程中决定是否调用此 Tool
5. 框架执行 Tool handler，将结果返回给 LLM
```

这个模式之所以能够通用，是因为 E2B SDK 本身提供了足够简洁的 API——`Sandbox.create()`、`sandbox.run_code()`、`sandbox.files`——任何 AI 框架都能轻松地对其进行封装。

### 核心流程

E2B 作为 AI Tool 的调用链路：

```
用户提问                 LLM 推理                     E2B 沙箱
   |                       |                            |
   | "分析这份 CSV 数据"    |                            |
   +---------------------->|                            |
   |                       | 1. 判断需要执行代码         |
   |                       | 2. 生成 tool_call:         |
   |                       |    execute_code(code=...)   |
   |                       +--------------------------->|
   |                       |                            | 3. 在 VM 中
   |                       |                            |    执行代码
   |                       |                            |
   |                       |     4. 返回执行结果          |
   |                       |<---------------------------+
   |                       |                            |
   |                       | 5. 根据结果生成回复          |
   |  "数据分析结论..."     |                            |
   |<----------------------+                            |
   |                       |                            |
   |  可能多次循环:          |                            |
   |  LLM 生成代码 -> E2B 执行 -> LLM 解读结果           |
```

### 模块关系

E2B 在 AI 框架生态中的定位：

```
+==================================================================+
|                      AI 应用层                                    |
|  +------------------+  +---------------+  +-------------------+  |
|  | LangChain Agent  |  | CrewAI Crew   |  | 自定义 Agent      |  |
|  | (AgentExecutor)  |  | (多 Agent     |  | (OpenAI / Claude  |  |
|  |                  |  |  协作)         |  |  Function Call)   |  |
|  +--------+---------+  +-------+-------+  +---------+---------+  |
|           |                    |                     |            |
|  +--------+--------------------+---------------------+--------+  |
|  |              Tool 抽象层 (统一接口)                          |  |
|  |  @tool / Function schema / tool_use                        |  |
|  +-----------------------------+------------------------------+  |
+================================+==================================+
                                 |
                                 v
+================================+==================================+
|                      E2B SDK 层                                   |
|  +------------------+  +------------------+  +----------------+  |
|  | Sandbox.create() |  | sandbox.         |  | sandbox.       |  |
|  | Sandbox.connect()|  | run_code()       |  | files.*        |  |
|  +------------------+  +------------------+  +----------------+  |
+================================+==================================+
                                 |
                                 v
+================================+==================================+
|                      E2B 基础设施层                                |
|  API Server ---> Orchestrator ---> Firecracker microVM + envd    |
+==================================================================+
```

### 设计取舍：每次调用创建新沙箱 vs. 复用沙箱

两种沙箱生命周期策略各有利弊：

- **每次创建新沙箱**：完全隔离，每次执行从干净状态开始，不存在状态污染风险。但创建延迟（即使快照恢复也需要 ~200ms）和成本（每个沙箱独立计费）较高。
- **复用沙箱（推荐）**：在一次对话/会话期间复用同一个沙箱。优点是零创建延迟（沙箱已存在）、状态可跨调用保持（AI 在第一次调用中创建的变量在后续调用中仍可用）。
- **E2B 的建议**：对话开始时创建沙箱，对话结束时销毁。设置合理的超时（如 10 分钟），覆盖 LLM 推理时间。使用 `keep_alive` 防止推理期间沙箱被回收。
- **多 Agent 场景的变体**：CrewAI 等框架中，可以让多个 Agent 共享同一个沙箱（通过不同工作目录隔离），也可以为每个 Agent 分配独立沙箱。选择取决于 Agent 之间是否需要共享数据。

## OpenAI Function Calling 集成

OpenAI 的 Function Calling（现称 Tool Use）是最基础的集成方式，也是许多其他框架的底层机制。

```python
from e2b_code_interpreter import Sandbox
import openai

# 定义 Tool schema
tools = [{
    "type": "function",
    "function": {
        "name": "execute_code",
        "description": "在安全沙箱中执行 Python 代码",
        "parameters": {
            "type": "object",
            "properties": {
                "code": {
                    "type": "string",
                    "description": "要执行的 Python 代码"
                }
            },
            "required": ["code"]
        }
    }
}]

# Tool handler
def handle_tool_call(tool_call, sandbox):
    if tool_call.function.name == "execute_code":
        code = json.loads(tool_call.function.arguments)["code"]
        result = sandbox.run_code(code)
        return result.text

# 在对话循环中使用
sandbox = Sandbox()
response = client.chat.completions.create(
    model="gpt-4",
    messages=messages,
    tools=tools
)
```

为什么 Tool schema 的设计如此重要？因为 LLM 根据 `description` 字段来判断何时使用这个工具。一个清晰、准确的描述能显著提高 Agent 的工具选择准确率。E2B 的经验表明，在描述中明确提到"安全沙箱"和"代码执行"能帮助 LLM 在需要运行代码时正确地选择这个工具。

## Anthropic Tool Use 集成

Anthropic 的 Claude API 使用 `tool_use` 机制，与 OpenAI 的 Function Calling 理念相同但接口格式略有不同：

```python
import anthropic
from e2b_code_interpreter import Sandbox

tools = [{
    "name": "execute_code",
    "description": "在安全沙箱中执行 Python 代码并返回结果",
    "input_schema": {
        "type": "object",
        "properties": {
            "code": {
                "type": "string",
                "description": "要执行的 Python 代码"
            }
        },
        "required": ["code"]
    }
}]

client = anthropic.Anthropic()
sandbox = Sandbox()

response = client.messages.create(
    model="claude-sonnet-4-20250514",
    tools=tools,
    messages=messages
)

# 处理 tool_use 类型的响应块
for block in response.content:
    if block.type == "tool_use":
        result = sandbox.run_code(block.input["code"])
```

注意 Anthropic 使用 `input_schema` 而非 `parameters`，返回结果中使用 `block.input` 而非 `function.arguments`。这些差异虽然细微，但在编写跨 LLM 提供商的代码时需要注意。

## LangChain 集成

LangChain 是目前最流行的 AI 应用开发框架之一，E2B 提供了官方的 LangChain Tool 集成。LangChain 的 `Tool` 抽象为 E2B 的集成提供了一个标准化的接口：

```python
from langchain_core.tools import tool
from e2b_code_interpreter import Sandbox

@tool
def execute_python(code: str) -> str:
    """在 E2B 安全沙箱中执行 Python 代码。
    用于数据分析、计算、文件处理等任务。"""
    sandbox = Sandbox()
    result = sandbox.run_code(code)
    sandbox.close()
    return result.text

# 将 tool 绑定到 LLM
from langchain_openai import ChatOpenAI
llm = ChatOpenAI(model="gpt-4").bind_tools([execute_python])
```

LangChain 的 `@tool` 装饰器自动从函数签名和 docstring 中提取 Tool schema，这比手动编写 JSON schema 更简洁。但要注意一个常见陷阱：在生产环境中，不应在每次 Tool 调用时都创建新的沙箱，而应复用已有的沙箱实例以减少延迟和成本。

```python
# 更好的模式：复用沙箱
sandbox = Sandbox()

@tool
def execute_python(code: str) -> str:
    """在 E2B 安全沙箱中执行 Python 代码。"""
    result = sandbox.run_code(code)
    return result.text
```

## CrewAI 集成

CrewAI 是一个面向多 Agent 协作的框架。在 CrewAI 中，E2B 沙箱通常作为一个共享工具提供给多个 Agent：

```python
from crewai import Agent, Task, Crew
from crewai.tools import tool
from e2b_code_interpreter import Sandbox

sandbox = Sandbox()

@tool("Code Executor")
def code_executor(code: str) -> str:
    """在安全沙箱中执行 Python 代码"""
    result = sandbox.run_code(code)
    return result.text

# 数据分析 Agent
analyst = Agent(
    role="数据分析师",
    tools=[code_executor],
    goal="分析数据并生成洞察"
)
```

CrewAI 的多 Agent 场景引入了一个有趣的设计问题：多个 Agent 是否应该共享同一个沙箱？共享沙箱意味着一个 Agent 写入的文件可以被另一个 Agent 读取（方便协作），但也意味着一个 Agent 可能意外覆盖另一个 Agent 的数据。E2B 的文件系统 API 提供了足够的灵活性来处理这两种场景——开发者可以为每个 Agent 指定独立的工作目录。

## 最佳实践

基于实际的集成经验，以下是一些通用的最佳实践：

**沙箱生命周期管理**：在对话开始时创建沙箱，在对话结束时销毁。避免每次 Tool 调用都创建新沙箱——这不仅增加延迟，还会产生不必要的计费。使用 `keep_alive` 参数确保沙箱在 LLM 推理期间不会因超时被回收。

**错误处理**：Tool handler 应该捕获异常并返回有意义的错误信息给 LLM，而不是让异常直接抛出。LLM 能够根据错误信息调整策略——例如修复语法错误后重试。

**结果截断**：代码执行的输出可能非常长（如打印大型 DataFrame），直接将全部输出传回 LLM 会浪费 token。建议对输出进行截断，保留关键信息。

**安全边界**：在 Tool 的 description 中明确告诉 LLM 沙箱的能力边界——可以执行 Python 代码，可以安装 pip 包，可以读写文件，但无法访问互联网（如果做了网络限制）。这帮助 LLM 避免尝试不可能成功的操作。

## 本章小结

E2B 与 AI 框架的集成遵循一个统一的模式：将沙箱操作封装为 Tool，注册到框架中，由 LLM 在推理过程中自主调用。从 OpenAI Function Calling 到 Anthropic Tool Use，从 LangChain 到 CrewAI，虽然接口格式各有差异，但底层的集成逻辑是一致的。关键的工程决策——沙箱复用、错误处理、输出截断——直接影响 AI Agent 的可靠性和用户体验。E2B SDK 的简洁 API 设计使得这些集成能以最小的代码量完成，让开发者将精力集中在 Agent 的业务逻辑而非基础设施上。
