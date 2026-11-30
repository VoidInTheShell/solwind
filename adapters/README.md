# SolWind 后端插件

三个插件在本仓库维护源码，安装到各框架后，通过随插件内置的私有 `wechat_onebot_client` 连接 SolWind 的 OneBot v11 端点。框架使用原生微信 ID 保存会话和权限，数字 ID 仅用于网关调用。

| 框架 | 插件目录 | 安装入口 |
| --- | --- | --- |
| Hermes | [wechat_onebot](hermes/wechat_onebot/README.md) | Git 子目录 |
| AstrBot | [astrbot_plugin_wechat_onebot](astrbot/astrbot_plugin_wechat_onebot/README.md) | Release ZIP 或复制目录 |
| MaiBot | [wechat_adapter](maibot/wechat_adapter/README.md) | 解压或复制到部署的 `plugins/` |

## 安装

Hermes：

```sh
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot
hermes plugins enable wechat-onebot-platform
hermes plugins list
hermes plugins update wechat-onebot-platform
```

更新使用 `plugins list` 显示的实际插件键。Git 子目录安装会复制插件内容，并保留来源以便更新。如需修复依赖，执行 `hermes pm repair`；只会从索引安装普通 Python 包，无需单独安装客户端。配置见插件 README。

AstrBot：从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `solwind-adapter-astrbot-<ver>.zip`，在插件管理中填写该资产的下载 URL 或上传 ZIP。也可复制 `astrbot/astrbot_plugin_wechat_onebot/` 到部署的 `data/plugins/astrbot_plugin_wechat_onebot/`。ZIP 根目录直接包含 `main.py` 和 `metadata.yaml`；不要把整个 SolWind 仓库 URL 当作独立 AstrBot 插件仓库安装。

MaiBot：下载 `solwind-adapter-maibot-<ver>.zip`，创建部署的 `plugins/wechat_adapter/` 后，将 ZIP 内容解压到该目录；或直接复制 `maibot/wechat_adapter/`。MaiBot 的依赖流水线按 manifest 安装普通索引依赖，然后重新加载插件；无需手动安装客户端。该目录为 **GPL-3.0-or-later**，保留 MaiBot-SnowLuma-Adapter 的 LICENSE 与署名。

升级 AstrBot/MaiBot 时替换插件源码，保留部署中的配置与令牌；使用所选版本的 requirements 重新安装依赖，再重启框架。

## 客户端版本与发布

客户端以未修改的源码随每个插件提交在 `_vendor/wechat_onebot_client/`；Hermes Git 子目录安装和 AstrBot/MaiBot ZIP 都包含它。`_vendor/README.md` 记录源目录、版本和 MIT 许可证，MaiBot 插件自身仍为 GPL-3.0-or-later。

修改客户端后运行 `python adapters/sync-client.py`，将三个副本一起提交。CI 重新同步并用 `git diff --exit-code -- adapters` 检查漂移。各插件只声明带上界的 `websockets`、`httpx` 索引依赖，MaiBot 另保留 SDK 依赖；依赖范围见各自 requirements。

能力清单只控制给智能体暴露的工具或特性。普通发送、媒体、引用、提及、ID 查询直接调用网关；`1404` 只使该次调用失败。`1504` 使用原幂等键核对状态，不换键重发。

## 本地验证与 CI

上游版本固定为各源分支新增适配器前的提交：

| 框架 | 公开仓库 | 提交 | Python |
| --- | --- | --- | --- |
| Hermes | NousResearch/hermes-agent | `2d2808ee84549f9836b0056750265058e5488a8a` | 3.14 |
| AstrBot | AstrBotDevs/AstrBot | `3d92821ad9d90df33fc242e7b159a3260075eb2c` | 3.12 |
| MaiBot | Mai-with-u/MaiBot | `2a9af62cec37035d29237acbe2cf3adceb700b27` | 3.12 |

克隆对应公开仓库到仓库外的临时目录并 checkout 上表提交，安装 `uv==0.13.10`，从 SolWind 根目录运行（替换占位符）：

```sh
ADAPTER_PYTHON=3.14 bash adapters/test-adapter.sh hermes <临时Hermes目录> <临时venv绝对路径>
ADAPTER_PYTHON=3.12 bash adapters/test-adapter.sh astrbot <临时AstrBot目录> <临时venv绝对路径>
ADAPTER_PYTHON=3.12 bash adapters/test-adapter.sh maibot <临时MaiBot目录> <临时venv绝对路径>
```

脚本会修改临时框架目录：安装框架与插件的普通索引依赖，复制内置客户端的插件并运行测试；不会安装独立客户端包。每个适配器都有独立进程导入测试，显式阻断全局客户端包。不要指定运行中的部署目录。Hermes 在上游项目目录内安装，以使用它自己的 uv Pillow 版本覆盖配置。

`adapters.yml` 在插件、客户端或适配器工作流变化时运行三个独立作业；稳定发布也调用这些作业，全部通过后附加两个插件 ZIP。原有 server/web 构建与版本计算保持原流程。测试仅使用进程内假网关，不证明真实登录、收件或已部署框架验收。
