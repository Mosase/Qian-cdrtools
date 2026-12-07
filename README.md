# 千 · CDR 插件

CorelDRAW 2026 的效率工具插件。工具栏挂在 CDR 里，功能界面由一个独立的 Electron 后端承载。

---

## 功能

**画布工具**（工具栏按钮，直接操作选中对象）

| | |
|---|---|
| 选择相同 | 按类型/填充/轮廓/尺寸/字体多条件筛选并选中 |
| 智能群组 | 按净空距离自动分组 |
| 快速排版 | 行列排列、按目标尺寸排满 |
| 精确替换 | 用源元素替换一批目标，保留目标中心，可跟随倾斜角度 |
| 批量入框 | 一批内容按阅读顺序放进一批框，可等比适配、置入容器、跟随角度 |
| 尺寸标注 | 宽高与间距标注，单位/字号/方位/颜色可配 |
| 统一尺寸 | 宽高相同 / 高等比 / 宽等比 |
| 四色黑转单色黑 | 富黑批量转单色黑 |
| 导图 | 按名称/格式/DPI 批量导出 |

**面板功能**（独立窗口）：计算、校对、图校、OCR、生图、设置。

OCR 与图校支持连续截图并发识别，接入 PaddleOCR / OpenAI / Gemini。

---

## 架构

```
CorelDRAW 进程
 └─ CdrTools.Docker.dll        C#/WPF：工具栏、右键菜单、命名管道服务端
     │                        VGCore COM 访问全部在 CDR 的 UI 线程上执行
     └─ CDR Plugin Runtime.exe  Electron：一个共享后端托着所有功能窗口
         └─ 功能窗口             合并进同一渲染进程（process-per-site）
```

### 一条必须先知道的约束

**功能窗口是 CDR 主窗口的属窗（owned window，走 `SetOwner`）。**

Windows 上对属窗做任何激活链相关的同步调用（`show()` / `restore()` / `focus()`），都需要
owner 窗口所在线程——也就是 CDR 的 UI 线程——配合。CDR 一忙，这些调用会**同步挂起
Electron 主进程的事件循环**，表现为"整个插件点什么都没反应"。

台架实测：宿主 UI 线程阻塞 30 秒时，一句 `show()` 同步卡了 28.5 秒。

所以代码里凡是碰窗口显示的地方都走 `SW_SHOWNOACTIVATE`（`showInactive()`），需要抢前台时
交给 CDR 自己那条线程去做。**改这一层之前先读 `electron/plugin/dock.js` 的头部注释和
`electron/plugin/stall-log.js` 里的说明。**

---

## 构建

需要 Windows x64、Node.js 22 LTS、.NET Framework 4.x 的 `csc.exe`
（用系统自带的 `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`，不需要装 VS）。

原生构建需要 CorelDRAW 2026 的 VGCore .NET Interop 程序集。请从你有权使用的
CorelDRAW 安装或 SDK 获取兼容的 `VGCore.Interop.dll`，放到本地的
`native/lib/VGCore.Interop.dll`。该目录用于本地构建依赖。


```bash
npm ci                 # 安装锁定依赖
npm run native         # 编译 C#：Docker.dll / Bridge.exe / Watchdog.exe
npm run dist           # electron-builder 打运行时到 runtime-build/
npm run payload        # 组装安装负载到 build/payload/
npm run installer      # 编译出 release/CDR插件安装器-1.0.exe
```

前一步的产物是后一步的输入，顺序不能换。`build/`、`release/`、`runtime-build/`
都不进版本库。

发布前的两道校验：

```bash
node scripts/verify-source.cjs build/payload "release/CDR插件安装器-1.0.exe"
powershell -File scripts/verify-release.ps1 -Installer "release/CDR插件安装器-1.0.exe"
```

前者比对 asar 里每个 `electron/` 文件与工作区是否逐字节一致、DLL 与版本号是否对得上；
后者比对安装器内嵌的 payload 与 `build/payload/` 的逐文件哈希。

---

## 测试

```bash
npm test                                                    # 194 个单测
npx electron . --smoke-test                                 # 真实 Electron，dock 关闭
CDR_TOOLS_TEST_DOCK_ENABLED=1 npx electron . --smoke-test   # dock 开启，多 20 个用例
```

```powershell
$env:CDR_TOOLS_TEST_DOCK_ENABLED='1'
powershell -File scripts\test-freeze.ps1 30                 # 卡死台架
```

**卡死台架不需要装 CorelDRAW。** 它是一个假宿主：真的加载 `CdrTools.Docker.dll`、
真的拉起 Electron 运行时、真的走 `SetOwner` 建立属窗关系，然后在自己的 UI 线程上
`Sleep` 不泵消息。五项判定：

| 场景 | 测什么 |
|---|---|
| A | 宿主线程停摆时唤醒隐藏窗口 |
| A · 健康通道 | 宿主卡住期间 `pluginHealth` 能否照常回答并报告 busy |
| C | 宿主线程停摆时拖拽合并（`mergeInto`） |
| D | 宿主处于模态循环（在泵消息，但停在嵌套循环里）时唤醒窗口 |
| B | 进程数与内存占用 |

跑之前先确认没有遗留的 `CDR Plugin Runtime` 进程——它们会往同一个日志文件里写，
把测量结果串掉。

---

## 出问题时看哪里

日志都在 `%AppData%\CDRToolsPlugin\`：

| 文件 | 内容 |
|---|---|
| `runtime-stall.log` | Electron 侧停顿取证：晚了多久、墙钟/单调钟/CPU 三件套、最近的慢同步块 |
| `native-stall.log` | CDR 侧界面线程等待记录，含"是不是插件自己的命令占的" |
| `recognition-failures.log` | OCR/图校失败：模型、HTTP 状态码、耗时、错误文案（脱敏，不含图片与密钥） |
| `dumps/` | 独立进程看门狗抓的 minidump（最多留 5 份）与它自己的日志 |

CDR 工具栏右键 →「导出诊断包」会把上面这些打包到桌面。

三层取证的分工：`markSync` + `traceWindowCalls` 覆盖 JS 侧的同步块和窗口调用；
worker 线程看门狗测"主线程被同步占住"；独立进程看门狗（`native/Watchdog.cs`）测
worker 也测不到的整进程挂起、机器休眠、主进程崩溃。

---

## 代码地图

| 路径 | 说明 |
|---|---|
| `electron/main.js` | 主进程：窗口生命周期、轮询、OCR/图校队列、设置、快捷键 |
| `electron/plugin/dock.js` | 窗口停靠/组合。**默认关闭，且从未在真实 CorelDRAW 上验证过** |
| `electron/plugin/geometry.js` | 排版/入框/替换的计划计算。纯逻辑，脱离 CDR 可单测 |
| `electron/plugin/host.js` | 到 CDR 的命名管道客户端 |
| `electron/plugin/stall-log.js` | 停顿取证。`traceWindowCalls` 整批给窗口方法插探针 |
| `native/Docker.cs` | CDR 侧：工具栏、右键菜单、管道服务端、诊断包 |
| `native/Bridge.cs` | CDR 侧：VGCore COM 访问。`Capture` / `Execute` / `DetectTilt` |
| `native/Watchdog.cs` | 独立进程看门狗 + minidump |
| `tests/FreezeHarness.cs` | 卡死台架（假宿主） |

**读代码前先读注释。** 这个项目的注释密度很高，而且大量注释记录的是"为什么当初那样写、
后来为什么改"，里面有好几个已经踩过的坑。不要当成噪音删掉。

---

## 已知边界

- `dockEnabled`（窗口停靠）默认关闭，从未在真实 CorelDRAW 上验证过。关闭时主进程的
  建窗路径与启用它之前逐字节一致，这个模块的代码一行都不会跑。
- `Execute` 超过 300 个对象会分块提交，撤销随之变成多步；这是为了缩短 CDR UI 线程被
  占住的窗口。日常几十个对象的操作仍是单步撤销。
- API 密钥存在 `%AppData%\CDRToolsPlugin\` 的配置里，用 Windows DPAPI 加密，不在仓库中。

提交问题时，请使用可公开的复现文件，去除诊断包里的用户数据、路径和凭据。

## 许可证

本项目源码采用 [MIT 许可证](LICENSE)。
