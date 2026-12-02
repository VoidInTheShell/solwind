# SolWind 后端插件

三个插件在本仓库维护源码，安装到各框架后，通过随插件内置的私有 `wechat_onebot_client` 连接 SolWind 的 OneBot v11 端点。框架使用原生微信 ID 保存会话和权限，数字 ID 仅用于网关调用。

| 框架 | 插件目录 | 独立镜像仓库 | 推荐安装入口 |
| --- | --- | --- | --- |
| Hermes | [wechat_onebot](hermes/wechat_onebot/README.md) | [VoidInTheShell/solwind-adapter-hermes](https://github.com/VoidInTheShell/solwind-adapter-hermes) | `hermes plugins install VoidInTheShell/solwind-adapter-hermes` |
| AstrBot | [astrbot_plugin_wechat_onebot](astrbot/astrbot_plugin_wechat_onebot/README.md) | [VoidInTheShell/solwind-adapter-astrbot](https://github.com/VoidInTheShell/solwind-adapter-astrbot) | 插件管理填写镜像仓库 URL |
| MaiBot | [wechat_adapter](maibot/wechat_adapter/README.md) | [VoidInTheShell/solwind-adapter-maibot](https://github.com/VoidInTheShell/solwind-adapter-maibot) | `git clone` 到部署的 `plugins/` |

每次发布正式版时，CI 会把三个插件目录自动镜像到对应的独立仓库；每个镜像仓库的 `main` 分支始终等于最新正式版（`dev` 日常提交不会推送到镜像仓库）。问题反馈与代码修改仍在主仓库 `VoidInTheShell/solwind` 进行。

## 安装

### Hermes（>=0.22.5）

推荐直接从独立镜像仓库安装（根目录即 `plugin.yaml`，保留 `.git`，后续可直接用 `plugins update` 跟随正式版更新）：

```sh
hermes plugins install VoidInTheShell/solwind-adapter-hermes --enable --yes-deps
# 升级到最新正式版（镜像 main 仅在正式版发布时前移）
hermes plugins update wechat-onebot-platform
hermes gateway restart
```

备选方式（从主仓库子目录固定 40 位提交 SHA 安装；从 Release notes 取 SHA 替换占位符，子目录安装不保留 `.git`，不能依赖 `plugins update` / `check-updates`，也不要用 tree URL 或 `@tag`）：

```sh
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot --ref <commit-sha> --yes-deps --enable
# 升级
hermes plugins install VoidInTheShell/solwind#adapters/hermes/wechat_onebot --force --ref <new-commit-sha> --yes-deps --enable
hermes gateway restart
```

安装用 `--enable`，不要单独执行 `plugins enable`（会扩散工具集到所有平台）。
工具泄漏时执行 `hermes tools disable wechat_onebot --platform <p>`，微信侧执行
`hermes tools disable qq --platform wechat_onebot`。完整的 `.env`、`config.yaml`（含 `extra`）
正反向配置见 [SETUP](hermes/wechat_onebot/SETUP.md)。配置完成后再重启 gateway。

### AstrBot

推荐在 AstrBot 插件管理中直接填写独立镜像仓库地址安装（AstrBot 会拉取该仓库默认分支 `main` 的最新正式版源码归档，校验根目录 `metadata.yaml` 后安装到 `data/plugins/astrbot_plugin_wechat_onebot/` 并自动安装 `requirements.txt`；后续可在插件管理内直接更新）：

```text
https://github.com/VoidInTheShell/solwind-adapter-astrbot
```

备选方式：从 [SolWind Releases](https://github.com/VoidInTheShell/solwind/releases) 或镜像仓库 Releases 下载 `solwind-adapter-astrbot-<ver>.zip`，在插件管理中上传 ZIP 或填写该资产下载 URL；也可复制 `astrbot/astrbot_plugin_wechat_onebot/` 到部署的 `data/plugins/astrbot_plugin_wechat_onebot/`。ZIP 根目录直接包含 `main.py` 和 `metadata.yaml`；不要把整个 SolWind 主仓库 URL 当作独立 AstrBot 插件仓库安装。

### MaiBot

推荐将独立镜像仓库克隆到部署实际挂载的 `plugins/` 目录下（MaiBot 会扫描 `plugins/` 下所有非保留子目录的 `_manifest.json` 和 `plugin.py`，不依赖目录名；`config.toml` 已在 `.gitignore` 中，升级时保留本地配置）：

```sh
cd <MaiBot部署目录>/plugins
git clone --branch v<ver> https://github.com/VoidInTheShell/solwind-adapter-maibot
# 或直接克隆 main（始终为最新正式版），后续在目录内执行 git pull --ff-only 升级
```

备选方式：从 [SolWind Releases](https://github.com/VoidInTheShell/solwind/releases) 或镜像仓库 Releases 下载 `solwind-adapter-maibot-<ver>.zip`，创建部署的 `plugins/wechat_adapter/` 后将 ZIP 内容解压到该目录，或直接复制 `maibot/wechat_adapter/`。

MaiBot 的依赖流水线按 manifest 安装普通索引依赖，然后重启 MaiBot；无需手动安装客户端。在克隆或解压后的插件目录中写入 `config.toml` 的 `[plugin].enabled=true`、`[client].url`、`access_token`、稳定的 `connection_id`；[完整示例](maibot/wechat_adapter/README.md)。`adapter_policy.toml` 默认无需条目。该目录为 **GPL-3.0-or-later**，保留 MaiBot-SnowLuma-Adapter 的 LICENSE 与署名。

使用 ZIP 或手动复制升级 AstrBot/MaiBot 时替换插件源码，保留部署中的配置与令牌；由框架按新版依赖声明安装普通依赖，再重启框架。

## 客户端版本与发布

客户端以未修改的源码随每个插件提交在 `_vendor/wechat_onebot_client/`；Hermes Git 子目录安装和 AstrBot/MaiBot ZIP 都包含它。`_vendor/README.md` 记录源目录、版本和 MIT 许可证，MaiBot 插件自身仍为 GPL-3.0-or-later。

修改客户端后运行 `python adapters/sync-client.py`，将三个副本一起提交。CI 重新同步并用 `git diff --exit-code -- adapters` 检查漂移。各插件只声明带上界的 `websockets`、`httpx` 索引依赖，MaiBot 另保留 SDK 依赖；依赖范围见各自 requirements。

能力清单只控制给智能体暴露的工具或特性。普通发送、媒体、引用、提及、ID 查询直接调用网关；`1404` 只使该次调用失败。`1504` 使用原幂等键核对状态，不换键重发。

## 本地验证与 CI

本次发布加固的逐版本结果、已知限制和新增兼容修正见 [R2 验证记录](R2-VERIFICATION.md)。

Hermes 验证已部署下限和稳定版；main 为定时前瞻、允许失败。MaiBot/AstrBot 未从本次输入确认部署提交，保留原 CI 固定提交：

| 框架 | 公开仓库 | 提交 | Python |
| --- | --- | --- | --- |
| Hermes | NousResearch/hermes-agent | `v0.22.5` / `v0.23.5` / `main` | 3.14 |
| AstrBot | AstrBotDevs/AstrBot | `3d92821ad9d90df33fc242e7b159a3260075eb2c` | 3.12 |
| MaiBot | Mai-with-u/MaiBot | `2a9af62cec37035d29237acbe2cf3adceb700b27` | 3.12 |

克隆对应公开仓库到仓库外的临时目录并 checkout 上表提交，安装 `uv==0.13.10`，从 SolWind 根目录运行（替换占位符）：

```sh
ADAPTER_PYTHON=3.14 bash adapters/test-adapter.sh hermes <临时Hermes目录> <临时venv绝对路径>
ADAPTER_PYTHON=3.12 bash adapters/test-adapter.sh astrbot <临时AstrBot目录> <临时venv绝对路径>
ADAPTER_PYTHON=3.12 bash adapters/test-adapter.sh maibot <临时MaiBot目录> <临时venv绝对路径>
```

脚本会修改临时框架目录：安装框架与插件的普通索引依赖，复制内置客户端的插件并运行测试；不会安装独立客户端包。每个适配器都有独立进程导入测试，显式阻断全局客户端包。不要指定运行中的部署目录。Hermes 在上游项目目录内安装，以使用它自己的 uv Pillow 版本覆盖配置。

`adapters.yml` 在插件、客户端或适配器工作流变化时运行各框架作业及 Hermes 矩阵；稳定发布也调用这些作业，稳定矩阵通过后附加两个插件 ZIP。原有 server/web 构建与版本计算保持原流程。测试仅使用进程内假网关，不证明真实登录、收件或已部署框架验收。

## 配置与验收

先完成根 [README 的端点和后端配置](../README.md#接入后端)，再启动后端。
Hermes 参数必须放到 `platforms.wechat_onebot.extra`；令牌与用户名单放到所属 profile `.env`。
AstrBot 的正反向字段和原生 ID 权限见 [ENABLE](astrbot/astrbot_plugin_wechat_onebot/ENABLE.md)。
两端必须互通：同一 Docker 网络可使用 `solwind` 服务名；`127.0.0.1` 在容器中只指向自身。
媒体地址 `media.proxy.publicBaseUrl` 也必须从后端可达。

面板端点显示连接，后端完成平台识别/能力查询且无鉴权或导入错误，表示连接就绪。
在授权的私聊白名单或测试群 @ 后端，面板可看到对应事件与发送记录，后端出现对应微信会话/回复；
手机实际收到回复才证明收件成功。MaiBot 和 Hermes 的实号后端链路已由任务输入确认于 2026-11-30 可用，
本次代码验证仍仅使用假网关，未重新操作实号；AstrBot 不据此宣称实号通过。

版本检查：`python3 adapters/check-versions.py`，发布还传入 `vX.Y.Z` 校验 tag。
改 `VERSION` 时同步四份适配器版本元数据；开发预发布 ZIP 的文件名可带 dev 后缀，插件元数据仍跟随 `VERSION`。
Hermes 测试脚本还运行 `plugins validate` 与 `plugins doctor --ci`，普通依赖已安装后再验证。
