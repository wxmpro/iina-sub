# tests

这些用例用 `mock-iina.js` 顶替 IINA 运行时，在普通 Node 里跑插件的真实代码。
目录必须放在仓库根下，因为 `plugin-loader.js` 用 `../<module>.js` 找插件模块。

```bash
node tests/run.js
```

## 当前状态（2026-12-12）

**63 passed / 0 failed。**

`run.js` 是默认入口，覆盖 `srt.js`、`worker.js`、`engines.js` 的纯函数与
安全边界，以及 `main.js` 的缓存加载、自动转写、首次运行问答、队列与音轨。
每次 `loadPlugin()` 都会清空插件模块缓存与全局状态，等价于一次新的播放器启动。

`security.js` 与 `integration.js` 是独立入口；`integration.js` 需要真实视频、
`WHISPER_CLI` 和 `WHISPER_MODEL`，不属于默认套件。

本目录不随发布包（`scripts/package.sh` 的文件清单是显式枚举的）。
