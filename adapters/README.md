# SolWind 后端插件

三个插件在本仓库维护源码，安装到各框架后，通过 `wechat_onebot_client` 连接 SolWind 的 OneBot v11 端点。框架使用原生微信 ID 保存会话和权限，数字 ID 仅用于网关调用。

| 框架 | 插件目录 | 安装入口 |
| --- | --- | --- |
| Hermes | [wechat_onebot](hermes/wechat_onebot/README.md) | Git 子目录 |
| AstrBot | [astrbot_plugin_wechat_onebot](astrbot/astrbot_plugin_wechat_onebot/README.md) | Release ZIP 或复制目录 |
| MaiBot | [wechat_adapter](maibot/wechat_adapter/README.md) | 解压或复制到部署的 `plugins/` |

## 安装

Hermes：

```sh
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot
hermes plugins list
hermes plugins update wechat-onebot-platform
```

更新使用 `plugins list` 显示的实际插件键。Git 子目录安装会复制插件内容，并保留来源以便更新。依赖安装及配置见插件 README。

AstrBot：从 [Releases](https://github.com/VoidInTheShell/solwind/releases) 下载 `solwind-adapter-astrbot-<ver>.zip`，在插件管理中填写该资产的下载 URL 或上传 ZIP。也可复制 `astrbot/astrbot_plugin_wechat_onebot/` 到部署的 `data/plugins/astrbot_plugin_wechat_onebot/`。ZIP 根目录直接包含 `main.py` 和 `metadata.yaml`；不要把整个 SolWind 仓库 URL 当作独立 AstrBot 插件仓库安装。

MaiBot：下载 `solwind-adapter-maibot-<ver>.zip`，创建部署的 `plugins/wechat_adapter/` 后，将 ZIP 内容解压到该目录；或直接复制 `maibot/wechat_adapter/`。安装其 requirements 后重新加载插件。该目录为 **GPL-3.0-or-later**，保留 MaiBot-SnowLuma-Adapter 的 LICENSE 与署名。

升级 AstrBot/MaiBot 时替换插件源码，保留部署中的配置与令牌；使用所选版本的 requirements 重新安装依赖，再重启框架。

## 客户端版本与发布

各插件 requirements 使用公开 SolWind Git URL 与完整提交号固定 `clients/python`，可独立安装，不依赖本机相邻仓库。Hermes `plugin.yaml` 和 MaiBot `pyproject.toml` 同步声明该依赖。

发布时先选取已推送、包含所需客户端的 SolWind 提交或已发布 tag，再同步更新三个 requirements、Hermes `plugin.yaml`、MaiBot `pyproject.toml` 与相关说明。不要引用尚未发布的提交；通过三个 CI 作业后按原有发布流程打 tag。插件 ZIP 会保留该固定依赖，Hermes 更新时取得同一份声明。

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

脚本会修改临时框架目录：安装框架、插件 requirements 与当前 `clients/python`，复制插件并运行其测试。不要指定运行中的部署目录。Hermes 在上游项目目录内安装，以使用它自己的 uv Pillow 版本覆盖配置。

`adapters.yml` 在插件、客户端或适配器工作流变化时运行三个独立作业；稳定发布也调用这些作业，全部通过后附加两个插件 ZIP。原有 server/web 构建与版本计算保持原流程。测试仅使用进程内假网关，不证明真实登录、收件或已部署框架验收。
