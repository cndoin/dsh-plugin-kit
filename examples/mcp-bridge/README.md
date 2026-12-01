# mcp-bridge

Bridges an MCP server into DeepSeek Harness as agent tools.

## Configure

| Key | Required | Meaning |
| --- | --- | --- |
| `command` | yes | Executable that starts the MCP server |
| `args` | no | Arguments passed to it |
| `transport` | no | `stdio` (default) or `http` |
| `url` | http only | Endpoint |

An install with no `command` is inert: it loads and does nothing rather than failing.
