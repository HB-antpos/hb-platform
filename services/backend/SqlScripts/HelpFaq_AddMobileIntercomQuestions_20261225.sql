-- 使用帮助 FAQ：移动端新增「对讲」分组和 4 条问答（intercom-start、intercom-talk、intercom-locked、intercom-troubleshooting）。
-- 背景：迁移 20261025.001-help-faq 只在两张表为空时灌种子，生产库已灌过；合并 PR 不会自动改线上，需执行本脚本。
-- 内容与 Data/SeedData/help-faq-seed.json、apps/web/.../faqSnapshot.json 一致（由种子内容生成，勿手改）。
-- 只 INSERT，不改已有行；按 Code 判断是否已存在，可重复执行。
-- 分组追加在移动端末尾（SortOrder = 当前最大值 + 10），原有问答的编号不变。
-- 执行前请只读核对：目标库是生产 HBweb；移动端还没有 intercom 分组；4 个 Code 都不存在。
-- 执行后公开接口最多 5 分钟生效（内存缓存）；网页和主 API 不用先部署。
-- 回滚：
--   DELETE FROM dbo.HelpFaqQuestion WHERE Code IN (N'intercom-start', N'intercom-talk', N'intercom-locked', N'intercom-troubleshooting') AND CreatedBy = N'faq-sql-20261225';
--   DELETE FROM dbo.HelpFaqGroup WHERE Tab = N'mobile' AND Code = N'intercom' AND CreatedBy = N'faq-sql-20261225';
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRANSACTION;

DECLARE @Now datetime2 = SYSUTCDATETIME();

-- 1) 分组
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'mobile' AND [Code] = N'intercom')
    INSERT INTO [dbo].[HelpFaqGroup]
        ([GroupGUID], [Tab], [Code], [TitleZh], [TitleEn], [SortOrder], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), N'mobile', N'intercom', N'对讲', N'Intercom',
         ISNULL((SELECT MAX([SortOrder]) FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'mobile' AND [IsDeleted] = 0), -10) + 10,
         @Now, N'faq-sql-20261225', @Now, N'faq-sql-20261225', 0);

DECLARE @GroupGuid nvarchar(50) = (SELECT [GroupGUID] FROM [dbo].[HelpFaqGroup] WHERE [Tab] = N'mobile' AND [Code] = N'intercom' AND [IsDeleted] = 0);
IF @GroupGuid IS NULL
    THROW 51994, N'移动端 intercom 分组不可用（可能已被删除），中止。', 1;

-- 2) 问答（SortOrder 与种子导入一致：组内下标 × 10）
IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'intercom-start')
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn],
         [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid,
         N'intercom-start',
         N'如何开启和关闭对讲？',
         N'How do I turn the intercom on and off?',
         N'底部 [tab:Chats|聊天] → 本店的门店群 → 顶部 [t:Intercom|对讲] 开关',
         N'Bottom [tab:Chats|聊天] tab → your store group → [t:Intercom|对讲] switch at the top',
         N'["§开启","打卡上班后，App 会弹出「开启（店名）对讲？」，点 [p:Turn on intercom|开启对讲]。第一次开启时，手机会询问麦克风权限，选允许。","开启后会直接进入本店的门店群，底部就是 [k:Hold to talk|按住说话]。","点了 [k:Not this time|这次不开]，后来又想用：点底部 [tab:Chats|聊天]，进本店的门店群，打开顶部的 [t:Intercom|对讲] 开关。","§关闭","关掉同一个 [t:Intercom|对讲] 开关，马上生效。上班期间可以随时再打开。","打下班卡后，对讲会自动关闭。"]',
         N'["§Turn it on","After you clock in, the app asks “Turn on (store) intercom?”. Tap [p:Turn on intercom|开启对讲]. The first time, your phone asks for microphone access; allow it.","Your store group opens with [k:Hold to talk|按住说话] at the bottom.","If you tapped [k:Not this time|这次不开] and want it later, tap [tab:Chats|聊天] at the bottom, open your store group and turn on the [t:Intercom|对讲] switch at the top.","§Turn it off","Turn off the same [t:Intercom|对讲] switch. It stops right away, and you can turn it back on any time during your shift.","The intercom turns off by itself when you clock out."]',
         N'["只有门店群有对讲。用哪家店的对讲，由你打卡的分店决定；去别的店帮忙时，在那家店打卡后用的就是那家店的对讲。","午休时打了下班卡，对讲会关闭；回来打上班卡后会再问一次要不要开启。门店日结后，还没打下班卡的人，对讲也会关闭。","店长和管理员不打卡也能开：店长在自己管理的分店的门店群里开，管理员在自己加入的门店群里开。这样开的对讲，下班和日结都不会关，用完请自己关；忘了关的，满 12 小时自动关闭。","一个账号同时只能在一台手机上开对讲，在新手机上打开后，原来那台会自动关闭。"]',
         N'["Only store groups have an intercom. You use the intercom of the store where you clocked in, so if you help at another store, clocking in there puts you on that store’s intercom.","If you clock out for lunch, the intercom turns off, and the app asks again when you clock back in. After the store’s daily close, it also turns off for anyone who hasn’t clocked out.","Store managers and admins can turn it on without clocking in: managers in the groups of stores they manage, admins in any store group they belong to. Clocking out or the daily close won’t turn this one off, so turn it off yourself when you finish. If you forget, it turns off after 12 hours.","One account can use the intercom on one phone at a time. Starting it on another phone turns it off on the first."]',
         N'["安卓、iPhone：App 1.0.18 及以上"]',
         N'["Android and iPhone: app 1.0.18 or later"]',
         NULL,
         NULL,
         N'["Chat.Use","Chat.Intercom"]',
         0, N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261225', @Now, N'faq-sql-20261225', 0);

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'intercom-talk')
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn],
         [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid,
         N'intercom-talk',
         N'如何用对讲说话？怎么只对一个人说？',
         N'How do I talk on the intercom, or talk to just one person?',
         N'本店的门店群 → 底部 [k:Hold to talk|按住说话]',
         N'Your store group → [k:Hold to talk|按住说话] at the bottom',
         N'["§对全店说","底部如果是输入框，点输入框右边的对讲机图标，切换到 [k:Hold to talk|按住说话]（输入框里有字时，这个位置是发送按钮）。","按住 [k:Hold to talk|按住说话] 不放，等按钮变成蓝色的 [k:Release|松开结束] 再开口，说完松手。本店开着对讲的同事都能听到。","一次最多说 30 秒。剩 5 秒时手机会震动提醒，到时间自动结束。","§只对一个人说","点按钮右边的 [k:Online|在线]，在名单里点一位显示 [d:Online|在线] 的同事。","看到「只对（姓名）说」后，按住 [k:Hold to talk|按住说话]，只有对方能听到。","说完点 [k:Talk to everyone|改对全店说]，恢复对全店说话。","§回到打字","点按钮左边的 [k:Type|打字]。对讲仍然开着，同事说话照样听得到。"]',
         N'["§Talk to the whole store","If you see the message box at the bottom, tap the walkie-talkie icon to its right to switch to [k:Hold to talk|按住说话]. (If you have typed something, the send button is there instead.)","Press and hold [k:Hold to talk|按住说话]. Wait until the button turns blue and says [k:Release|松开结束], then speak, and let go when you finish. Everyone at your store with the intercom on hears you.","You can talk for up to 30 seconds at a time. Your phone vibrates when 5 seconds are left, then it ends by itself.","§Talk to one person","Tap [k:Online|在线] to the right of the button, then tap someone in the list who shows [d:Online|在线].","When you see “Only to (name)”, press and hold [k:Hold to talk|按住说话]. Only that person hears you.","When you finish, tap [k:Talk to everyone|改对全店说] to go back to the whole store.","§Go back to typing","Tap [k:Type|打字] to the left of the button. The intercom stays on and you still hear everyone."]',
         N'["同一时间只能一个人说。按钮显示 [d:Please wait|请稍等] 时，等对方说完再按。","同事只对你说完后，30 秒内你按住说话，默认只回给对方。想让全店听到，先点 [k:Talk to everyone|改对全店说]。","没接耳机时，对讲会外放，旁边的顾客也能听到，不要在对讲里说顾客信息和金额。","对讲不录音，错过了不能重听。需要留下记录的事，请在群里发文字或语音消息。"]',
         N'["Only one person can talk at a time. If the button says [d:Please wait|请稍等], wait for them to finish, then press again.","For 30 seconds after someone talks only to you, holding to talk replies only to them. To let the whole store hear, tap [k:Talk to everyone|改对全店说] first.","Without headphones the intercom plays out loud and customers nearby can hear it, so don’t mention customer details or amounts of money.","The intercom isn’t recorded, so you can’t replay what you missed. For anything that needs a record, send a text or voice message in the group."]',
         N'["安卓、iPhone：App 1.0.18 及以上"]',
         N'["Android and iPhone: app 1.0.18 or later"]',
         NULL,
         NULL,
         N'["Chat.Use","Chat.Intercom"]',
         10, N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261225', @Now, N'faq-sql-20261225', 0);

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'intercom-locked')
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn],
         [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid,
         N'intercom-locked',
         N'手机锁屏或在用别的 App 时，怎么用对讲？',
         N'How do I use the intercom when my phone is locked or I’m in another app?',
         N'iPhone：锁屏上的对讲界面；安卓：通知栏里的 [d:Intercom is on|对讲已开启]',
         N'iPhone: the intercom on the lock screen. Android: the [d:Intercom is on|对讲已开启] notification',
         N'["先在 App 里开启对讲。之后锁屏或切到别的 App，同事说话也会自动播放，不用一直停在群里。","§iPhone 锁屏时说话","在锁屏的对讲界面上按住 [k:Talk|对话] 说话，说完松手。","§安卓在通知栏说话","下拉通知栏，在 [d:Intercom is on|对讲已开启] 通知上点一下 [k:Talk|说话]，然后开口。","说完点一下 [k:Finish|说完]。通知上的按钮是点一下开始、再点一下结束，不用按住。"]',
         N'["Turn on the intercom in the app first. After that you hear your team even with the phone locked or in another app; you don’t need to stay in the group.","§Talk from a locked iPhone","On the lock screen, press and hold [k:Talk|对话] in the intercom controls, speak, then let go.","§Talk from the Android notification","Pull down the notification shade, tap [k:Talk|说话] on the [d:Intercom is on|对讲已开启] notification, then speak.","Tap [k:Finish|说完] when you are done. On the notification you tap to start and tap to finish; there is no need to hold."]',
         N'["在 iPhone 锁屏上点 [k:Leave|离开]，或在安卓通知上点 [k:Turn off intercom|关闭对讲]，都会关掉对讲。要继续用，请回门店群重新打开开关。","锁屏和通知栏上不能选人，说的话全店都能听到。只有同事刚刚只对你说过话时，30 秒内会只回给对方。","手机重启后，请先解锁并打开一次 App。","没有谷歌服务的安卓设备（例如部分 PDA），锁屏或在用别的 App 时收不到对讲，需要停留在本 App 里。"]',
         N'["Tapping [k:Leave|离开] on the iPhone lock screen, or [k:Turn off intercom|关闭对讲] on the Android notification, turns the intercom off. To use it again, turn the switch back on in your store group.","You can’t pick a person from the lock screen or the notification, so the whole store hears you. The exception is the 30 seconds after someone talks only to you: your reply goes only to them.","After restarting your phone, unlock it and open the app once.","Android devices without Google services (some PDAs, for example) can’t receive the intercom while locked or in another app. Keep this app open on screen."]',
         N'["安卓、iPhone：App 1.0.18 及以上"]',
         N'["Android and iPhone: app 1.0.18 or later"]',
         NULL,
         NULL,
         N'["Chat.Use","Chat.Intercom"]',
         20, N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261225', @Now, N'faq-sql-20261225', 0);

IF NOT EXISTS (SELECT 1 FROM [dbo].[HelpFaqQuestion] WHERE [Code] = N'intercom-troubleshooting')
    INSERT INTO [dbo].[HelpFaqQuestion]
        ([QuestionGUID], [GroupGUID], [Code], [TitleZh], [TitleEn], [WhereZh], [WhereEn],
         [StepsZh], [StepsEn], [TipsZh], [TipsEn], [RulesZh], [RulesEn], [RelatedZh], [RelatedEn], [Permissions],
         [SortOrder], [Status], [DraftJson], [PublishedAt], [Version],
         [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
    VALUES
        (CONVERT(nvarchar(50), NEWID()), @GroupGuid,
         N'intercom-troubleshooting',
         N'看不到对讲、听不到声音或说不了话，怎么办？',
         N'I can’t see the intercom, hear anyone or talk. What do I do?',
         N'本店的门店群 → 顶部的对讲状态',
         N'Your store group → intercom status at the top',
         N'["§看不到对讲","底部没有 [tab:Chats|聊天]：先把 App 更新到最新版。更新后还是没有，请店长或总部 IT 开通群聊和对讲权限。","聊天里没有本店的门店群：请店长把你拉进群。店里还没有门店群的，请总部先建群。","顶部写着 [d:Intercom · clock in to use|对讲 · 打卡上班后可用]：先打上班卡。写着 [d:Intercom · store closed|对讲 · 门店已日结]：门店已经日结，对讲已停用。","§听不到同事说话","看顶部是不是 [d:Intercom on|对讲已开]。不是的话，打开右边的开关。写着 [d:Intercom is on another phone|对讲在另一台手机上开着] 时，打开开关就会换到这台手机。","调大手机音量，并检查是不是连着耳机。连着耳机时，声音只从耳机出来。","顶部写着 [d:On a call. Intercom is paused|通话中，对讲暂停]：挂断电话后，对讲会自动恢复。","§说不了话","提示没有麦克风权限：到手机的系统设置里，允许本 App 使用麦克风。","提示「没开对讲，没有说出去」：对方的对讲关着。改为对全店说，或者在群里发消息。","提示你已被禁言，对讲也不能说：这时只能听、不能说，请联系店长。"]',
         N'["§You can’t see the intercom","No [tab:Chats|聊天] tab at the bottom: update the app first. If it is still missing, ask your store manager or HQ IT for group chat and intercom access.","Your store group isn’t in Chats: ask your store manager to add you. If your store doesn’t have a group yet, ask HQ to create one.","The top says [d:Intercom · clock in to use|对讲 · 打卡上班后可用]: clock in first. If it says [d:Intercom · store closed|对讲 · 门店已日结], the store has done its daily close and the intercom has stopped.","§You can’t hear anyone","Check that the top says [d:Intercom on|对讲已开]. If not, turn on the switch beside it. If it says [d:Intercom is on another phone|对讲在另一台手机上开着], turning on the switch moves it to this phone.","Turn up the volume and check whether headphones are connected. If they are, the sound only plays through them.","The top says [d:On a call. Intercom is paused|通话中，对讲暂停]: the intercom comes back by itself after you hang up.","§You can’t talk","It says microphone access is off: allow this app to use the microphone in your phone’s settings.","It says “intercom is off. Nothing was sent”: the other person has their intercom off. Talk to the whole store, or send a message in the group.","It says you’re muted, intercom too: you can listen but not talk. Ask your store manager."]',
         N'["想知道谁开着对讲，点顶部状态的文字，就能看到名单。没开对讲的同事听不到你说话。","照上面做了还是不行，请先检查网络，再把 App 完全关掉重新打开。"]',
         N'["To see who has the intercom on, tap the status text at the top. People with it off can’t hear you.","If none of this helps, check your internet connection, then close the app completely and open it again."]',
         N'["安卓、iPhone：App 1.0.18 及以上"]',
         N'["Android and iPhone: app 1.0.18 or later"]',
         NULL,
         NULL,
         N'["Chat.Use","Chat.Intercom"]',
         30, N'Published', NULL, @Now, 1,
         @Now, N'faq-sql-20261225', @Now, N'faq-sql-20261225', 0);

-- 3) 核对：4 条都在这个分组下且已发布，否则整体回滚
IF (SELECT COUNT(*) FROM [dbo].[HelpFaqQuestion] WHERE [GroupGUID] = @GroupGuid AND [Code] IN (N'intercom-start', N'intercom-talk', N'intercom-locked', N'intercom-troubleshooting')
    AND [Status] = N'Published' AND [IsDeleted] = 0) <> 4
    THROW 51995, N'对讲问答数量和预期不一致，已中止并回滚。请人工核对。', 1;

COMMIT TRANSACTION;

SELECT g.[Code] AS GroupCode, g.[SortOrder] AS GroupSort, q.[Code], q.[SortOrder], q.[Status], q.[TitleZh]
FROM [dbo].[HelpFaqQuestion] q JOIN [dbo].[HelpFaqGroup] g ON g.[GroupGUID] = q.[GroupGUID]
WHERE g.[Tab] = N'mobile' AND g.[Code] = N'intercom' ORDER BY q.[SortOrder];
