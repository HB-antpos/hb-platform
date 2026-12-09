using System.Drawing;

namespace Hbpos.Client.Tests;

public sealed class InnoInstallerScriptTests
{
    [Fact]
    public void Inno_script_launches_hb_pos_after_silent_update()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        Assert.Contains("[Run]", script);
        Assert.Contains("Filename: \"{app}\\{#AppExeName}\"", script);
        Assert.Contains("Flags: nowait runasoriginaluser", script);
        Assert.DoesNotContain("skipifsilent", script.ToLowerInvariant());
    }

    [Fact]
    public void Inno_script_registers_and_removes_update_agent_task_with_the_updater_commands()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        // 中文注释：安装时注册、卸载时注销“HB POS Update Agent”计划任务；命令名必须与更新程序里的常量一致。
        Assert.Contains($"Parameters: \"{Hbpos.Updater.UpdateAgent.RegisterOption}\"", script);
        Assert.Contains($"Parameters: \"{Hbpos.Updater.UpdateAgent.UnregisterOption}\"", script);
        Assert.Contains("[UninstallRun]", script);
        Assert.Contains("RunOnceId: \"UnregisterUpdateAgentTask\"", script);
        Assert.Contains("[UninstallDelete]", script);
        Assert.Contains($"Name: \"{{app}}\\{Hbpos.Updater.UpdateAgentLayout.DirectoryName}\"", script);
        Assert.Contains("Filename: \"{app}\\updater\\Hbpos.Updater.exe\"", script);
        Assert.Equal(
            Hbpos.Updater.UpdateAgentLayout.UpdaterDirectoryName + "\\" + Hbpos.Updater.UpdateAgentLayout.UpdaterExecutableName,
            "updater\\Hbpos.Updater.exe");

        // 中文注释：注册任务必须排在“启动收银端”之前，[Icons] 里也有同样的 Filename，所以以 Check 行定位启动项。
        var registerIndex = script.IndexOf($"Parameters: \"{Hbpos.Updater.UpdateAgent.RegisterOption}\"", StringComparison.Ordinal);
        var launchIndex = script.IndexOf("Check: not IsUpdateAgentInstall", StringComparison.Ordinal);
        Assert.True(registerIndex > 0 && launchIndex > registerIndex, "Agent task registration must run before launching the app.");
    }

    [Fact]
    public void Inno_script_registers_the_remote_maintenance_agent_and_syncs_the_status_agent()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");
        const string helper = "Filename: \"{app}\\Hbpos.RemoteMaintenance.Setup.exe\"";

        // 中文注释：远程维护代理的注册 / 注销、升级后同步状态服务都走 helper，命令名必须与 helper 里的常量一致。
        Assert.Contains($"{helper}; Parameters: \"{Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgent.RegisterOption}\"", script);
        Assert.Contains($"{helper}; Parameters: \"{Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgent.SyncStatusAgentOption}\"", script);
        Assert.Contains($"{helper}; Parameters: \"{Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgent.UnregisterOption}\"", script);
        Assert.Contains("RunOnceId: \"UnregisterRemoteMaintenanceAgentTask\"", script);
        Assert.Contains($"Name: \"{{app}}\\{Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgentLayout.DirectoryName}\"", script);

        // 中文注释：两条都排在“启动收银端”之前；同步状态服务不能带 Check，SYSTEM 更新代理安装时也要执行。
        var launchIndex = script.IndexOf("Check: not IsUpdateAgentInstall", StringComparison.Ordinal);
        var syncLine = script.Split('\n').Single(line => line.Contains(Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgent.SyncStatusAgentOption));
        Assert.DoesNotContain("Check:", syncLine);
        Assert.True(script.IndexOf(Hbpos.RemoteMaintenance.Setup.RemoteMaintenanceAgent.SyncStatusAgentOption, StringComparison.Ordinal) < launchIndex);
    }

    [Fact]
    public void Inno_script_prepares_power_settings_for_overnight_hibernate()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");
        const string powercfg = "Filename: \"{sys}\\powercfg.exe\"";

        // 中文注释：凌晨休眠要用的电源设置只能由安装包（管理员）配置：开休眠、插电允许唤醒定时器、唤醒不要求登录、重新应用电源计划。
        string[] parameters =
        [
            "/hibernate on",
            "/setacvalueindex SCHEME_CURRENT SUB_SLEEP RTCWAKE 1",
            "/setacvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0",
            "/setactive SCHEME_CURRENT"
        ];
        var launchIndex = script.IndexOf("Check: not IsUpdateAgentInstall", StringComparison.Ordinal);
        foreach (var parameter in parameters)
        {
            var line = script.Split('\n').Single(item => item.Contains($"Parameters: \"{parameter}\"", StringComparison.Ordinal));
            Assert.StartsWith(powercfg, line.Trim());
            // 不带 Check：SYSTEM 更新代理静默安装时也要执行；排在启动收银端之前。
            Assert.DoesNotContain("Check:", line);
            Assert.True(script.IndexOf(line, StringComparison.Ordinal) < launchIndex);
        }
    }

    [Fact]
    public void Inno_script_installs_the_webview2_runtime_for_zeller_only_when_missing()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");
        const string bootstrapper = "{tmp}\\MicrosoftEdgeWebview2Setup.exe";

        // 中文注释：构建时必须传入安装器路径；只在没装运行时才解到临时目录（不进 {app}）。
        Assert.Contains("#ifndef WebView2BootstrapperPath", script);
        var fileLine = script.Split('\n').Single(line => line.Contains("Source: \"{#WebView2BootstrapperPath}\"", StringComparison.Ordinal));
        Assert.Contains("DestDir: \"{tmp}\"", fileLine);
        Assert.Contains("DestName: \"MicrosoftEdgeWebview2Setup.exe\"", fileLine);
        Assert.Contains("Check: not IsWebView2RuntimeInstalled", fileLine);

        // 中文注释：按机器静默安装、等它装完；不跳过 SYSTEM 更新代理安装；排在启动收银端之前。
        var runLine = script.Split('\n').Single(line => line.Contains($"Filename: \"{bootstrapper}\"", StringComparison.Ordinal));
        Assert.Contains("Parameters: \"/silent /install\"", runLine);
        Assert.Contains("waituntilterminated", runLine);
        Assert.DoesNotContain("nowait", runLine);
        Assert.Contains("Check: not IsWebView2RuntimeInstalled", runLine);
        Assert.DoesNotContain("IsUpdateAgentInstall", runLine);
        var launchIndex = script.IndexOf("Check: not IsUpdateAgentInstall", StringComparison.Ordinal);
        Assert.True(script.IndexOf(runLine, StringComparison.Ordinal) < launchIndex, "WebView2 must be installed before launching the app.");

        // 中文注释：检测用微软文档里的 WebView2 运行时客户端键与 pv 值。
        Assert.Contains("function IsWebView2RuntimeInstalled: Boolean;", script);
        Assert.Contains("'SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'", script);
        Assert.Contains("'pv'", script);
        Assert.Contains("'0.0.0.0'", script);
        Assert.Contains("HasWebView2RuntimeVersion(HKLM32) or HasWebView2RuntimeVersion(HKCU)", script);
    }

    [Fact]
    public void Build_script_downloads_and_verifies_the_webview2_bootstrapper_outside_the_publish_folder()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Build-WpfInnoInstaller.ps1");

        // 中文注释：微软官方 Evergreen 安装器固定链接；校验微软有效签名后才交给 ISCC。
        Assert.Contains("'https://go.microsoft.com/fwlink/p/?LinkId=2124703'", script);
        Assert.Contains("$webView2BootstrapperPath = Join-Path $versionOutputRoot 'MicrosoftEdgeWebview2Setup.exe'", script);
        Assert.Contains("Get-AuthenticodeSignature -LiteralPath $webView2BootstrapperPath", script);
        Assert.Contains("[System.Management.Automation.SignatureStatus]::Valid", script);
        Assert.Contains("O=Microsoft Corporation", script);
        Assert.Contains("\"/DWebView2BootstrapperPath=$webView2BootstrapperPath\"", script);

        // 中文注释：publish 目录会被整个装进 {app}，安装器不能放在里面。
        Assert.DoesNotContain("Join-Path $publishDir 'MicrosoftEdgeWebview2Setup.exe'", script);

        // 中文注释：下载和签名校验必须在调用 ISCC 之前。
        var signatureIndex = script.IndexOf("Get-AuthenticodeSignature -LiteralPath $webView2BootstrapperPath", StringComparison.Ordinal);
        var isccIndex = script.IndexOf("& $iscc", StringComparison.Ordinal);
        Assert.True(signatureIndex > 0 && isccIndex > signatureIndex, "The bootstrapper must be verified before compiling the installer.");
    }

    [Fact]
    public void Inno_script_skips_launching_the_app_only_for_system_agent_installs()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        // 中文注释：SYSTEM 会话里打开收银端会开到看不见的服务会话；普通静默更新仍必须以原用户重新打开。
        Assert.Contains("Flags: nowait runasoriginaluser; Check: not IsUpdateAgentInstall", script);
        Assert.Contains("function IsUpdateAgentInstall: Boolean;", script);
        Assert.Contains("ExpandConstant('{param:HBPOSAGENT|}') = '1'", script);
        Assert.Contains("/HBPOSAGENT=1", Hbpos.Updater.UpdateAgent.FixedInstallerArguments);
        Assert.DoesNotContain("skipifsilent", script.ToLowerInvariant());
    }

    [Fact]
    public void Inno_script_reports_install_progress_to_update_window()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");
        var progressParameter = Hbpos.Updater.UpdateSession.ProgressFileArgumentName.TrimStart('/');

        Assert.Contains($"ExpandConstant('{{param:{progressParameter}|}}')", script);
        Assert.Contains("procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);", script);
        Assert.Contains("ReportUpdateProgress('install', Percent);", script);
        Assert.Contains("ReportUpdateProgress('prepare', 0);", script);
        Assert.Contains("ReportUpdateProgress('finish', 100);", script);
        Assert.Contains("SaveStringToFile(UpdateProgressFile", script);
    }

    [Fact]
    public void Build_script_publishes_update_window_into_updater_folder()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Build-WpfInnoInstaller.ps1");

        Assert.Contains("apps\\pos-wpf\\src\\Hbpos.Updater\\Hbpos.Updater.csproj", script);
        Assert.Contains($"Join-Path $publishDir '{Hbpos.Client.Wpf.Services.AppUpdateProgressWindowOptions.UpdaterDirectoryName}'", script);
        Assert.Contains($"'{Hbpos.Client.Wpf.Services.AppUpdateProgressWindowOptions.UpdaterExecutableName}'", script);
        Assert.Contains("dotnet publish $updaterProjectPath", script);
        Assert.Contains("throw \"Publish output is missing the update progress window", script);
    }

    [Fact]
    public void Inno_script_uninstalls_legacy_msi_by_configured_product_codes()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        Assert.Contains("#ifndef LegacyMsiProductCodes", script);
        Assert.Contains("function UninstallLegacyMsiProductCode", script);
        Assert.Contains("Exec('msiexec.exe'", script);
        Assert.Contains("function PrepareToInstall", script);
    }

    [Fact]
    public void Inno_script_uses_conservative_registry_fallback_for_legacy_msi()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        Assert.Contains("function IsLegacyHbPosMsiEntry", script);
        Assert.Contains("DisplayName", script);
        Assert.Contains("Publisher", script);
        Assert.Contains("InstallLocation", script);
        Assert.Contains("FindAndUninstallLegacyMsiEntries", script);
        Assert.Contains("{autopf32}\\HB POS", script);
    }

    [Fact]
    public void Build_script_passes_legacy_msi_product_codes_to_inno()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Build-WpfInnoInstaller.ps1");

        Assert.Contains("[string[]]$LegacyMsiProductCode", script);
        Assert.Contains("$legacyMsiProductCodePattern", script);
        Assert.Contains("Legacy MSI ProductCode must be a GUID", script);
        Assert.Contains("/DLegacyMsiProductCodes=", script);
    }

    [Fact]
    public void Build_script_requires_explicit_opt_in_for_noncommercial_inno_builds()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Build-WpfInnoInstaller.ps1");

        Assert.Contains("[switch]$AllowNonCommercialBuild", script);
        Assert.Contains("AllowNonCommercialBuild", script);
        Assert.Contains("throw \"Inno Setup commercial license key is not active", script);
    }

    [Fact]
    public void Build_script_places_self_contained_helper_and_agent_in_all_users_publish_output()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Build-WpfInnoInstaller.ps1");

        Assert.Contains("Hbpos.RemoteStatus\\Hbpos.RemoteStatus.csproj", script);
        Assert.Contains("Hbpos.RemoteMaintenance.Setup\\Hbpos.RemoteMaintenance.Setup.csproj", script);
        Assert.Contains("--self-contained true", script);
        Assert.Contains("-p:PublishSingleFile=true", script);
        Assert.Contains("-p:IncludeNativeLibrariesForSelfExtract=true", script);
        Assert.Contains("Copy-Item -LiteralPath $statusExe -Destination $publishDir", script);
        Assert.Contains("Copy-Item -LiteralPath $helperExe -Destination $publishDir", script);
    }

    [Fact]
    public void Remote_publish_script_refuses_non_empty_output_instead_of_recursive_delete()
    {
        var script = ReadRepoFile("apps/pos-wpf/scripts/Publish-RemoteMaintenance.ps1");

        Assert.Contains("输出目录必须为空", script);
        Assert.DoesNotContain("Remove-Item -LiteralPath $OutputDirectory -Recurse", script);
        Assert.Contains("WpfOutputDirectory", script);
        Assert.Contains("IncludeNativeLibrariesForSelfExtract=true", script);
        Assert.Contains("ordinary", script);
    }

    [Fact]
    public void Inno_script_uses_versioned_icon_file_for_shell_shortcuts()
    {
        var script = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");
        const string versionedIconPath = "{app}\\AppIcon-{#AppVersion}.ico";

        Assert.Contains(
            "Source: \"..\\..\\src\\Hbpos.Client.Wpf\\Resources\\AppIcon.ico\"; DestDir: \"{app}\"; DestName: \"AppIcon-{#AppVersion}.ico\"",
            script);
        Assert.Equal(2, script.Split($"IconFilename: \"{versionedIconPath}\"", StringSplitOptions.None).Length - 1);
        Assert.DoesNotContain("IconFilename: \"{app}\\{#AppExeName}\"", script);
    }

    [Fact]
    public void Wpf_brand_icon_is_centralized_for_executable_installer_shortcuts_and_uninstall_entry()
    {
        var project = ReadRepoFile("apps/pos-wpf/src/Hbpos.Client.Wpf/Hbpos.Client.Wpf.csproj");
        var installer = ReadRepoFile("apps/pos-wpf/installer/inno/Hbpos.Client.Wpf.iss");

        Assert.Contains("<ApplicationIcon>Resources\\AppIcon.ico</ApplicationIcon>", project);
        Assert.Contains("<Resource Include=\"Resources\\AppIcon.ico\" />", project);
        Assert.Contains("<Resource Include=\"Resources\\AppBrandIcon.png\" />", project);
        Assert.Contains("SetupIconFile=..\\..\\src\\Hbpos.Client.Wpf\\Resources\\AppIcon.ico", installer);
        Assert.Contains("UninstallDisplayIcon={app}\\{#AppExeName}", installer);
        Assert.Equal(
            2,
            installer.Split(
                "IconFilename: \"{app}\\AppIcon-{#AppVersion}.ico\"",
                StringSplitOptions.None).Length - 1);
    }

    [Fact]
    public void Wpf_app_icon_matches_ios_pos_brand_artwork()
    {
        var repoRoot = FindRepoRoot();
        var iconBytes = File.ReadAllBytes(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Resources",
            "AppIcon.ico"));
        var imageCount = BitConverter.ToUInt16(iconBytes, 4);
        var entries = Enumerable.Range(0, imageCount)
            .Select(index =>
            {
                var entryOffset = 6 + (index * 16);
                return new
                {
                    Width = iconBytes[entryOffset] == 0 ? 256 : iconBytes[entryOffset],
                    Height = iconBytes[entryOffset + 1] == 0 ? 256 : iconBytes[entryOffset + 1],
                    ResourceLength = BitConverter.ToUInt32(iconBytes, entryOffset + 8),
                    ResourceOffset = BitConverter.ToUInt32(iconBytes, entryOffset + 12)
                };
            })
            .ToArray();

        var expectedFrameSizes = new[] { 16, 24, 32, 48, 64, 128, 256 };
        Assert.Equal(expectedFrameSizes, entries.Select(entry => entry.Width).Order());
        Assert.Equal(expectedFrameSizes, entries.Select(entry => entry.Height).Order());

        var largestFrame = Assert.Single(entries, entry => entry.Width == 256);
        var inAppBrandImage = File.ReadAllBytes(Path.Combine(
            repoRoot,
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Resources",
            "AppBrandIcon.png"));
        Assert.Equal(
            iconBytes
                .Skip(checked((int)largestFrame.ResourceOffset))
                .Take(checked((int)largestFrame.ResourceLength)),
            inAppBrandImage);
        using var frameStream = new MemoryStream(
            iconBytes,
            checked((int)largestFrame.ResourceOffset),
            checked((int)largestFrame.ResourceLength),
            writable: false);
        using var bitmap = new Bitmap(frameStream);

        Assert.Equal(256, bitmap.Width);
        Assert.Equal(256, bitmap.Height);
        Assert.Equal(0, bitmap.GetPixel(0, 0).A);
        Assert.Equal(0, bitmap.GetPixel(bitmap.Width - 1, 0).A);
        Assert.Equal(0, bitmap.GetPixel(0, bitmap.Height - 1).A);
        Assert.Equal(0, bitmap.GetPixel(bitmap.Width - 1, bitmap.Height - 1).A);

        var bounds = FindOpaqueBounds(bitmap);
        Assert.InRange(bounds.Left, 10, 16);
        Assert.InRange(bounds.Top, 10, 16);
        Assert.InRange(bitmap.Width - 1 - bounds.Right, 10, 16);
        Assert.InRange(bitmap.Height - 1 - bounds.Bottom, 10, 16);
        Assert.InRange(Math.Abs(bounds.Left - (bitmap.Width - 1 - bounds.Right)), 0, 1);
        Assert.InRange(Math.Abs(bounds.Top - (bitmap.Height - 1 - bounds.Bottom)), 0, 1);

        using var iosIcon = new Bitmap(Path.Combine(repoRoot, "apps", "pos-ipad", "assets", "icon.png"));
        var palette = new[]
        {
            Color.FromArgb(255, 230, 90, 47),
            Color.FromArgb(255, 255, 249, 245),
            Color.FromArgb(255, 16, 37, 58)
        };
        var paletteCounts = new int[palette.Length];
        var comparablePixels = 0;
        var matchingPixels = 0;

        for (var y = bounds.Top; y <= bounds.Bottom; y++)
        {
            for (var x = bounds.Left; x <= bounds.Right; x++)
            {
                var windowsPixel = bitmap.GetPixel(x, y);
                if (windowsPixel.A < 250)
                {
                    continue;
                }

                var windowsClass = ClassifyBrandColor(windowsPixel, palette);
                if (windowsClass is null)
                {
                    continue;
                }

                paletteCounts[windowsClass.Value]++;
                var normalizedX = (double)(x - bounds.Left) / (bounds.Right - bounds.Left);
                var normalizedY = (double)(y - bounds.Top) / (bounds.Bottom - bounds.Top);
                var iosX = (int)Math.Round(normalizedX * (iosIcon.Width - 1));
                var iosY = (int)Math.Round(normalizedY * (iosIcon.Height - 1));
                var iosClass = ClassifyBrandColor(iosIcon.GetPixel(iosX, iosY), palette);
                if (iosClass is null)
                {
                    continue;
                }

                comparablePixels++;
                if (windowsClass == iosClass)
                {
                    matchingPixels++;
                }
            }
        }

        Assert.All(paletteCounts, count => Assert.True(count >= 100, "Each iOS brand color must be present in the Windows icon."));
        Assert.True(comparablePixels >= 40_000, "The normalized comparison must cover the complete brand artwork.");
        var agreement = (double)matchingPixels / comparablePixels;
        Assert.True(
            agreement >= 0.98,
            $"The Windows icon must match the normalized iOS artwork by at least 98%; actual {agreement:P2}.");
    }

    private static (int Left, int Top, int Right, int Bottom) FindOpaqueBounds(Bitmap bitmap)
    {
        var left = bitmap.Width;
        var top = bitmap.Height;
        var right = -1;
        var bottom = -1;

        for (var y = 0; y < bitmap.Height; y++)
        {
            for (var x = 0; x < bitmap.Width; x++)
            {
                if (bitmap.GetPixel(x, y).A <= 16)
                {
                    continue;
                }

                left = Math.Min(left, x);
                top = Math.Min(top, y);
                right = Math.Max(right, x);
                bottom = Math.Max(bottom, y);
            }
        }

        Assert.True(right >= left && bottom >= top, "The Windows icon must contain opaque artwork.");
        return (left, top, right, bottom);
    }

    private static int? ClassifyBrandColor(Color pixel, IReadOnlyList<Color> palette)
    {
        const int maximumSquaredDistance = 900;
        var closestIndex = -1;
        var closestDistance = int.MaxValue;

        for (var index = 0; index < palette.Count; index++)
        {
            var red = pixel.R - palette[index].R;
            var green = pixel.G - palette[index].G;
            var blue = pixel.B - palette[index].B;
            var distance = (red * red) + (green * green) + (blue * blue);
            if (distance < closestDistance)
            {
                closestDistance = distance;
                closestIndex = index;
            }
        }

        return closestDistance <= maximumSquaredDistance ? closestIndex : null;
    }

    private static string ReadRepoFile(string relativePath)
    {
        var repoRoot = FindRepoRoot();
        return File.ReadAllText(Path.Combine(repoRoot, relativePath));
    }

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current != null)
        {
            if (Directory.Exists(Path.Combine(current.FullName, "apps", "pos-wpf")) &&
                Directory.Exists(Path.Combine(current.FullName, "services", "backend")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Repository root was not found.");
    }
}
