# dsh-session-finder

给 DeepSeek Harness（DSH）侧边栏加一个「会话正文搜索」面板：支持任意中文子串检索，弥补自带搜索对中文只能整词匹配的短板。

> 非官方插件，依赖 DSH 的内部扩展点，升级 DSH 后可能需要适配。

## 为什么需要它

DSH 自带的会话全文搜索基于 SQLite FTS5，建表时使用 `unicode61` 分词器：

```sql
CREATE VIRTUAL TABLE persisted_docs USING fts5(
  text, session_id UNINDEXED, seq UNINDEXED, type UNINDEXED, ...
  tokenize = 'unicode61'
)
```

`unicode61` 按空格和标点切词，一整段连续中文会被当作一个词。于是正文里写着「禁止洋文」时：

- 搜「洋文」→ 0 条（`MATCH` 只认完整 token）
- 搜「禁止洋文」→ 能命中

对中文用户来说，这基本等于搜不到正文。本项目绕过 `MATCH`，直接对索引里的正文做子串比对。

## 原理

```text
面板输入 ──fetch──▶ dsh-app://app/session-finder/search
                    │ Electron 协议层转发（带 cookie）
                    ▼
              Host 路由 handler
                    │ instr 子串查询
                    ▼
              session-search.db ──▶ JSON ──▶ 面板渲染高亮
```

- **Host 半**（`index.js`）：注册只读路由 `GET /session-finder/search?q=...`，对 `persisted_docs` 用 `instr(lower(text), lower(?))` 做子串查询，联查 `persisted_sessions` 拿工作区，读取投影缓存拿会话标题。
- **Client 半**（`client.js`）：通过 `ctx.slots.inject` 向 `sidebar.panellist` 注册侧边栏入口，向 `main` 注册同 id 的主面板。
- 索引库由 `@deepseek-ai/dsh-session-query-sqlite` 维护，本插件只读，不写入、不改动会话日志。

## 安装

前提：DSH 桌面版，且已在 profile 里启用会话全文索引（`session-query-sqlite` 的 `openAt` 为 `first-search` 或 `startup`，索引文件位于 `~/.dsh/cache/session-search.db`）。

1. 把本仓库放到本地，例如 `D:/2026dsh/plugins/dsh-session-finder`。

2. 在 DSH profile（`~/.dsh/profiles/desktop/package.json`）里加链接依赖：

   ```json
   "dependencies": {
     "@local/dsh-session-finder": "link:D:/2026dsh/plugins/dsh-session-finder"
   }
   ```

3. 在同一文件的 `dsh.profile.bundles` 里加一行：

   ```json
   "@local/dsh-session-finder"
   ```

4. 安装并重启 DSH：

   ```bash
   pnpm install --dir ~/.dsh/profiles/desktop
   ```

   然后完全退出 DSH 再打开（bundle 列表只在启动时读取）。

## 使用

重启后侧边栏会出现带放大镜的「会话搜索」入口。点开，输入任意中文子串即可，边输入边出结果，命中位置高亮。

结果按事件时间倒序，展示会话标题、事件类型、时间和工作区路径。

## 配置

| 项 | 位置 | 说明 |
|---|---|---|
| 查询长度上限 | `index.js` 的 `MAX_QUERY` | 默认 200，超出直接拒绝 |
| 单页条数 | `index.js` 的 `MAX_LIMIT` / `client.js` 的 `PAGE_LIMIT` | 默认 50，最大 200 |
| 摘录窗口 | `index.js` 的 `CONTEXT_CHARS` | 默认命中前后各 60 字符 |

## 已知限制

- 依赖 DSH 的内部 slot 名（`sidebar.panellist`、`main`）和桌面端协议转发，属于非稳定接口。
- 只能搜索已进入索引的会话；索引未建立或尚未收录的会话搜不到。
- 子串匹配没有 FTS 的相关度排序，结果是事件时间倒序。
- 索引路径按 `$DSH_HOME` 或 `~/.dsh` 推断，自定义 home 时需要确认。

## License

MIT

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
