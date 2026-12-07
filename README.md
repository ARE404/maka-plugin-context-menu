# Maka Context Menu Editor Plugin (`maka.context-menu`)

System Context Menu Editor Quick Tool plugin for [Apache Maka](https://github.com/apache/maka) — visually create, toggle, reorder, and remove right-click menu actions for files and folders on macOS Quick Actions (`~/Library/Services`) and Windows Explorer (`HKCU\Software\Classes`).

适用于 [Apache Maka](https://github.com/apache/maka) 的系统右键菜单编辑器社区插件——在快速启动器中可视化新增、启停、排序和删除 macOS 快速操作（`~/Library/Services`）与 Windows 资源管理器（`HKCU\Software\Classes`）右键菜单项。

## Features / 功能特性

- **One-Click Quick Presets / 一键常用预设**：内置新建 Markdown 文件、新建文本文档、复制路径、在终端中打开、在 VS Code 中打开 5 个常用预设，随时按需自定义。
- **4 Action Types / 支持 4 类右键动作**：
  - **New file / 新建文件**：支持自定义默认文件名、扩展名和模板内容，防重名自增，防悬空符号链接覆盖（macOS `set -euC` + `[ -L ]`；Windows Base64 UTF-8 隔离写入）。
  - **Open with app / 使用应用打开**：自动发现本机已安装应用，也支持手填路径或可执行名。
  - **Copy path / 复制路径**：复制选中文件或文件夹路径（macOS `LC_CTYPE=UTF-8 /usr/bin/pbcopy`；Windows `Set-Clipboard` 并处理盘符根目录 `%V\.` 规范化）。
  - **Custom command / 自定义命令**：macOS 直接经 `/bin/sh` 接收 `"$@"`；Windows 经 `cmd.exe /s /c` 接收 `%1` / `%V`（强制单行校验）。
- **Defense-in-Depth Ownership & Security / 多重归属隔离与安全防线**：
  - **Strict Managed Prefix & Ownership Verification / 严格托管前缀与归属校验**：macOS 仅操作带合法 `Contents/Resources/org.apache.maka.context-menu.json` 归属标记、非符号链接路径且文件名严格匹配 `Maka-<id>.workflow` 的目录；Windows 仅操作带 `MakaContextMenuOwner` 标记的 `MakaCtx_<id>` 键及带归属头的 `MakaCtx_<id>.ps1` 脚本（以 `-ExecutionPolicy Bypass -WindowStyle Hidden -File ... -Target` 执行），绝不修改或删除任何第三方右键项。
  - **Pre-Flight Collision Refusal & Atomic Replacement / 冲突前检与原子替换**：同步前先检测非托管同名碰撞，采用临时暂存目录 + 备份回滚实现原子更新，同步后自动刷新 macOS `pbs -flush`。
  - **User-Only Caller & Mutation Enforcement / 用户态与写操作边界**：拦截非用户态调用（`agent` / `background` / `browserLease`）及缺少 `operation` 凭证的写调用，全程无 shell 拼接参数数组、固定 `LC_ALL=C` 与超时/输出上限控制。
- **Self-Contained 12-Language UI / 内置 12 国语言**：完整内置 `en`、`zh-CN`、`zh-TW`、`zh-HK`、`ja`、`ko`、`es`、`fr`、`de`、`pt-BR`、`ru`、`it` 翻译词典，零主仓 Rust 改动依赖。

## Installation / 安装方式

### Option 1: Maka Marketplace (Recommended / 推荐)

1. Open **Settings → Plugins → Community** in Maka.
2. Search for **Context Menu** (`ARE404/maka-plugin-context-menu`) under **Quick Tools**.
3. Click **Install** — Maka automatically installs both the JS Host service and NSH UI entries and wires them together.
4. Open the Quick Launcher and type `context`, `menu`, `right-click`, or `右键菜单`.

### Option 2: Install from Release URL / 通过 Release 链接安装

Download or install the latest release artifact directly:

```
https://github.com/ARE404/maka-plugin-context-menu/releases/latest/download/plugin.maka-plugin
```

## Development & Building / 开发与构建

Requirements: Node.js 22+ and the `maka` CLI.

```sh
# Run unit tests (security guards, XML/plist/wflow & PowerShell rendering, JS Host lifecycle, 12 locales)
npm test

# Build host.js + ui.js, inspect package, and export dist/plugin.maka-plugin
npm run build

# Verify exported bundle integrity and contract alignment
npm run check
```

## Architecture / 架构说明

- `maka.extension.json`: Declares both `application.host` (dedicated JavaScript realm running `host.js`) and `application.ui` (`ui.js` importing the same-package Host service and contributing `maka.quick-launcher.tool` + `maka.quick-launcher.panel`).
- `src/host.ts`, `src/render.ts`, `src/guard.ts`, `src/contract.ts`: Cross-platform JS Host service bundled into a single zero-import `host.js`.
- `src/ui.tsx`, `src/model.ts`, `src/theme.tsx`, `src/icons.tsx`, `src/locales.ts`: Self-contained NSH UI compiled with `maka application build-ui`.

## License / 许可证

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
