# dsh-whale-ore（lite）

一个运行在 **DSH（DeepSeek Harness）** 上的角色状态插件，只保留三块能力：

- **挖矿状态机**：`idle → dwell → endure → shallow → stop → sink → climax → afterglow → relapse`
- **生理周期**：周期阶段、经期状态可读可调
- **情绪**：情绪值、情绪事件与面板展示

附带设置面板与右下角浮窗。挖矿有浅挖 / 沉溺 / 冲顶 / 余韵四段节奏，支持总闸暂停、自动/手动、多角色槽位和注入额度。

> 本仓库是**干净发布版**：不含任何作者的个人配置、运行状态、聊天记录、角色文案或角色图片。所有角色文案均由使用者自行填写。

## 环境要求

- Node.js **22+**（插件使用 `node:sqlite` 时需要）
- DSH **0.2.0+**
- 运行时**无第三方依赖**

## 安装

```bash
git clone https://github.com/<your-name>/dsh-whale-ore.git
cd dsh-whale-ore
```

把插件安装到你的 DSH profile（任选一种）：

```bash
# 方式 A：本地 link（开发/自用）
dsh plugin --profile <你的profile> add link:<本插件绝对路径>

# 方式 B：复制到 profile 的 node_modules 下，目录名保持 dsh-whale-ore
```

`package.json` 里的 `dsh.bundle` / `dsh.client` 会自动把插件挂到 DSH 配置树和浏览器半边，不需要手动改宿主配置。

## 首次运行

1. 启动 DSH。
2. 打开设置面板，找到「挖矿引擎」分区。
3. 默认总闸是关闭的；确认配置后打开总闸。
4. 浮窗图标可在设置里开关；没有放置 `assets/maid-*.png` 时会自动回退为透明 1×1 图标，不影响功能。

## 数据与隐私

运行时数据**全部在插件目录之外**，不会写进本仓库：

- `<DSH_HOME>/.dsh/whale-ore/state.json`：状态账本
- `<DSH_HOME>/.dsh/whale-ore/config.json`：配置
- `<DSH_HOME>/.dsh/whale-ore/diag.log`：诊断日志

可用环境变量 `DSH_WHALE_ORE_STORE` 指定 store 目录；多实例测试时建议隔离。

需要写 `dsh-remembers` 记忆卡时，必须显式设置：

```bash
DSH_REMEMBERS_DB=<你的 memories.db 路径>
```

未设置时该功能静默跳过，不会探测任何本地绝对路径。

## 自定义文案

### 1. 挖矿正文

打开 `lib/core/mine-copy.js`，把四组空文案填成你自己的角色描写：

- `浅挖`：4 档（0–25 / 25–50 / 50–75 / 75–100）
- `沉溺`：4 档
- `高潮`：1 段
- `余韵`：1 段

约定：正文里不要出现阶段名、百分比、格数、秒数，也不要额外加旁白；由插件按阶段和进度自动选段。未填写时不会注入挖矿正文，其他面板/状态仍可正常使用。

### 2. 其他提示词

运行时会读取插件根目录 `texts/*.md`。本仓库不附带任何实际文案，只提供 `texts.example/` 说明。使用前：

```bash
cp -r texts.example texts
```

然后按 `texts.example/README.md` 里的文件名和标题约定填写。文件缺失不会崩，只会跳过对应注入并在诊断里给提示。

## 路由

- `GET  /dsh-whale-ore/state` — 面板状态
- `POST /dsh-whale-ore/config` — 改配置（部分更新）
- `POST /dsh-whale-ore/heal` — 小药丸
- `POST /dsh-whale-ore/aphrodisiac` — 春药「媚」
- `POST /dsh-whale-ore/intimacy` — 好感热改
- `GET  /dsh-whale-ore/models` — 判定模型清单
- `GET  /dsh-whale-ore/sessions` — 会话清单
- `GET/POST /dsh-whale-ore/slots` — 多角色槽位
- `GET  /dsh-whale-ore/widget.js` — 浮窗脚本
- `GET  /dsh-whale-ore/maid.png` — 浮窗图标（缺图回退 1×1）

## 自检

```bash
npm run check   # 递归对全仓 .js/.mjs 做 node --check
```

发布包**不包含**开发期的自测/集成测试脚本，避免把测试数据一起带出去；`npm run check` 只做语法与入口完整性检查。

## 目录结构

```
lib/
  core/      纯逻辑：状态机、数值、配置、面板数据
  runtime/   宿主接口：路由、驱动、注入、文本加载、浮窗
  judge/     判定（关键词 / LLM）
assets/
  widget.js  浮窗前端
client.js    设置面板前端
texts.example/  提示词模板说明（需复制为 texts/ 后填写）
```

## 免责声明

本项目仅供成年人在合法范围内用于个人角色扮演与状态模拟。使用者需自行确保所填写文案、所使用模型与所在地区法律/平台规则相符；作者不对使用者的内容与使用行为负责。

## License

MIT，见 [LICENSE](LICENSE)。
