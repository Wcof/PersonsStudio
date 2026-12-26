# 独立评审与作者答复（A2）

评审使用不同模型的独立会话，不读作者对话。先按原话、已确认要求和原始资料版本列关键预期与反例，再读业务规则、原型、证据及不确定清单；不重做整套产品。仅有作者摘要时明确披露限制。声明身份、可验证隔离和不同模型实测分别记录。

原项目只读：`project_open`、`doc_read`、`design_snapshot`、`artifact_status`、`context_read`。`verify-browser.mjs` 会写证据，不能当只读操作；需重测由作者按原断言执行或在隔离环境完成。评审报告放 `reviews/<run_id>-r<n>.md`（经 M1、`template: review-report`），记录前后摘要、允许路径与回执。确认越权标 `scope_violation:true`，原报告作废。

每个问题有稳定 ID、category、severity（blocker/major/minor）、位置及引文或截图依据。五类：missing_info、wrong_judgment、method_issue、not_as_requested、quality。无发现也写已审范围、限制和结果。作者答复引用原问题：fixed 必须带修复及复验证据；to_decision:<card_id> 未解决前不能解除阻断；rebutted:<理由> 需独立复核或人裁定。阻断/重大问题逐项处理，最多两轮，仍有争议交人。
