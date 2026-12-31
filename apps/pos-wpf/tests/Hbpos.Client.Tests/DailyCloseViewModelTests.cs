using System.ComponentModel;
using BlazorApp.Shared.DTOs;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.Linkly;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Tests;

public sealed class DailyCloseViewModelTests
{
    [Fact]
    public void Constructor_defaults_to_today_and_builds_all_denominations()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());

        Assert.Equal(DateTime.Today, viewModel.SelectedDate);
        Assert.Equal(11, viewModel.Denominations.Count);
        Assert.Equal("$100", viewModel.Denominations.First().Label);
        Assert.Equal("5c", viewModel.Denominations.Last().Label);
        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.False(viewModel.SaveAndPrintCommand.CanExecute(null));
    }

    [Fact]
    public async Task ApplyDenominationCommand_replaces_count_and_clears_keypad_buffer()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var denomination = viewModel.Denominations.Single(item => item.Label == "$50");
        await OpenNewDailyCloseDraftAsync(viewModel);

        viewModel.OpenCashCountDialogCommand.Execute(denomination);
        viewModel.KeypadInputCommand.Execute("1");
        viewModel.KeypadInputCommand.Execute("2");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        Assert.Equal(12, denomination.Count);
        Assert.Equal(600m, denomination.Subtotal);
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.Equal(600m, viewModel.NoteSubtotal);
        Assert.Equal(600m, viewModel.CountedCashAmount);
    }

    [Fact]
    public async Task OpenCashCountDialogCommand_prefills_current_count_and_first_digit_replaces_it()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var denomination = viewModel.Denominations.Single(item => item.Label == "$50");
        await OpenNewDailyCloseDraftAsync(viewModel);
        denomination.Count = 24;

        viewModel.OpenCashCountDialogCommand.Execute(denomination);

        Assert.True(viewModel.IsCashCountDialogOpen);
        Assert.Same(denomination, viewModel.SelectedCashDenomination);
        Assert.True(denomination.IsSelected);
        Assert.Equal("24", viewModel.KeypadBuffer);
        Assert.Equal(24, viewModel.CashCountDialogQuantity);
        Assert.Equal(1200m, viewModel.CashCountDialogSubtotal);
        Assert.True(viewModel.KeypadInputCommand.CanExecute("3"));

        viewModel.KeypadInputCommand.Execute("3");

        Assert.Equal("3", viewModel.KeypadBuffer);
        Assert.Equal(3, viewModel.CashCountDialogQuantity);
        Assert.Equal(150m, viewModel.CashCountDialogSubtotal);
        Assert.Equal(24, denomination.Count);
    }

    [Fact]
    public async Task CancelCashCountDialogCommand_discards_pending_input_and_preserves_count()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var denomination = viewModel.Denominations.Single(item => item.Label == "$20");
        await OpenNewDailyCloseDraftAsync(viewModel);
        denomination.Count = 2;

        viewModel.OpenCashCountDialogCommand.Execute(denomination);
        viewModel.KeypadInputCommand.Execute("9");
        viewModel.CancelCashCountDialogCommand.Execute(null);

        Assert.False(viewModel.IsCashCountDialogOpen);
        Assert.Null(viewModel.SelectedCashDenomination);
        Assert.False(denomination.IsSelected);
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.Equal(2, denomination.Count);
        Assert.Equal(40m, denomination.Subtotal);
    }

    [Fact]
    public async Task ApplyDenominationCommand_updates_totals_and_advances_to_next_denomination()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var denomination = viewModel.Denominations.Single(item => item.Label == "$10");
        var next = viewModel.Denominations.Single(item => item.Label == "$5");
        await OpenNewDailyCloseDraftAsync(viewModel);
        next.Count = 4;

        viewModel.OpenCashCountDialogCommand.Execute(denomination);
        viewModel.KeypadInputCommand.Execute("1");
        viewModel.KeypadInputCommand.Execute("2");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        Assert.Equal(12, denomination.Count);
        Assert.Equal(120m, denomination.Subtotal);
        Assert.Equal(140m, viewModel.NoteSubtotal);
        Assert.Equal(140m, viewModel.CountedCashAmount);
        Assert.False(denomination.IsSelected);
        // 应用后自动进入下一面额，并像点选一样预填已有数量、下一次按键整体替换。
        Assert.True(viewModel.IsCashCountDialogOpen);
        Assert.Same(next, viewModel.SelectedCashDenomination);
        Assert.True(next.IsSelected);
        Assert.Equal(5, viewModel.SelectedCashDenominationPosition);
        Assert.Equal("4", viewModel.KeypadBuffer);

        viewModel.KeypadInputCommand.Execute("7");

        Assert.Equal("7", viewModel.KeypadBuffer);
        Assert.Equal(4, next.Count);
    }

    [Fact]
    public async Task Applying_the_last_denomination_ends_the_selection()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var last = viewModel.Denominations.Last();
        await OpenNewDailyCloseDraftAsync(viewModel);

        viewModel.OpenCashCountDialogCommand.Execute(last);
        viewModel.KeypadInputCommand.Execute("3");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        Assert.Equal(3, last.Count);
        Assert.False(viewModel.IsCashCountDialogOpen);
        Assert.Null(viewModel.SelectedCashDenomination);
        Assert.False(last.IsSelected);
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.Equal(0, viewModel.SelectedCashDenominationPosition);
    }

    [Fact]
    public async Task Opening_the_cash_workspace_selects_the_first_denomination_and_rows_switch_selection()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var first = viewModel.Denominations.First();
        var coin = viewModel.Denominations.Single(item => item.Label == "50c");

        await OpenNewDailyCloseDraftAsync(viewModel);

        Assert.Same(first, viewModel.SelectedCashDenomination);
        Assert.Equal(1, viewModel.SelectedCashDenominationPosition);
        Assert.Equal(11, viewModel.DenominationCount);

        // 常驻键盘下点另一个面额直接切换，未应用的输入随之放弃。
        viewModel.KeypadInputCommand.Execute("9");
        Assert.True(viewModel.OpenCashCountDialogCommand.CanExecute(coin));
        viewModel.OpenCashCountDialogCommand.Execute(coin);

        Assert.Same(coin, viewModel.SelectedCashDenomination);
        Assert.False(first.IsSelected);
        Assert.True(coin.IsSelected);
        Assert.Equal(0, first.Count);
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);

        viewModel.CloseCashCountWorkspaceCommand.Execute(null);
        Assert.Null(viewModel.SelectedCashDenomination);

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);
        Assert.Same(first, viewModel.SelectedCashDenomination);
    }

    [Fact]
    public async Task Cash_difference_status_and_business_date_flag_follow_the_draft()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var changes = new List<string?>();
        viewModel.PropertyChanged += (_, args) => changes.Add(args.PropertyName);
        Assert.True(viewModel.IsBusinessDateToday);

        await OpenNewDailyCloseDraftAsync(viewModel);

        // 应有现金 145.35，未点钞时为短款。
        Assert.Equal(CashDifferenceStatus.Short, viewModel.CashDifferenceStatus);
        // 页面显示的差额文本与小票同一格式：短款是 -$145.35，不是正数，也不是括号写法。
        Assert.Equal("-$145.35", viewModel.CashDifferenceText);

        viewModel.Denominations.Single(item => item.Label == "$100").Count = 1;
        viewModel.Denominations.Single(item => item.Label == "$20").Count = 2;
        viewModel.Denominations.Single(item => item.Label == "$5").Count = 1;
        viewModel.Denominations.Single(item => item.Label == "20c").Count = 1;
        viewModel.Denominations.Single(item => item.Label == "10c").Count = 1;
        viewModel.Denominations.Single(item => item.Label == "5c").Count = 1;
        Assert.Equal(145.35m, viewModel.CountedCashAmount);
        Assert.Equal(CashDifferenceStatus.Balanced, viewModel.CashDifferenceStatus);
        Assert.Equal("+$0.00", viewModel.CashDifferenceText);

        viewModel.Denominations.Single(item => item.Label == "$1").Count = 1;
        Assert.Equal(CashDifferenceStatus.Over, viewModel.CashDifferenceStatus);
        Assert.Equal("+$1.00", viewModel.CashDifferenceText);
        Assert.Contains(nameof(DailyCloseViewModel.CashDifferenceStatus), changes);
        // 点钞数量变化时差额文本必须一起刷新，否则页面停在旧符号。
        Assert.Contains(nameof(DailyCloseViewModel.CashDifferenceText), changes);

        viewModel.SelectedDate = DateTime.Today.AddDays(-1);

        Assert.False(viewModel.IsBusinessDateToday);
        Assert.Contains(nameof(DailyCloseViewModel.IsBusinessDateToday), changes);
    }

    [Fact]
    public async Task History_detail_exposes_selected_archive_summary_fields()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        Assert.False(viewModel.HasSelectedArchive);

        await viewModel.LoadHistoryCommand.ExecuteAsync(null);

        Assert.True(viewModel.HasSelectedArchive);
        var archive = viewModel.SelectedArchive!;
        Assert.Equal(145.35m, archive.ExpectedCashAmount);
        Assert.Equal(955.20m, archive.NetAmount);
        Assert.Equal(18, archive.OrderCount);
        Assert.Equal(CashDifferenceStatus.Short, archive.DifferenceStatus);
        // 历史日结的差额文本与小票同一格式，短款带 - 号。
        Assert.Equal(DailyCloseMoneyFormat.SignedMoney(archive.CashDifference), archive.CashDifferenceText);
        Assert.StartsWith("-", archive.CashDifferenceText, StringComparison.Ordinal);
        Assert.Equal(archive.Archive.ShortArchiveId, archive.ShortArchiveId);
        Assert.Equal(archive.SavedAt.ToLocalTime().ToString("HH:mm"), archive.ClosedTimeDisplay);
        Assert.Equal(CashDifferenceStatus.Over, CashDifferenceStatusResolver.From(0.05m));
        Assert.Equal(CashDifferenceStatus.Balanced, CashDifferenceStatusResolver.From(0m));
    }

    [Fact]
    public async Task Cash_count_commands_reject_closed_dialog_wrong_target_and_more_than_nine_digits()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        var selected = viewModel.Denominations.Single(item => item.Label == "$20");
        var other = viewModel.Denominations.Single(item => item.Label == "$10");

        viewModel.KeypadInputCommand.Execute("7");
        viewModel.ApplyDenominationCommand.Execute(selected);

        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.Equal(0, selected.Count);

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(selected);
        foreach (var digit in "1234567890")
        {
            viewModel.KeypadInputCommand.Execute(digit.ToString());
        }

        viewModel.ApplyDenominationCommand.Execute(other);

        Assert.Equal("123456789", viewModel.KeypadBuffer);
        Assert.Equal(123456789, viewModel.CashCountDialogQuantity);
        Assert.Equal(0, selected.Count);
        Assert.Equal(0, other.Count);
        Assert.True(viewModel.IsCashCountDialogOpen);
    }

    [Fact]
    public async Task RefreshSummaryCommand_loads_report_payments_and_archives()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());

        await viewModel.RefreshSummaryCommand.ExecuteAsync(null);

        Assert.Equal(DateTime.Today, service.LastRequestedDate);
        Assert.Equal(145.35m, viewModel.ExpectedCashAmount);
        Assert.Equal(980.50m, viewModel.GrossAmount);
        Assert.Equal(955.20m, viewModel.NetAmount);
        Assert.Equal(18, viewModel.TransactionCount);
        Assert.Equal(25.30m, viewModel.RefundAmount);
        Assert.Equal(2m, viewModel.ReturnQuantity);
        Assert.Collection(
            viewModel.PaymentSummaries,
            item =>
            {
                Assert.Equal("Cash", item.Label);
                Assert.Equal(145.35m, item.NetAmount);
                Assert.Equal(6, item.TransactionCount);
            },
            item =>
            {
                Assert.Equal("Card", item.Label);
                Assert.Equal(809.85m, item.NetAmount);
                Assert.Equal(12, item.TransactionCount);
            },
            item =>
            {
                Assert.Equal("Voucher", item.Label);
                Assert.Equal(0m, item.NetAmount);
            });
        Assert.Single(viewModel.Archives);
        Assert.NotNull(viewModel.SelectedArchive);
    }

    [Fact]
    public async Task SaveAndPrintCommand_saves_prints_clears_cash_and_returns_to_pos()
    {
        var service = new FakeDailyCloseService();
        var printService = new FakeDailyClosePrintService();
        var returnedToPos = false;
        var viewModel = new DailyCloseViewModel(
            service,
            printService,
            CreateSession(),
            returnToPos: () => returnedToPos = true);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(note);
        viewModel.KeypadInputCommand.Execute("3");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(DateTime.Today, service.LastSavedDate);
        Assert.NotNull(service.LastSavedCashCounts);
        Assert.Contains(service.LastSavedCashCounts!, item => item.Label == "$20" && item.Quantity == 3);
        Assert.Equal(1, printService.PrintCallCount);
        Assert.True(returnedToPos);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.False(viewModel.IsCashCountDialogOpen);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.Equal(0m, viewModel.CountedCashAmount);
        Assert.Equal("Daily close saved and sent to printer.", viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_schedules_overnight_restart_and_auto_logout_before_returning_to_pos()
    {
        var order = new List<string>();
        DateTimeOffset restartAt = new DateTime(2026, 10, 30, 3, 0, 0, DateTimeKind.Local);
        var coordinator = new RecordingRestartCoordinator(order) { RestartAt = restartAt };
        DateTimeOffset? logoutRestartAt = null;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => order.Add("return"),
            restartCoordinatorProvider: () => coordinator,
            requestAutoLogout: scheduled =>
            {
                order.Add("logout");
                logoutRestartAt = scheduled;
                return TimeSpan.FromSeconds(30);
            });
        coordinator.Owner = viewModel;
        await SaveOneTwentyAsync(viewModel);

        // 先排凌晨重启（此时日结页已不忙）、再安排自动登出，最后才回收银台；全程不弹任何重启提示。
        Assert.Equal(["schedule", "logout", "return"], order);
        Assert.Equal(DateTime.Today, coordinator.BusinessDate);
        Assert.False(coordinator.WasBusyDuringSchedule);
        Assert.Equal(restartAt, logoutRestartAt);
        Assert.Equal(
            "Daily close saved and sent to printer. This computer has been running for a long time and will restart automatically at 03:00. The cashier will be signed out automatically in 30 seconds.",
            viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_requests_auto_logout_even_when_no_restart_is_needed()
    {
        DateTimeOffset? logoutRestartAt = DateTimeOffset.MaxValue;
        var logoutCalls = 0;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService { PrintResult = new ReceiptPrintResult(false, "paper out") },
            CreateSession(),
            restartCoordinatorProvider: () => new RecordingRestartCoordinator([]),
            requestAutoLogout: scheduled =>
            {
                logoutCalls++;
                logoutRestartAt = scheduled;
                return TimeSpan.FromSeconds(30);
            });
        await SaveOneTwentyAsync(viewModel);

        // 打印失败留在日结页：同样会自动登出，文案里不出现重启。
        Assert.Equal(1, logoutCalls);
        Assert.Null(logoutRestartAt);
        Assert.DoesNotContain("restart", viewModel.StatusMessage);
        Assert.EndsWith("The cashier will be signed out automatically in 30 seconds.", viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_does_not_schedule_restart_or_logout_when_saving_fails()
    {
        var coordinator = new RecordingRestartCoordinator([]);
        var logoutCalls = 0;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService { SaveException = new InvalidOperationException("db locked") },
            new FakeDailyClosePrintService(),
            CreateSession(),
            restartCoordinatorProvider: () => coordinator,
            requestAutoLogout: _ =>
            {
                logoutCalls++;
                return TimeSpan.FromSeconds(30);
            });
        await SaveOneTwentyAsync(viewModel);

        Assert.Equal(0, coordinator.Calls);
        Assert.Equal(0, logoutCalls);
    }

    [Fact]
    public async Task SaveAndPrintCommand_survives_a_throwing_restart_coordinator_and_logout_request()
    {
        var returned = false;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => returned = true,
            restartCoordinatorProvider: () => new RecordingRestartCoordinator([]) { Exception = new InvalidOperationException("boom") },
            requestAutoLogout: _ => throw new InvalidOperationException("boom"));
        await SaveOneTwentyAsync(viewModel);

        // 凌晨重启与自动登出都是附加功能：它们出错不能影响日结与回收银台。
        Assert.True(returned);
        Assert.Equal("Daily close saved and sent to printer.", viewModel.StatusMessage);
    }

    private static async Task SaveOneTwentyAsync(DailyCloseViewModel viewModel)
    {
        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(viewModel.Denominations.Single(item => item.Label == "$20"));
        viewModel.KeypadInputCommand.Execute("1");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);
    }

    [Fact]
    public async Task SaveAndPrintCommand_print_failure_clears_cash_and_opens_saved_archive_history()
    {
        var service = new FakeDailyCloseService();
        var printService = new FakeDailyClosePrintService
        {
            PrintResult = new ReceiptPrintResult(false, "paper out")
        };
        var returnedToPos = false;
        var viewModel = new DailyCloseViewModel(
            service,
            printService,
            CreateSession(),
            returnToPos: () => returnedToPos = true);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(note);
        viewModel.KeypadInputCommand.Execute("2");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.False(returnedToPos);
        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.Equal(service.LastSavedArchive?.DailyCloseGuid, viewModel.SelectedArchive?.DailyCloseGuid);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(string.Empty, viewModel.KeypadBuffer);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.Equal("Daily close saved, but printing failed: paper out", viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_print_exception_uses_print_failure_flow()
    {
        var service = new FakeDailyCloseService();
        var printService = new FakeDailyClosePrintService
        {
            PrintException = new InvalidOperationException("printer offline")
        };
        var returnedToPos = false;
        var viewModel = new DailyCloseViewModel(
            service,
            printService,
            CreateSession(),
            returnToPos: () => returnedToPos = true);

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(viewModel.Denominations.First());
        viewModel.KeypadInputCommand.Execute("4");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.False(returnedToPos);
        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.Equal(service.LastSavedArchive?.DailyCloseGuid, viewModel.SelectedArchive?.DailyCloseGuid);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal("Daily close saved, but printing failed: printer offline", viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_save_failure_preserves_cash_workspace_and_draft()
    {
        var service = new FakeDailyCloseService
        {
            SaveException = new InvalidOperationException("save failed")
        };
        var printService = new FakeDailyClosePrintService();
        var returnedToPos = false;
        var viewModel = new DailyCloseViewModel(
            service,
            printService,
            CreateSession(),
            returnToPos: () => returnedToPos = true);
        var note = viewModel.Denominations.Single(item => item.Label == "$10");

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.OpenCashCountDialogCommand.Execute(note);
        viewModel.KeypadInputCommand.Execute("2");
        viewModel.ApplyDenominationCommand.Execute(viewModel.SelectedCashDenomination);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.False(returnedToPos);
        Assert.Equal(0, printService.PrintCallCount);
        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.Equal(2, note.Count);
        Assert.Equal(20m, viewModel.CountedCashAmount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.False(viewModel.CanChangeBusinessDate);
        Assert.True(viewModel.SaveAndPrintCommand.CanExecute(null));
        Assert.Equal("save failed", viewModel.StatusMessage);
    }

    [Fact]
    public async Task LoadAsync_defaults_to_history_without_loading_a_cash_summary()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession())
        {
            SelectedTabIndex = 1
        };

        await viewModel.LoadAsync();

        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.Equal(0, service.LoadReportCallCount);
        Assert.Equal(1, service.GetArchivesCallCount);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
    }

    [Fact]
    public async Task Create_new_daily_close_refreshes_latest_summary_then_opens_an_unsaved_draft()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        var staleCount = viewModel.Denominations.Single(item => item.Label == "$100");
        staleCount.Count = 7;

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        Assert.Equal(1, service.LoadReportCallCount);
        Assert.Equal(1, service.GetArchivesCallCount);
        Assert.Equal(0, service.SaveCallCount);
        Assert.Equal(0, staleCount.Count);
        Assert.Equal(145.35m, viewModel.ExpectedCashAmount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.False(viewModel.CanChangeBusinessDate);
        Assert.True(viewModel.SaveAndPrintCommand.CanExecute(null));
        Assert.Equal(0, viewModel.SelectedTabIndex);
    }

    [Fact]
    public async Task Create_new_daily_close_failure_stays_on_history_without_a_draft()
    {
        var service = new FakeDailyCloseService
        {
            LoadReportException = new InvalidOperationException("summary unavailable")
        };
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        viewModel.Denominations.First().Count = 4;

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        Assert.Equal(1, service.LoadReportCallCount);
        Assert.Equal(0, service.GetArchivesCallCount);
        Assert.Equal(0, service.SaveCallCount);
        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(0m, viewModel.ExpectedCashAmount);
        Assert.Equal("summary unavailable", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Close_and_continue_daily_close_preserve_counts_and_refresh_summary()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 3;
        viewModel.OpenCashCountDialogCommand.Execute(note);
        viewModel.KeypadInputCommand.Execute("9");
        var reportLoads = service.LoadReportCallCount;

        viewModel.CloseCashCountWorkspaceCommand.Execute(null);

        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.False(viewModel.IsCashCountDialogOpen);
        Assert.Equal(3, note.Count);
        Assert.False(viewModel.CanChangeBusinessDate);

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        // 继续草稿时重新统计一次汇总；已录入的点钞数量不受影响。
        Assert.Equal(reportLoads + 1, service.LoadReportCallCount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(3, note.Count);
    }

    [Fact]
    public async Task LoadAsync_preserves_same_session_draft_across_return_to_pos()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var coin = viewModel.Denominations.Single(item => item.Label == "50c");
        coin.Count = 5;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);
        var reportLoads = service.LoadReportCallCount;

        await viewModel.LoadAsync();

        Assert.Equal(0, viewModel.SelectedTabIndex);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(5, coin.Count);
        Assert.Equal(reportLoads, service.LoadReportCallCount);

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(5, coin.Count);
        Assert.Equal(reportLoads + 1, service.LoadReportCallCount);
    }

    [Fact]
    public async Task Resume_draft_refreshes_summary_when_cash_sales_were_added_while_away()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 4;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);
        Assert.Equal(145.35m, viewModel.ExpectedCashAmount);

        // 离开日结页去收银台继续结账，期间多了一笔 7.99 的现金销售。
        service.ReportOverride = FakeDailyCloseService.CreateReportWithExtraCashSale(7.99m);
        await viewModel.LoadAsync();
        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        Assert.Equal(153.34m, viewModel.ExpectedCashAmount);
        Assert.Equal(19, viewModel.TransactionCount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(4, note.Count);
        Assert.Contains("refreshed", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Resume_draft_failure_stays_on_history_and_keeps_the_draft()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 2;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);
        service.LoadReportException = new InvalidOperationException("summary unavailable");

        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);

        // 取不到最新汇总时不打开用旧数字对账的点钞页，但草稿和点钞数量都保留，恢复后可继续。
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.Equal(2, note.Count);
        Assert.Equal("summary unavailable", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Save_passes_the_counting_snapshot_to_the_service()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.NotNull(service.LastExpectedReport);
        Assert.Equal(145.35m, service.LastExpectedReport!.ExpectedCashAmount);
        Assert.Equal(18, service.LastExpectedReport.OrderCount);
    }

    [Fact]
    public async Task Save_with_changed_sales_refreshes_figures_without_saving_or_printing()
    {
        var service = new FakeDailyCloseService();
        var printService = new FakeDailyClosePrintService();
        var viewModel = new DailyCloseViewModel(service, printService, CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 3;
        // 点钞期间又入账一笔 7.99 的现金销售：服务层保存时发现与快照不一致。
        service.SaveChangedReport = FakeDailyCloseService.CreateReportWithExtraCashSale(7.99m);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, printService.PrintCallCount);
        Assert.Null(service.LastSavedArchive);
        Assert.Equal(153.34m, viewModel.ExpectedCashAmount);
        Assert.Equal(19, viewModel.TransactionCount);
        // 草稿、点钞页和已录入数量原样保留，收银员核对后可直接再次保存。
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(3, note.Count);
        Assert.Contains("nothing was saved", viewModel.StatusMessage);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, printService.PrintCallCount);
        Assert.NotNull(service.LastSavedArchive);
        Assert.Equal(153.34m, service.LastExpectedReport!.ExpectedCashAmount);
        Assert.False(viewModel.HasDailyCloseDraft);
    }

    [Fact]
    public async Task LoadAsync_resets_stale_business_date_to_today_when_no_draft()
    {
        // 模拟客户端隔夜不重启：页面实例保留着前一天的营业日期。
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession())
        {
            SelectedDate = DateTime.Today.AddDays(-1)
        };

        await viewModel.LoadAsync();

        Assert.Equal(DateTime.Today, viewModel.SelectedDate);
        Assert.Equal(DateTime.Today, service.LastArchivesRequestedDate);

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(DateTime.Today, service.LastRequestedDate);
        Assert.Equal(DateTime.Today, service.LastSavedDate);
    }

    [Fact]
    public async Task LoadAsync_keeps_business_date_of_preserved_draft()
    {
        var service = new FakeDailyCloseService();
        var yesterday = DateTime.Today.AddDays(-1);
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession())
        {
            SelectedDate = yesterday
        };
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");
        note.Count = 2;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);

        await viewModel.LoadAsync();

        Assert.Equal(yesterday, viewModel.SelectedDate);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.Equal(2, note.Count);
    }

    [Fact]
    public async Task LoadAsync_discards_draft_opened_on_an_earlier_day_and_saves_today()
    {
        // 复现 11-29 POS_1013_0222：11-28 日结后又开了一张空白草稿没保存，客户端不重启，
        // 11-29 进日结页继续那张草稿，今天点的钱被存成 11-28 的第 2 次日结。
        var today = new DateTime(2026, 11, 28);
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            todayProvider: () => today);
        await viewModel.LoadAsync();
        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);

        today = new DateTime(2026, 11, 29);
        await viewModel.LoadAsync();

        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.Equal(today, viewModel.SelectedDate);
        Assert.Equal(today, service.LastArchivesRequestedDate);
        Assert.Contains("discarded", viewModel.StatusMessage, StringComparison.OrdinalIgnoreCase);

        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.Denominations.Single(item => item.Label == "$50").Count = 2;
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(today, service.LastSavedDate);
    }

    [Fact]
    public async Task ContinueDailyClose_discards_draft_from_earlier_day_when_page_stayed_open()
    {
        // 日结页隔夜一直开着（没有经过 LoadAsync），第二天直接点「继续日结」。
        var today = new DateTime(2026, 11, 28);
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            todayProvider: () => today);
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");
        note.Count = 3;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);

        today = new DateTime(2026, 11, 29);
        await OpenNewDailyCloseDraftAsync(viewModel);

        Assert.Equal(today, viewModel.SelectedDate);
        Assert.Equal(today, service.LastRequestedDate);
        Assert.Equal(0, note.Count);
        Assert.Contains("discarded", viewModel.StatusMessage, StringComparison.OrdinalIgnoreCase);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(today, service.LastSavedDate);
    }

    [Fact]
    public async Task ContinueDailyClose_keeps_same_day_draft()
    {
        var today = new DateTime(2026, 11, 28);
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            todayProvider: () => today);
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");
        note.Count = 3;
        viewModel.CloseCashCountWorkspaceCommand.Execute(null);

        await viewModel.LoadAsync();
        await OpenNewDailyCloseDraftAsync(viewModel);

        Assert.Equal(today, viewModel.SelectedDate);
        Assert.Equal(3, note.Count);
    }

    [Fact]
    public async Task SaveAndPrint_confirms_past_business_date_and_cancel_keeps_draft()
    {
        var today = new DateTime(2026, 11, 29);
        var service = new FakeDailyCloseService { WithoutArchives = true };
        var prompts = new List<string>();
        var answer = false;
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            confirmDailyCloseSaveAsync: message =>
            {
                prompts.Add(message);
                return Task.FromResult(answer);
            },
            todayProvider: () => today)
        {
            SelectedDate = new DateTime(2026, 11, 28)
        };
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");
        note.Count = 2;

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, service.SaveCallCount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.Equal(2, note.Count);
        Assert.Contains("but today is", Assert.Single(prompts));
        Assert.DoesNotContain("already saved", prompts[0]);

        answer = true;
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, service.SaveCallCount);
        Assert.Equal(new DateTime(2026, 11, 28), service.LastSavedDate);
    }

    [Fact]
    public async Task SaveAndPrint_confirms_when_business_date_already_saved_on_this_terminal()
    {
        var today = new DateTime(2026, 11, 28);
        var service = new FakeDailyCloseService();
        var prompts = new List<string>();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            confirmDailyCloseSaveAsync: message =>
            {
                prompts.Add(message);
                return Task.FromResult(true);
            },
            todayProvider: () => today);
        await OpenNewDailyCloseDraftAsync(viewModel);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, service.SaveCallCount);
        var prompt = Assert.Single(prompts);
        Assert.Contains("already saved 1 time(s)", prompt);
        Assert.DoesNotContain("but today is", prompt);
    }

    [Fact]
    public async Task SaveAndPrint_does_not_confirm_first_save_for_today()
    {
        var today = new DateTime(2026, 11, 28);
        var service = new FakeDailyCloseService { WithoutArchives = true };
        var prompts = new List<string>();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            confirmDailyCloseSaveAsync: message =>
            {
                prompts.Add(message);
                return Task.FromResult(false);
            },
            todayProvider: () => today);
        await OpenNewDailyCloseDraftAsync(viewModel);

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Empty(prompts);
        Assert.Equal(1, service.SaveCallCount);
    }

    [Fact]
    public async Task LoadAsync_selects_newest_archive_after_save_returned_to_pos()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => { });
        await viewModel.LoadAsync();
        var previousArchiveGuid = viewModel.SelectedArchive!.DailyCloseGuid;

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);
        await viewModel.LoadAsync();

        Assert.NotEqual(previousArchiveGuid, viewModel.SelectedArchive!.DailyCloseGuid);
        Assert.Equal(service.LastSavedArchive!.DailyCloseGuid, viewModel.SelectedArchive.DailyCloseGuid);
    }

    [Fact]
    public async Task Online_and_pending_sync_changes_do_not_discard_daily_close_draft()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$10");
        note.Count = 2;

        viewModel.Session = viewModel.Session with
        {
            IsOnline = false,
            PendingSyncCount = 12
        };

        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(2, note.Count);
        Assert.False(viewModel.CanChangeBusinessDate);
    }

    [Theory]
    [InlineData("store")]
    [InlineData("terminal")]
    [InlineData("cashier")]
    public async Task Store_terminal_or_cashier_change_discards_daily_close_draft(string identityPart)
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.Denominations.First().Count = 2;

        viewModel.Session = identityPart switch
        {
            "store" => viewModel.Session with { StoreCode = "S002" },
            "terminal" => viewModel.Session with { DeviceCode = "POS-02" },
            "cashier" => viewModel.Session with { CashierId = "C002" },
            _ => throw new ArgumentOutOfRangeException(nameof(identityPart))
        };

        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(0m, viewModel.ExpectedCashAmount);
        Assert.False(viewModel.SaveAndPrintCommand.CanExecute(null));
    }

    [Fact]
    public async Task Changing_business_date_discards_draft_and_unlocks_date_selection()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        viewModel.Denominations.First().Count = 2;
        Assert.False(viewModel.CanChangeBusinessDate);

        viewModel.SelectedDate = DateTime.Today.AddDays(-1);

        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(0m, viewModel.ExpectedCashAmount);
    }

    [Fact]
    public async Task Discard_confirmation_cancel_preserves_then_confirm_clears_draft()
    {
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$50");
        note.Count = 2;
        viewModel.OpenCashCountDialogCommand.Execute(note);

        viewModel.RequestDiscardDailyCloseDraftCommand.Execute(null);

        Assert.False(viewModel.IsCashCountDialogOpen);
        Assert.True(viewModel.IsDiscardDailyCloseDraftConfirmationOpen);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);

        viewModel.CancelDiscardDailyCloseDraftCommand.Execute(null);

        Assert.False(viewModel.IsDiscardDailyCloseDraftConfirmationOpen);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.Equal(2, note.Count);

        viewModel.RequestDiscardDailyCloseDraftCommand.Execute(null);
        viewModel.ConfirmDiscardDailyCloseDraftCommand.Execute(null);

        Assert.False(viewModel.IsDiscardDailyCloseDraftConfirmationOpen);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.False(viewModel.IsCashCountWorkspaceOpen);
        Assert.True(viewModel.CanChangeBusinessDate);
        Assert.All(viewModel.Denominations, item => Assert.Equal(0, item.Count));
        Assert.Equal(0m, viewModel.ExpectedCashAmount);
        Assert.False(viewModel.SaveAndPrintCommand.CanExecute(null));
    }

    [Fact]
    public async Task Save_authorization_denial_preserves_workspace_draft_and_counts()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuthorizationService: new DenyingOperationAuthorizationService());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 3;

        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, service.SaveCallCount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(3, note.Count);
        Assert.False(viewModel.CanChangeBusinessDate);
    }

    [Fact]
    public async Task Save_caller_cancellation_preserves_workspace_draft_and_counts()
    {
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());
        await OpenNewDailyCloseDraftAsync(viewModel);
        var note = viewModel.Denominations.Single(item => item.Label == "$20");
        note.Count = 3;
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => viewModel.SaveAndPrintAsync(cancellation.Token));

        Assert.Equal(1, service.SaveCallCount);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
        Assert.Equal(3, note.Count);
        Assert.False(viewModel.IsBusy);
        Assert.False(viewModel.CanChangeBusinessDate);
    }

    [Fact]
    public async Task LoadHistoryCommand_selects_archive_and_builds_preview_cash_detail()
    {
        var printService = new FakeDailyClosePrintService();
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), printService, CreateSession());

        await viewModel.LoadHistoryCommand.ExecuteAsync(null);

        Assert.Single(viewModel.Archives);
        Assert.NotNull(viewModel.SelectedArchive);
        Assert.Equal(5, viewModel.SelectedArchiveNoteCounts.Count);
        Assert.Equal(6, viewModel.SelectedArchiveCoinCounts.Count);
        Assert.Contains(viewModel.SelectedArchiveNoteCounts, count => count.Label == "$100" && count.Quantity == 0);
        Assert.Contains(viewModel.SelectedArchiveCoinCounts, count => count.Label == "5c" && count.Quantity == 0);
        Assert.Contains(viewModel.ArchivePreviewRows, row => row.Text == "==== DAILY CLOSE REPRINT ====");
        Assert.Equal(1, printService.BuildDocumentCallCount);
    }

    [Fact]
    public async Task ReprintSelectedArchiveCommand_prints_selected_archive_as_reprint()
    {
        var printService = new FakeDailyClosePrintService();
        var viewModel = new DailyCloseViewModel(new FakeDailyCloseService(), printService, CreateSession());

        await viewModel.LoadHistoryCommand.ExecuteAsync(null);
        await viewModel.ReprintSelectedArchiveCommand.ExecuteAsync(null);

        Assert.Equal(1, printService.PrintCallCount);
        Assert.Equal(ReceiptPrintReason.Reprint, printService.LastPrintReason);
        Assert.Equal(viewModel.SelectedArchive!.Archive, printService.LastPrintedArchive);
        Assert.Equal("Daily close archive sent to printer.", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Save_and_reprint_record_daily_close_operation_audits()
    {
        var logger = new RecordingOperationAuditLogger();
        var service = new FakeDailyCloseService();
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger);

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);
        await viewModel.LoadHistoryCommand.ExecuteAsync(null);
        await viewModel.ReprintSelectedArchiveCommand.ExecuteAsync(null);

        var savedArchive = Assert.IsType<DailyCloseArchive>(service.LastSavedArchive);
        Assert.Collection(
            logger.Events,
            auditEvent =>
            {
                Assert.Equal("DAILY_CLOSE_SAVE", auditEvent.OperationType);
                Assert.Equal("Succeeded", auditEvent.Outcome);
                // 日结审计必须带系统应有现金、实点现金与长短款，后台按“金额变化”列即可筛查差异。
                Assert.Equal(savedArchive.DailyCloseGuid.ToString("D"), auditEvent.OrderGuid);
                Assert.Equal("Cash", auditEvent.PaymentMethod);
                Assert.Equal(145.35m, auditEvent.BeforeActual);
                Assert.Equal(savedArchive.CountedCashAmount, auditEvent.AfterActual);
                Assert.Equal(savedArchive.CashDifference, auditEvent.AmountDelta);
                Assert.NotEqual(0m, auditEvent.AmountDelta);
            },
            auditEvent =>
            {
                Assert.Equal("DAILY_CLOSE_REPRINT", auditEvent.OperationType);
                Assert.Equal("Succeeded", auditEvent.Outcome);
            });
    }

    [Fact]
    public async Task SaveAndPrintCommand_auto_sends_linkly_settlement_without_second_confirmation()
    {
        var service = new FakeDailyCloseService();
        var settlementService = new FakeLinklySettlementService { AutoSettleAfterDailyClose = true };
        var logger = new RecordingOperationAuditLogger();
        var returnedToPos = false;
        var confirmCalls = 0;
        var viewModel = new DailyCloseViewModel(
            service,
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => returnedToPos = true,
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ =>
            {
                confirmCalls++;
                return Task.FromResult(true);
            });

        await OpenNewDailyCloseDraftAsync(viewModel);
        // 打开点钞工作区时保存按钮上就提示会同时结算。
        Assert.True(viewModel.WillAutoSendLinklySettlement);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.False(viewModel.WillAutoSendLinklySettlement);
        Assert.Equal(1, settlementService.SettleCallCount);
        // 发送前只查一次刷卡机（在线就直接发送），不弹任何确认框。
        Assert.Equal(1, settlementService.TerminalCheckCallCount);
        Assert.Equal(0, confirmCalls);
        // 结算结果要让收银员看到：停在结算页签，不自动回收银台。
        Assert.False(returnedToPos);
        Assert.True(viewModel.IsLinklySettlementTabSelected);
        Assert.Single(viewModel.Settlements);
        // 日结存档列表已刷新并选中刚保存的那条，切回历史页签即可看到。
        Assert.Equal(service.LastSavedArchive?.DailyCloseGuid, viewModel.SelectedArchive?.DailyCloseGuid);
        Assert.False(viewModel.IsBusy);
        Assert.Equal(
            "Daily close saved and sent to printer. Settlement saved and sent to the POS printer.",
            viewModel.StatusMessage);
        Assert.Contains(logger.Events, auditEvent =>
            auditEvent.OperationType == "LINKLY_SETTLEMENT" && auditEvent.Outcome == "Succeeded");
    }

    [Fact]
    public async Task SaveAndPrintCommand_auto_settlement_failure_keeps_daily_close_saved_message()
    {
        var settlementService = new FakeLinklySettlementService
        {
            AutoSettleAfterDailyClose = true,
            SettleException = new InvalidOperationException("Terminal offline.")
        };
        var printService = new FakeDailyClosePrintService
        {
            PrintResult = new ReceiptPrintResult(false, "Printer offline.")
        };
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            printService,
            CreateSession(),
            returnToPos: () => { },
            linklySettlementService: settlementService);

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.True(viewModel.IsLinklySettlementTabSelected);
        Assert.False(viewModel.HasDailyCloseDraft);
        Assert.Equal(
            "Daily close saved, but printing failed: Printer offline. Terminal offline.",
            viewModel.StatusMessage);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SaveAndPrintCommand_skips_linkly_settlement_when_not_eligible_or_check_fails(bool checkThrows)
    {
        var settlementService = new FakeLinklySettlementService
        {
            AutoSettleAfterDailyClose = false,
            AutoSettleCheckException = checkThrows ? new InvalidOperationException("settings unavailable") : null
        };
        var returnedToPos = false;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => returnedToPos = true,
            linklySettlementService: settlementService);

        await OpenNewDailyCloseDraftAsync(viewModel);
        Assert.False(viewModel.WillAutoSendLinklySettlement);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.True(returnedToPos);
        Assert.Equal("Daily close saved and sent to printer.", viewModel.StatusMessage);
    }

    [Fact]
    public async Task SaveAndPrintCommand_auto_settlement_pinpad_offline_shows_friendly_message()
    {
        var settlementService = new FakeLinklySettlementService
        {
            AutoSettleAfterDailyClose = true,
            FailedResponse = ("PF", "PINpad Offline", false)
        };
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => { },
            linklySettlementService: settlementService);

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        Assert.True(viewModel.IsLinklySettlementTabSelected);
        Assert.Equal(
            "Daily close saved and sent to printer. The card terminal (PINpad) is offline, so the Linkly settlement was not sent. Check the terminal connection, then press Settle & Print on the Linkly Settlement tab to retry.",
            viewModel.StatusMessage);
        // 银行原文仍保留在结算记录里作证据。
        Assert.Equal("PINpad Offline", Assert.Single(viewModel.Settlements).ResponseText);
    }

    [Fact]
    public async Task SaveAndPrintCommand_auto_settlement_with_offline_terminal_explains_without_asking_to_confirm()
    {
        var settlementService = new FakeLinklySettlementService
        {
            AutoSettleAfterDailyClose = true,
            TerminalCheck = new LinklySettlementTerminalCheck(false, Offline: true, Message: "PINpad offline")
        };
        var logger = new RecordingOperationAuditLogger();
        var confirmCalls = 0;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            returnToPos: () => { },
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ =>
            {
                confirmCalls++;
                return Task.FromResult(true);
            });

        await OpenNewDailyCloseDraftAsync(viewModel);
        await viewModel.SaveAndPrintCommand.ExecuteAsync(null);

        // 刷卡机离线：不弹确认、不发结算、不产生结算记录，只给友好说明并留审计。
        Assert.Equal(0, confirmCalls);
        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.Empty(viewModel.Settlements);
        Assert.True(viewModel.IsLinklySettlementTabSelected);
        Assert.False(viewModel.IsBusy);
        Assert.Equal(
            "Daily close saved and sent to printer. The card terminal (PINpad) is offline, so the Linkly settlement was not sent. Check the terminal connection, then press Settle & Print on the Linkly Settlement tab to retry.",
            viewModel.StatusMessage);
        Assert.Contains(logger.Events, auditEvent =>
            auditEvent.OperationType == "LINKLY_SETTLEMENT" &&
            auditEvent.Outcome == "Failed" &&
            auditEvent.ReasonCode == "TERMINAL_OFFLINE");
    }

    [Theory]
    [InlineData(
        true,
        "The card terminal (PINpad) is offline, so the Linkly settlement was not sent. Check the terminal connection, then press Settle & Print on the Linkly Settlement tab to retry.",
        "TERMINAL_OFFLINE")]
    [InlineData(
        false,
        "The card terminal is not ready, so the Linkly settlement was not sent (Linkly EFT-Client connection failed.). Make sure the Linkly program is open and the terminal is connected, then press Settle & Print on the Linkly Settlement tab to retry.",
        "TERMINAL_NOT_READY")]
    public async Task Linkly_settlement_with_unready_terminal_explains_without_asking_for_confirmation(
        bool offline,
        string expectedStatus,
        string expectedReasonCode)
    {
        var settlementService = new FakeLinklySettlementService
        {
            TerminalCheck = new LinklySettlementTerminalCheck(false, offline, "Linkly EFT-Client connection failed.")
        };
        var logger = new RecordingOperationAuditLogger();
        var confirmations = 0;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ =>
            {
                confirmations++;
                return Task.FromResult(true);
            });

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        // 先查刷卡机：发不出去的结算不再让收银员确认，也不会走到服务层创建记录。
        Assert.Equal(1, settlementService.TerminalCheckCallCount);
        Assert.Equal(0, confirmations);
        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.False(viewModel.IsBusy);
        Assert.Equal(expectedStatus, viewModel.StatusMessage);
        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("LINKLY_SETTLEMENT", auditEvent.OperationType);
        Assert.Equal("Failed", auditEvent.Outcome);
        Assert.Equal(expectedReasonCode, auditEvent.ReasonCode);
    }

    [Fact]
    public async Task Linkly_settlement_terminal_dropping_after_confirmation_is_explained_and_leaves_no_record()
    {
        // 预检通过、确认框期间刷卡机掉线：服务层在创建记录前拦下并抛专用异常，VM 要给友好说明而不是原始异常文本。
        var settlementService = new FakeLinklySettlementService
        {
            SettleException = new LinklySettlementTerminalUnavailableException(
                new LinklySettlementTerminalCheck(false, Offline: true, Message: "PINpad offline"))
        };
        var logger = new RecordingOperationAuditLogger();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.Empty(viewModel.Settlements);
        Assert.False(viewModel.IsBusy);
        Assert.Equal(
            "The card terminal (PINpad) is offline, so the Linkly settlement was not sent. Check the terminal connection, then press Settle & Print on the Linkly Settlement tab to retry.",
            viewModel.StatusMessage);
        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("TERMINAL_OFFLINE", auditEvent.ReasonCode);
    }

    [Theory]
    [InlineData("PF", true, "Settlement failed, but the bank response receipt was printed: PINpad Offline")]
    [InlineData("XX", false, "Settlement failed: PINpad Offline")]
    public async Task Linkly_settlement_failure_only_maps_receiptless_pf_to_offline_message(
        string responseCode,
        bool hasReceipt,
        string expectedStatus)
    {
        var settlementService = new FakeLinklySettlementService
        {
            FailedResponse = (responseCode, "PINpad Offline", hasReceipt)
        };
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(expectedStatus, viewModel.StatusMessage);
    }

    [Fact]
    public async Task Linkly_settlement_and_reprint_commands_use_persisted_record_without_resubmitting()
    {
        var settlementService = new FakeLinklySettlementService();
        var logger = new RecordingOperationAuditLogger();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.Single(viewModel.Settlements);
        Assert.NotNull(viewModel.SelectedSettlement);
        Assert.Equal(LocalLinklySettlementStatus.Succeeded, viewModel.SelectedSettlement!.Status);
        Assert.Equal("Settlement saved and sent to the POS printer.", viewModel.StatusMessage);

        await viewModel.ReprintSelectedSettlementCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.Equal(1, settlementService.ReprintCallCount);
        Assert.Equal("Linkly settlement receipt sent to the POS printer.", viewModel.StatusMessage);
        Assert.Collection(
            logger.Events,
            auditEvent =>
            {
                Assert.Equal("LINKLY_SETTLEMENT", auditEvent.OperationType);
                Assert.Equal("Succeeded", auditEvent.Outcome);
            },
            auditEvent =>
            {
                Assert.Equal("LINKLY_SETTLEMENT_REPRINT", auditEvent.OperationType);
                Assert.Equal("Succeeded", auditEvent.Outcome);
            });
    }

    [Fact]
    public async Task Linkly_settlement_blocked_by_a_pending_record_uses_a_consistent_audit_reason()
    {
        var logger = new RecordingOperationAuditLogger();
        var settlementService = new FakeLinklySettlementService(LocalLinklySettlementStatus.Pending);
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("LINKLY_SETTLEMENT", auditEvent.OperationType);
        Assert.Equal("Failed", auditEvent.Outcome);
        Assert.Equal("SETTLEMENT_BLOCKED", auditEvent.ReasonCode);
    }

    [Fact]
    public async Task Linkly_settlement_on_a_past_business_date_explains_instead_of_doing_nothing()
    {
        // 模拟页面跨过零点：营业日期仍是前一天，按钮状态尚未刷新时被点击。
        var settlementService = new FakeLinklySettlementService();
        var confirmations = 0;
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ =>
            {
                confirmations++;
                return Task.FromResult(true);
            });
        await viewModel.LoadAsync();
        viewModel.SelectedDate = DateTime.Today.AddDays(-1);

        Assert.False(viewModel.SettleAndPrintCommand.CanExecute(null));
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.Equal(0, confirmations);
        Assert.False(viewModel.IsBusy);
        Assert.Equal(
            $"Linkly settlement is only available when the business date is today. Change the business date to {DateTime.Today:yyyy-MM-dd} and try again.",
            viewModel.StatusMessage);
    }

    [Fact]
    public void Switching_tabs_reevaluates_whether_linkly_settlement_is_available()
    {
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: new FakeLinklySettlementService());
        var notifications = 0;
        viewModel.SettleAndPrintCommand.CanExecuteChanged += (_, _) => notifications++;

        viewModel.SelectedTabIndex = 1;

        Assert.True(notifications > 0);
    }

    [Fact]
    public async Task Linkly_settlement_cancelled_at_confirmation_does_not_submit()
    {
        var settlementService = new FakeLinklySettlementService();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(false));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.Equal(1, settlementService.TerminalCheckCallCount);
        Assert.False(viewModel.IsBusy);
        // 预检期间的“正在检查刷卡机”提示不能残留在取消确认之后。
        Assert.NotEqual("Checking the card terminal...", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Linkly_settlement_command_handles_non_caller_timeout_without_escaping_execute()
    {
        var settlementService = new FakeLinklySettlementService
        {
            SettleException = new TaskCanceledException("settlement lookup timed out")
        };
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.False(viewModel.IsBusy);
        Assert.Equal("settlement lookup timed out", viewModel.StatusMessage);
    }

    [Fact]
    public async Task Linkly_settlement_command_propagates_caller_cancellation()
    {
        var settlementStarted = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var settlementService = new FakeLinklySettlementService
        {
            WaitForCancellation = true,
            SettlementStarted = settlementStarted
        };
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        var execution = viewModel.SettleAndPrintCommand.ExecuteAsync(null);
        await settlementStarted.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        viewModel.SettleAndPrintCommand.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => execution);
        Assert.False(viewModel.IsBusy);
    }

    [Fact]
    public async Task Linkly_settlement_command_stays_enabled_when_an_unknown_record_exists_for_safe_backend_recovery()
    {
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: new FakeLinklySettlementService(LocalLinklySettlementStatus.Unknown));

        await viewModel.LoadAsync();

        Assert.Single(viewModel.Settlements);
        Assert.True(viewModel.SettleAndPrintCommand.CanExecute(null));
    }

    [Fact]
    public async Task Linkly_local_unknown_settlement_requires_a_second_supervisor_confirmation_before_resolution()
    {
        var settlementService = new FakeLinklySettlementService(
            LocalLinklySettlementStatus.Unknown,
            LinklyConnectionMode.LocalIp.ToString());
        var logger = new RecordingOperationAuditLogger();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService);

        await viewModel.LoadAsync();

        Assert.True(viewModel.IsSettlementManualResolutionVisible);
        viewModel.PrepareSettlementManualResolutionCommand.Execute(
            LocalLinklySettlementManualResolution.ConfirmedSucceeded);
        Assert.True(viewModel.IsSettlementManualResolutionConfirmationVisible);
        Assert.Equal(0, settlementService.ResolveCallCount);

        await viewModel.ConfirmSettlementManualResolutionCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.ResolveCallCount);
        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.False(viewModel.IsSettlementManualResolutionVisible);
        Assert.Equal(LocalLinklySettlementStatus.Succeeded, viewModel.SelectedSettlement!.Status);
        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("LINKLY_SETTLEMENT", auditEvent.OperationType);
        Assert.Equal("Succeeded", auditEvent.Outcome);
        Assert.Equal("ConfirmedSucceeded", auditEvent.ReasonCode);
    }

    [Fact]
    public async Task Linkly_settlement_blocked_by_an_unresolved_earlier_business_day_names_the_date_and_the_next_step()
    {
        var yesterday = DateTime.Today.AddDays(-1);
        var settlementService = new FakeLinklySettlementService
        {
            EarlierBusinessDayBlock = yesterday
        };
        var logger = new RecordingOperationAuditLogger();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService,
            confirmLinklySettlementAsync: _ => Task.FromResult(true));

        await viewModel.LoadAsync();
        await viewModel.SettleAndPrintCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.SettleCallCount);
        Assert.Contains($"{yesterday:yyyy-MM-dd}", viewModel.StatusMessage, StringComparison.Ordinal);
        Assert.Contains("today's settlement was not sent", viewModel.StatusMessage, StringComparison.Ordinal);
        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("Failed", auditEvent.Outcome);
        Assert.Equal("EARLIER_BUSINESS_DAY_UNRESOLVED", auditEvent.ReasonCode);
    }

    [Fact]
    public async Task Linkly_cloud_backend_unknown_settlement_offers_query_and_supervisor_resolution()
    {
        var settlementService = new FakeLinklySettlementService(
            LocalLinklySettlementStatus.Unknown,
            LinklyConnectionMode.CloudBackendAsync.ToString());
        var logger = new RecordingOperationAuditLogger();
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            operationAuditLogger: logger,
            linklySettlementService: settlementService);

        await viewModel.LoadAsync();

        // CloudBackendAsync 以前既不能查询补录，也没有主管结案通道。
        Assert.True(viewModel.IsSettlementManualResolutionVisible);
        Assert.True(viewModel.IsSettlementQueryVisible);
        Assert.True(viewModel.QuerySettlementResultCommand.CanExecute(null));

        await viewModel.QuerySettlementResultCommand.ExecuteAsync(null);

        Assert.Equal(1, settlementService.QueryCallCount);
        Assert.Equal(0, settlementService.SettleCallCount);
        Assert.Equal(LocalLinklySettlementStatus.Succeeded, viewModel.SelectedSettlement!.Status);
        Assert.Contains("found and recorded", viewModel.StatusMessage, StringComparison.Ordinal);
        var auditEvent = Assert.Single(logger.Events);
        Assert.Equal("QUERY_RESOLVED", auditEvent.ReasonCode);
        Assert.False(viewModel.IsSettlementQueryVisible);
    }

    [Fact]
    public async Task Linkly_local_ip_unknown_settlement_does_not_offer_the_cloud_query()
    {
        var viewModel = new DailyCloseViewModel(
            new FakeDailyCloseService(),
            new FakeDailyClosePrintService(),
            CreateSession(),
            linklySettlementService: new FakeLinklySettlementService(
                LocalLinklySettlementStatus.Unknown,
                LinklyConnectionMode.LocalIp.ToString()));

        await viewModel.LoadAsync();

        Assert.True(viewModel.IsSettlementManualResolutionVisible);
        Assert.False(viewModel.IsSettlementQueryVisible);
        Assert.False(viewModel.QuerySettlementResultCommand.CanExecute(null));
    }

    private static async Task OpenNewDailyCloseDraftAsync(DailyCloseViewModel viewModel)
    {
        await viewModel.CreateOrResumeDailyCloseCommand.ExecuteAsync(null);
        Assert.True(viewModel.HasDailyCloseDraft);
        Assert.True(viewModel.IsCashCountWorkspaceOpen);
    }

    private static PosSessionState CreateSession()
    {
        return new PosSessionState("HB POS", "S001", "Main Store", "POS-01", "C001", "Alice", true, 0);
    }

    private sealed class RecordingRestartCoordinator(List<string> order) : IPostDailyCloseRestartCoordinator
    {
        public DateTimeOffset? RestartAt { get; init; }

        public Exception? Exception { get; init; }

        public int Calls { get; private set; }

        public DateTime? BusinessDate { get; private set; }

        public bool WasBusyDuringSchedule { get; private set; } = true;

        public DailyCloseViewModel? Owner { get; set; }

        public Task<DateTimeOffset?> ScheduleAfterDailyCloseAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            Calls++;
            BusinessDate = businessDate;
            WasBusyDuringSchedule = Owner?.IsBusy ?? true;
            order.Add("schedule");
            return Exception is not null
                ? Task.FromException<DateTimeOffset?>(Exception)
                : Task.FromResult(RestartAt);
        }

        public Task<RestartFlowOutcome> RunScheduledIfDueAsync(
            PosSessionState session,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(RestartFlowOutcome.NotDue);

        public Task<RestartFlowOutcome> RunTestAsync(
            PosSessionState session,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(RestartFlowOutcome.NotDue);
    }

    [Fact]
    public async Task Summary_lists_installment_rows_after_the_sales_rows_and_includes_their_cash_in_expected_cash()
    {
        var service = new FakeDailyCloseService { ReportOverride = FakeDailyCloseService.CreateReportWithInstallments() };
        var viewModel = new DailyCloseViewModel(service, new FakeDailyClosePrintService(), CreateSession());

        await viewModel.RefreshSummaryCommand.ExecuteAsync(null);

        Assert.Equal(
            ["Cash", "Card", "Voucher", "Lay-by Cash", "Lay-by Card", "Lay-by Voucher"],
            viewModel.PaymentSummaries.Select(item => item.Label));
        var laybyCash = viewModel.PaymentSummaries.Single(item => item.Label == "Lay-by Cash");
        Assert.Equal((60m, 15m, 45m), (laybyCash.SalesAmount, laybyCash.RefundAmount, laybyCash.NetAmount));
        // 销售汇总不变，应有现金多出分期现金净额 45。
        Assert.Equal(980.50m, viewModel.GrossAmount);
        Assert.Equal(955.20m, viewModel.NetAmount);
        Assert.Equal(18, viewModel.TransactionCount);
        Assert.Equal(190.35m, viewModel.ExpectedCashAmount);
    }

    private sealed class FakeDailyCloseService : IDailyCloseService
    {
        private readonly List<DailyCloseArchive> _archives = [];

        public FakeDailyCloseService()
        {
            _archives.Add(CreateArchive(140m, -1.25m, new DateTimeOffset(2026, 5, 27, 17, 35, 0, TimeSpan.Zero)));
        }

        /// <summary>为 true 时去掉默认的那条存档，模拟这个营业日本机还没保存过日结。</summary>
        public bool WithoutArchives
        {
            init
            {
                if (value)
                {
                    _archives.Clear();
                }
            }
        }

        public IReadOnlyList<CashDenomination> Denominations => DailyCloseService.AustralianDenominations;

        public DateTime LastRequestedDate { get; private set; }

        public DateTime LastArchivesRequestedDate { get; private set; }

        public DateTime LastSavedDate { get; private set; }

        public IReadOnlyList<CashDenominationCount>? LastSavedCashCounts { get; private set; }

        public DailyCloseArchive? LastSavedArchive { get; private set; }

        public int LoadReportCallCount { get; private set; }

        public int GetArchivesCallCount { get; private set; }

        public int SaveCallCount { get; private set; }

        public Exception? LoadReportException { get; set; }

        public Exception? SaveException { get; init; }

        /// <summary>设置后，后续 LoadReportAsync 返回它，用来模拟点钞期间又有新订单入账。</summary>
        public DailyCloseReport? ReportOverride { get; set; }

        /// <summary>设置后，下一次 SaveAsync 抛「销售已变化」并带上这份最新汇总（只触发一次）。</summary>
        public DailyCloseReport? SaveChangedReport { get; set; }

        public DailyCloseReport? LastExpectedReport { get; private set; }

        public Task<DailyCloseReport> LoadReportAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            LoadReportCallCount++;
            LastRequestedDate = businessDate;
            cancellationToken.ThrowIfCancellationRequested();
            if (LoadReportException is not null)
            {
                throw LoadReportException;
            }

            return Task.FromResult(ReportOverride ?? CreateReport());
        }

        public Task<DailyCloseArchive> SaveAsync(
            PosSessionState session,
            DateTime businessDate,
            IReadOnlyList<CashDenominationCount> cashCounts,
            DailyCloseReport? expectedReport = null,
            CancellationToken cancellationToken = default)
        {
            SaveCallCount++;
            LastExpectedReport = expectedReport;
            if (SaveChangedReport is not null)
            {
                var changed = SaveChangedReport;
                SaveChangedReport = null;
                ReportOverride = changed;
                throw new DailyCloseReportChangedException(changed);
            }

            cancellationToken.ThrowIfCancellationRequested();
            if (SaveException is not null)
            {
                throw SaveException;
            }

            LastSavedDate = businessDate;
            LastSavedCashCounts = cashCounts;
            var counted = cashCounts.Sum(count => count.Amount);
            var archive = CreateArchive(counted, counted - CreateReport().SystemCashAmount, new DateTimeOffset(2026, 5, 28, 18, 0, 0, TimeSpan.Zero));
            LastSavedArchive = archive;
            _archives.Insert(0, archive);
            return Task.FromResult(archive);
        }

        public Task<IReadOnlyList<DailyCloseArchive>> GetArchivesAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            GetArchivesCallCount++;
            LastArchivesRequestedDate = businessDate;
            cancellationToken.ThrowIfCancellationRequested();
            return Task.FromResult<IReadOnlyList<DailyCloseArchive>>(_archives.ToArray());
        }

        /// <summary>在默认汇总上加分期收款：现金收 60 退 15，刷卡收 120。</summary>
        public static DailyCloseReport CreateReportWithInstallments()
        {
            return CreateReport() with
            {
                InstallmentSummaries =
                [
                    new DailyClosePaymentSummary(PaymentMethodKind.Cash, 60m, 15m, 45m, 3),
                    new DailyClosePaymentSummary(PaymentMethodKind.Card, 120m, 0m, 120m, 2),
                    new DailyClosePaymentSummary(PaymentMethodKind.Voucher, 0m, 0m, 0m, 0)
                ],
                InstallmentPaymentCount = 5
            };
        }

        /// <summary>在默认汇总上多一笔现金销售（订单数 +1，现金销售与净额各加 amount）。</summary>
        public static DailyCloseReport CreateReportWithExtraCashSale(decimal amount)
        {
            var baseline = CreateReport();
            return baseline with
            {
                OrderCount = baseline.OrderCount + 1,
                PaymentSummaries =
                [
                    new DailyClosePaymentSummary(PaymentMethodKind.Cash, 170.65m + amount, 25.30m, 145.35m + amount, 7),
                    new DailyClosePaymentSummary(PaymentMethodKind.Card, 809.85m, 0m, 809.85m, 12),
                    new DailyClosePaymentSummary(PaymentMethodKind.Voucher, 0m, 0m, 0m, 0)
                ]
            };
        }

        private static DailyCloseReport CreateReport()
        {
            return new DailyCloseReport(
                DateTime.Today,
                new DateTimeOffset(DateTime.Today),
                new DateTimeOffset(DateTime.Today.AddDays(1)),
                "S001",
                "POS-01",
                "C001",
                "Alice",
                18,
                [
                    new DailyClosePaymentSummary(PaymentMethodKind.Cash, 170.65m, 25.30m, 145.35m, 6),
                    new DailyClosePaymentSummary(PaymentMethodKind.Card, 809.85m, 0m, 809.85m, 12),
                    new DailyClosePaymentSummary(PaymentMethodKind.Voucher, 0m, 0m, 0m, 0)
                ],
                25.30m,
                2m);
        }

        private static DailyCloseArchive CreateArchive(decimal countedCashAmount, decimal cashDifference, DateTimeOffset savedAt)
        {
            return new DailyCloseArchive(
                Guid.NewGuid(),
                CreateReport(),
                DailyCloseService.AustralianDenominations
                    .Select(denomination => new CashDenominationCount(denomination.Value, denomination.Label, denomination.Kind, 0))
                    .ToArray(),
                savedAt,
                countedCashAmount,
                0m,
                countedCashAmount,
                cashDifference);
        }
    }

    private sealed class FakeDailyClosePrintService : IDailyClosePrintService
    {
        public int BuildDocumentCallCount { get; private set; }

        public int PrintCallCount { get; private set; }

        public DailyCloseArchive? LastPrintedArchive { get; private set; }

        public ReceiptPrintReason? LastPrintReason { get; private set; }

        public ReceiptPrintResult PrintResult { get; init; } = new(true, "printed");

        public Exception? PrintException { get; init; }

        public Task<ReceiptPrintDocument> BuildDocumentAsync(
            DailyCloseArchive archive,
            ReceiptPrintReason reason = ReceiptPrintReason.Manual,
            CancellationToken cancellationToken = default)
        {
            BuildDocumentCallCount++;
            return Task.FromResult(DailyCloseTextFormatter.Build(archive, ReceiptPrinterSettings.Default, reason));
        }

        public Task<ReceiptPrintResult> PrintAsync(
            DailyCloseArchive archive,
            ReceiptPrintReason reason = ReceiptPrintReason.Manual,
            CancellationToken cancellationToken = default)
        {
            PrintCallCount++;
            LastPrintedArchive = archive;
            LastPrintReason = reason;
            return PrintException is not null
                ? Task.FromException<ReceiptPrintResult>(PrintException)
                : Task.FromResult(PrintResult);
        }
    }

    private sealed class FakeLinklySettlementService : ILinklySettlementService
    {
        private readonly List<LocalLinklySettlementRecord> _settlements = [];

        public FakeLinklySettlementService(
            LocalLinklySettlementStatus? initialStatus = null,
            string connectionMode = "CloudBackendAsync")
        {
            if (initialStatus is { } status)
            {
                _settlements.Add(new LocalLinklySettlementRecord(
                    Guid.NewGuid(),
                    "S001",
                    "POS-01",
                    DateTime.Today,
                    connectionMode,
                    "Production",
                    "unresolved-settlement-001",
                    status,
                    ResponseCode: null,
                    ResponseText: null,
                    SettlementData: null,
                    ReceiptTexts: [],
                    DateTimeOffset.UtcNow,
                    CompletedAt: null,
                    FirstPrintedAt: null,
                    LastPrintedAt: null,
                    PrintCount: 0,
                    LastPrintError: null));
            }
        }

        public int SettleCallCount { get; private set; }

        public int ReprintCallCount { get; private set; }

        public bool AutoSettleAfterDailyClose { get; init; }

        // 设置后结算返回失败记录：银行响应码、原文，以及是否带回单。
        public (string ResponseCode, string ResponseText, bool HasReceipt)? FailedResponse { get; init; }

        public Exception? AutoSettleCheckException { get; init; }

        // 发送结算前的刷卡机预检结果；默认在线。
        public LinklySettlementTerminalCheck TerminalCheck { get; init; } = LinklySettlementTerminalCheck.Passed;

        public int TerminalCheckCallCount { get; private set; }

        public Task<LinklySettlementTerminalCheck> CheckTerminalReadyAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            TerminalCheckCallCount++;
            return Task.FromResult(TerminalCheck);
        }

        public Task<bool> ShouldAutoSettleAfterDailyCloseAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default) =>
            AutoSettleCheckException is not null
                ? Task.FromException<bool>(AutoSettleCheckException)
                : Task.FromResult(AutoSettleAfterDailyClose);

        public int ResolveCallCount { get; private set; }

        public int QueryCallCount { get; private set; }

        // 设置后结算被前一营业日遗留的未决结算拦下，返回那天的未知记录。
        public DateTime? EarlierBusinessDayBlock { get; init; }

        public Exception? SettleException { get; init; }

        public bool WaitForCancellation { get; init; }

        public TaskCompletionSource<bool>? SettlementStarted { get; init; }

        public async Task<LinklySettlementExecutionResult> SettleAndPrintAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            SettleCallCount++;
            SettlementStarted?.TrySetResult(true);
            if (WaitForCancellation)
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            }

            if (SettleException is not null)
            {
                throw SettleException;
            }

            if (EarlierBusinessDayBlock is { } blockedDay)
            {
                var earlier = new LocalLinklySettlementRecord(
                    Guid.NewGuid(),
                    session.StoreCode,
                    session.DeviceCode,
                    blockedDay,
                    "CloudBackendAsync",
                    "Production",
                    "earlier-settlement-001",
                    LocalLinklySettlementStatus.Unknown,
                    ResponseCode: null,
                    ResponseText: null,
                    SettlementData: null,
                    ReceiptTexts: [],
                    DateTimeOffset.UtcNow,
                    CompletedAt: null,
                    FirstPrintedAt: null,
                    LastPrintedAt: null,
                    PrintCount: 0,
                    LastPrintError: null);
                return new LinklySettlementExecutionResult(
                    earlier,
                    PrintResult: null,
                    ResultUnknown: true,
                    BlockedByEarlierBusinessDay: true);
            }

            if (_settlements.FirstOrDefault(item => item.Status == LocalLinklySettlementStatus.Pending) is { } pending)
            {
                return new LinklySettlementExecutionResult(pending, PrintResult: null);
            }

            if (FailedResponse is { } failed)
            {
                var failedSettlement = new LocalLinklySettlementRecord(
                    Guid.NewGuid(),
                    session.StoreCode,
                    session.DeviceCode,
                    businessDate,
                    "LocalIp",
                    "Production",
                    "settlement-failed-001",
                    LocalLinklySettlementStatus.Failed,
                    failed.ResponseCode,
                    failed.ResponseText,
                    SettlementData: null,
                    failed.HasReceipt ? ["SETTLEMENT FAILED"] : [],
                    DateTimeOffset.UtcNow,
                    DateTimeOffset.UtcNow,
                    FirstPrintedAt: null,
                    LastPrintedAt: null,
                    PrintCount: 0,
                    LastPrintError: null);
                _settlements.Insert(0, failedSettlement);
                return new LinklySettlementExecutionResult(
                    failedSettlement,
                    failed.HasReceipt ? new ReceiptPrintResult(true, "printed") : null);
            }

            var settlement = new LocalLinklySettlementRecord(
                Guid.NewGuid(),
                session.StoreCode,
                session.DeviceCode,
                businessDate,
                "LocalIp",
                "Production",
                "settlement-001",
                LocalLinklySettlementStatus.Succeeded,
                "00",
                "Approved",
                "Totals: 3",
                ["SETTLEMENT RECEIPT"],
                DateTimeOffset.UtcNow,
                DateTimeOffset.UtcNow,
                DateTimeOffset.UtcNow,
                DateTimeOffset.UtcNow,
                1,
                LastPrintError: null);
            _settlements.Insert(0, settlement);
            return new LinklySettlementExecutionResult(settlement, new ReceiptPrintResult(true, "printed"));
        }

        public Task<ReceiptPrintResult> ReprintAsync(
            LocalLinklySettlementRecord settlement,
            CancellationToken cancellationToken = default)
        {
            ReprintCallCount++;
            return Task.FromResult(new ReceiptPrintResult(true, "printed"));
        }

        public Task<IReadOnlyList<LocalLinklySettlementRecord>> GetHistoryAsync(
            PosSessionState session,
            DateTime businessDate,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<IReadOnlyList<LocalLinklySettlementRecord>>(
                _settlements.Where(item => item.BusinessDate == businessDate.Date).ToArray());
        }

        public Task<LinklySettlementManualResolutionResult> QueryUnresolvedAsync(
            PosSessionState session,
            LocalLinklySettlementRecord settlement,
            CancellationToken cancellationToken = default)
        {
            QueryCallCount++;
            var index = _settlements.FindIndex(item => item.SettlementGuid == settlement.SettlementGuid);
            var updated = _settlements[index] with
            {
                Status = LocalLinklySettlementStatus.Succeeded,
                CompletedAt = DateTimeOffset.UtcNow
            };
            _settlements[index] = updated;
            return Task.FromResult(new LinklySettlementManualResolutionResult(true, updated, "found"));
        }

        public Task<LinklySettlementManualResolutionResult> ResolveUncertainAsync(
            PosSessionState session,
            LocalLinklySettlementRecord settlement,
            LocalLinklySettlementManualResolution resolution,
            CancellationToken cancellationToken = default)
        {
            ResolveCallCount++;
            var index = _settlements.FindIndex(item => item.SettlementGuid == settlement.SettlementGuid);
            var current = _settlements[index];
            var updated = current with
            {
                Status = resolution == LocalLinklySettlementManualResolution.ConfirmedSucceeded
                    ? LocalLinklySettlementStatus.Succeeded
                    : LocalLinklySettlementStatus.Failed,
                ProviderSubmissionState = resolution == LocalLinklySettlementManualResolution.ConfirmedNotSubmitted
                    ? ProviderSubmissionState.NotSubmitted
                    : ProviderSubmissionState.Submitted,
                CompletedAt = DateTimeOffset.UtcNow
            };
            _settlements[index] = updated;
            return Task.FromResult(new LinklySettlementManualResolutionResult(true, updated, "resolved"));
        }
    }

    private sealed class RecordingOperationAuditLogger : IOperationAuditLogger
    {
        public List<OperationAuditEventDto> Events { get; } = [];

        public void Record(OperationAuditEventDto auditEvent)
        {
            Events.Add(auditEvent);
        }
    }

    private sealed class DenyingOperationAuthorizationService : IOperationAuthorizationService
    {
        public event PropertyChangedEventHandler? PropertyChanged { add { } remove { } }

        public event EventHandler? StatusChanged { add { } remove { } }

        public string ScannerPageId => "daily-close-test";

        public bool IsPromptOpen => false;

        public bool IsBusy => false;

        public string PromptMessage => string.Empty;

        public string StatusMessage => string.Empty;

        public string PermissionCode => string.Empty;

        public string Screen => string.Empty;

        public string Action => string.Empty;

        public IRelayCommand CancelCommand { get; } = new RelayCommand(() => { });

        public Task<OperationAuthorizationScope?> AuthorizeAsync(
            string permissionCode,
            string screen,
            string action,
            PosSessionState session,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<OperationAuthorizationScope?>(null);
        }

        public bool ProcessScannerBarcode(string barcode) => false;

        public void Cancel()
        {
        }

        public void RevokeAll()
        {
        }
    }
}
