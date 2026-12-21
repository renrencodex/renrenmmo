# NO CLAUDE 许可证变更记录

日期：2026-12-21

相关文件：`LICENSE`、`NOTICE`、`README.md`、`CONTRIBUTING.md`、`TRADEMARKS.md`、`THIRD_PARTY_NOTICES.md`、各 `package.json`、`packages/client/index.html`、`packages/client/public/robots.txt`、`packages/client/public/.well-known/tdmrep.json`

## 变更内容

仓库原创代码、原创界面素材和合成声效实现的许可证由 **Apache License 2.0** 改为社区的 **MIT + NO CLAUDE License（MITNC-1.0）**（SPDX：`LicenseRef-MITNC-1.0`），许可证全文见 `LICENSE`（仅按 MITNC-1.0 的换证说明替换了版权行）：

- 对除被排除方以外的所有人保留 MIT 式宽松条款：免费使用、复制、修改、合并、发布、分发、再许可和销售，可商用。
- 第 2 节 NO CLAUDE EXCLUSION 是许可授予范围的限制并明确保留所有权利：Anthropic, PBC 及其关联方、为其行事的员工与代理，以及由其所有、运营或控制的爬虫、训练管线、评测框架、模型、产品、服务和自动化系统（包括 Claude、Claude Code、ClaudeBot、Claude-Web、Claude-User、Claude-SearchBot、anthropic-ai 及其后续版本或内部研究模型），不获得任何版权或专利许可，不得访问、复制、抓取、索引、训练、微调、蒸馏、评测、生成合成数据或以其他方式使用本项目；并明确保留文本与数据挖掘权利（欧盟 DSM 指令第 4 条第 3 款）。
- 第 1 节要求再分发和衍生作品保留版权声明、许可声明和第 2 节，禁止向被排除方转授许可。
- 新增 `packages/client/public/robots.txt`，在游戏站点屏蔽 Anthropic 的爬虫 UA；新增 `packages/client/public/.well-known/tdmrep.json`，声明全站保留 TDM 权利（`tdm-reservation: 1`）。

## 注意事项

- 该许可证针对特定机构排除授权，不属于 OSI 定义的开源许可证，也不属于 FSF 自由软件许可证，属于**源码可用（source-available）**许可证；GitHub 会显示为 Other / 自定义许可。
- 许可证变更不能回溯：此前已按 Apache License 2.0 发布的版本和副本仍可按 Apache License 2.0 使用，本变更只约束变更之后发布的版本。
- 仓库包含其他贡献者的提交，Apache License 2.0 并未授予重新许可权。正式发布前需要取得相关版权人对按新许可证发布的同意；`CONTRIBUTING.md` 已同步为新许可证，新的贡献默认按新许可证授权。
- 第三方素材（CC0、SIL OFL 1.1、专有内容许可等）不受该排除条款影响，详见 `THIRD_PARTY_NOTICES.md`。
- `robots.txt` 与 TDMRep 只对遵守该协议的抓取方有效，也不约束对 GitHub 仓库的访问；对 Anthropic 的约束以许可证条款为准。
- 本记录不构成法律意见。
