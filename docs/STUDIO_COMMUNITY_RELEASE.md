# 学习社区、资料商城与私信发布手册

现有练习数据继续留在原账户同步服务。帖子和私信、商城积分、资料权限与订单使用 Supabase Postgres，资料 PDF 位于私有 Storage bucket。使用 `feature/学习社区与资料商城` 的已验证提交，并按现有流程发布正式站前端。

## 数据库与开放顺序

1. 备份并核对目标 Supabase 是网站前端使用的项目。依序应用 `007_studio_access.sql` 至 `011_studio_cash.sql`。若生产数据库原有 001–006 为手工应用且无迁移历史，仅提交 007–011 的事务，避免重新执行旧的初始化脚本。
2. 通过既有管理员的已验证账户 ID 初始化 `studio_operators`，仅由数据库管理员管理成员。独立部署 `studio-download`、`studio-payments` 和 `studio-payment-notify`。支付回调函数只允许在微信签名校验和解密成功后写订单。
3. 上线前确认 DB 中所有开关为关闭。发布静态前端后，先开启 `community` 与 `messages`，验证课程入口和访客体验。再启用 `market`，核对站方能上传和出版资料，访客可浏览，普通账号只有在获取资料后才能下载。测试 PDF 仅用于隔离环境。
4. 生产微信支付上线前核对 Native 和 H5 的商户产品权限、H5 授权域名及返回域名、支付公钥与其 ID、回调发布地址、退款。通过测试环境的订单和退款回归，再验收经商户操作的一笔真实付款及退款。最后才将 `cash` 置为开启。

## 微信支付配置

只在 Supabase Functions 项目 secrets 中设置环境变量。避免把凭证写入 Git、聊天、前端或浏览器存储。

- `STUDIO_WECHAT_MCHID`、`STUDIO_WECHAT_APPID`、`STUDIO_WECHAT_MERCHANT_SERIAL`
- `STUDIO_WECHAT_PRIVATE_KEY`（PKCS#8 PEM）、`STUDIO_WECHAT_PUBLIC_KEY_ID`、`STUDIO_WECHAT_PUBLIC_KEY`（微信支付公钥 SPKI PEM）、`STUDIO_WECHAT_API_V3_KEY`
- `STUDIO_WECHAT_NOTIFY_URL` 指向 `studio-payment-notify` 的公开 HTTPS 地址，`STUDIO_SITE_ORIGIN` 设为正式站 origin。只有隔离测试环境可额外配置 `STUDIO_PREVIEW_ORIGIN`。

后台「待核对」列出待支付和退款异常订单。回调失败日志只记订单号及事件类型。管理员可按订单向微信主动查询，检查长时间待支付、退款处理中、退款异常，以及微信已到账但本地还未发放的记录。定期将微信商户账单与订单流水核对。退款成功撤销本次购买的后续下载权限，已签发的下载链接最多再有效五分钟。

## 测试与回滚

在隔离 Supabase 或兼容 PostgreSQL 里执行 `supabase/tests` 中的事务用例，每个用例结束回滚。运行 `pnpm test`、`pnpm lint`、`pnpm build`。正式站使用 Chrome/Edge 的访客会话和测试账号验证桌面与手机入口。

回滚时关闭对应开关并保留数据库记录。关闭 `cash` 只阻止新下单，已发起交易仍需保留回调和查单、退款能力，补齐对账后再考虑停用支付函数。关闭 `market` 不撤销已获得的下载。关闭 `community`、`messages` 会禁止相关前端入口与服务端访问，已保存内容仍留存。
