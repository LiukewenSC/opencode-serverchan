# 发布清单：@liukewen/opencode-serverchan

目标：把 scoped 包发布到 npm，然后让 OpenDock 收录。

> **npm scope 归谁所有**：`@liukewen/...` 要求你登录的 npm 账号是 `liukewen`。否则 `npm publish` 会报 403。当前 npm 账号就是 `liukewen`，可以直接发布。

## 1. 仓库地址

`package.json` 已经填好：

```json
"repository": {
  "type": "git",
  "url": "git+https://github.com/LiukewenSC/opencode-serverchan.git"
},
"homepage": "https://github.com/LiukewenSC/opencode-serverchan#readme",
"bugs": {
  "url": "https://github.com/LiukewenSC/opencode-serverchan/issues"
}
```

确认 GitHub 上已经创建 public 仓库 `LiukewenSC/opencode-serverchan`。

## 2. 创建仓库并推送

> GitHub 新仓库可能使用 SHA-256 对象格式，而 `git init` 默认仍是 SHA-1；两种格式不能互相 push，会报 `the receiving end does not support this repository's hash algorithm`。这个仓库按 SHA-256 初始化。以后新建仓库请先 clone 空仓库，或显式使用 `git init --object-format=sha256`。

```sh
cd C:\Users\kewen\Documents\OpenCode\workspace\opencode-serverchan
git init --object-format=sha256
git add .
git commit -m "Initial release"
git branch -M main
git remote add origin https://github.com/LiukewenSC/opencode-serverchan.git
git push -u origin main
```

## 3. 发布到 npm

> **注意 registry**：这台机器的 npm 当前指向 `https://registry.npmmirror.com`（淘宝镜像），镜像只能下载、不能发布。登录和发布都要走官方源：
>
> ```sh
> npm config set registry https://registry.npmjs.org/
> ```
>
> 发布完如果想恢复加速，再 `npm config set registry https://registry.npmmirror.com`。注意 `npm login` 也必须先切到官方源，否则拿到的凭据只对镜像有效。

先确认这个 scoped 包名还没有被发布：

```sh
npm view @liukewen/opencode-serverchan version
```

返回 404 表示还没有发布。登录并发布：

```sh
npm login --registry https://registry.npmjs.org/
npm publish --registry https://registry.npmjs.org/ --access public
```

> **必须开启 2FA**：npm 现在强制要求发布者账号开启双因素认证，否则会报
>
> ```
> 403 Forbidden - PUT https://registry.npmjs.org/@liukewen%2fopencode-serverchan
> Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages.
> ```
>
> **注意**：npm 网页版的 2FA 设置现在只提供 **Security key**（WebAuthn/Windows Hello），没有 Authenticator app 选项。但 CLI 里仍可开 TOTP，用这条命令：
>
> ```sh
> npm profile enable-2fa auth-and-writes --registry https://registry.npmjs.org/
> ```
>
> 流程：输入 npm 密码 → 终端打印二维码和一段 `Or enter code: <secret>` → 在验证器 App 里扫码或手动输入 secret → 输入生成的 6 位码 → **保存终端最后打印的恢复码**。
>
> 验证：
>
> ```sh
> npm profile get --registry https://registry.npmjs.org/
> ```
>
> 应显示 `two-factor auth  auth-and-writes`。之后发布时终端会提示输入 6 位 OTP：
>
> ```sh
> npm publish --registry https://registry.npmjs.org/ --access public --otp=123456
> ```
>
> **如果 `enable-2fa` 报错**：去网页用 Windows Hello 配置 Security key，然后创建 **Granular Access Token**（Access Tokens → Generate New Token → Read and write + 勾选 **Bypass two-factor authentication**），写入 `~/.npmrc` 后发布：
>
> ```sh
> npm config set //registry.npmjs.org/:_authToken=<token> --location=user
> ```
>
> 非交互环境（CI）只能用 bypass 2FA 的 token；注意 npm 计划 2027 年 1 月取消 token 直接发布。

发布前检查包内容：

```sh
npm test
npm run pack:check
```

`npm run pack:check` 应该只包含 `src/`、`README.md`、`LICENSE`、`package.json`，不能包含 `serverchan.json` 或任何 SendKey。

## 4. 让 OpenDock 收录

`package.json` 的 `keywords` 已经包含 `opencode-plugin`，发布后下一次每日同步会自动收录。

想立刻提交：

https://www.opendock.net/zh/submit

填包名 `@liukewen/opencode-serverchan` 或 npm 包页面链接即可，不需要注册。

之后每个新版本：

```sh
npm version patch
npm publish --access public
```

OpenDock 会自动更新。

## 5. 用发布版替换本地插件

现在是本地目录版本；发布后只保留一个，避免重复注册 hook：

```powershell
Rename-Item "$env:USERPROFILE\.config\opencode\plugins\serverchan" "serverchan.local-bak"
opencode plugin add @liukewen/opencode-serverchan
```

确认：

```sh
opencode plugin list
```

看到 `@liukewen/opencode-serverchan`，并且微信能收到测试消息后，就可以删掉 `serverchan.local-bak`。

## 6. 发布后自检

```sh
npm view @liukewen/opencode-serverchan
opencode plugin add @liukewen/opencode-serverchan
```

再跑一轮 OpenCode，确认微信收到标题、请求和回复。配置文件仍然是：

`C:\Users\kewen\.config\opencode\serverchan.json`

不要把 SendKey 写进仓库或 npm 包。
