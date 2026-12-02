namespace BlazorApp.Api.Services.Logging
{
    /// <summary>
    /// 中心日志过期清理的单次运行参数。
    /// 默认值来自 2026-12-02 手工清理 70GB 日志表时验证过的做法：
    /// 批量 ≤4000 行 + ROWLOCK（5000 行以上会因 9 个索引触发锁升级成表锁、阻塞写入），批间停顿约 1 秒。
    /// </summary>
    public sealed record ApplicationLogCleanupSettings
    {
        /// <summary>每批最多删除的行数。必须 ≤4000，否则会触发锁升级。</summary>
        public const int MaxSafeBatchSize = 4000;

        public int BatchSize { get; init; } = MaxSafeBatchSize;

        /// <summary>两批之间的停顿，给写入端和磁盘 IO 留出空隙。</summary>
        public TimeSpan BatchPause { get; init; } = TimeSpan.FromSeconds(1);

        /// <summary>单次运行总时长上限，超过后停止，剩余的留给下一次运行继续。</summary>
        public TimeSpan MaxDuration { get; init; } = TimeSpan.FromMinutes(10);

        internal int EffectiveBatchSize => Math.Clamp(BatchSize, 1, MaxSafeBatchSize);
    }

    /// <summary>一次过期清理运行的结果。</summary>
    /// <param name="Deleted">本次共删除的行数。</param>
    /// <param name="BatchCount">实际执行的删除批次数。</param>
    /// <param name="HitTimeLimit">是否因总时长上限而提前停止（仍有过期日志待下次清理）。</param>
    /// <param name="Elapsed">本次运行耗时。</param>
    public sealed record ApplicationLogCleanupResult(
        int Deleted,
        int BatchCount,
        bool HitTimeLimit,
        TimeSpan Elapsed
    );
}
