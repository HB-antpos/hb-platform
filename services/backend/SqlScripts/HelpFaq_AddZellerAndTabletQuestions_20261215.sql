-- 使用帮助 FAQ：Windows 的 Zeller 刷卡异常 + 新增「大屏平板」标签的全部问答（改 2 条旧问答 + 新增 7 个分组、30 条问答）。
-- 背景：迁移 20261025.001-help-faq 只在两张表为空时灌种子，生产库已灌过；种子文件（help-faq-seed.json）改了不会自动进库，需执行本脚本。
-- 内容与 Data/SeedData/help-faq-seed.json、apps/web/.../faqSnapshot.json 一致（本文件由种子生成，勿手改）。
--   改动的 2 条：card-failure、manual-card（Windows 收银端），只替换已过时的句子，其余文字不动。
--   新增的 7 个分组（标签「大屏平板」）：tablet-sale、tablet-held、tablet-pay、tablet-card、tablet-close、tablet-settings、tablet-devices。
--   新增的 30 条：zeller-card-failure、tablet-remove、tablet-line-discount、tablet-order-discount、tablet-hold-recall、tablet-held-other-till、tablet-order-history、tablet-voucher、tablet-refund、tablet-no-receipt-refund、tablet-lay-by-create、tablet-lay-by-continue、tablet-zeller-card-failure、tablet-card-failure、tablet-zeller-late-result、tablet-offline-payment、tablet-daily-close、tablet-color-theme、tablet-receipt-profile、tablet-receipt-printer、tablet-manual-card、tablet-supervisor-scan、tablet-scanner-double-scan、tablet-card-terminal-pairing、tablet-anz-terminal-unresponsive、tablet-customer-display、tablet-advertisement-not-playing、tablet-app-update、tablet-remote-assist、tablet-pda-product-sync。
-- 上线顺序：本脚本 → 主 API → Web。旧接口会忽略 tablet 分组，先执行本脚本不影响线上；
--   新网页遇到还没有 tablet 的旧接口时，会用打包的快照补这个标签。
-- 安全措施：
--   1) 先把 2 条旧行完整备份到 dbo.HelpFaqQuestion_Bak_20261215（已存在则不覆盖，保留最初备份）；
--   2) 只在旧句子原样存在、新句子不存在时替换；有人在后台改过这些句子时会 THROW 并整体回滚；
--   3) 按 Code 判断，可重复执行：重复执行时 UPDATE 命中 0 行、INSERT 因已存在而跳过。
-- 回滚（公开接口有 5 分钟内存缓存，回滚后同样要等几分钟）：
--   UPDATE q SET q.StepsZh=b.StepsZh, q.StepsEn=b.StepsEn, q.TipsZh=b.TipsZh, q.TipsEn=b.TipsEn,
--                q.Version=b.Version, q.UpdatedAt=b.UpdatedAt, q.UpdatedBy=b.UpdatedBy
--     FROM dbo.HelpFaqQuestion q JOIN dbo.HelpFaqQuestion_Bak_20261215 b ON b.QuestionGUID = q.QuestionGUID;
--   DELETE FROM dbo.HelpFaqQuestion WHERE Code IN (N'zeller-card-failure', N'tablet-remove', N'tablet-line-discount', N'tablet-order-discount', N'tablet-hold-recall', N'tablet-held-other-till', N'tablet-order-history', N'tablet-voucher', N'tablet-refund', N'tablet-no-receipt-refund', N'tablet-lay-by-create', N'tablet-lay-by-continue', N'tablet-zeller-card-failure', N'tablet-card-failure', N'tablet-zeller-late-result', N'tablet-offline-payment', N'tablet-daily-close', N'tablet-color-theme', N'tablet-receipt-profile', N'tablet-receipt-printer', N'tablet-manual-card', N'tablet-supervisor-scan', N'tablet-scanner-double-scan', N'tablet-card-terminal-pairing', N'tablet-anz-terminal-unresponsive', N'tablet-customer-display', N'tablet-advertisement-not-playing', N'tablet-app-update', N'tablet-remote-assist', N'tablet-pda-product-sync') AND CreatedBy = N'faq-sql-20261215';
--   DELETE FROM dbo.HelpFaqGroup WHERE Tab = N'tablet' AND Code IN (N'tablet-sale', N'tablet-held', N'tablet-pay', N'tablet-card', N'tablet-close', N'tablet-settings', N'tablet-devices') AND CreatedBy = N'faq-sql-20261215';
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRANSACTION;

DECLARE @Now datetime2 = SYSUTCDATETIME();

-- 0) 前置检查：2 条旧问答必须都存在且未删除
IF (SELECT COUNT(*) FROM [dbo].[HelpFaqQuestion] WHERE [Code] IN (N'card-failure', N'manual-card') AND [IsDeleted] = 0) <> 2
    THROW 51991, N'待更新的 FAQ 问答不全（应有 2 条），中止。请先核对 HelpFaqQuestion。', 1;

-- 1) 备份旧行（已存在则保留最初备份）
IF OBJECT_ID(N'dbo.HelpFaqQuestion_Bak_20261215', N'U') IS NULL
    SELECT * INTO [dbo].[HelpFaqQuestion_Bak_20261215] FROM [dbo].[HelpFaqQuestion] WHERE [Code] IN (N'card-failure', N'manual-card');

-- 2) 替换已过时的句子
UPDATE [dbo].[HelpFaqQuestion]
    SET [StepsZh] = REPLACE([StepsZh], N'结果以主管的人工确认为准，系统不会再向刷卡机或银行重新核实；', N'结果以主管的人工确认为准，系统不会再向刷卡机或银行重新核实（Zeller 除外，见「Zeller 刷卡失败或结果未知怎么处理？」）；'),
        [StepsEn] = REPLACE([StepsEn], N'The supervisor’s manual confirmation is final — the system no longer re-checks with the terminal or bank.', N'The supervisor’s manual confirmation is final; the system does not check with the terminal or bank again. Zeller is the exception: see “What do I do when a Zeller card payment fails or its result is unknown?”.'),
        [TipsZh] = REPLACE([TipsZh], N'人工确认后系统不会再向刷卡机核实，所以点', N'除 Zeller 外，人工确认后系统不会再向刷卡机核实，所以点'),
        [TipsEn] = REPLACE([TipsEn], N'The system does not re-check with the terminal after a manual confirmation, so look at', N'Except for Zeller, the system does not check with the terminal again after a manual confirmation, so look at'),
        [Version] = [Version] + 1, [UpdatedAt] = @Now, [UpdatedBy] = N'faq-sql-20261215'
    WHERE [Code] = N'card-failure' AND [IsDeleted] = 0
      AND CHARINDEX(N'结果以主管的人工确认为准，系统不会再向刷卡机或银行重新核实；', [StepsZh]) > 0 AND CHARINDEX(N'结果以主管的人工确认为准，系统不会再向刷卡机或银行重新核实（Zeller 除外，见「Zeller 刷卡失败或结果未知怎么处理？」）；', [StepsZh]) = 0
      AND CHARINDEX(N'The supervisor’s manual confirmation is final — the system no longer re-checks with the terminal or bank.', [StepsEn]) > 0 AND CHARINDEX(N'The supervisor’s manual confirmation is final; the system does not check with the terminal or bank again. Zeller is the exception: see “What do I do when a Zeller card payment fails or its result is unknown?”.', [StepsEn]) = 0
      AND CHARINDEX(N'人工确认后系统不会再向刷卡机核实，所以点', [TipsZh]) > 0 AND CHARINDEX(N'除 Zeller 外，人工确认后系统不会再向刷卡机核实，所以点', [TipsZh]) = 0
      AND CHARINDEX(N'The system does not re-check with the terminal after a manual confirmation, so look at', [TipsEn]) > 0 AND CHARINDEX(N'Except for Zeller, the system does not check with the terminal again after a manual confirmation, so look at', [TipsEn]) = 0;
-- 核对：新句子必须都在（不在说明有人在后台改过原文，整体回滚后人工处理）
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'card-failure' AND [IsDeleted] = 0
    AND CHARINDEX(N'结果以主管的人工确认为准，系统不会再向刷卡机或银行重新核实（Zeller 除外，见「Zeller 刷卡失败或结果未知怎么处理？」）；', [StepsZh]) > 0
    AND CHARINDEX(N'The supervisor’s manual confirmation is final; the system does not check with the terminal or bank again. Zeller is the exception: see “What do I do when a Zeller card payment fails or its result is unknown?”.', [StepsEn]) > 0
    AND CHARINDEX(N'除 Zeller 外，人工确认后系统不会再向刷卡机核实，所以点', [TipsZh]) > 0
    AND CHARINDEX(N'Except for Zeller, the system does not check with the terminal again after a manual confirmation, so look at', [TipsEn]) > 0)
    THROW 51992, N'card-failure 的原文和预期不一致，没有更新，已中止并回滚。请人工核对。', 1;

UPDATE [dbo].[HelpFaqQuestion]
    SET [TipsZh] = REPLACE([TipsZh], N'付款页上没有临时切换按钮，需要在设置里开关。', N'付款页上没有临时切换按钮，需要在设置里开关。Zeller 在没有网络时会自动变成手动刷卡，不用改设置。'),
        [TipsEn] = REPLACE([TipsEn], N'There is no switch on the payment screen; change it in Settings.', N'There is no switch on the payment screen; change it in Settings. With Zeller, the button becomes manual card by itself when there is no network.'),
        [Version] = [Version] + 1, [UpdatedAt] = @Now, [UpdatedBy] = N'faq-sql-20261215'
    WHERE [Code] = N'manual-card' AND [IsDeleted] = 0
      AND CHARINDEX(N'付款页上没有临时切换按钮，需要在设置里开关。', [TipsZh]) > 0 AND CHARINDEX(N'付款页上没有临时切换按钮，需要在设置里开关。Zeller 在没有网络时会自动变成手动刷卡，不用改设置。', [TipsZh]) = 0
      AND CHARINDEX(N'There is no switch on the payment screen; change it in Settings.', [TipsEn]) > 0 AND CHARINDEX(N'There is no switch on the payment screen; change it in Settings. With Zeller, the button becomes manual card by itself when there is no network.', [TipsEn]) = 0;
-- 核对：新句子必须都在（不在说明有人在后台改过原文，整体回滚后人工处理）
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'manual-card' AND [IsDeleted] = 0
    AND CHARINDEX(N'付款页上没有临时切换按钮，需要在设置里开关。Zeller 在没有网络时会自动变成手动刷卡，不用改设置。', [TipsZh]) > 0
    AND CHARINDEX(N'There is no switch on the payment screen; change it in Settings. With Zeller, the button becomes manual card by itself when there is no network.', [TipsEn]) > 0)
    THROW 51992, N'manual-card 的原文和预期不一致，没有更新，已中止并回滚。请人工核对。', 1;

-- 3) 新增「大屏平板」的 7 个分组（SortOrder 与种子导入一致：每组加 10）
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-sale')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-sale', N'收银操作', N'Selling', 0, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-held')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-held', N'挂单与订单', N'Held sales & orders', 10, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-pay', N'付款与退款', N'Payments & refunds', 20, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-card')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-card', N'刷卡异常', N'Card payment problems', 30, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-close')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-close', N'日结', N'Daily close', 40, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-settings', N'设置', N'Settings', 50, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'tablet', N'tablet-devices', N'设备与升级', N'Devices & updates', 60, @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);

-- 4) 新增 30 条（SortOrder 取所在分组当前最大值 + 10，追加在分组末尾）
DECLARE @GroupGuid nvarchar(50);

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'zeller-card-failure')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'pos' AND [Code] = N'pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 pos/pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'zeller-card-failure', N'Zeller 刷卡失败或结果未知怎么处理？', N'What do I do when a Zeller card payment fails or its result is unknown?', N'付款页刷卡弹窗 · 功能砖 [k:Card transaction recovery|卡交易异常中心]', N'Card pop-up on the payment screen · [k:Card transaction recovery|卡交易异常中心] tile', N'["§没有扣款：可以重新收款","[d:Card Payment Not Approved|银行卡支付未通过]：银行没批准，或刷卡机读不到卡。点 [k:OK|知道了]，请顾客重刷、换卡，或改用其他付款方式。","[d:Card Transaction Timed Out|刷卡交易超时]：顾客没有及时刷卡。点 [k:OK|知道了] 后重新收款。刷卡被取消时不弹窗，付款页会写明顾客未被扣款。","[d:Card Terminal Connection Failed|刷卡机连接失败]：确认 Zeller 刷卡机已开机、已联网，也没有在做别的交易，再重新收款。还是连不上：[k:Settings|设置] → [k:Payment terminal|支付终端]，在 Zeller 里点 [k:Check pairing|检查配对]；没有配对就点 [k:Pair terminal|配对刷卡机]。","§结果未知：先不要再收这笔钱","付款页提示正在向 Zeller 核实结果时请等待，最多约 3 分钟，这时不要让顾客重新刷卡。","还是查不到时，弹出 [d:Previous Card Transaction Needs Recovery|上一笔刷卡需要恢复]。有顾客在等，点 [p:Move to recovery center and start a new sale|移至异常中心并开始新单]；要马上处理，点 [k:Open card transaction recovery|打开卡交易异常中心]。","§在卡交易异常中心处理","在 [tab:Pending|待处理] 里选中这一笔，点 [k:Check status now|立即检查]。Zeller 已批准：系统自动补成订单，不用再收款。Zeller 没批准：顾客没有被扣款，可以重新收款。","仍是未知：请能登录 Zeller 后台（Zeller Dashboard）的同事，按时间和金额找到这一笔。已付款点绿色的 [k:Confirm paid|确认已付款]，没付款点红色的 [k:Confirm not paid|确认未付款]，还不能确定点 [k:Continue waiting|继续等待]。","在弹出的窗口里可以填 [k:Supervisor note|主管备注]（选填，可点预设），再由有权限的主管扫码。保存前系统会向 Zeller 再查一次：Zeller 有明确结果时以 Zeller 为准，没有时按主管的选择保存。","§没有网络或服务器断开","付款页提示 [d:No network: cash or manual card only.|没有网络：只能收现金或手动刷卡。] 时，刷卡按钮会自动变成 [k:Manual card|手动刷卡]。先在独立刷卡机上收款，核对付款成功、金额一致后打勾，再点 [p:Confirm paid|已确认刷卡成功]。","只是服务器断开时，Zeller 和现金照常能用，不用切换；代金券和分期要等连接恢复。"]', N'["§Not charged: you can take payment again","[d:Card Payment Not Approved|银行卡支付未通过]: the bank declined, or the terminal could not read the card. Tap [k:OK|知道了], then ask the customer to try again, use another card or pay another way.","[d:Card Transaction Timed Out|刷卡交易超时]: no card was presented in time. Tap [k:OK|知道了] and take payment again. A cancelled payment shows no pop-up; the payment screen says the customer was not charged.","[d:Card Terminal Connection Failed|刷卡机连接失败]: check that the Zeller terminal is on, online and not busy with another transaction, then try again. Still no connection: [k:Settings|设置] → [k:Payment terminal|支付终端], then under Zeller tap [k:Check pairing|检查配对]. If it is not paired, tap [k:Pair terminal|配对刷卡机].","§Result unknown: do not take this payment again yet","While the payment screen says it is checking the result with Zeller, wait. It can take about 3 minutes. Do not let the customer tap again.","If there is still no result, [d:Previous Card Transaction Needs Recovery|上一笔刷卡需要恢复] appears. To serve the next customer, tap [p:Move to recovery center and start a new sale|移至异常中心并开始新单]. To deal with it now, tap [k:Open card transaction recovery|打开卡交易异常中心].","§In Card transaction recovery","Select the payment under [tab:Pending|待处理] and tap [k:Check status now|立即检查]. If Zeller approved it, the order is created automatically; do not take payment again. If Zeller did not approve it, the customer was not charged and you can take payment again.","Still unknown: ask a colleague who can sign in to Zeller Dashboard to find the payment by time and amount. If it was paid, tap the green [k:Confirm paid|确认已付款]. If not, tap the red [k:Confirm not paid|确认未付款]. If you cannot tell yet, tap [k:Continue waiting|继续等待].","In the window that opens you can add a [k:Supervisor note|主管备注] (optional; presets are available), then an authorised supervisor scans their barcode. Before saving, the system asks Zeller once more. A clear answer from Zeller is used; otherwise the supervisor’s choice is saved.","§No network, or server down","When the payment screen shows [d:No network: cash or manual card only.|没有网络：只能收现金或手动刷卡。], the card button becomes [k:Manual card|手动刷卡] by itself. Charge on the standalone terminal, check that it succeeded for the right amount, tick the box, then tap [p:Confirm paid|已确认刷卡成功].","If only the server is down, Zeller and cash still work, so there is nothing to switch. Vouchers and Lay-by are unavailable until the connection is back."]', N'["联机刷卡失败后，不要直接在 Zeller 刷卡机上输金额补收。这样收的钱在收银机里没有记录，[k:Check status now|立即检查] 查不到，即使 Zeller 后台显示已付款，也会一直是未知。","刷卡机显示读卡失败、Zeller 却查到已批准时，系统不会自动当作已付款。请看 Zeller 后台：显示 Declined 就点 [k:Confirm not paid|确认未付款]。","取消或超时后，系统约 1 分钟后会再查一次。如果查到已扣款，这一笔会出现在 [k:Card transaction recovery|卡交易异常中心]，请先处理，不要重复收款。","Zeller 单笔最低 $1.00，混合付款里刷卡的部分也一样。","没有网络时自动变成手动刷卡，需要 1.0.127 或更高版本。版本较旧时，请到 [k:Settings|设置] → [k:Payment terminal|支付终端] 打开 [t:Use manual card payment|使用手动刷卡]。"]', N'["After an integrated payment fails, do not key the amount directly on the Zeller terminal. The till has no record of that payment, so [k:Check status now|立即检查] cannot find it and the result stays unknown even when Zeller Dashboard shows it as paid.","If the terminal showed a card error but Zeller reports the payment as approved, the system does not treat it as paid. Check Zeller Dashboard: if it shows Declined, tap [k:Confirm not paid|确认未付款].","About a minute after a cancelled or timed-out payment, the system checks once more. If the customer was charged after all, the payment appears in [k:Card transaction recovery|卡交易异常中心]. Deal with it there and do not charge again.","The minimum Zeller payment is $1.00, including the card part of a split payment.","Switching to manual card by itself when there is no network needs version 1.0.127 or later. On older versions, turn on [t:Use manual card payment|使用手动刷卡] in [k:Settings|设置] → [k:Payment terminal|支付终端]."]', NULL, NULL, NULL, NULL, N'["Payment.View","Payment.Confirm"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-remove')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-sale' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-sale 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-remove', N'如何删除购物车里的商品？', N'How do I remove an item from the cart?', N'区域 ① 购物车', N'Area 1, the cart', N'["[g:Swipe left|向左滑] 商品行，点 [k:Remove|删除]。","也可以先点选商品行，再点键盘上方的 [k:Remove|删除]。","只改数量：点这一行的 [k:−] 或 [k:+]；或点选商品行，输入数量后点 [k:Qty|数量]。","全部清空：点 [k:Clear cart|清空购物车]，再点 [k:Clear sale|确认清空]；不清空点 [k:Keep sale|保留交易]。"]', N'["[g:Swipe left|向左滑] on the item line, then tap [k:Remove|删除].","Or tap the line to select it, then tap [k:Remove|删除] above the keypad.","To change the quantity only, tap [k:−] or [k:+] on the line. Or select the line, type the quantity and tap [k:Qty|数量].","To empty the cart, tap [k:Clear cart|清空购物车], then [k:Clear sale|确认清空]. To keep it, tap [k:Keep sale|保留交易]."]', N'["数量是 1 时再点 [k:−]，这一行会直接删除。","取回的挂单不能删掉最后一件。请点 [k:Clear cart|清空购物车]，这一单会回到 [k:Held sales|挂单管理]。"]', N'["Tapping [k:−] when the quantity is 1 removes the line.","You cannot remove the last item of a recalled sale. Tap [k:Clear cart|清空购物车] and the sale goes back to [k:Held sales|挂单管理]."]', NULL, NULL, NULL, NULL, N'["Sales.RemoveLine","Sales.ClearCart","Sales.ChangeQuantity"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-line-discount')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-sale' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-sale 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-line-discount', N'如何给单个商品打折或改价？', N'How do I discount or reprice one item?', N'区域 ② 键盘与折扣', N'Area 2, keypad and discounts', N'["在购物车里点选要打折的商品行。","用数字键输入数值，例如 15。","点 [k:Disc %|折扣 %] 打 15% 折扣，或点 [k:Disc $|折扣 $] 直接减 $15。","常用折扣不用输数，在 [d:Quick discount|快捷折扣] 里直接点 10% 至 50%；点 [k:None|无] 取消折扣。","要直接改售价：输入新价格后点 [k:Price|单价]。"]', N'["Tap the item line in the cart to select it.","Type a number on the keypad, for example 15.","Tap [k:Disc %|折扣 %] for 15% off, or [k:Disc $|折扣 $] for $15 off.","For common discounts, tap 10% to 50% under [d:Quick discount|快捷折扣]. Tap [k:None|无] to remove the discount.","To change the selling price, type the new price and tap [k:Price|单价]."]', N'["购物车里有 $0.00 的商品时不能付款，请先改价或删除。","没有条码的商品：输入价格后点 [k:Open item|无码商品]。"]', N'["You cannot take payment while an item is priced at $0.00. Change its price or remove it first.","For an item without a barcode, type the price and tap [k:Open item|无码商品]."]', NULL, NULL, NULL, NULL, N'["Sales.LineManualDiscount","Sales.LineQuickDiscount…","Sales.ChangePrice"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-order-discount')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-sale' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-sale 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-order-discount', N'如何给整单打折？', N'How do I discount the whole order?', N'区域 ② 键盘与折扣', N'Area 2, keypad and discounts', N'["先把所有商品加入购物车。","打开 [d:Quick discount|快捷折扣] 旁边的 [t:Whole order|整单] 开关。","直接点 10% 至 50%；或输入数值后点 [k:Disc %|折扣 %] 或 [k:Disc $|折扣 $]。","在购物车底部核对折扣和合计。"]', N'["Add all the items first.","Turn on [t:Whole order|整单] beside [d:Quick discount|快捷折扣].","Tap 10% to 50%, or type a number and tap [k:Disc %|折扣 %] or [k:Disc $|折扣 $].","Check the discount and total at the bottom of the cart."]', N'["[t:Whole order|整单] 只管下一次折扣，用完自动关闭。","购物车里有退货商品时，不能打整单折扣。"]', N'["[t:Whole order|整单] applies to the next discount only, then turns itself off.","You cannot discount the whole order while the cart contains a returned item."]', NULL, NULL, NULL, NULL, N'["Sales.OrderManualDiscount","Sales.OrderQuickDiscount…"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-hold-recall')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-held' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-held 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-hold-recall', N'如何挂单和取回挂单？', N'How do I hold a sale and recall it?', N'区域 ③ [k:Hold sale|挂单] / [k:Held sales|挂单管理]', N'Area 3, [k:Hold sale|挂单] / [k:Held sales|挂单管理]', N'["§挂单","点 [k:Hold sale|挂单]，购物车清空，可以接待下一位顾客。","§取回","先结完或挂起当前这一单，购物车要是空的。","点 [k:Held sales|挂单管理]，按时间、金额和商品找到这一单；不是今天挂的，点 [k:All|全部]。","点 [k:Recall sale|取回销售]，商品回到购物车，再继续收款。","§删除不要的挂单","在这一单上 [g:Swipe left|向左滑]，点 [k:Delete|删除]，再点 [k:Delete held sale|确认删除]。"]', N'["§Hold","Tap [k:Hold sale|挂单]. The cart empties and you can serve the next customer.","§Recall","Finish or hold the current sale first. The cart must be empty.","Tap [k:Held sales|挂单管理] and find the sale by time, amount and items. If it was not held today, tap [k:All|全部].","Tap [k:Recall sale|取回销售]. The items return to the cart and you can take payment.","§Delete a held sale","[g:Swipe left|向左滑] on the sale, tap [k:Delete|删除], then [k:Delete held sale|确认删除]."]', N'["取单中途断开时，这一单会显示 [k:Recover sale|恢复取单]：点它接着取。不取了就点 [k:Return to pending|退回待取]。"]', N'["If a recall is interrupted, the sale shows [k:Recover sale|恢复取单]. Tap it to carry on, or tap [k:Return to pending|退回待取] to leave it held."]', NULL, NULL, NULL, NULL, N'["Sales.HoldOrder","Sales.RecallOrder","History.Recall"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-held-other-till')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-held' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-held 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-held-other-till', N'商品太多，如何挂单后到另一台收银机付款？', N'How do I hold a big sale and take payment on another till?', N'区域 ③ [k:Held sales|挂单管理]', N'Area 3, [k:Held sales|挂单管理]', N'["§在这台平板上","点 [k:Hold sale|挂单]，再打开 [k:Held sales|挂单管理]。","在 [tab:This device|本机] 里找到这一单，点 [k:Share|共享]，等状态从 [d:Awaiting share|待共享] 变成 [d:Shared|已共享]。","§在另一台大屏平板上","购物车要是空的。打开 [k:Held sales|挂单管理] → [tab:Other devices|非本机]。","找到这一单，点 [k:Take on this terminal|本机在线取单]，再收款。"]', N'["§On this tablet","Tap [k:Hold sale|挂单], then open [k:Held sales|挂单管理].","Find the sale under [tab:This device|本机] and tap [k:Share|共享]. Wait for [d:Awaiting share|待共享] to change to [d:Shared|已共享].","§On the other tablet","The cart must be empty. Open [k:Held sales|挂单管理] → [tab:Other devices|非本机].","Find the sale and tap [k:Take on this terminal|本机在线取单], then take payment."]', N'["两台要在同一家分店，取单时要联网。","另一台是 Windows 收银机时，请看「Windows 收银端」里的同名问题。"]', N'["Both tills must be in the same store, and the one taking the sale must be online.","If the other till is a Windows POS, see the question with the same name in the Windows POS tab."]', NULL, NULL, NULL, NULL, N'["Sales.HoldOrder","History.Recall"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-order-history')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-held' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-held 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-order-history', N'如何查找历史订单、补打小票？', N'How do I find a past order or reprint a receipt?', N'区域 ③ [k:Reprint receipt|重新打印] / [k:Local history|本机历史] / [k:More|更多]', N'Area 3, [k:Reprint receipt|重新打印] / [k:Local history|本机历史] / [k:More|更多]', N'["§补打上一张小票","在收银页点 [k:Reprint receipt|重新打印]。","§这台平板收的订单","点 [k:Local history|本机历史]，没有网络也能看。点 [k:Today|今天]、[k:Yesterday|昨天] 或 [k:Last 7 days|近 7 天]；也可以输入订单号、条码或商品，再点 [k:Apply filters|应用筛选]。","选中订单，点 [k:Reprint receipt|重打小票]。","§全店的订单","点 [k:More|更多] → [k:History|远程历史]，按日期、终端、订单号或商品查找，同样可以重打小票。要联网。"]', N'["§Reprint the last receipt","On the sale screen, tap [k:Reprint receipt|重新打印].","§Orders taken on this tablet","Tap [k:Local history|本机历史]. It also works offline. Tap [k:Today|今天], [k:Yesterday|昨天] or [k:Last 7 days|近 7 天], or type an order number, barcode or product and tap [k:Apply filters|应用筛选].","Select the order and tap [k:Reprint receipt|重打小票].","§Orders from the whole store","Tap [k:More|更多] → [k:History|远程历史]. Search by date, terminal, order number or product, then reprint in the same way. You must be online."]', N'["在 [k:History|远程历史] 里选中订单后点 [k:Refund this order|退款此订单]，可以直接开始退货。"]', N'["In [k:History|远程历史], select an order and tap [k:Refund this order|退款此订单] to start a return."]', NULL, NULL, NULL, NULL, N'["History.View","History.Reprint","Receipt.PrintLast"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-voucher')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-voucher', N'如何使用购物券付款？', N'How do I pay with a gift card (voucher)?', N'区域 ① [p:Go to payment|跳转支付] → 付款页', N'Area 1, [p:Go to payment|跳转支付] → payment screen', N'["点 [p:Go to payment|跳转支付]。","只用一部分金额时，先输入金额；不输入就尽量用券付全部。","点 [k:Gift card|购物券]，扫券上的条码或输入券码，再点 [p:Redeem gift card|使用购物券]。","余额不够时会显示券能付多少。要用就点 [k:Use gift card $5.00|用券付 $5.00]（金额以屏幕为准），不用就点 [k:Don''t use this card|不用这张券]。","剩余金额用现金或刷卡付清。"]', N'["Tap [p:Go to payment|跳转支付].","To use only part of the balance, type the amount first. If you leave it blank, the gift card pays as much as it can.","Tap [k:Gift card|购物券], scan the barcode or enter the code, then tap [p:Redeem gift card|使用购物券].","If the balance is too low, the screen shows how much the card can pay. Tap [k:Use gift card $5.00|用券付 $5.00] (with the amount shown on your screen) to use it, or [k:Don''t use this card|不用这张券].","Pay the rest by cash or card."]', N'["先用券，再付现金或刷卡。先收了现金，[k:Gift card|购物券] 就不能点了。一单只能用一张券。","[k:Gift card|购物券] 一直是灰的：到 [k:Settings|设置] → [k:Payment settings|支付设置] → [d:Checkout payment methods|收银支付方式] 打开 [t:Gift card|购物券]，点 [k:Save payment methods|保存支付方式]。没有网络或服务器断开时也不能用。"]', N'["Use the gift card first, then cash or card. Once cash is taken, [k:Gift card|购物券] is greyed out. Only one gift card can be used per sale.","If [k:Gift card|购物券] is always greyed out, go to [k:Settings|设置] → [k:Payment settings|支付设置] → [d:Checkout payment methods|收银支付方式], turn on [t:Gift card|购物券] and tap [k:Save payment methods|保存支付方式]. It is also unavailable when the network or server is down."]', NULL, NULL, NULL, NULL, N'["Payment.TakeVoucher"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-refund')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-refund', N'有小票，如何退款？', N'How do I refund with a receipt?', N'区域 ③ [k:Returns|退货]', N'Area 3, [k:Returns|退货]', N'["点 [k:Returns|退货] → [tab:Receipt return|小票退货]。","扫小票上的条码，或输入订单号后点 [k:Find order|查询原单]。","在要退的商品上点 [k:+]，选好数量。","[d:Preferred tender|优先退款方式] 不选就按原付款方式退；也可以选 [k:Cash|现金]、[k:Card|银行卡] 或 [k:Voucher|礼券]。","核对金额，点 [p:Confirm refund|确认退款]。","显示 [d:Refund completed|退款完成] 才算退好。退款小票会自动打印，退现金时钱箱会打开。"]', N'["Tap [k:Returns|退货] → [tab:Receipt return|小票退货].","Scan the barcode on the receipt, or enter the order number and tap [k:Find order|查询原单].","Tap [k:+] on each item being returned to set the quantity.","Leave [d:Preferred tender|优先退款方式] unselected to refund the original way, or choose [k:Cash|现金], [k:Card|银行卡] or [k:Voucher|礼券].","Check the amount and tap [p:Confirm refund|确认退款].","The refund is done only when [d:Refund completed|退款完成] shows. The refund receipt prints by itself, and the drawer opens for a cash refund."]', N'["显示 [d:Refund outcome unknown|退款结果未知] 时，不要再退一次，点 [k:Recover refund|恢复退款] 查结果。","手动刷卡收的钱退不回原卡，请退现金或礼券。用券买的部分只能退成礼券。"]', N'["If it shows [d:Refund outcome unknown|退款结果未知], do not refund again. Tap [k:Recover refund|恢复退款] to check the result.","Manual card payments cannot be refunded to the card; use cash or a voucher. Anything paid for with a voucher can only be refunded as a voucher."]', NULL, NULL, NULL, NULL, N'["Returns.View","Returns.AddReceiptLine","Returns.Confirm"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-no-receipt-refund')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-no-receipt-refund', N'没有小票，如何退款？', N'How do I refund without a receipt?', N'区域 ③ [k:Returns|退货]', N'Area 3, [k:Returns|退货]', N'["点 [k:Returns|退货] → [tab:No receipt|无小票退货]。","商品有条码：扫码，或输入条码后点 [k:Add product|添加商品]。","商品没有条码：填 [i:OPENITEM description|OPENITEM 说明] 和 [i:Unit refund amount|单件退款金额]，点 [k:Add OPENITEM|添加 OPENITEM]。","核对数量和金额，点 [p:Confirm refund|确认退款]，把现金退给顾客。"]', N'["Tap [k:Returns|退货] → [tab:No receipt|无小票退货].","Item has a barcode: scan it, or type the barcode and tap [k:Add product|添加商品].","No barcode: fill in [i:OPENITEM description|OPENITEM 说明] and [i:Unit refund amount|单件退款金额], then tap [k:Add OPENITEM|添加 OPENITEM].","Check the quantity and amount, tap [p:Confirm refund|确认退款] and give the customer the cash."]', N'["无小票只能退现金，而且要联网。能查到原单时，请用「有小票」的方式退。"]', N'["Refunds without a receipt are cash only and need a connection. If you can find the original order, refund against it instead."]', NULL, NULL, NULL, NULL, N'["Returns.View","Returns.AddNoReceiptItem","Returns.Confirm"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-lay-by-create')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-lay-by-create', N'如何创建分期（Lay-by）？', N'How do I create a lay-by?', N'区域 ① [p:Go to payment|跳转支付] → 付款页', N'Area 1, [p:Go to payment|跳转支付] → payment screen', N'["把商品加入购物车，点 [p:Go to payment|跳转支付]。","打开 [t:Lay-by|分期] 开关。","在 [d:Lay-by customer|分期顾客] 点 [k:Edit|编辑]，填顾客姓名和电话（必填），点 [k:Save|保存]。","先输入首付金额，再点付款方式。不输入金额，会按全额收款。","收现金时，点 [k:Cash|现金] 后再点 [p:Complete payment|完成支付]。","出现 [p:Confirm lay-by payment|确认分期付款] 时点它。分期小票会自动打印。"]', N'["Add the items to the cart and tap [p:Go to payment|跳转支付].","Turn on [t:Lay-by|分期].","Under [d:Lay-by customer|分期顾客], tap [k:Edit|编辑], enter the customer’s name and phone (required) and tap [k:Save|保存].","Type the deposit first, then tap a payment method. If you leave the amount blank, the full amount is charged.","For cash, tap [k:Cash|现金], then [p:Complete payment|完成支付].","When [p:Confirm lay-by payment|确认分期付款] appears, tap it. The lay-by receipt prints by itself."]', NULL, NULL, N'["必须联网","订单合计至少 $50","首付至少 $20","首付只能用一种付款方式，不能用手动刷卡"]', N'["You must be online","Order total at least $50","Deposit at least $20","One payment method for the deposit, and not manual card"]', NULL, NULL, N'["Installments.Create"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-lay-by-continue')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-pay' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-pay 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-lay-by-continue', N'如何继续支付、取消或取走分期订单？', N'How do I continue, cancel or collect a lay-by?', N'区域 ③ [k:Lay-bys|分期管理]', N'Area 3, [k:Lay-bys|分期管理]', N'["§继续付款","点 [k:Lay-bys|分期管理]，扫分期小票，或输入分期号、顾客姓名或电话查找。","点 [k:Continue payment|继续付款]，先输入本次金额，再点付款方式。不输入金额，会按全部余额收款。","收现金：点 [k:Cash|现金] → [p:Complete payment|完成支付]，收好钱后点 [p:Confirm cash received|确认已收现金]。","手动刷卡：点 [k:Prepare manual card repayment|准备手动刷卡续付]，在独立刷卡机上收款，成功后点 [p:Confirm card payment received|确认刷卡机已收款]；没收到就点 [k:Not paid — go back|未付款，返回]。","§取货","付清后，顾客来取货时选中这一单，点 [k:Confirm pickup|确认已取货]。","§取消","点 [k:More actions|更多操作] → [k:Refund & cancel|退款并取消]，按屏幕显示的方式退款：付过刷卡的分期，会全部改退代金券。[k:Void|作废] 不会退款，只用于开错的分期单。"]', N'["§Continue paying","Tap [k:Lay-bys|分期管理]. Scan the lay-by receipt, or search by lay-by number, customer name or phone.","Tap [k:Continue payment|继续付款]. Type the amount first, then tap a payment method. If you leave it blank, the whole balance is charged.","Cash: tap [k:Cash|现金] → [p:Complete payment|完成支付]. Once you have the money, tap [p:Confirm cash received|确认已收现金].","Manual card: tap [k:Prepare manual card repayment|准备手动刷卡续付] and charge on the standalone terminal. If it succeeds, tap [p:Confirm card payment received|确认刷卡机已收款]. If not, tap [k:Not paid — go back|未付款，返回].","§Collect","Once it is paid off and the customer collects the goods, select the lay-by and tap [k:Confirm pickup|确认已取货].","§Cancel","Tap [k:More actions|更多操作] → [k:Refund & cancel|退款并取消] and refund the way shown on screen. If any payment was by card, everything is refunded as vouchers. [k:Void|作废] does not refund anything; use it only for a lay-by created by mistake."]', N'["分期的付款、取货和取消都要联网。","在别的设备上创建的分期，这里可以继续付款。看不到取消或取货按钮时，请回到创建它的那台设备操作；补打小票也要回那台设备。","挂单不在这里：请到 [k:Held sales|挂单管理] 取回。"]', N'["You must be online to take payments on, collect or cancel a lay-by.","You can continue paying a lay-by created on another device. If the cancel or pickup button is missing, go back to the device that created it. Receipts can also only be reprinted there.","Held sales are not listed here. Recall them from [k:Held sales|挂单管理]."]', NULL, NULL, NULL, NULL, N'["Installments.View","Installments.AddRepayment","Installments.ConfirmPickup","Installments.Cancel"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-zeller-card-failure')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-card' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-card 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-zeller-card-failure', N'Zeller 刷卡失败或结果未知怎么处理？', N'What do I do when a Zeller card payment fails or its result is unknown?', N'付款页 · 区域 ③ [k:Payment recovery|支付恢复中心]', N'Payment screen · Area 3, [k:Payment recovery|支付恢复中心]', N'["§没有扣款：可以重新收款","[d:Payment declined|支付被拒绝] 或 [d:Payment cancelled|支付已取消]：这次没有收到钱。请顾客重刷、换卡，或改用其他付款方式。","一直被拒绝：确认 Zeller 刷卡机已开机、已联网，也没有在做别的交易。再到 [k:Settings|设置] → [k:Payment settings|支付设置]，在 Zeller 里点 [k:Check pairing|检查配对]；没有配对就点 [k:Pair terminal|配对刷卡机]。","§结果未知：先不要再收这笔钱","显示 [d:Waiting for terminal|等待支付终端] 时请等待，最多约 5 分钟，不要重试，也不要换刷卡机。","显示 [d:Payment outcome unknown|支付结果未知] 时，点 [k:Recover existing payment|恢复当前支付]，系统会再查这一笔，不会重复扣款。","还是未知、又有顾客在等：点付款页上的 [k:Payment recovery|支付恢复中心]，这一单会留在那里，再点 [k:Back to sale · Start next sale|返回收银 · 开始下一单]。","§在支付恢复中心处理","先完成或挂起当前这一单。再从 [tab:Awaiting recovery|待恢复] 里选中要处理的付款，点 [k:Check and recover original payment|查询并恢复原支付]。Zeller 已批准：会回到原订单并补齐，不用再收款。Zeller 没批准：在 [tab:Failed|已失败] 里选中它，点 [k:Continue payment for original order|继续原订单付款] 重新收款。","仍是未知：请能登录 Zeller 后台（Zeller Dashboard）的同事，按时间和金额找到这一笔，再点 [k:Manually verify payment|人工核实付款]。已付款选绿色的 [k:Paid|已扣款]，没付款选红色的 [k:Confirmed unpaid|确认未扣款]，还不能确定选 [k:Still uncertain|仍无法确认]。","选 [k:Paid|已扣款] 时，[i:Verified amount|核实金额] 必须和订单金额一致。备注选填，可点预设。勾选确认信息准确，点最下方的按钮，由主管验证。","§主管验证之后","选了 [k:Paid|已扣款]：系统会先向 Zeller 再查一次。如果提示暂时无法确认处理结果，点 [k:Refresh|刷新] 看新状态：[d:Paid · Order incomplete|已扣款 · 订单未完成] 就点 [k:Check and recover original payment|查询并恢复原支付] 补齐订单；[d:Payment failed|支付失败] 表示没有扣款。","选了 [k:Confirmed unpaid|确认未扣款]：到 [tab:Resolved|已处理] 里点 [k:Continue payment for original order|继续原订单付款] 重新收款。如果变成 [d:Review required|待复核]，说明 Zeller 查到这笔已扣款，不要再收款，请主管或总部 IT 核对。"]', N'["§Not charged: you can take payment again","[d:Payment declined|支付被拒绝] or [d:Payment cancelled|支付已取消]: no payment was taken. Ask the customer to try again, use another card or pay another way.","If it keeps being declined, check that the Zeller terminal is on, online and not busy with another transaction. Then go to [k:Settings|设置] → [k:Payment settings|支付设置] and, under Zeller, tap [k:Check pairing|检查配对]. If it is not paired, tap [k:Pair terminal|配对刷卡机].","§Result unknown: do not take this payment again yet","While it shows [d:Waiting for terminal|等待支付终端], wait. It can take about 5 minutes. Do not retry or switch terminal.","If it shows [d:Payment outcome unknown|支付结果未知], tap [k:Recover existing payment|恢复当前支付]. This checks the same payment again and never charges twice.","Still unknown and customers are waiting: tap [k:Payment recovery|支付恢复中心] on the payment screen. The order is kept there, and you can tap [k:Back to sale · Start next sale|返回收银 · 开始下一单].","§In Payment recovery","Finish or hold the current sale first. Then select the payment under [tab:Awaiting recovery|待恢复] and tap [k:Check and recover original payment|查询并恢复原支付]. If Zeller approved it, the original order reopens and is completed; do not take payment again. If Zeller did not approve it, select it under [tab:Failed|已失败] and tap [k:Continue payment for original order|继续原订单付款] to take payment.","Still unknown: ask a colleague who can sign in to Zeller Dashboard to find the payment by time and amount, then tap [k:Manually verify payment|人工核实付款]. If it was paid, choose the green [k:Paid|已扣款]. If not, choose the red [k:Confirmed unpaid|确认未扣款]. If you cannot tell yet, choose [k:Still uncertain|仍无法确认].","For [k:Paid|已扣款], the [i:Verified amount|核实金额] must match the order amount. The note is optional and has presets. Tick the box to confirm the details are accurate, tap the button at the bottom, and have a supervisor verify.","§After the supervisor check","If you chose [k:Paid|已扣款], the system asks Zeller once more first. If it says the result cannot be confirmed yet, tap [k:Refresh|刷新] and check the new status. For [d:Paid · Order incomplete|已扣款 · 订单未完成], tap [k:Check and recover original payment|查询并恢复原支付] to complete the order. [d:Payment failed|支付失败] means the customer was not charged.","If you chose [k:Confirmed unpaid|确认未扣款], go to [tab:Resolved|已处理] and tap [k:Continue payment for original order|继续原订单付款] to take payment. If it changes to [d:Review required|待复核], Zeller found a charge for it. Do not take payment again; ask a supervisor or HQ IT to check."]', N'["联机刷卡失败后，不要直接在 Zeller 刷卡机上输金额补收。这样收的钱在平板里没有记录，恢复中心查不到，即使 Zeller 后台显示已付款，也会一直是未知。","刷卡机显示读卡失败、Zeller 却查到已批准时，系统不会自动当作已付款。请看 Zeller 后台：显示 Declined 就选 [k:Confirmed unpaid|确认未扣款]。","App 中途关闭或重启后，没完成的刷卡会自动移到 [k:Payment recovery|支付恢复中心]；按钮上的数字是还没处理的笔数。","Zeller 单笔最低 $1.00，混合付款里刷卡的部分也一样。"]', N'["After an integrated payment fails, do not key the amount directly on the Zeller terminal. The tablet has no record of that payment, so Payment recovery cannot find it and the result stays unknown even when Zeller Dashboard shows it as paid.","If the terminal showed a card error but Zeller reports the payment as approved, the system does not treat it as paid. Check Zeller Dashboard: if it shows Declined, choose [k:Confirmed unpaid|确认未扣款].","If the app closes or restarts during a card payment, the payment moves to [k:Payment recovery|支付恢复中心] by itself. The number on the button shows how many still need attention.","The minimum Zeller payment is $1.00, including the card part of a split payment."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-card-failure')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-card' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-card 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-card-failure', N'ANZ-Linkly 或 Square 刷卡失败、结果未知怎么处理？', N'What do I do when an ANZ-Linkly or Square card payment fails or its result is unknown?', N'付款页 · 区域 ③ [k:Payment recovery|支付恢复中心]', N'Payment screen · Area 3, [k:Payment recovery|支付恢复中心]', N'["§没有扣款：可以重新收款","[d:Payment declined|支付被拒绝] 或 [d:Payment cancelled|支付已取消]：这次没有收到钱。请顾客重刷、换卡，或改用其他付款方式。","刷卡机连不上：检查刷卡机电源和网络。急着收款时，改收现金或手动刷卡（见「如何切换到手动刷卡（独立刷卡机）？」）。","§结果未知：先不要再收这笔钱","显示 [d:Waiting for terminal|等待支付终端] 时请等待，不要重试，也不要换刷卡机。","显示 [d:Payment outcome unknown|支付结果未知] 时，点 [k:Recover existing payment|恢复当前支付] 再查一次。有顾客在等，就点 [k:Payment recovery|支付恢复中心]，再点 [k:Back to sale · Start next sale|返回收银 · 开始下一单]。","§在支付恢复中心处理","先完成或挂起当前这一单。从 [tab:Awaiting recovery|待恢复] 里选中这笔付款，点 [k:Check and recover original payment|查询并恢复原支付]。已批准的会回到原订单并补齐，不用再收款。","仍查不到：对照刷卡机小票或顾客的支付记录，点 [k:Manually verify payment|人工核实付款]。已付款选绿色的 [k:Paid|已扣款]，没付款选红色的 [k:Confirmed unpaid|确认未扣款]，还不能确定选 [k:Still uncertain|仍无法确认]，再由主管验证。"]', N'["§Not charged: you can take payment again","[d:Payment declined|支付被拒绝] or [d:Payment cancelled|支付已取消]: no payment was taken. Ask the customer to try again, use another card or pay another way.","If the terminal will not connect, check its power and network. To keep trading, take cash or use manual card (see “How do I switch to manual card payments (standalone EFTPOS)?”).","§Result unknown: do not take this payment again yet","While it shows [d:Waiting for terminal|等待支付终端], wait. Do not retry or switch terminal.","If it shows [d:Payment outcome unknown|支付结果未知], tap [k:Recover existing payment|恢复当前支付] to check again. If customers are waiting, tap [k:Payment recovery|支付恢复中心], then [k:Back to sale · Start next sale|返回收银 · 开始下一单].","§In Payment recovery","Finish or hold the current sale first. Select the payment under [tab:Awaiting recovery|待恢复] and tap [k:Check and recover original payment|查询并恢复原支付]. If it was approved, the original order reopens and is completed; do not take payment again.","Still no answer: check the terminal receipt or the customer’s payment record, then tap [k:Manually verify payment|人工核实付款]. If it was paid, choose the green [k:Paid|已扣款]. If not, choose the red [k:Confirmed unpaid|确认未扣款]. If you cannot tell yet, choose [k:Still uncertain|仍无法确认]. A supervisor then verifies it."]', N'["选 [k:Paid|已扣款] 时，系统会先向刷卡服务再查一次。有明确结果就用查到的结果，没有才按主管的选择保存。","核实后要重新收款、状态变成待复核等情况，和「Zeller 刷卡失败或结果未知怎么处理？」里「主管验证之后」的做法一样。"]', N'["When you choose [k:Paid|已扣款], the system asks the card provider once more. A clear answer is used; otherwise the supervisor’s choice is saved.","For what comes next, such as taking payment again or a payment marked for review, follow “After the supervisor check” in “What do I do when a Zeller card payment fails or its result is unknown?”."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-zeller-late-result')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-card' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-card 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-zeller-late-result', N'「迟到的刷卡结果」是什么，怎么处理？', N'What are “Late card results to check” and what do I do with them?', N'区域 ③ [k:Payment recovery|支付恢复中心] → [d:Late card results to check|迟到的刷卡结果（需核对）]', N'Area 3, [k:Payment recovery|支付恢复中心] → [d:Late card results to check|迟到的刷卡结果（需核对）]', N'["先看状态：[d:Charged after all|后来查到已扣款]、[d:Refunded after all|后来查到已退款] 或 [d:Result unclear, needs checking|结果对不上，需要核对]。意思是平板已按没付款（或没退款）处理，过了一会儿 Zeller 却查到了结果。","请能登录 Zeller 后台（Zeller Dashboard）的同事，按时间、金额和这一条上的单号找到这一笔。","顾客后来又用现金或别的卡付过：在 Zeller 后台把这一笔退给顾客。顾客没有再付过：钱已经收到，不要再收款，请联系总部 IT 处理这一单。","在 [i:What was done|实际怎么处理的] 写明处理方式，点 [k:Verify supervisor · dealt with|主管验证 · 已处理]，由主管确认。"]', N'["Check the status: [d:Charged after all|后来查到已扣款], [d:Refunded after all|后来查到已退款] or [d:Result unclear, needs checking|结果对不上，需要核对]. The tablet had closed it as not paid (or not refunded), and Zeller showed a result a little later.","Ask a colleague who can sign in to Zeller Dashboard to find the transaction by its time, amount and the Zeller reference shown on the record.","If the customer also paid by cash or another card, refund this one in Zeller Dashboard. If they did not pay again, the money has been received: do not charge again, and ask HQ IT to sort out the order.","Write what you did under [i:What was done|实际怎么处理的], tap [k:Verify supervisor · dealt with|主管验证 · 已处理] and have a supervisor confirm."]', N'["系统只提醒，不会自动补订单，也不会自动退款。","平板当时没有网络的话，恢复后才能查到，所以这条提醒可能隔一段时间才出现。"]', N'["The system only alerts you. It never creates an order or a refund by itself.","If the tablet had no network at the time, it can only check once the network is back, so the alert may appear much later."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-offline-payment')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-card' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-card 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-offline-payment', N'服务器断开或没有网络时怎么收款？', N'How do I take payment when the server is down or there is no network?', N'屏幕顶部状态栏 · 付款页', N'Status bar at the top of the screen · payment screen', N'["§顶部显示「服务器断开」","现金、[k:Manual card|手动刷卡] 和 Zeller 照常能用，不用切换。[k:Gift card|购物券] 和分期要等连接恢复。","§顶部显示「没有网络」","只能收现金或手动刷卡。付款页会自动出现 [k:Manual card|手动刷卡]，不用到设置里打开。","点 [k:Manual card|手动刷卡]，在独立刷卡机上收取屏幕显示的全部剩余金额。刷卡机也连不上时，请收现金。","核对刷卡机付款成功、金额一致后，勾选 [t:I have confirmed the card terminal payment succeeded|已确认刷卡机付款成功]，再点 [p:Confirm card payment|确认刷卡付款]。"]', N'["§The top bar shows “Server down”","Cash, [k:Manual card|手动刷卡] and Zeller still work, so there is nothing to switch. [k:Gift card|购物券] and lay-by are unavailable until the connection is back.","§The top bar shows “No network”","You can only take cash or manual card. [k:Manual card|手动刷卡] appears on the payment screen by itself; you do not need to turn it on in Settings.","Tap [k:Manual card|手动刷卡] and charge the full remaining balance shown on screen on the standalone terminal. If the terminal is offline too, take cash.","Check that the terminal payment succeeded for the right amount, tick [t:I have confirmed the card terminal payment succeeded|已确认刷卡机付款成功], then tap [p:Confirm card payment|确认刷卡付款]."]', N'["付款失败或结果不确定时不要确认，先在刷卡机上查交易记录。","在刷卡机上收了钱，一定要在平板上确认，否则这一单没有记录。","网络恢复后，手动刷卡会再保留 10 分钟，方便把手上这一单收完。"]', N'["If the payment failed or you are not sure, do not confirm it. Check the transaction history on the terminal first.","Always confirm the payment on the tablet after charging on the terminal. Otherwise the sale is not recorded.","After the network comes back, manual card stays available for 10 minutes so you can finish the current sale."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-daily-close')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-close' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-close 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-daily-close', N'如何日结（清点现金、打印日结单）？', N'How do I do the daily close (cash count and printout)?', N'区域 ③ [k:Daily close|日结]', N'Area 3, [k:Daily close|日结]', N'["§清点现金并保存","先结束当前交易，点 [k:Daily close|日结]。营业日期默认是今天，先核对 [d:Business-day summary|当日汇总]。","在 [d:Cash count|现金点算] 里点面额，输入张数或枚数，再点 [k:Next|下一格]。输错了点 [k:Clear|清零]。","核对 [d:Counted cash|实点现金]、[d:Expected cash|应有现金] 和 [d:Variance|差额]。","点 [p:Save & print|保存并打印]，日结单和现金清点单会一起打印。几秒后平板自动锁屏，需要重新登录。","§补打日结单","在 [d:Saved archives|冻结归档] 里选中那一次，点 [k:Reprint selected|补打所选归档]。","§补做以前的日期","选好营业日期，点 [k:Confirm|确定]，再点 [k:Refresh|刷新]，然后照上面清点保存。"]', N'["§Count the cash and save","Finish the current sale and tap [k:Daily close|日结]. The business date is today by default. Check the [d:Business-day summary|当日汇总] first.","Under [d:Cash count|现金点算], tap a denomination, type how many there are and tap [k:Next|下一格]. Tap [k:Clear|清零] to correct a mistake.","Compare [d:Counted cash|实点现金], [d:Expected cash|应有现金] and [d:Variance|差额].","Tap [p:Save & print|保存并打印]. The close report and cash count slip print together. A few seconds later the tablet locks and you sign in again.","§Reprint a close report","Select the close under [d:Saved archives|冻结归档] and tap [k:Reprint selected|补打所选归档].","§Close an earlier date","Pick the business date, tap [k:Confirm|确定], then [k:Refresh|刷新], and count and save as above."]', N'["清点到一半不要离开或换日期，已输入的数量不会保留。","提示已保存但没打印出来时，不要再保存一次：检查打印机后，用 [k:Reprint selected|补打所选归档]。","当天已经日结过、又没清点现金时，会问是否按 $0.00 保存。没数钱就点 [k:Go back|返回]。","平板日结不包含刷卡机结算。没有网络也能日结，联网后自动上传。"]', N'["Do not leave the page or change the date halfway through. The quantities you typed are not kept.","If it says the close was saved but did not print, do not save again. Check the printer, then use [k:Reprint selected|补打所选归档].","If the day was already closed and you have not counted any cash, it asks whether to save $0.00. If you still need to count, tap [k:Go back|返回].","The daily close on the tablet does not settle the card terminal. It works offline and uploads once the tablet is online."]', NULL, NULL, NULL, NULL, N'["DailyClose.View","DailyClose.Save","DailyClose.Reprint"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-color-theme')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-color-theme', N'如何切换界面主题和语言？', N'How do I change the colour theme or language?', N'屏幕顶部状态栏 · 调色板图标', N'Status bar at the top · palette icon', N'["点顶部的调色板图标，打开 [d:Appearance|界面主题]。","点一个主题，马上生效。","切换中英文：点顶部的 [k:EN] 或 [k:中]。"]', N'["Tap the palette icon at the top to open [d:Appearance|界面主题].","Tap a theme. It applies at once.","To switch language, tap [k:EN] or [k:中] at the top."]', N'["主题保存在这台平板上，换收银员不会变。","平板没有长者模式。看不清时可以选 [d:High Contrast|强光高对比]。"]', N'["The theme is saved on this tablet and stays the same when the cashier changes.","The tablet has no Easy View. If the screen is hard to read, try [d:High Contrast|强光高对比]."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-receipt-profile')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-receipt-profile', N'如何修改小票上的门店信息和条款？', N'How do I change the store details and terms on receipts?', N'Web 后台 · [k:System|系统管理] → [k:Store Management|分店管理]', N'Web admin · [k:System|系统管理] → [k:Store Management|分店管理]', N'["由总部在 Web 后台修改并下发，步骤见「Windows 收银端」里的同名问题。","下发后，平板约 1 分钟内自动更新。","想马上更新：[k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机]，在 [d:Receipt store profile|小票门店资料] 点 [k:Sync now|立即同步]。"]', N'["Head office edits and publishes them in Web admin. The steps are in the question with the same name in the Windows POS tab.","The tablet updates by itself within about a minute.","To update straight away, go to [k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机] and tap [k:Sync now|立即同步] under [d:Receipt store profile|小票门店资料]."]', N'["总部下发过的内容，在平板上只能看，不能改。"]', N'["Details published by head office are read-only on the tablet."]', NULL, NULL, NULL, NULL, N'["Stores.Edit","Settings.ReceiptPrinter"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-receipt-printer')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-receipt-printer', N'如何连接小票打印机，哪些小票会自动打印？', N'How do I connect the receipt printer, and which receipts print by themselves?', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机]', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机]', N'["§连接打印机","选择连接方式：[k:USB cable|USB 连接线]（仅安卓）、[k:Bluetooth LE|低功耗蓝牙] 或 [k:Classic Bluetooth|经典蓝牙]（仅安卓，要先在系统蓝牙设置里配对）。","搜索并选中打印机，点 [k:Connect & Save|连接并保存]，再点 [k:Test print|测试打印]。","§刷卡后自动打印小票","在 [d:Receipt & cash drawer|小票与钱箱] 打开 [t:Auto print|自动打印]，点 [k:Save|保存]。这个开关默认是关的。"]', N'["§Connect the printer","Choose how it connects: [k:USB cable|USB 连接线] (Android only), [k:Bluetooth LE|低功耗蓝牙] or [k:Classic Bluetooth|经典蓝牙] (Android only; pair it in the system Bluetooth settings first).","Search, select the printer and tap [k:Connect & Save|连接并保存], then [k:Test print|测试打印].","§Print card receipts by itself","Under [d:Receipt & cash drawer|小票与钱箱], turn on [t:Auto print|自动打印] and tap [k:Save|保存]. It is off by default."]', N'["退款、分期、购物券和日结一律自动打印，不看这个开关。现金销售不自动打印，需要时在完成页点 [k:Print receipt|打印小票]。","平板没有单独的银行小票开关。","蓝牙打印机断开后会自动重连。一直不打印时，先检查打印机电源和纸，再点 [k:Test print|测试打印]。"]', N'["Refunds, lay-bys, gift cards and the daily close always print, whatever the switch says. Cash sales never print by themselves; tap [k:Print receipt|打印小票] on the completion screen if the customer wants one.","The tablet has no separate switch for the bank (EFTPOS) receipt.","A Bluetooth printer reconnects by itself. If it still does not print, check its power and paper, then tap [k:Test print|测试打印]."]', NULL, NULL, NULL, NULL, N'["Settings.ReceiptPrinter"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-manual-card')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-manual-card', N'如何切换到手动刷卡（独立刷卡机）？', N'How do I switch to manual card payments (standalone EFTPOS)?', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'["§打开手动刷卡","在 [d:Checkout payment methods|收银支付方式] 打开 [t:Manual card|手动刷卡]，点 [k:Save payment methods|保存支付方式]。","§收款","在付款页点 [k:Manual card|手动刷卡]，再在独立刷卡机上收取屏幕显示的金额。","核对付款成功、金额一致后，勾选 [t:I have confirmed the card terminal payment succeeded|已确认刷卡机付款成功]，点 [p:Confirm card payment|确认刷卡付款]。"]', N'["§Turn on manual card","Under [d:Checkout payment methods|收银支付方式], turn on [t:Manual card|手动刷卡] and tap [k:Save payment methods|保存支付方式].","§Take payment","On the payment screen, tap [k:Manual card|手动刷卡], then charge the amount shown on the standalone terminal.","Check that it succeeded for the right amount, tick [t:I have confirmed the card terminal payment succeeded|已确认刷卡机付款成功], then tap [p:Confirm card payment|确认刷卡付款]."]', N'["打开后，[k:Card|信用卡] 会变灰，刷卡不再自动发到联机刷卡机。用完记得关掉。","没有网络时，手动刷卡会自动出现，不用改设置（见「服务器断开或没有网络时怎么收款？」）。"]', N'["While it is on, [k:Card|信用卡] is greyed out and payments are no longer sent to the integrated terminal. Remember to turn it off afterwards.","With no network, manual card appears by itself, so you do not need to change the setting (see “How do I take payment when the server is down or there is no network?”)."]', NULL, NULL, NULL, NULL, N'["Settings.PaymentTerminal"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-supervisor-scan')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-supervisor-scan', N'开钱箱或退货时要求主管扫码，是怎么回事？', N'Why does it ask for a supervisor scan to open the drawer or do a return?', N'区域 ③ [k:Open drawer|开箱] / [k:Returns|退货]', N'Area 3, [k:Open drawer|开箱] / [k:Returns|退货]', N'["有权限的收银员点 [k:Open drawer|开箱]，钱箱马上打开，不用扫码。","没有权限时会弹出 [d:Approval required|此操作需要主管批准]。请主管扫自己的条码，再点 [k:Verify supervisor|核验主管]。","退货也一样：没有权限的收银员，要主管扫码才能继续。"]', N'["If the cashier has permission, [k:Open drawer|开箱] opens the drawer at once with no scan.","Without permission, [d:Approval required|此操作需要主管批准] appears. Ask a supervisor to scan their barcode and tap [k:Verify supervisor|核验主管].","Returns work the same way: a cashier without permission needs a supervisor scan to continue."]', N'["平板没有「每次都要再扫一次码」的开关。想让某位员工开钱箱或退货时必须扫码，请管理员在 Web 后台调整该员工的权限。","点 [k:Open drawer|开箱] 没反应：到 [k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机]，确认已经连接打印机，并打开了 [t:Drawer|钱箱]。"]', N'["The tablet has no “scan again every time” switch. To make someone need a scan, ask an administrator to change that person’s permissions in Web admin.","If [k:Open drawer|开箱] does nothing, go to [k:Settings|设置] → [k:Peripherals|外设] → [tab:Printer|打印机] and check that a printer is connected and [t:Drawer|钱箱] is on."]', NULL, NULL, NULL, NULL, N'["CashDrawer.Open","Returns.View","Returns.Confirm"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-scanner-double-scan')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-settings' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-settings 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-scanner-double-scan', N'扫一次商品却加购了两次（或快速连扫被漏掉），怎么调扫码枪？', N'One scan adds the same item twice (or a quick re-scan is missed). How do I adjust the scanner?', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Scanner|扫码枪]', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Scanner|扫码枪]', N'["找到 [d:Scanner repeat-read filter|扫码枪重复读码过滤]，默认是 600 毫秒。","扫一次加了两件：点 [k:+] 调长，每次 100 毫秒。","连扫两件同款、第二件没加上：点 [k:−] 调短。","改完马上生效，回收银页扫几次试试。"]', N'["Find [d:Scanner repeat-read filter|扫码枪重复读码过滤]. The default is 600 ms.","One scan adds two: tap [k:+] to make it longer, 100 ms at a time.","Scanning two of the same item and the second is missed: tap [k:−] to make it shorter.","It applies at once. Go back to the sale screen and scan a few items to test."]', N'["可调范围是 100 至 1000 毫秒，只影响扫码枪，不影响相机扫码。","感应式扫码枪对着商品不动时，会反复读同一个码。扫完把商品移开，可以减少重复。"]', N'["The range is 100 to 1000 ms. It affects the scanner only, not camera scanning.","A hands-free scanner keeps reading a barcode that stays in front of it. Move the item away after each scan."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-card-terminal-pairing')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-card-terminal-pairing', N'如何配对 ANZ-Linkly、Square 或 Zeller 刷卡机？', N'How do I pair an ANZ-Linkly, Square or Zeller card terminal?', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'["在 [d:Card terminal provider|刷卡终端提供方] 选择刷卡机所属的页签。","§ANZ-Linkly","在 [d:Linkly Cloud terminals|Linkly 云端刷卡机] 里找到这台刷卡机，点 [k:Re-pair|重新配对]。","在刷卡机上按 FUNC → 8880 → OK，把屏幕上的 6 位配对码输入平板，点 [k:Next|下一步] 并确认。","点 [k:Use this line|本机使用]，再点 [k:Test|测试可用性]。通过后点 [k:Enable Linkly|启用 Linkly]，最后点 [p:Save payment choices|保存支付终端选择] 并确认。","§Square","点 [k:Load locations|加载位置] 选门店位置，再点 [k:Load devices|加载终端] 选刷卡机。","列表里没有：填 [i:Device Code name|配对码名称]，点 [k:Create code|创建配对码]，在刷卡机上输入这个码登录，再点 [k:Refresh current|刷新当前状态]。","点 [k:Enable Square|启用 Square]，再点 [p:Save payment choices|保存支付终端选择] 并确认。","§Zeller","确认刷卡机已登录 Zeller 并联网，点 [k:Pair terminal|配对刷卡机]，在弹出的 Zeller 窗口里登录同一个账号，选择这台刷卡机。","显示 [d:Paired|已配对] 后，点 [k:Enable Zeller|启用 Zeller] 并确认。"]', N'["Under [d:Card terminal provider|刷卡终端提供方], choose the tab for your terminal.","§ANZ-Linkly","Find the terminal under [d:Linkly Cloud terminals|Linkly 云端刷卡机] and tap [k:Re-pair|重新配对].","On the terminal press FUNC → 8880 → OK. Type the 6-digit code into the tablet, tap [k:Next|下一步] and confirm.","Tap [k:Use this line|本机使用], then [k:Test|测试可用性]. When it passes, tap [k:Enable Linkly|启用 Linkly], then [p:Save payment choices|保存支付终端选择] and confirm.","§Square","Tap [k:Load locations|加载位置] and choose the store location, then [k:Load devices|加载终端] and choose the terminal.","Not in the list: enter a [i:Device Code name|配对码名称], tap [k:Create code|创建配对码], sign in on the terminal with that code, then tap [k:Refresh current|刷新当前状态].","Tap [k:Enable Square|启用 Square], then [p:Save payment choices|保存支付终端选择] and confirm.","§Zeller","Make sure the terminal is signed in to Zeller and online. Tap [k:Pair terminal|配对刷卡机], sign in with the same account in the Zeller window and choose the terminal.","When it shows [d:Paired|已配对], tap [k:Enable Zeller|启用 Zeller] and confirm."]', N'["一台平板同时只用一种刷卡机。切换后，其他刷卡机的设置会保留。","Linkly 的账号由总部统一管理，门店不用填。"]', N'["A tablet uses one type of terminal at a time. Settings for the others are kept when you switch.","Head office manages the Linkly account. Stores do not enter it."]', NULL, NULL, NULL, NULL, N'["Settings.PaymentTerminal"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-anz-terminal-unresponsive')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-anz-terminal-unresponsive', N'ANZ 刷卡机没反应怎么办？', N'The ANZ terminal is not responding. What do I do?', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'[k:Settings|设置] → [k:Payment settings|支付设置]', N'["先看刷卡机屏幕：是否开机、有电，并且已经联网。","在 Linkly 页签点 [k:Refresh status|刷新状态]，选中这台刷卡机，点 [k:Test|测试可用性]。","测试不通过：在刷卡机上同时按住 [k:Func] 键和 [k:Clear] 键重启，回到待机画面后再测一次。","显示 [d:Pairing needs repair|配对需要修复] 时，点 [k:Re-pair|重新配对]（步骤见「如何配对 ANZ-Linkly、Square 或 Zeller 刷卡机？」）。","还是不行：先用手动刷卡或现金收款，再把设备号告诉总部 IT。"]', N'["Look at the terminal first: is it on, charged and online?","On the Linkly tab, tap [k:Refresh status|刷新状态], select the terminal and tap [k:Test|测试可用性].","If the test fails, press and hold [k:Func] and [k:Clear] together on the terminal to restart it. Test again once it is back on its idle screen.","If it shows [d:Pairing needs repair|配对需要修复], tap [k:Re-pair|重新配对] (see “How do I pair an ANZ-Linkly, Square or Zeller card terminal?”).","Still not working: take manual card or cash for now, and give HQ IT the terminal number."]', N'["不确定顾客有没有被扣款时，重启后不要马上重刷，先到 [k:Payment recovery|支付恢复中心] 核对。","平板通过网络连接 ANZ 刷卡机，不用检查 USB 底座，也没有 Windows 右下角的小图标。"]', N'["If you are not sure whether the customer was charged, do not charge again straight after the restart. Check [k:Payment recovery|支付恢复中心] first.","The tablet reaches the ANZ terminal over the network, so there is no USB base or Windows tray icon to check."]', NULL, NULL, NULL, NULL, N'["Settings.PaymentTerminal"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-customer-display')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-customer-display', N'客显（顾客屏）怎么开启？', N'How do I turn on the customer display?', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Customer display|客显]', N'[k:Settings|设置] → [k:Peripherals|外设] → [tab:Customer display|客显]', N'["用线把第二块屏幕接到平板，客显会自动出现，不用设置。","没有出现：打开客显设置，确认 [d:External display|独立客显] 的 [t:Enabled|启用] 是开的，再点 [k:Test|测试画面]。","还是没有：拔掉线重新插，再重启 App。"]', N'["Plug the second screen into the tablet. The customer display appears by itself; no setup is needed.","If nothing appears, open the customer display settings, check that [t:Enabled|启用] is on under [d:External display|独立客显], then tap [k:Test|测试画面].","Still nothing: unplug the cable, plug it back in and restart the app."]', N'["平板的客显自动铺满整块屏幕，不能调整大小，也不能主副屏对调。","打开 [t:Receipt QR on customer display|客显小票二维码] 后，付款完成页会多一个按钮，点了就在客显上显示小票二维码。默认是关的。"]', N'["On the tablet the display always fills the second screen. You cannot resize it or swap the screens.","Turn on [t:Receipt QR on customer display|客显小票二维码] to get a button on the completion screen that shows the receipt QR code to the customer. It is off by default."]', NULL, NULL, NULL, NULL, N'["CustomerDisplay.Manage"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-advertisement-not-playing')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-advertisement-not-playing', N'客显广告怎么添加，不播放怎么排查？', N'How do I add customer display ads, and what if they do not play?', N'Web 后台 · [k:POS Admin|收银管理] → [k:Advertisements|广告管理]', N'Web admin · [k:POS Admin|收银管理] → [k:Advertisements|广告管理]', N'["广告在 Web 后台添加和修改，平板和 Windows 收银机共用。步骤见「Windows 收银端」里的「如何在 Web 后台添加、修改客显广告？」。","不播放时，先在 Web 后台确认三项：[t:Enabled|启用状态] 已打开、在 [i:Effective Range|有效期] 内、[i:Store Scope|分店范围] 包含这家店。","再看 [i:Layout|版式]：购物车空着时全屏播横版和通用；有商品时右侧播竖版和通用。","等约 5 分钟让平板刷新。仍不对时，把店名、广告标题和现象告诉总部 IT。"]', N'["Ads are added and edited in Web admin and are shared by tablets and Windows tills. See “How do I add or edit customer display ads in Web admin?” in the Windows POS tab.","If an ad does not play, check three things in Web admin: [t:Enabled|启用状态] is on, today is within the [i:Effective Range|有效期], and the [i:Store Scope|分店范围] includes your store.","Then check the [i:Layout|版式]. With an empty cart, landscape and universal ads play full screen. With items in the cart, portrait and universal ads play on the right.","Wait about 5 minutes for the tablet to refresh. If it is still wrong, tell HQ IT the store, the ad title and what you see."]', N'["一次最多播排序靠前的 20 条，每 10 秒换一条。"]', N'["Up to 20 ads play, in sort order, changing every 10 seconds."]', NULL, NULL, NULL, NULL, N'["Advertisements.View","Advertisements.Edit"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-app-update')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-app-update', N'收银 App 如何升级到新版本？', N'How do I update the POS app to a new version?', N'屏幕顶部状态栏 · [d:Update ready|新版已就绪]', N'Status bar at the top · [d:Update ready|新版已就绪]', N'["有新版本时，平板会自动下载并提示。先完成当前这一单。","点 [k:Restart now|立即重启]，App 几秒后重新打开。正忙就点 [k:Later|稍后]。","安卓平板提示 [k:Install|安装] 时，点它并在系统窗口里确认。第一次要允许 HB POS 安装未知应用。","iPad 提示 [k:Open App Store|打开 App Store] 时，点它并在 App Store 里更新。","想手动检查：[k:Settings|设置] → [k:System & catalog|系统与目录] → [d:App update|应用更新] → [k:Check|检查更新]。"]', N'["The tablet downloads new versions by itself and tells you. Finish the current sale first.","Tap [k:Restart now|立即重启]. The app reopens within seconds. If you are busy, tap [k:Later|稍后].","If an Android tablet shows [k:Install|安装], tap it and confirm in the system window. The first time, allow HB POS to install unknown apps.","If an iPad shows [k:Open App Store|打开 App Store], tap it and update in the App Store.","To check manually: [k:Settings|设置] → [k:System & catalog|系统与目录] → [d:App update|应用更新] → [k:Check|检查更新]."]', N'["当前版本号在顶部状态栏最右边，登录页上也有。","哪些分店、哪些平板先升级，由总部控制。"]', N'["The current version is at the far right of the top bar and on the sign-in page.","Head office controls which stores and tablets update first."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-remote-assist')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-remote-assist', N'需要远程协助时，如何找到平板的设备号？', N'Need remote help? How do I find the tablet’s terminal number?', N'屏幕顶部状态栏 · 登录页 [k:Remote help|远程协助]', N'Status bar at the top · [k:Remote help|远程协助] on the sign-in page', N'["看顶部状态栏，门店名旁边就是设备号，例如 POS_1042_0841。把它完整告诉总部 IT。","§安卓平板让 IT 远程连接","在登录页点 [k:Remote help|远程协助]。都就绪时不用操作；总部问起，就报 [d:Remote ID|远程号]。","提示还差几步时，点 [k:Set up automatically|一键配置]，按提示操作。","平板重启后弹出录屏窗口时，选「整个屏幕」，再点「开始」。"]', N'["Look at the top bar. The terminal number is beside the store name, for example POS_1042_0841. Give HQ IT the whole number.","§Let IT connect to an Android tablet","On the sign-in page, tap [k:Remote help|远程协助]. If everything is ready there is nothing to do; if head office asks, read out the [d:Remote ID|远程号].","If steps are left, tap [k:Set up automatically|一键配置] and follow the prompts.","After a restart, when the screen capture window appears, choose “Entire screen” and tap “Start”."]', N'["已经登录时，也可以从 [k:Settings|设置] → [k:Remote assistance|远程协助] 打开。","iPad 没有远程协助。请把设备号和屏幕照片发给 IT。"]', N'["When signed in, you can also open it from [k:Settings|设置] → [k:Remote assistance|远程协助].","iPad has no remote help. Send IT the terminal number and a photo of the screen."]', NULL, NULL, NULL, NULL, NULL,
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'tablet-pda-product-sync')
BEGIN
    SET @GroupGuid = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'tablet' AND [Code] = N'tablet-devices' AND [IsDeleted] = 0);
    IF @GroupGuid IS NULL
        THROW 51993, N'找不到 tablet/tablet-devices 分组（HelpFaqGroup），中止。', 1;
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn], [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid, N'tablet-pda-product-sync', N'PDA 上改了商品（价格、名称、新建），平板怎么同步？', N'I updated a product on the PDA (price, name or new item). How does the tablet pick it up?', N'收银页扫码 · [k:More|更多] → [k:Catalog update|目录更新]', N'Scan on the sale screen · [k:More|更多] → [k:Catalog update|目录更新]', N'["平板联网时直接扫这个商品：先加入购物车，再自动换成最新的价格和名称。","PDA 上新建的商品也一样，联网扫码就能找到。","改价前已经在购物车里的商品：再扫一次同一个商品，价格会更新；多出来的数量点 [k:−] 减掉。","想一次更新整台平板的商品：[k:More|更多] → [k:Catalog update|目录更新] → [k:Refresh now|立即刷新目录]。更新时可以继续收银，但不要退出登录。"]', N'["With the tablet online, just scan the item. It is added to the cart, then updated to the latest price and name by itself.","New items created on the PDA work the same way: scan them while online.","For items already in the cart before the change, scan the same item again to update the price, then tap [k:−] to take off the extra one.","To update every product on the tablet: [k:More|更多] → [k:Catalog update|目录更新] → [k:Refresh now|立即刷新目录]. You can keep selling while it runs, but stay signed in."]', N'["平板不会自己更新整个商品目录。建议定期点一次 [k:Refresh now|立即刷新目录]，断网时才有较新的价格。","没有网络时只能用平板里已有的商品，扫不到的新商品只会响提示音。联网后再扫。","手工改过价的商品，扫码不会覆盖你改的价格。","在 PDA 上怎么改价、改名和新建商品，见「Windows 收银端」里的「PDA 上改了商品（价格、名称、新建），收银端怎么同步？」。"]', N'["The tablet does not refresh the whole catalogue by itself. Tap [k:Refresh now|立即刷新目录] from time to time so that prices are up to date if the network goes down.","With no network, only products already on the tablet can be found. An unknown item only makes the error sound. Scan it again once online.","Scanning does not overwrite a price you changed by hand.","For how to change prices and names or create items on the PDA, see “I updated a product on the PDA (price, name or new item). How does the POS pick it up?” in the Windows POS tab."]', NULL, NULL, NULL, NULL, N'["Settings.CatalogDownload"]',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [IsDeleted] = 0), -10) + 10,
         N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261215', @Now, N'faq-sql-20261215', 0);
END

-- 5) 结果清单（应为：2 条 Version 加 1 + 30 条新增 Version=1）
SELECT g.[Tab], g.[Code] AS [Group], q.[Code], q.[SortOrder], q.[Status], q.[Version], q.[UpdatedBy]
FROM [dbo].[HelpFaqQuestion] q JOIN [dbo].[HelpFaqGroup] g ON g.[GroupGUID] = q.[GroupGUID]
WHERE q.[Code] IN (N'card-failure', N'manual-card', N'zeller-card-failure', N'tablet-remove', N'tablet-line-discount', N'tablet-order-discount', N'tablet-hold-recall', N'tablet-held-other-till', N'tablet-order-history', N'tablet-voucher', N'tablet-refund', N'tablet-no-receipt-refund', N'tablet-lay-by-create', N'tablet-lay-by-continue', N'tablet-zeller-card-failure', N'tablet-card-failure', N'tablet-zeller-late-result', N'tablet-offline-payment', N'tablet-daily-close', N'tablet-color-theme', N'tablet-receipt-profile', N'tablet-receipt-printer', N'tablet-manual-card', N'tablet-supervisor-scan', N'tablet-scanner-double-scan', N'tablet-card-terminal-pairing', N'tablet-anz-terminal-unresponsive', N'tablet-customer-display', N'tablet-advertisement-not-playing', N'tablet-app-update', N'tablet-remote-assist', N'tablet-pda-product-sync')
ORDER BY g.[Tab], g.[SortOrder], q.[SortOrder];

COMMIT TRANSACTION;
