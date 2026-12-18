# Changelog

## Unreleased

## 0.16.10

- 原厂导航引导时让出仪表和抬头显示。
- 保存日志时增加 Wi-Fi 和点对点连接诊断信息。

## 0.16.6

- 支持 1632×720 高清地图，优化中央地图比例。
- 顶部提示启用 Cards Pro，全屏转向卡靠右、行程条居下。
- 全屏采用运动款数字车速，导航卡片识别中断时回退到内置提示。

## 0.16.2

- 改善导航数据、重启恢复与日志存储。
- 支持可选转向卡片，中文版默认关闭。
- 车机运行与更新顺序待验证。

## 0.14.30

- 改善正常停车重启后的地图恢复，清理 Android Auto 残留输入。
- 完善固件兼容判断，保留全屏和地图位置设置。

## 0.14.26

- 改善冷启动校时和时间回退后的地图服务恢复。
- 减少正常停车被误判为地图补丁异常的情况。

## 0.14.24

- 修复部分 iDrive 7 地图画面等待和刷新延迟。
- 改善地图缩放与异常帧处理，降低资源占用。

## 0.14.22

- 改善 Android Auto 地图兼容性，降低地图显示延迟。
- 完善重启、时钟变化和降级后的补丁恢复。

## 0.14.20

- 完善仪表编码兼容判断，改善固件更新与重启后的地图恢复。
- 保留仪表全屏、HUD 与原厂告警避让。

## 0.14.18

- 独立保存驾驶员地图设置，防止设置串用。
- 降低隐藏地图的绘制开销，改善再次显示时的响应。

## 0.14.15

- 改善安卓投屏和地图恢复，保留仪表全屏。
- 安卓补丁、缩放及手机卡片设置在车机下次启动时生效。

## 0.14.6

- 改善安卓投屏重连与固件兼容识别。
- 支持纯图层主题显示地图，保留全屏和恢复保护。

## 0.13.1
## 0.14.17

While the map is not seen (the cluster showing other content in its
slot or the slot locked, the HUD giving way to BMW's lists, or the app
hosting it hiding it, also a cluster theme on a page without the map),
the head unit makes one map picture a second instead of one for every
frame and sends none, and the HUD map is not scaled. The phone's stream is
still decoded, so the map is back with its newest picture the moment it
is seen again; with the cluster-render released with it, that picture is
the first one the cluster draws.

## 0.14.16

A map setting the app saves for one driver profile goes into that
profile's settings only; one made for another driver than the one in use
is not saved. While any driver has own settings, a map setting from an
earlier Maps on cluster is not saved either: update the app. Settings
saved by earlier versions stay as they are.

## 0.14.15

The map service runs in the head unit's slice for standard services, level
with the HMI.

## 0.14.14

Android Auto: Patch, Remove patch, Zoom and the turn card take effect at
the next head-unit start (**Restart head unit**), so Android Auto's
touchscreen and iDrive controller keep working after them. Several can be
changed before that restart; changing one back to what already runs leaves
nothing waiting.

## 0.14.13

The patch and recovery services run in the head unit's slice for standard
services, and the journal keeper in its slice for background work, so none
of them takes CPU time ahead of the HMI.

## 0.14.12

The tests build with the cluster renderer's iDrive 7 log-level handling
left out, as the map feed test does not use it. Nothing changes on the car.

## 0.14.11

The map's frames go to the cluster renderer through shared memory where
the renderer takes them, which takes less CPU for each frame. The receive
and decode threads wait without waking while no stream comes.

## 0.14.10

The tests run at once: `make test` takes about a minute and a half instead
of about 18, with the same checks. Nothing changes on the car.

## 0.14.9

Building from source retries a failed package download and shows its
error.

## 0.14.8

The tests remove their temporary files and stop the processes they start
however a run ends, also when it fails or is interrupted.

## 0.14.7

CarPlay's cluster map works on cars where removing or updating
another CarPlay safe-area tool left `Changed by another tool`; restart the
head unit after updating.

## 0.14.6

Uses about 10 MB less of the head unit's memory: the diagnostic DLT
capture now runs inside the patch service instead of a service of its own.
Boot recovery and the journal keeper stay separate.

## 0.14.5

A cluster theme app that draws with layers only can show the map inside its
theme, under its frame and readouts, with a cluster-render release after 0.8.1. The
map goes back to its own place when the theme hides, ends it or exits.
The map's layer says it is the hosted map, so the theme's frame stays over
it. A host whose place the map cannot be drawn in leaves the map in its
own place. Nothing else changes.

## 0.14.4

The rollback and Android Auto tests pass when run side by side or on a busy
machine, and the rollback test also checks this version as the release it
becomes.

## 0.14.3

The patch checks the places it edits, not the whole file: a carplay or
aapd of a known version whose file differs only elsewhere, as on another
firmware image, gets the cluster map like any other. Save logs shows which
part of such a file differs.
A patch you removed with Remove patch stays removed after a car software
update too, until you press Patch. A version whose patch fails its own
check is not tried again at each head-unit start.

## 0.14.2

Installing or updating turns the CarPlay and Android Auto map patches on
by itself for every car software version it can check, with no Patch press
and no more `Untested version`; a version new to your car is removed again
by itself if the head unit then fails to start. A patch you removed stays
removed.

## 0.14.1

The Wi-Fi band test waits for each sample to finish, so it passes on a
busy machine too.

## 0.14.0

Android Auto: the cluster map starts at every connection, also after you
leave the car and get back in, without a route planned.

## 0.13.0

## 0.11.1
Android Auto's cluster map patch is applied in aapd's memory each time it
starts, as CarPlay's is: `/usr/bin/aapd` and `/etc/aapd.conf` stay as they
ship. Updating from an earlier version puts the original files back and
keeps the map, your zoom and turn-card settings included.

## 0.12.1

The rollback tests treat 0.11.0 and later as releases that patch CarPlay in
memory.
A map shown inside another app's scene on the cluster appears as soon as
its picture is ready, including when that app shows it again while the map
is still.

## 0.12.0

While another app's content on the cluster asks for upload bandwidth
(cluster-render's `others_fps`), the map runs at the lower frame rate it
asks for and makes no more pictures than that, and goes back to its own
rate when that app hides its content or exits.

## 0.11.0

- Apply CarPlay map changes in memory and migrate known disk patches to stock.
- Preserve CN fullscreen, HUD, target and diagnostic behavior.

## 0.10.13

- Keep diagnostic journals in RAM; preserve bounded failure and shutdown logs with CN diagnostics.

- 修复 Android Auto 显示未就绪时异常退出，并完善自动恢复。
- 保留全屏、显示位置和 HUD 设置，补充故障诊断信息。

## 0.10.5 (CN)

- 修正兼容 CarPlay 地图的到达时间显示请求。
- 改进日志导出，减少无关内容并隐藏敏感信息。

## 0.10.4

支持兼容的 CarPlay 地图显示到达时间卡片。 完善旧补丁升级与恢复处理。

## 0.10.1

- Beta：适配主题内嵌地图的裁切、隐藏与重连，保留仪表盘全屏切换。

## 0.9.16

- Add `panel_gauges` as a logical cluster target, using the full physical
  ID7 panel and the renderer's gauge alpha mask.
- Report mask support to the settings application. Reject unsupported
  mode changes and stop a retained expanded layer if a restarted renderer
  does not support its mask. Standard map mode remains available.
## 0.10.12

The diagnostic journal is kept in memory and written to storage only around
failures and at shutdown, which greatly reduces writes to the head unit's
storage.
