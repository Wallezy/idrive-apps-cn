# idrive-apps-cn

组合仪表数据提供可选增强导航卡片和全屏地图车速。感谢 Benn 在
BMW-iD7-CarPlay-Cards-Pro 中提供的导航识别、卡片合成与车速字形。
作者署名、完整声明和 GPL 许可随应用包与源码提供。
[原作者项目](https://github.com/EMUHUME/BMW-iD7-CarPlay-Cards-Pro)

[English](README.md) | 简体中文

Wallezy 维护的 MGU 国内发行版应用仓库，基于
[robertnisipeanu/idrive-apps](https://github.com/robertnisipeanu/idrive-apps)。
**当前处于开发阶段，尚不能作为可安装的替换版本。**
配套国内商店的集成、自更新和恢复验证完成后，才发布国内版目录。
本仓库保留上游应用 ID 和运行行为，增加发行控制、中文 README 及车主实拍图。
现有上游镜像包不等于国内版发布包。

简体中文覆盖菜单、已知动态状态、错误提示、日志下载页面及商店目录。
车机尚未报告有效语言时默认中文；明确选择其他受支持语言时跟随车机。
原始诊断日志和未知故障详情保留原文，便于定位问题。
本次本地化保持三个组件的数字版本不变，范围和同版本迁移限制见
[中文本地化说明](docs/LOCALIZATION.zh-CN.md)。

国内版目录预留地址：`https://mgu.walle.pw/mgu/cn/idrive-apps/catalog.json`。
它与 `/mgu/idrive-apps/catalog.json` 上游镜像独立，不能把两者作为同一批应用的重复来源。

适用于宝马 iDrive 7 车机（MGU）的工具和应用，面向配套的
[mgu-store-cn](https://github.com/Wallezy/mgu-store-cn) 国内发行版。
安装和更新包使用国内 HTTPS 目录。本文中的 GitHub 链接用于源码、
开发和作者署名；国内版下载链路不需要在车机中添加 GitHub 来源。

| 路径 | 说明 |
|---|---|
| [`native/cluster-render`](native/cluster-render) | 仪表盘渲染器：由一个服务在仪表盘和 HUD 上绘制各个应用的图层，支持 iDrive 7 和 iDrive 8 |
| [`native/waze-on-cluster`](native/waze-on-cluster) | 通过 cluster-render，将 CarPlay 地图（Waze、苹果地图或谷歌地图）或 Android Auto 地图显示在仪表盘上 |
| [`apps/robertn_waze_cluster`](apps/robertn_waze_cluster) | 对应的 iDrive 应用：为 CarPlay 和 Android Auto 应用或移除补丁，查看状态和日志 |
| [`release`](release) | 构建并发布商店目录 |
| `tools` | `oap_pack.js`、`oap_link.js`：应用打包工具 |

## 在 HUD 上显示地图

应用中的**显示位置**可以选择仪表盘（默认）、**HUD（实验性）**，
**仪表盘和 HUD（实验性）**或 **Off（关闭）**。关闭后两个区域恢复宝马原生内容，
不需要重新连接手机或重启。同时显示时，HUD 按实际需要占用上传带宽，
最多使用一半，为两个显示区域保留流畅显示所需的带宽。
HUD 支持由 [eroobeeroo](https://github.com/eroobeeroo) 和
[wesleyredhat](https://github.com/wesleyredhat) 贡献。
以下照片来自一辆 2021 年款 X5 xDrive45e（G05），街道名称已模糊处理。

![行驶中的 HUD 地图效果](docs/hud/hud-on-the-road.jpg)

*HUD 上显示路线、前方街道和车速。右下角显示电池功率和温度的面板来自另一个应用。*

| 处理前：Waze 夜间地图的灰蓝色背景 | 处理后：背景变为黑色，在 HUD 上不显示 |
|---|---|
| ![背景处理前](docs/hud/hud-before-black-background.jpg) | ![背景处理后](docs/hud/hud-night.jpg) |

- **大小**：以 5% 为步长，在 HUD 宽度的 30% 到 85% 之间调整，
  保持画面宽高比。标准大小为适配后的显示区域，约占宽度的 57%。
- **位置**：使用**左移、右移、上移、下移**，每次移动 10 像素，
  或选择**居中**。调整立即生效，地图保持在 HUD 显示范围内。
- **适配 HUD**：在车机上将画面缩放到显示尺寸，每秒最多处理 10 帧，
  并添加圆角。夜间地图背景会变为黑色，让道路、路线和文字浮现在视野中；
  公园等绿色区域会保留。
- **避让原生内容**：HUD 原生媒体来源列表等弹窗出现时，地图会让出显示区域，
  不因导航引导让出，也不会替换宝马原生 HUD 内容；
  **Keep HUD map over BMW's pop-ups** 可让地图在这些弹窗出现时保持显示。
- **错误保护**：如果仪表盘在 HUD 地图出现后立即重启，且连续发生两次，
  HUD 地图会保持关闭（`HUD map: Disabled after errors`，即因错误停用），
  直到更新到下一版 cluster-render 或执行 `cluster-render guard-reset`。
  仪表盘地图仍可继续使用。

在仪表盘上，地图填充中央区域：

![仪表盘中央的地图](docs/hud/cluster-map.jpg)

### 中文界面与实车效果

以下照片由 [Wallezy](https://github.com/Wallezy) 提供，展示中文界面、
仪表盘地图和 HUD 的实车效果。照片中的版本号和安装状态仅代表拍摄时的情况，
不是当前发布版本，也不代表所有车型、固件或地图应用都具有相同效果。

显示位置设置与仪表盘地图：

![中文显示位置设置，可选择仪表盘、HUD 或同时显示；左侧为仪表盘地图](docs/hud/zh-CN-cluster-settings.jpg)

HUD 地图：

![实车 HUD 地图，展示路线和车速](docs/hud/zh-CN-hud-map.jpg)

商店中的中文应用和组件名称：

![中文商店的已安装页面，展示 Waze 仪表盘显示应用及其工具组件](docs/hud/zh-CN-installed.jpg)

## 安装

国内版目录尚未发布。保留现有可用安装，等待配套
[mgu-store-cn](https://github.com/Wallezy/mgu-store-cn) 发布经过验证的安装与迁移流程。

经过发布验收后，通过国内商店安装 **Waze 仪表盘显示**。
商店会根据应用声明，从同一国内发行通道安装部署工具、仪表盘渲染器、
Waze 工具等依赖。激活、重启和恢复以该正式发布版本的说明为准。

## 构建

```sh
make -C native/cluster-render test test-x86 target    # host tests; the unit's toolchain and binary (Docker)
make -C native/waze-on-cluster test test-x86 target
node apps/robertn_waze_cluster/tools/test_control.js
node apps/robertn_waze_cluster/tools/test_page.js
node apps/robertn_waze_cluster/tools/test_i18n.js
node release/test/release_test.js
node release/test/cn_distribution_test.js
node release/release.js check                         # reproducible artifacts
```

各文件夹的 README 提供详细说明。
[`release/README.md`](release/README.md) 介绍版本、商店目录和发布流程。
提交 PR 前，请阅读 [`CONTRIBUTING.md`](CONTRIBUTING.md)：
版本号由发布流程设置。

## 许可证

除文件中的 SPDX 标头另有说明外，采用 GPL-3.0-or-later（[`LICENSE`](LICENSE)）。
供应用编译或复制使用的 cluster-render 部分，即 `include/`、`client/`、`kit/`、
`js/cluster_render_client.js` 和 `PROTOCOL.md`，采用
MPL-2.0（[`LICENSES/MPL-2.0.txt`](LICENSES/MPL-2.0.txt)）。
第三方文件保留各自的许可证：cluster-render 中的 RAMSES 和 vsomeip 接口
采用 MPL-2.0，waze-on-cluster 中的 Intel Media SDK 头文件采用 MIT，
robertn_waze_cluster 中 Project Nayuki 的二维码生成器采用 MIT。
