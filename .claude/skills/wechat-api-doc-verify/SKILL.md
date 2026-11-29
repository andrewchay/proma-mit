---
name: wechat-api-doc-verify
description: |
  用微信官方文档 MCP 核对公众号（原订阅号）/服务号的接口规格，避免凭记忆写错限制值。
  Use when: (1) 要改 apps/electron/src/main/lib/new-media/adapters/wechat-*.ts 里的接口参数或限制，
  (2) 怀疑某个上限/字段/错误码可能过时，(3) 真机验收失败但报错不明感，(4) 新增微信接口接入。
  覆盖：MCP 地址与 7 个工具、按 path 读文档、核对清单、常见写错点。
author: Claude Code
version: 1.0.0
date: 2026-11-29
---

# 微信接口文档核对

## 为什么需要这个

微信接口的限制值（标题 32 字、正文 2 万字符、正文图 1MB 且仅 jpg/png…）散落在文档各处，
凭记忆写必然出错。本项目曾把标题上限写成 64（官方 32）、作者写成 8（官方 16），
**超长标题会一路放行到平台侧才被拒**，报错时机晚且难定位。

微信提供了官方文档 MCP，**无需鉴权**，直接查得到权威规格。

## 快速开始

MCP 服务：`https://developers.weixin.qq.com/doc/mcp`（Streamable HTTP，无鉴权）

也可以直接走 HTTP，不必配 MCP 客户端：

```bash
# 列出全部工具
curl -s https://developers.weixin.qq.com/doc/api/tools

# 搜索文档
curl -s -X POST https://developers.weixin.qq.com/doc/api/tool/search_docs \
  -H "Content-Type: application/json" \
  -d '{"query":"新增草稿 draft/add","sector":"doc/service/api","limit":5}'

# 按 path 读全文
curl -s -X POST https://developers.weixin.qq.com/doc/api/tool/read_doc \
  -H "Content-Type: application/json" \
  -d '{"path":"doc/service/api/material/permanent/api_uploadimage.md","limit":8000}'
```

返回 `{"ok":true,"result":...}`；失败是 `{"ok":false,"error":"..."}`。

## 常用文档 path

服务号：`doc/service/api`（421 篇）、`doc/service/guide`（172 篇）
公众号（原订阅号）：`doc/subscription/api`（273 篇）、`doc/subscription/guide`（107 篇）

本项目用到的关键接口：

| 用途 | path |
|---|---|
| 正文内嵌图 | `doc/service/api/material/permanent/api_uploadimage.md` |
| 永久素材 | `doc/service/api/material/permanent/api_addmaterial.md` |
| 新增草稿 | `doc/service/api/draftbox/draftmanage/api_draft_add.md` |
| 发布草稿 | `doc/service/api/public/api_freepublish_submit.md` |
| 发布状态 | `doc/service/api/public/api_freepublish_get.md` |

## 核对清单

改 `wechat-direct-draft-service.ts` / `wechat-direct-media-service.ts` 前，逐项确认：

1. **读「注意事项」和「适用范围」两节** —— 限制值和账号类型白名单都在这里，参数表里没有。
2. **账号类型**：文档区分「公众号」「服务号」，前者可能标「仅认证」。写错会导致能力矩阵误判。
3. **格式白名单**：不同接口接受的格式不同（正文图仅 jpg/png，永久素材收 gif/bmp）。
4. **改完更新 `verifiedAt` 与 `source`**，并在测试里断言新值。

## 常见写错点

- 正文图（`uploadimg`）不占素材库 10 万配额，但**仅 jpg/png 且 <1MB**。
- 永久素材缩略图（thumb）**仅 64KB、仅 JPG**。
- 草稿 `title` 与 `author` 都要求「不要用 Unicode 转义格式」，直接传字符串。
- `content` 里外部图片 URL 会被过滤，必须先用 `uploadimg` 换成本站 URL。

## 注意事项

- 文档保证**接口契约**，不保证**账号权限**。真机验收仍然必须做，缺权限时接口返回 errcode。
- 长文档用 `offset` + `chunk.nextOffset` 分页，别一次拉满。
