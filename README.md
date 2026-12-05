# Mini Project Manager

一个个人项目管理工具。注册后可创建项目、管理任务，并在 Todo、Doing、Done 之间拖动卡片。手机和键盘用户可以打开任务，在状态菜单中移动卡片。

## 本地运行

需要 Node.js 24 或更新版本，无需安装第三方依赖。

```sh
node server.js
```

打开 [本地应用](http://127.0.0.1:3000)，点击「创建账号」。数据写入 `data/projects.sqlite`。可以用 `PORT`、`HOST` 和 `DB_PATH` 覆盖端口、监听地址和数据库文件。

## 验收

```sh
node --test
```

集成测试通过真实 HTTP 请求覆盖注册、登录、退出、项目和任务的增删改查、状态流转、跨账号隔离，以及重启后的 SQLite 持久化。测试使用临时数据库。

浏览器验收时，创建「93000 API 适配」项目，添加两项带截止日期的任务，把一项拖到 Done，确认完成进度显示 50%。刷新页面后检查数据，再缩窄窗口并通过任务菜单更改状态。

## 结构

- `public/` 提供响应式页面，使用同源 JSON API。
- `server.js` 提供 HTTP 路由、登录会话和 SQLite 数据访问。
- `test/app.test.js` 覆盖完整的 API 使用流程。

## 容器部署

```sh
docker build -t mini-project-manager .
docker run -d --name mini-project-manager --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v mini-project-data:/data mini-project-manager
```

用 HTTPS 反向代理转发到 `127.0.0.1:3000`。镜像默认使用 Secure Cookie。只在本地通过 HTTP 试跑容器时，可以在 `docker run` 加上 `-e SECURE_COOKIES=0`。部署到公网时，在代理层对注册和登录接口配置限流。使用单实例和持久化卷，并在升级前对 SQLite 做一致性备份，例如先停止服务再备份整个卷。


有问题联系18757550542 xuzhihao